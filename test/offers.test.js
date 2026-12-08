// Pistes d'offres : classement, quotas, CV par piste, doublons d'adresse et d'entreprise. France Travail simulé.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-offers-'));
process.env.JOBPILOT_DATA_DIR = dataDir;

const ft = (id, intitule, { email, url, company = '', desc = '' } = {}) => ({
  id, intitule, description: desc, entreprise: company ? { nom: company } : {},
  lieuTravail: { libelle: '75 - PARIS 08' }, typeContrat: 'CDI', dateCreation: '2026-11-24T08:00:00.000Z',
  contact: { courriel: email, urlPostulation: url }, origineOffre: { urlOrigine: `https://candidat.francetravail.fr/offres/recherche/detail/${id}` },
});

let OFFERS = [
  ft('A1', 'Consultant BI Power BI H/F', { email: 'rh@acmedata.fr', company: 'ACME DATA', desc: 'Power BI, DAX, SQL, Power Query' }),
  ft('A2', 'Consultant décisionnel (H/F)', { email: 'jobs@acmedata.fr', company: 'ACME DATA', desc: 'Power BI, SQL, ETL, DAX, Power Query, KPI' }), // même entreprise, score 11
  ft('A3', 'Développeur Full Stack Java / Angular (H/F)', { url: 'https://exemple.fr/postuler/123', company: 'GAMMA', desc: 'Java, Spring Boot, Angular, API REST' }),
  ft('A4', 'Ingénieur QA Automatisation', { email: 'rh@acmedata.fr', company: 'AUTRE', desc: 'Selenium, Playwright, recette' }), // adresse déjà utilisée
  ft('A5', 'Stage développeur Java', { email: 'stage@delta.fr', company: 'DELTA', desc: 'Java Spring' }),
  ft('A6', 'Technicien data center H/F', { email: 'dc@epsilon.fr', company: 'EPSILON', desc: 'câblage' }),
  ft('A7', 'Testeur logiciel H/F', { email: 'cabinet.zeta@gmail.com', company: 'ZETA', desc: 'tests fonctionnels, recette, Jira' }),
  ft('A8', 'Testeur fonctionnel', { email: 'eta.rh@gmail.com', company: 'ETA', desc: 'cas de test, recette, anomalies' }), // même domaine gmail.com : autorisé
  ft('A9', 'Chargé de reporting', { email: 'talent@theta.fr', company: 'THETA', desc: 'Excel, SQL' }), // score 7 : quota BI atteint le 1er jour
  ft('A10', 'Développeur', { company: 'IOTA', desc: 'Pour postuler : envoyez votre CV à recrutement@iota.fr. Java, Spring Boot, Angular, SQL, Maven' }),
];

let searchCalls = 0;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('access_token')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 1499 }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.includes('/offres/search')) {
    searchCalls++;
    const start = Number(new URL(u).searchParams.get('range').split('-')[0]);
    if (start > 0) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ resultats: OFFERS }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
};

const drafts = [];
const fakeGmail = {
  async createDraft(d) { drafts.push(d); return { id: `d${drafts.length}`, messageId: `m${drafts.length}` }; },
  async alreadyInGmail() { return null; },
};

let db, runAgent, dbm;
before(async () => {
  dbm = await import('../src/db.js');
  const { CV_DIR } = await import('../src/config.js');
  ({ runAgent } = await import('../src/agent.js'));
  db = dbm.openDb();
  dbm.setKv(db, 'profile', { prenom: 'Sam', nom: 'Martin', telephone: '06', linkedin: '', disponibilite: 'immédiatement', mobilite: '', validated: true });
  dbm.setKv(db, 'tracks', [{ id: 'spontane', enabled: false }, { id: 'data', quota: 1 }, { id: 'fullstack' }, { id: 'qa' }]);
  dbm.setKv(db, 'francetravail', { client_id: 'id', client_secret: 'secret' });
  for (const t of ['data', 'fullstack', 'qa']) fs.writeFileSync(path.join(CV_DIR, `${t}.pdf`), `%PDF-1.4 cv ${t}`);
});

