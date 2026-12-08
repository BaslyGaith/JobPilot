// Une ESN avec une offre ouverte qui correspond à une piste : le brouillon répond à l'offre, avec le CV de la piste.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.JOBPILOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-atsmatch-'));

const COMPANIES = [
  { siren: '121212126', nom_raison_sociale: 'QUALIFY CONSEIL', nom_complet: 'QUALIFY CONSEIL', siege: { libelle_commune: 'PARIS', code_postal: '75010' } },
  { siren: '343434342', nom_raison_sociale: 'SIMPLE ESN', nom_complet: 'SIMPLE ESN', siege: { libelle_commune: 'PARIS', code_postal: '75011' } },
];
const SITES = {
  'https://qualifyconseil.fr/': '<body>Qualify Conseil – SIREN 121 212 126 – rh@qualifyconseil.fr – <a href="https://jobs.lever.co/qualify">Nos offres</a></body>',
  'https://simpleesn.fr/': '<body>Simple ESN – SIREN 343 434 342 – contact@simpleesn.fr</body>',
};
globalThis.fetch = async (url) => {
  const u = String(url);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.startsWith('https://recherche-entreprises.api.gouv.fr/')) {
    return json({ total_pages: 1, results: Number(new URL(u).searchParams.get('page')) === 1 ? COMPANIES : [] });
  }
  if (u.startsWith('https://api.lever.co/v0/postings/qualify')) {
    return json([
      { id: 'q1', text: 'Ingénieur QA Automatisation H/F', descriptionPlain: 'Selenium, Playwright, recette, Jira', categories: { location: 'Paris' }, hostedUrl: 'https://jobs.lever.co/qualify/q1' },
      { id: 'q2', text: 'Commercial grands comptes', descriptionPlain: 'vente', categories: { location: 'Paris' }, hostedUrl: 'https://jobs.lever.co/qualify/q2' },
    ]);
  }
  if (SITES[u]) return new Response(SITES[u], { status: 200, headers: { 'content-type': 'text/html' } });
  if (u.includes('duckduckgo')) return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
};

const drafts = [];
const fakeGmail = {
  async createDraft(d) { drafts.push(d); return { id: `d${drafts.length}`, messageId: `m${drafts.length}` }; },
  async alreadyInGmail() { return null; },
};

let db, runAgent;
before(async () => {
  const dbm = await import('../src/db.js');
  const { CV_DIR } = await import('../src/config.js');
  ({ runAgent } = await import('../src/agent.js'));
  db = dbm.openDb();
  dbm.setKv(db, 'profile', { prenom: 'Sam', nom: 'Martin', telephone: '', linkedin: '', disponibilite: 'immédiatement', mobilite: '', validated: true });
  dbm.setKv(db, 'settings', { ...dbm.DEFAULT_SETTINGS, naf_codes: ['62.02A'], departements: ['75'] });
  for (const t of ['spontane', 'data', 'fullstack', 'qa']) fs.writeFileSync(path.join(CV_DIR, `${t}.pdf`), `%PDF-1.4 cv ${t}`);
});

test('offre QA ouverte → brouillon de réponse à l’offre avec le CV QA ; sinon candidature spontanée', async () => {
  await runAgent(db, fakeGmail, 'manuel');
  const byTo = Object.fromEntries(drafts.map((d) => [d.to, d]));
  assert.deepEqual(Object.keys(byTo).sort(), ['contact@simpleesn.fr', 'rh@qualifyconseil.fr']);

  const qa = byTo['rh@qualifyconseil.fr'];
  assert.equal(qa.attachment.content.toString(), '%PDF-1.4 cv qa');
  assert.equal(qa.subject, 'Candidature : Ingénieur QA Automatisation – Sam Martin');
  assert.match(qa.body, /poste de Ingénieur QA Automatisation au sein de QUALIFY CONSEIL\./);

  const sp = byTo['contact@simpleesn.fr'];
  assert.equal(sp.attachment.content.toString(), '%PDF-1.4 cv spontane');
  assert.match(sp.subject, /Candidature spontanée/);

  const app = db.prepare("SELECT track, offer_id FROM applications WHERE email = 'rh@qualifyconseil.fr'").get();
  assert.equal(app.track, 'qa');
  assert.ok(app.offer_id);
  assert.equal(db.prepare("SELECT status FROM offers WHERE external_id = 'qualify:q1'").get().status, 'brouillon');
});

