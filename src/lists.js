// Listes d'entreprises par pays, que tu complètes toi-même (nom + site web).
// Elles passent en premier, avec la même vérification que les autres sources :
// un site qui ne correspond pas à l'entreprise est simplement écarté.
import { registrableDomain } from './emails.js';
import { now } from './db.js';

// Suggestions de départ pour la Tunisie : ESN et éditeurs tunisiens, et groupes français avec un centre à Tunis.
// Liste indicative (non garantie) : JobPilot vérifie chaque site avant de l'utiliser.
export const TN_SUGGESTIONS = [
  ['Telnet', 'https://www.telnet-holding.com'],
  ['Proxym Group', 'https://www.proxym-group.com'],
  ['Wevioo', 'https://www.wevioo.com'],
  ['Teamwill Consulting', 'https://www.teamwill-consulting.com'],
  ['Talan', 'https://www.talan.com'],
  ['Sofrecom', 'https://www.sofrecom.com'],
  ['InstaDeep', 'https://www.instadeep.com'],
  ['Expensya', 'https://www.expensya.com'],
  ['Satoripop', 'https://www.satoripop.com'],
  ['Cynapsys', 'https://www.cynapsys.de'],
  ['Avaxia Group', 'https://www.avaxia-group.com'],
  ['Linedata', 'https://www.linedata.com'],
  ['Sopra HR Software', 'https://www.soprahr.com'],
  ['Focus Corporation', 'https://www.focus-corporation.com'],
  ['Actia Engineering Services', 'https://www.actia.com'],
  ['Arab Soft', 'https://www.arabsoft.com.tn'],
  ['Vneuron', 'https://www.vneuron.com'],
  ['Kaisens Data', 'https://www.kaisensdata.fr'],
  ['Hexabyte', 'https://www.hexabyte.tn'],
  ['Business & Decision', 'https://www.businessdecision.com'],
];

export function ensureListTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_lists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      country TEXT NOT NULL,
      name TEXT NOT NULL,
      website TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(country, website)
    );
  `);
  // Pré-remplissage de la Tunisie, une seule fois.
  if (!db.prepare("SELECT 1 FROM kv WHERE key = 'seeded_list_TN'").get()) {
    const ins = db.prepare('INSERT OR IGNORE INTO company_lists (country, name, website, created_at) VALUES (?, ?, ?, ?)');
    for (const [name, site] of TN_SUGGESTIONS) ins.run('TN', name, site, now());
    db.prepare("INSERT INTO kv (key, value) VALUES ('seeded_list_TN', 'true')").run();
  }
}

/** « Nom ; https://site » ou « Nom, site.com » ou « site.com » seul, une entreprise par ligne. */
export function parseListText(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^(.*?)[;,\t|]\s*(\S+)\s*$/);
    let name = m ? m[1].trim() : '';
    let site = m ? m[2].trim() : line;
    if (!/^https?:\/\//i.test(site)) site = `https://${site}`;
    let domain;
    try { domain = registrableDomain(new URL(site).hostname); } catch { continue; }
    if (!domain) continue;
    if (!name) name = domain.split('.')[0].replace(/-/g, ' ');
    out.push({ name, website: site });
  }
  return out;
}

export function getList(db, country) {
  return db.prepare('SELECT id, name, website FROM company_lists WHERE country = ? ORDER BY id').all(country);
}

/** Remplace la liste d'un pays par le texte donné. */
export function saveList(db, country, text) {
  const items = parseListText(text);
  db.transaction(() => {
    db.prepare('DELETE FROM company_lists WHERE country = ?').run(country);
    const ins = db.prepare('INSERT OR IGNORE INTO company_lists (country, name, website, created_at) VALUES (?, ?, ?, ?)');
    for (const it of items) ins.run(country, it.name, it.website, now());
  })();
  return getList(db, country);
}

/** Entreprises de la liste au format JobPilot. */
export function listCompanies(db, country) {
  return getList(db, country).map((r) => {
    let domain = null;
    try { domain = registrableDomain(new URL(r.website).hostname); } catch { domain = null; }
    return {
      siren: `list:${country}:${domain || r.id}`, name: r.name, sigle: null, naf: 'liste', type: 'esn',
      city: '', postalCodes: [], headcount: null, website: r.website, knownDomain: domain, knownSource: 'ta liste',
      osmEmail: null, country,
    };
  }).filter((c) => c.knownDomain);
}
