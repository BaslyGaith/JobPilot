// Sites d'offres : Adzuna, Jooble, télétravail. Seules les offres récentes (3 jours) sont gardées. Réseau simulé.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-boards-'));
process.env.JOBPILOT_DATA_DIR = dataDir;

const NOW = Date.now();
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });

const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  calls.push(u);
  if (u.includes('api.adzuna.com')) {
    const q = new URL(u).searchParams;
    assert.equal(q.get('max_days_old'), '3');
    if (q.get('what') !== 'power bi') return json({ results: [] });
    return json({ results: [
      { id: 101, title: 'Consultant <strong>Power BI</strong> H/F', description: 'Power BI, DAX, SQL, Power Query. Contact : rh@adz-data.fr', company: { display_name: 'ADZ DATA' }, location: { display_name: 'Paris' }, redirect_url: 'https://www.adzuna.fr/land/ad/101', created: daysAgo(1) },
      { id: 102, title: 'Data Analyst Power BI', description: 'Power BI, SQL, DAX, KPI', company: { display_name: 'OLD CORP' }, location: { display_name: 'Lyon' }, redirect_url: 'https://www.adzuna.fr/land/ad/102', created: daysAgo(10) },
    ] });
  }
  if (u.includes('jooble.org/api/')) {
    if (u.startsWith('https://fr.jooble.org')) return new Response('', { status: 503 }); // le service général prend le relais
    const body = JSON.parse(opts.body);
    assert.equal(body.location, 'France');
    if (body.keywords !== 'testeur') return json({ jobs: [] });
    return json({ jobs: [
      { id: 'J1', title: 'Testeur logiciel H/F', snippet: 'recette, tests fonctionnels, Selenium, Jira', company: 'JOOB QA', location: 'Nantes', link: 'https://fr.jooble.org/desc/J1', updated: daysAgo(2) },
      { id: 'J2', title: 'Testeur fonctionnel', snippet: 'recette, cas de test', company: 'NODATE', location: 'Lille', link: 'https://fr.jooble.org/desc/J2' },
    ] });
  }
  if (u.includes('arbeitnow.com')) return json({ data: [
    { slug: 'fs-1', company_name: 'Berlin Soft', title: 'Full Stack Developer (Java, Angular)', description: '&lt;p&gt;Java, Spring Boot, Angular, REST API&lt;/p&gt;', remote: true, url: 'https://www.arbeitnow.com/jobs/fs-1', job_types: [], location: 'Berlin', created_at: Math.floor((NOW - 86400000) / 1000) },
    { slug: 'fs-2', company_name: 'Onsite GmbH', title: 'Java Developer', description: 'Java Spring', remote: false, url: 'https://www.arbeitnow.com/jobs/fs-2', location: 'Munich', created_at: Math.floor(NOW / 1000) },
  ] });
  if (u.includes('remotive.com')) return json({ jobs: u.includes('software-dev') ? [
    { id: 7, title: 'Senior Full Stack Engineer (React/Node)', description: '<p>React, Node, TypeScript, SQL</p>', company_name: 'US Only Inc', candidate_required_location: 'USA Only', url: 'https://remotive.com/j/7', publication_date: daysAgo(1) },
  ] : [] });
  if (u.includes('remoteok.com')) return json([{ legal: 'x' }]);
  if (u.includes('himalayas.app')) return json({ jobs: [] });
  return new Response('', { status: 404, headers: { 'content-type': 'text/plain' } });
};

const drafts = [];
const fakeGmail = {
  async createDraft(d) { drafts.push(d); return { id: `d${drafts.length}`, messageId: `m${drafts.length}` }; },
  async alreadyInGmail() { return null; },
};

let db, runAgent, dbm, boards;
before(async () => {
  dbm = await import('../src/db.js');
  boards = await import('../src/boards.js');
  const { CV_DIR } = await import('../src/config.js');
  ({ runAgent } = await import('../src/agent.js'));
  db = dbm.openDb();
  dbm.setKv(db, 'profile', { prenom: 'Sam', nom: 'Martin', telephone: '06', linkedin: '', disponibilite: 'immédiatement', mobilite: '', validated: true });
  dbm.setKv(db, 'tracks', [{ id: 'spontane', enabled: false }, { id: 'data' }, { id: 'fullstack' }, { id: 'qa' }]);
  dbm.setKv(db, 'boards', { adzuna_app_id: 'id', adzuna_app_key: 'key', jooble_key: 'jk' });
  for (const t of ['data', 'fullstack', 'qa']) fs.writeFileSync(path.join(CV_DIR, `${t}.pdf`), `%PDF-1.4 cv ${t}`);
});

test('isFresh : sans date ou trop vieille = écartée', () => {
  assert.equal(boards.isFresh(daysAgo(1), 3, NOW), true);
  assert.equal(boards.isFresh(daysAgo(2.9), 3, NOW), true);
  assert.equal(boards.isFresh(daysAgo(4), 3, NOW), false);
  assert.equal(boards.isFresh(null, 3, NOW), false);
  assert.equal(boards.isFresh('pas une date', 3, NOW), false);
});

test('télétravail : seulement les offres ouvertes à l’Europe, à l’Afrique ou au monde', () => {
  assert.equal(boards.remoteLocationOk(''), true);
  assert.equal(boards.remoteLocationOk('Worldwide'), true);
  assert.equal(boards.remoteLocationOk(['Europe', 'USA']), true);
  assert.equal(boards.remoteLocationOk('Tunisia'), true);
  assert.equal(boards.remoteLocationOk('USA Only'), false);
  assert.equal(boards.remoteLocationOk(['United States', 'Canada']), false);
  assert.equal(boards.plain('&lt;p&gt;Java &amp; Spring&lt;/p&gt;'), 'Java & Spring');
});

test('une exécution lit Adzuna, Jooble et le télétravail, et ne garde que les offres récentes', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel');
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  assert.equal(run.status, 'terminé', run.error);

  const st = Object.fromEntries(db.prepare('SELECT source, external_id, status, published_at FROM offers').all().map((r) => [`${r.source}:${r.external_id}`, r]));
  // Adzuna : e-mail dans la description → brouillon avec le CV BI
  assert.equal(st['adzuna:101'].status, 'brouillon');
  assert.equal(drafts.find((d) => d.to === 'rh@adz-data.fr').attachment.content.toString(), '%PDF-1.4 cv data');
  assert.equal(st['adzuna:102'], undefined);           // 10 jours : écartée
  // Jooble : service général après l'échec du service régional ; sans e-mail → à postuler
  assert.equal(st['jooble:J1'].status, 'à_postuler');
  assert.equal(st['jooble:J2'], undefined);            // pas de date : écartée
  // Télétravail
  assert.equal(st['arbeitnow:fs-1'].status, 'à_postuler');
  assert.equal(st['arbeitnow:fs-2'], undefined);       // sur place à Munich
  assert.equal(st['remotive:7'], undefined);           // réservée aux États-Unis
  assert.ok(calls.some((u) => u.startsWith('https://jooble.org/api/jk')));
});

test('le télétravail n’est relu qu’après 6 heures', async () => {
  const before = calls.filter((u) => u.includes('remotive.com')).length;
  await runAgent(db, fakeGmail, 'manuel');
  assert.equal(calls.filter((u) => u.includes('remotive.com')).length, before);
});