test('recherche ciblée QA : seulement les ESN avec une offre QA, aucune candidature spontanée', async () => {
  COMPANIES.length = 0;
  COMPANIES.push(
    { siren: '919191917', nom_raison_sociale: 'TESTEURS ASSOCIES', nom_complet: 'TESTEURS ASSOCIES', siege: { code_postal: '75015' } },
    { siren: '828282824', nom_raison_sociale: 'AUTRE CONSEIL', nom_complet: 'AUTRE CONSEIL', siege: { code_postal: '75016' } },
  );
  SITES['https://testeursassocies.fr/'] = '<body>Testeurs Associés – SIREN 919 191 917 – jobs@testeursassocies.fr – <a href="https://jobs.lever.co/testeurs">Carrières</a></body>';
  SITES['https://autreconseil.fr/'] = '<body>Autre Conseil – SIREN 828 282 824 – contact@autreconseil.fr</body>';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => (String(url).startsWith('https://api.lever.co/v0/postings/testeurs')
    ? new Response(JSON.stringify([{ id: 't1', text: 'Testeur fonctionnel H/F', descriptionPlain: 'recette, cas de test, Jira', categories: { location: 'Paris' }, hostedUrl: 'https://jobs.lever.co/testeurs/t1' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    : realFetch(url, o));
  db.prepare('DELETE FROM cursors').run();
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel', { only: 'qa' });
  globalThis.fetch = realFetch;
  const made = drafts.slice(before);
  assert.deepEqual(made.map((d) => d.to), ['jobs@testeursassocies.fr']);
  assert.equal(made[0].attachment.content.toString(), '%PDF-1.4 cv qa');
  // L'autre ESN n'est pas « consommée » : elle reste disponible pour une candidature spontanée plus tard.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM companies WHERE siren = '828282824'").get().n, 0);
});

test('recherche ciblée BI / Data : une ESN orientée data sans offre reçoit une candidature spontanée Data', async () => {
  COMPANIES.length = 0;
  COMPANIES.push(
    { siren: '232323238', nom_raison_sociale: 'DATAVISION', nom_complet: 'DATAVISION', siege: { code_postal: '75017' } },
    { siren: '454545452', nom_raison_sociale: 'GENERALISTE IT', nom_complet: 'GENERALISTE IT', siege: { code_postal: '75018' } },
  );
  SITES['https://datavision.fr/'] = '<body>DataVision – SIREN 232 323 238 – ESN spécialisée en Business Intelligence : Power BI, Qlik Sense, data engineering et entrepôt de données. recrutement@datavision.fr</body>';
  SITES['https://generaliste.fr/'] = '<body>Generaliste IT – SIREN 454 545 452 – infogérance et réseaux. contact@generaliste.fr</body>';
  db.prepare('DELETE FROM cursors').run();
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel', { only: 'data' });
  const made = drafts.slice(before);
  assert.deepEqual(made.map((d) => d.to), ['recrutement@datavision.fr']);
  assert.equal(made[0].attachment.content.toString(), '%PDF-1.4 cv data');
  assert.match(made[0].subject, /Candidature spontanée – Consultant BI & Data/);
  assert.match(made[0].body, /Power BI/);
  assert.equal(db.prepare("SELECT track FROM applications WHERE email = 'recrutement@datavision.fr'").get().track, 'data');
  // La généraliste n'est pas consommée.
  assert.equal(db.prepare("SELECT COUNT(*) n FROM companies WHERE siren = '454545452'").get().n, 0);
});

test('spécialités repérées sur un site', async () => {
  const { siteSpecialties } = await import('../src/tracks.js');
  const s = siteSpecialties('Nos experts en recette, tests automatisés (Selenium, Cypress) et qualité logicielle. Développement Java / Angular.');
  assert.ok(s.qa.length >= 4);
  assert.ok(s.fullstack.length >= 2);
  assert.equal(s.data.length, 0);
});

test('un lancement manuel travaille même si le quota du jour est déjà atteint', async () => {
  const dbm = await import('../src/db.js');
  // quota spontané de 1, déjà « consommé » aujourd'hui par le test précédent
  dbm.setKv(db, 'tracks', [{ id: 'spontane', quota: 1 }]);
  COMPANIES.length = 0;
  COMPANIES.push({ siren: '565656564', nom_raison_sociale: 'TROISIEME ESN', nom_complet: 'TROISIEME ESN', siege: { code_postal: '75012' } });
  SITES['https://troisiemeesn.fr/'] = '<body>Troisieme ESN – SIREN 565 656 564 – jobs@troisiemeesn.fr</body>';
  db.prepare('DELETE FROM cursors').run();
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel');
  assert.equal(drafts.length, before + 1);
  assert.equal(drafts.at(-1).to, 'jobs@troisiemeesn.fr');

  // Le lancement planifié, lui, respecte le quota du jour : plus rien aujourd'hui.
  COMPANIES.length = 0;
  COMPANIES.push({ siren: '787878786', nom_raison_sociale: 'QUATRE ESN', nom_complet: 'QUATRE ESN', siege: { code_postal: '75013' } });
  SITES['https://quatreesn.fr/'] = '<body>Quatre ESN – SIREN 787 878 786 – rh@quatreesn.fr</body>';
  db.prepare('DELETE FROM cursors').run();
  await runAgent(db, fakeGmail, 'planifié');
  assert.ok(!drafts.some((d) => d.to === 'rh@quatreesn.fr'));
});
