// La Bonne Boîte : les entreprises qui recrutent passent en premier dans les candidatures spontanées.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.JOBPILOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-lbb-'));

const calls = { scopes: [], lbb: [] };
const SITES = {
  'https://banquealpha.fr/': '<body>Banque Alpha SA – RCS Paris 777 777 778 – Rejoignez nos équipes IT : talents@banquealpha.fr</body>',
  'https://deltaconseil.fr/': '<body>Delta Conseil, ESN – SIREN 888 888 885 – recrutement@deltaconseil.fr</body>',
};
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
  if (u.includes('access_token')) {
    const scope = new URLSearchParams(String(opts.body)).get('scope');
    calls.scopes.push(scope);
    // Offres d'emploi non accordée (comme en vrai fin 2026), La Bonne Boîte accordée sans « search office ».
    return scope === 'api_labonneboitev2' ? json({ access_token: 'lbb', expires_in: 1499 }) : json({ error: 'invalid_scope' }, 400);
  }
  if (u.startsWith('https://geo.api.gouv.fr/departements/75/communes')) return json([{ nom: 'Paris', centre: { type: 'Point', coordinates: [2.347, 48.859] }, population: 2100000 }]);
  if (u.startsWith('https://api.francetravail.io/partenaire/labonneboite/v2/recherche')) {
    calls.lbb.push(new URL(u).searchParams);
    return json({ hits: 2, items: [
      { siret: '88888888500011', company_name: 'DELTA CONSEIL', naf: '6202A', city: 'Paris', postcode: '75009', headcount_min: 10, headcount_max: 49, hiring_potential: 62 },
      { siret: '77777777800012', company_name: 'BANQUE ALPHA', naf: '6419Z', city: 'Paris', postcode: '75008', headcount_min: 250, headcount_max: 499, hiring_potential: 91 },
    ] });
  }
  if (u.startsWith('https://recherche-entreprises.api.gouv.fr/')) return json({ total_pages: 1, results: [] });
  const html = SITES[u];
  if (html) return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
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
  dbm.setKv(db, 'tracks', [{ id: 'spontane', quota: 5 }, { id: 'data', enabled: false }, { id: 'fullstack', enabled: false }, { id: 'qa', enabled: false }]);
  dbm.setKv(db, 'settings', { ...dbm.DEFAULT_SETTINGS, departements: ['75'] });
  dbm.setKv(db, 'francetravail', { client_id: 'id', client_secret: 'secret' });
  fs.writeFileSync(path.join(CV_DIR, 'spontane.pdf'), '%PDF-1.4 cv');
});

test('les entreprises de La Bonne Boîte sont contactées en premier, la plus prometteuse d’abord', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel');
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  assert.equal(run.status, 'terminé', run.error);

  // Recherche : codes ROME répétés, centre de Paris, 30 km
  const p = calls.lbb[0];
  assert.deepEqual(p.getAll('rome'), ['M1805', 'M1806', 'M1802', 'M1810']);
  assert.equal(p.get('latitude'), '48.859');
  assert.equal(p.get('distance'), '30');
  // Le scope « search office » refusé → repli sur « api_labonneboitev2 » seul
  assert.ok(calls.scopes.includes('api_labonneboitev2'));

  assert.deepEqual(drafts.map((d) => d.to), ['talents@banquealpha.fr', 'recrutement@deltaconseil.fr']);
  // Banque : modèle « autres entreprises » ; ESN : modèle ESN
  assert.match(drafts[0].body, /rejoindre les équipes informatiques de BANQUE ALPHA/);
  assert.match(drafts[1].body, /vos besoins en consultants/);
});

test('normalise une entreprise La Bonne Boîte', async () => {
  const { normalizeCompany } = await import('../src/labonneboite.js');
  const c = normalizeCompany({ siret: '12345678900011', office_name: 'ACME (SITE PARIS)', naf: '7810Z', postcode: '75002', hiring_potential: 40 });
  assert.equal(c.siren, '123456789');
  assert.equal(c.name, 'ACME');
  assert.equal(c.naf, '78.10Z');
  assert.equal(c.type, 'recruteur');
  assert.deepEqual(c.postalCodes, ['75002']);
});
