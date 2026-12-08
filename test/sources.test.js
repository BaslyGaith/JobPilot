// 🇹🇳 Sources hors OpenStreetMap : ta liste, Wikidata, recherche web — avec la même vérification.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.JOBPILOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-sources-'));

const SITES = {
  // ta liste
  'https://www.telnet-group.com/': '<body>Telnet Holding – ingénierie logicielle, Tunis. Contact : recrutement@telnet-group.com</body>',
  // Wikidata
  'https://maxilog.tn/': '<body>Maxilog, éditeur de logiciels à Tunis. contact@maxilog.tn</body>',
  // recherche web : vraie ESN tunisienne
  'https://devtunis.com/': '<body>DevTunis, ESN à Tunis (Les Berges du Lac) : développement web, développement mobile, data, cloud et informatique sur mesure. Matricule fiscal 1234567/A/M/000. jobs@devtunis.com</body>',
  // recherche web : site sans rapport (blog de voyage)
  'https://voyage-tunisie.com/': '<body>Les plus belles plages de Tunisie. Écrivez-nous : hello@voyage-tunisie.com</body>',
};
const DDG = `
  <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://devtunis.com/')}">DevTunis | ESN Tunis</a>
  <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://voyage-tunisie.com/')}">Voyage Tunisie - plages</a>
  <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://www.linkedin.com/company/x')}">LinkedIn</a>`;

globalThis.fetch = async (url) => {
  const u = String(url);
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.includes('overpass')) return new Response('# 502 Gateway', { status: 502, headers: { 'content-type': 'text/plain' } }); // OSM en panne
  if (u.startsWith('https://query.wikidata.org/')) {
    return json({ results: { bindings: [{ item: { value: 'http://www.wikidata.org/entity/Q1' }, itemLabel: { value: 'Maxilog' }, site: { value: 'https://maxilog.tn/' } }] } });
  }
  if (u.includes('duckduckgo.com')) return new Response(DDG, { status: 200, headers: { 'content-type': 'text/html' } });
  const html = SITES[u];
  if (html) return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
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
  const lists = await import('../src/lists.js');
  ({ runAgent } = await import('../src/agent.js'));
  db = dbm.openDb();
  lists.saveList(db, 'TN', 'Telnet ; https://www.telnet-group.com');
  dbm.setKv(db, 'profile', { prenom: 'Sam', nom: 'Martin', telephone: '', linkedin: '', disponibilite: 'immédiatement', mobilite: '', validated: true });
  for (const t of ['spontane', 'data', 'fullstack', 'qa']) fs.writeFileSync(path.join(CV_DIR, `${t}.pdf`), `%PDF-1.4 cv ${t}`);
});

test('🇹🇳 liste, Wikidata et recherche web, même quand OpenStreetMap est en panne', async () => {
  const runId = await runAgent(db, fakeGmail, 'manuel', { country: 'TN' });
  const events = db.prepare('SELECT message FROM run_events WHERE run_id = ?').all(runId).map((e) => e.message).join('\n');
  assert.deepEqual(drafts.map((d) => d.to), ['recrutement@telnet-group.com', 'contact@maxilog.tn', 'jobs@devtunis.com']);
  // Le blog de voyage n'est pas une entreprise informatique : écarté.
  assert.ok(!drafts.some((d) => d.to.includes('voyage')));
  // Plus de faux « toutes les entreprises ont été vues » quand une source est en panne.
  assert.match(events, /une source n’a pas répondu/);
  assert.doesNotMatch(events, /toutes les entreprises trouvées ont été vues/);
  assert.equal(db.prepare("SELECT country FROM applications WHERE email = 'jobs@devtunis.com'").get().country, 'TN');
});

test('lecture d’une liste collée', async () => {
  const { parseListText } = await import('../src/lists.js');
  assert.deepEqual(parseListText('Telnet ; https://www.telnet-group.com\n# commentaire\nproxym-group.com\nWevioo, wevioo.com'), [
    { name: 'Telnet', website: 'https://www.telnet-group.com' },
    { name: 'proxym group', website: 'https://proxym-group.com' },
    { name: 'Wevioo', website: 'https://wevioo.com' },
  ]);
  const { nameFromTitle } = await import('../src/discover.js');
  assert.equal(nameFromTitle('Proxym Group | Software Engineering'), 'Proxym Group');
});

test('la Tunisie est pré-remplie avec des ESN connues', async () => {
  const dbm = await import('../src/db.js');
  const fresh = dbm.openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jp-seed-')), 'x.db'));
  const { getList } = await import('../src/lists.js');
  const names = getList(fresh, 'TN').map((r) => r.name);
  assert.ok(names.includes('Telnet') && names.includes('Proxym Group') && names.length >= 15);
});