test('chaque offre va dans la bonne piste, avec le bon CV, sans doublon', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel');
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  assert.equal(run.status, 'terminé', run.error);
  assert.ok(searchCalls > 0);

  const byTo = Object.fromEntries(drafts.map((d) => [d.to, d]));
  assert.deepEqual(Object.keys(byTo).sort(), ['cabinet.zeta@gmail.com', 'eta.rh@gmail.com', 'recrutement@iota.fr', 'rh@acmedata.fr']);

  // BI : bon CV, bon libellé, objet avec l'intitulé nettoyé (sans « H/F »)
  const bi = byTo['rh@acmedata.fr'];
  assert.equal(bi.attachment.content.toString(), '%PDF-1.4 cv data');
  assert.equal(bi.attachment.filename, 'CV Sam Martin - BI - Data.pdf');
  assert.equal(bi.subject, 'Candidature : Consultant BI Power BI – Sam Martin');
  assert.match(bi.body, /poste de Consultant BI Power BI \(réf\. A1\) au sein de ACME DATA\./);
  assert.match(bi.body, /Power BI/);

  // Full Stack : adresse trouvée dans la description
  assert.equal(byTo['recrutement@iota.fr'].attachment.content.toString(), '%PDF-1.4 cv fullstack');
  // QA : deux adresses @gmail.com différentes sont acceptées
  assert.equal(byTo['cabinet.zeta@gmail.com'].attachment.content.toString(), '%PDF-1.4 cv qa');

  const st = Object.fromEntries(db.prepare('SELECT external_id, status FROM offers').all().map((r) => [r.external_id, r.status]));
  assert.equal(st.A1, 'brouillon');
  assert.equal(st.A2, undefined);          // quota BI (1) déjà atteint : pas traitée
  assert.equal(st.A3, 'à_postuler');       // pas d'e-mail : lien
  assert.equal(st.A4, 'doublon');          // adresse déjà contactée
  assert.equal(st.A5, undefined);          // stage : écarté
  assert.equal(st.A6, undefined);          // technicien data center : écarté
  assert.equal(st.A9, undefined);          // quota BI atteint
  const a4 = db.prepare("SELECT reason FROM offers WHERE external_id = 'A4'").get();
  assert.match(a4.reason, /rh@acmedata\.fr a déjà reçu une candidature/);
});

test('le lendemain, la même entreprise n’est pas recontactée et les offres vues ne reviennent pas', async () => {
  // On simule un nouveau jour : les compteurs du jour repartent de zéro.
  db.prepare("UPDATE offers SET created_at = '2026-01-01T00:00:00.000Z'").run();
  db.prepare("UPDATE applications SET created_at = datetime('now', '-1 day')").run();
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel');
  const st = Object.fromEntries(db.prepare('SELECT external_id, status, reason FROM offers').all().map((r) => [r.external_id, r]));
  // A2 : même entreprise (même domaine) contactée hier → doublon
  assert.equal(st.A2.status, 'doublon');
  assert.match(st.A2.reason, /entreprise déjà contactée/);
  // A9 : nouvelle entreprise → brouillon BI
  assert.equal(st.A9.status, 'brouillon');
  assert.equal(drafts.length, before + 1);
  assert.equal(drafts.at(-1).to, 'talent@theta.fr');
});

test('une offre marquée à postuler indique si l’entreprise a déjà été contactée', async () => {
  OFFERS = [ft('B1', 'Développeur Java Angular', { url: 'https://acme.fr/jobs/1', company: 'ACME DATA', desc: 'Java Spring Angular' })];
  await runAgent(db, fakeGmail, 'manuel');
  const o = db.prepare("SELECT status, reason FROM offers WHERE external_id = 'B1'").get();
  assert.equal(o.status, 'à_postuler');
  assert.match(o.reason, /Attention : entreprise déjà contactée/);
});
