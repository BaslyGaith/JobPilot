// Exécution complète de l'agent, avec un faux Internet et un faux Gmail.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-agent-'));
process.env.JOBPILOT_DATA_DIR = dataDir;

const SITES = {
  'https://acmeconseil.fr/': '<html><title>Acme Conseil – ESN</title><body>Acme Conseil, votre ESN. <a href="/mentions-legales">Mentions légales</a> <a href="/rejoignez-nous">Carrières</a></body></html>',
  'https://acmeconseil.fr/mentions-legales': '<body>ACME CONSEIL SAS, 10 rue de la Paix, 75 002 Paris, RCS Paris 111 111 118. Contact : contact@acmeconseil.fr. DPO : dpo@acmeconseil.fr</body>',
  'https://acmeconseil.fr/rejoignez-nous': '<body>Envoyez votre CV à <a href="mailto:rh@acmeconseil.fr">rh@acmeconseil.fr</a></body>',
  'https://betadigital.fr/': '<body>Beta Digital — SIREN 333333334 — contact@betadigital.fr</body>',
  'https://tenor.com/': '<html><title>Tenor GIF Keyboard</title><body>Tenor – search GIFs. Contact: support@tenor.com, press@tenor.com, hello@tenor.com. Mountain View, CA 94043</body></html>',
  'https://gammait.fr/':'<body>Gamma IT, SIRET 44444444200019. Écrivez-nous : <a href="mailto:jobs@gammait.fr">jobs@gammait.fr</a></body>',
};

const COMPANIES = [
  { siren: '111111118', nom_raison_sociale: 'ACME CONSEIL', nom_complet: 'ACME CONSEIL', siege: { libelle_commune: 'PARIS' } },
  { siren: '222222226', nom_raison_sociale: 'ACME CONSEIL', nom_complet: 'ACME CONSEIL', siege: { libelle_commune: 'PARIS', code_postal: '75002' } }, // même site (preuve : nom + domaine + code postal)
  { siren: '666666664', nom_raison_sociale: 'TENOR', nom_complet: 'TENOR', siege: { libelle_commune: 'LYON', code_postal: '69003' } }, // tenor.com n'est pas son site
  { siren: '333333334', nom_raison_sociale: 'BETA DIGITAL', nom_complet: 'BETA DIGITAL', siege: { libelle_commune: 'PARIS' } }, // déjà dans Gmail
  { siren: '444444442', nom_raison_sociale: 'GAMMA IT', nom_complet: 'GAMMA IT', siege: { libelle_commune: 'PARIS' } },
];

globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.startsWith('https://recherche-entreprises.api.gouv.fr/')) {
    const page = Number(new URL(u).searchParams.get('page'));
    const body = JSON.stringify({ total_pages: 1, results: page === 1 ? COMPANIES : [] });
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (u.includes('duckduckgo.com')) return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const key = u.replace(/\/$/, '') + (new URL(u).pathname === '/' ? '/' : '');
  const html = SITES[key] || SITES[u];
  if (html) return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  return new Response('introuvable', { status: 404, headers: { 'content-type': 'text/plain' } });
};

const drafts = [];
const fakeGmail = {
  async createDraft(d) { drafts.push(d); return { id: `d${drafts.length}`, messageId: `m${drafts.length}` }; },
  async alreadyInGmail({ domain }) { return domain === 'betadigital.fr' ? 'message x' : null; },
};

let db, runAgent;
before(async () => {
  const dbm = await import('../src/db.js');
  const { CV_PATH } = await import('../src/config.js');
  ({ runAgent } = await import('../src/agent.js'));
  db = dbm.openDb();
  dbm.setKv(db, 'profile', { prenom: 'Sam', nom: 'Martin', telephone: '0600000000', linkedin: '', disponibilite: 'immédiatement', validated: true });
  // seule la piste spontanée est active dans ce test
  dbm.setKv(db, 'tracks', [{ id: 'spontane', poste: 'Développeur Java' }, { id: 'data', enabled: false }, { id: 'fullstack', enabled: false }, { id: 'qa', enabled: false }]);
  dbm.setKv(db, 'settings', { ...dbm.DEFAULT_SETTINGS, naf_codes: ['62.02A'], departements: ['75'], categories: ['PME'] });
  fs.writeFileSync(CV_PATH, '%PDF-1.4 cv de test');
});

