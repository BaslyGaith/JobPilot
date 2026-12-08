// Belgique / Luxembourg : entreprises d'OpenStreetMap, site vérifié, mêmes règles anti-doublon.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.JOBPILOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-pays-'));

const OSM = [
  { type: 'node', id: 1, tags: { name: 'Brussels Dev SRL', office: 'it', website: 'https://brusselsdev.be' } },
  { type: 'way', id: 2, tags: { name: 'Wrong Site SA', office: 'it', website: 'https://pas-le-bon.be' } },
  { type: 'node', id: 3, tags: { name: 'Talent Belgium', office: 'employment_agency', website: 'talentbelgium.be', email: 'jobs@talentbelgium.be' } },
  { type: 'node', id: 4, tags: { name: 'Doublon SRL', office: 'it', website: 'https://brusselsdev.be/fr' } }, // même domaine : ignoré
];
const SITES = {
  'https://brusselsdev.be/': '<body>Brussels Dev SRL – Numéro d’entreprise BE 0712.345.678 – <a href="/contact">Contact</a></body>',
  'https://brusselsdev.be/contact': '<body>Écrivez-nous : hello@brusselsdev.be ou jobs@brusselsdev.be</body>',
  'https://pas-le-bon.be/': '<body>Domaine à vendre</body>',
  'https://talentbelgium.be/': '<body>Talent Belgium, recrutement IT à Bruxelles.</body>',
};
let overpassCalls = 0;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('overpass')) {
    overpassCalls++;
    // Seule la première ville renvoie des entreprises.
    return new Response(JSON.stringify({ elements: overpassCalls === 1 ? OSM : [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const html = SITES[u] || SITES[u.replace('://www.', '://')];
  if (html && !u.includes('://www.')) return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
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
  for (const t of ['spontane', 'data', 'fullstack', 'qa']) fs.writeFileSync(path.join(CV_DIR, `${t}.pdf`), `%PDF-1.4 cv ${t}`);
});

test('🇧🇪 Belgique : entreprises OpenStreetMap, site vérifié, adresse du site', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel', { country: 'BE' });
  const run = db.prepare('SELECT * FROM runs WHERE id = ?').get(runId);
  assert.equal(run.status, 'terminé', run.error);
  assert.match(run.trigger, /🇧🇪 Belgique/);

  assert.deepEqual(drafts.map((d) => d.to).sort(), ['jobs@brusselsdev.be', 'jobs@talentbelgium.be']);
  // Cabinet de recrutement : modèle « recruteur » ; ESN : modèle ESN ; CV général
  const cab = drafts.find((d) => d.to === 'jobs@talentbelgium.be');
  assert.match(cab.body, /missions que Talent Belgium accompagne/);
  assert.equal(cab.attachment.content.toString(), '%PDF-1.4 cv spontane');

  const apps = db.prepare('SELECT email, country, proof_url FROM applications ORDER BY email').all();
  assert.ok(apps.every((a) => a.country === 'BE'));
  assert.equal(apps.find((a) => a.email === 'jobs@brusselsdev.be').proof_url, 'https://brusselsdev.be/contact');
  // Adresse prise dans OpenStreetMap (même domaine que le site vérifié)
  assert.match(apps.find((a) => a.email === 'jobs@talentbelgium.be').proof_url, /openstreetmap\.org\/node\/3/);

  const wrong = db.prepare("SELECT status, country FROM companies WHERE siren = 'osm:way/2'").get();
  assert.equal(wrong.status, 'no_site');
  assert.equal(wrong.country, 'BE');
  const proof = db.prepare("SELECT site_proof FROM companies WHERE siren = 'osm:node/1'").get().site_proof;
  assert.match(proof, /OpenStreetMap.*n° d’entreprise/);
});

test('les règles anti-doublon valent entre pays', async () => {
  const before = drafts.length;
  await runAgent(db, fakeGmail, 'manuel', { country: 'BE' });
  assert.equal(drafts.length, before); // rien de nouveau : tout a déjà été vu
});

test('filtre des offres par pays', async () => {
  const { inCountry } = await import('../src/countries.js');
  assert.ok(inCountry('Brussels', 'BE'));
  assert.ok(inCountry('Leuven', 'BE'));
  assert.ok(!inCountry('Paris', 'BE'));
  assert.ok(inCountry('Luxembourg', 'LU'));
  assert.ok(inCountry('L-1855 Kirchberg', 'LU'));
  assert.ok(!inCountry('Lyon', 'LU'));
  assert.ok(inCountry('Paris', 'FR'));
  assert.ok(inCountry('Tunis', 'TN'));
  assert.ok(inCountry('Les Berges du Lac', 'TN'));
  assert.ok(inCountry('Sfax', 'TN'));
  assert.ok(!inCountry('Paris', 'TN'));
});

test('🇹🇳 Tunisie : nom latin préféré au nom arabe, sites publics écartés', async () => {
  const { normalizeOsm } = await import('../src/osm.js');
  const c = normalizeOsm({ type: 'node', id: 9, tags: { name: 'اسمرتفيوتشر سلوشنز', 'name:fr': 'Smartfutur Solutions', office: 'it', website: 'https://smartfuture.tn' } }, 'TN');
  assert.equal(c.name, 'Smartfutur Solutions');
  assert.equal(c.knownDomain, 'smartfuture.tn');
  const t = normalizeOsm({ type: 'node', id: 10, tags: { name: 'Tik (Technology Innovation Network)', office: 'it', website: 'https://tik.tn' } }, 'TN');
  assert.equal(t.name, 'Tik');
});