test('crée un brouillon par entreprise, avec preuve, sans aucun doublon', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel');
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  assert.equal(run.status, 'terminé', run.error);

  assert.deepEqual(drafts.map((d) => d.to).sort(), ['jobs@gammait.fr', 'rh@acmeconseil.fr']);
  const acme = drafts.find((d) => d.to === 'rh@acmeconseil.fr');
  assert.match(acme.subject, /Développeur Java/);
  assert.match(acme.body, /ACME CONSEIL/);
  assert.equal(acme.attachment.mimeType, 'application/pdf');
  assert.equal(acme.attachment.filename, 'CV Sam Martin.pdf');

  const app = db.prepare("SELECT * FROM applications WHERE email = 'rh@acmeconseil.fr'").get();
  assert.equal(app.status, 'brouillon');
  assert.equal(app.proof_url, 'https://acmeconseil.fr/rejoignez-nous');
  assert.match(app.proof_excerpt, /Envoyez votre CV/);

  const status = Object.fromEntries(db.prepare('SELECT siren, status FROM companies').all().map((r) => [r.siren, r.status]));
  assert.equal(status['111111118'], 'draft');
  assert.equal(status['222222226'], 'duplicate');      // même domaine : pas de 2e brouillon
  assert.equal(status['333333334'], 'duplicate');      // déjà un échange dans Gmail
  assert.equal(status['444444442'], 'draft');
  assert.equal(status['666666664'], 'no_site');       // nom + domaine mais pas le code postal : refusé
  assert.ok(!drafts.some((d) => d.to.endsWith('@tenor.com')));
  assert.equal(db.prepare("SELECT status FROM applications WHERE domain = 'betadigital.fr'").get().status, 'déjà_contacté');
});

test('une deuxième exécution ne recontacte personne', async () => {
  db.prepare('DELETE FROM cursors').run(); // on force la relecture des mêmes entreprises
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel');
  assert.equal(drafts.length, before);
});

test('la base refuse une deuxième candidature pour la même adresse, et le code bloque le même domaine', async () => {
  const { alreadyApplied } = await import('../src/db.js');
  const ins = db.prepare("INSERT INTO applications (company, email, domain, status, created_at) VALUES (?, ?, ?, 'brouillon', 'x')");
  assert.throws(() => ins.run('X', 'RH@acmeconseil.fr', 'autre.fr'), /UNIQUE/);
  assert.ok(alreadyApplied(db, { email: 'autre@acmeconseil.fr', domain: 'ACMECONSEIL.FR' }));
  // une messagerie grand public ne bloque pas toutes les adresses de ce domaine
  ins.run('Y', 'cabinet.y@gmail.com', 'gmail.com');
  assert.ok(!alreadyApplied(db, { email: 'cabinet.z@gmail.com', domain: 'gmail.com' }));
});

test('une adresse exclue n’est jamais utilisée', async () => {
  const { DEFAULT_SETTINGS, setKv } = await import('../src/db.js');
  db.prepare("INSERT INTO exclusions (kind, value, created_at) VALUES ('domain', 'deltasoft.fr', 'x')").run();
  SITES['https://deltasoft.fr/'] = '<body>Delta Soft, SIREN 555555556, rh@deltasoft.fr</body>';
  COMPANIES.length = 0;
  COMPANIES.push({ siren: '555555556', nom_raison_sociale: 'DELTA SOFT', nom_complet: 'DELTA SOFT', siege: {} });
  db.prepare('DELETE FROM cursors').run();
  setKv(db, 'settings', { ...DEFAULT_SETTINGS, naf_codes: ['62.02A'], departements: ['75'], categories: ['PME'] });
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel');
  assert.equal(drafts.length, before);
  assert.equal(db.prepare("SELECT status FROM companies WHERE siren = '555555556'").get().status, 'excluded');
});
