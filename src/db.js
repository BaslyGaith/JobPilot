import Database from 'better-sqlite3';
import { DB_PATH } from './config.js';
import { mergeTracks } from './tracks.js';
import { nameTokens } from './emails.js';
import { ensureListTable } from './lists.js';

export const DEFAULT_SETTINGS = {
  naf_codes: ['62.02A', '78.10Z'],
  departements: ['75', '92', '93', '94'],
  categories: ['PME'], // PME = petites et moyennes entreprises (le meilleur taux de réponse)
  max_companies_per_run: 150,
  schedule_enabled: true,
  schedule_cron: '0 9 * * 1-5', // du lundi au vendredi à 9h
  recheck_after_days: 60,
  company_cooldown_days: 60,   // une entreprise = une seule candidature par e-mail sur cette période
  offers_published_days: 3,    // offres publiées depuis 1, 3, 7, 14 ou 31 jours
  contract_types: ['CDI', 'CDD'],
  // La Bonne Boîte : métiers ROME de l'informatique et rayon autour du centre de chaque département.
  lbb_rome: ['M1805', 'M1806', 'M1802', 'M1810'],
  lbb_distance: 30,
  // Pays traités par le lancement automatique (l'un après l'autre).
  scheduled_countries: ['FR'],
};

export const DEFAULT_PROFILE = {
  prenom: '',
  nom: '',
  telephone: '',
  linkedin: '',
  disponibilite: 'immédiatement',
  mobilite: '',
  validated: false,
};

export const DEFAULT_TEMPLATES = {
  esn: {
    subject: 'Candidature spontanée – {{poste}} – {{prenom}} {{nom}}',
    body:
`Bonjour,

Je me permets de vous adresser ma candidature spontanée pour un poste de {{poste}} au sein de {{entreprise}}.

Ingénieur diplômé d'ESPRIT (génie logiciel) avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, je développe en Java (Spring Boot, API REST) et Angular, j'automatise les tests (Selenium, Playwright), je livre en CI/CD (GitLab CI, SonarQube) et je construis des solutions data (40+ tableaux de bord Power BI, certification Microsoft Fabric DP-600).

{{mobilite}}
Vous trouverez mon CV en pièce jointe. Je suis disponible {{disponibilite}} et j'aurais plaisir à échanger avec vous sur vos projets et vos besoins en consultants.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`,
  },
  recruteur: {
    subject: 'Profil Software Engineer (Java / Data / QA) disponible – {{prenom}} {{nom}}',
    body:
`Bonjour,

Ingénieur logiciel avec 4 ans d'expérience chez Vermeg (éditeur de logiciels pour la banque et l'assurance), je me permets de vous transmettre mon CV, en pensant qu'il pourrait correspondre à des missions que {{entreprise}} accompagne.

Mon profil couvre trois domaines :
- Développement Full Stack Java / Spring Boot / Angular ;
- BI et Data : Power BI, DAX, SQL, Python (certifié Microsoft Fabric DP-600) ;
- QA : tests automatisés (Selenium, Playwright), tests fonctionnels et recette.

{{mobilite}}
Je suis disponible {{disponibilite}} et ouvert à un échange téléphonique.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`,
  },
  entreprise: {
    subject: 'Candidature spontanée – {{poste}} – {{prenom}} {{nom}}',
    body:
`Bonjour,

Je me permets de vous adresser ma candidature spontanée pour rejoindre les équipes informatiques de {{entreprise}}.

Ingénieur logiciel avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, je développe en Java (Spring Boot) et Angular, j'automatise les tests (Selenium, Playwright) et je construis des tableaux de bord Power BI (certification Microsoft Fabric DP-600). Je serais heureux de mettre ces compétences au service de vos projets, en développement, en data ou en qualité logicielle.

{{mobilite}}
Vous trouverez mon CV en pièce jointe. Je suis disponible {{disponibilite}} pour un échange.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`,
  },
};

// Adresses de messageries grand public : leur domaine ne désigne pas une entreprise.
export const GENERIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.fr', 'yahoo.com', 'hotmail.fr', 'hotmail.com', 'outlook.fr', 'outlook.com',
  'live.fr', 'live.com', 'msn.com', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'neuf.fr', 'laposte.net',
  'icloud.com', 'me.com', 'gmx.fr', 'gmx.com', 'protonmail.com', 'proton.me', 'aol.com', 'bbox.fr', 'numericable.fr',
  'francetravail.fr', 'pole-emploi.fr', 'pole-emploi.net',
]);
export const isGenericDomain = (d) => !d || GENERIC_DOMAINS.has(String(d).toLowerCase());

/** Clé d'entreprise pour repérer la même société sous des noms proches (« ACME CONSEIL SAS » = « Acme Conseil »). */
export const companyKey = (name) => nameTokens(name || '').join(' ');

export function openDb(file = DB_PATH) {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Chaque entreprise examinée, gardée même si rien n'a été trouvé,
    -- pour ne pas la revérifier à chaque exécution.
    CREATE TABLE IF NOT EXISTS companies (
      siren TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      naf TEXT,
      type TEXT,
      city TEXT,
      headcount TEXT,
      website TEXT,
      domain TEXT,
      site_proof TEXT,
      status TEXT NOT NULL,       -- draft | no_site | no_email | duplicate | excluded | error
      reason TEXT,
      checked_at TEXT NOT NULL
    );

    -- Une candidature par adresse e-mail, pour toujours.
    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      siren TEXT,
      company TEXT NOT NULL,
      type TEXT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      domain TEXT NOT NULL COLLATE NOCASE,
      proof_url TEXT,
      proof_excerpt TEXT,
      subject TEXT,
      gmail_draft_id TEXT,
      gmail_message_id TEXT,
      status TEXT NOT NULL,       -- création | brouillon | envoyé | réponse | brouillon_supprimé | déjà_contacté
      created_at TEXT NOT NULL,
      sent_at TEXT,
      replied_at TEXT,
      run_id INTEGER
    );

    -- Offres d'emploi trouvées et rangées dans une piste.
    CREATE TABLE IF NOT EXISTS offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,       -- francetravail | lever | greenhouse | recruitee | ...
      external_id TEXT NOT NULL,
      track TEXT NOT NULL,
      score INTEGER,
      keywords TEXT,
      title TEXT NOT NULL,
      company TEXT,
      company_key TEXT,
      city TEXT,
      contract TEXT,
      url TEXT,
      apply_url TEXT,
      email TEXT,
      excerpt TEXT,
      status TEXT NOT NULL,       -- brouillon | à_postuler | postulé | ignorée | doublon | exclue
      reason TEXT,
      application_id INTEGER,
      published_at TEXT,
      created_at TEXT NOT NULL,
      run_id INTEGER,
      UNIQUE(source, external_id)
    );

    -- Domaines, adresses ou SIREN que tu ne veux jamais contacter.
    CREATE TABLE IF NOT EXISTS exclusions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,         -- domain | email | siren
      value TEXT NOT NULL COLLATE NOCASE,
      reason TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(kind, value)
    );

    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger TEXT NOT NULL,      -- manuel | planifié
      started_at TEXT NOT NULL,
      finished_at TEXT,
      status TEXT NOT NULL,       -- en_cours | terminé | erreur | arrêté
      companies_checked INTEGER DEFAULT 0,
      drafts_created INTEGER DEFAULT 0,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS run_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      level TEXT NOT NULL,        -- info | ok | skip | error
      message TEXT NOT NULL
    );

    -- Où reprendre la recherche pour chaque (code NAF, département, catégorie).
    CREATE TABLE IF NOT EXISTS cursors (
      key TEXT PRIMARY KEY,
      page INTEGER NOT NULL,
      exhausted INTEGER NOT NULL DEFAULT 0
    );
  `);
  migrate(db);
  ensureListTable(db);
  return db;
}

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

function migrate(db) {
  // v1 → v2 : le domaine n'est plus unique (plusieurs offres peuvent venir d'une adresse @gmail.com, etc.).
  // La règle « une entreprise par période » est maintenant appliquée par le code.
  const uniqueOnDomain = db.prepare("PRAGMA index_list(applications)").all()
    .filter((i) => i.unique)
    .some((i) => db.prepare(`PRAGMA index_info("${i.name}")`).all().some((c) => c.name === 'domain'));
  if (uniqueOnDomain) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE applications RENAME TO applications_v1;
        CREATE TABLE applications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          siren TEXT, company TEXT NOT NULL, type TEXT,
          email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          domain TEXT NOT NULL COLLATE NOCASE,
          proof_url TEXT, proof_excerpt TEXT, subject TEXT,
          gmail_draft_id TEXT, gmail_message_id TEXT,
          status TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT, replied_at TEXT, run_id INTEGER
        );
        INSERT INTO applications SELECT id, siren, company, type, email, domain, proof_url, proof_excerpt, subject,
          gmail_draft_id, gmail_message_id, status, created_at, sent_at, replied_at, run_id FROM applications_v1;
        DROP TABLE applications_v1;
      `);
    })();
  }
  const cols = columns(db, 'applications');
  for (const [name, type] of [['track', 'TEXT'], ['offer_id', 'INTEGER'], ['company_key', 'TEXT'], ['cv_name', 'TEXT'], ['country', "TEXT DEFAULT 'FR'"]]) {
    if (!cols.includes(name)) db.exec(`ALTER TABLE applications ADD COLUMN ${name} ${type}`);
  }
  const ccols = columns(db, 'companies');
  for (const [name, type] of [['ats', 'TEXT'], ['ats_checked_at', 'TEXT'], ['country', "TEXT DEFAULT 'FR'"]]) {
    if (!ccols.includes(name)) db.exec(`ALTER TABLE companies ADD COLUMN ${name} ${type}`);
  }
  if (!columns(db, 'offers').includes('country')) db.exec("ALTER TABLE offers ADD COLUMN country TEXT DEFAULT 'FR'");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_app_domain ON applications(domain);
    CREATE INDEX IF NOT EXISTS idx_app_company_key ON applications(company_key);
    CREATE INDEX IF NOT EXISTS idx_offers_track ON offers(track, status);
    CREATE INDEX IF NOT EXISTS idx_offers_company ON offers(company_key);
  `);
  // Anciennes candidatures : piste « spontanée » et clé d'entreprise.
  const old = db.prepare('SELECT id, company FROM applications WHERE track IS NULL OR company_key IS NULL').all();
  const upd = db.prepare("UPDATE applications SET track = COALESCE(track, 'spontane'), company_key = ? WHERE id = ?");
  for (const r of old) upd.run(companyKey(r.company), r.id);
  // Réparation : entreprises en échec à cause des libellés Gmail (bug du 25/11/2026) → à réexaminer,
  // et reprise de la liste depuis le début (les entreprises déjà traitées sont sautées sans être revisitées).
  const labelFailures = db.prepare("DELETE FROM companies WHERE status = 'error' AND reason LIKE '%labels on drafts%'").run().changes;
  if (labelFailures) db.exec('DELETE FROM cursors');
  // Ancien profil : le poste visé est maintenant défini par piste.
  const p = db.prepare("SELECT value FROM kv WHERE key = 'profile'").get();
  if (p) {
    const v = JSON.parse(p.value);
    if ('poste' in v) { delete v.poste; setKv(db, 'profile', v); }
  }
}

export const now = () => new Date().toISOString();

/** Début de la journée en cours, heure de Paris, en ISO (pour les quotas quotidiens). */
export function startOfTodayParis(date = new Date()) {
  // Décalage Paris/UTC à cet instant (1 h en hiver, 2 h en été).
  const parisWall = date.toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T') + 'Z';
  const offset = Math.round((Date.parse(parisWall) - date.getTime()) / 60000) * 60000;
  const p = new Date(date.getTime() + offset);
  return new Date(Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate()) - offset).toISOString();
}

export function getKv(db, key, fallback) {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  if (!row) return structuredClone(fallback);
  const value = JSON.parse(row.value);
  if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) {
    return { ...structuredClone(fallback), ...value };
  }
  return value;
}

export function setKv(db, key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export const getSettings = (db) => getKv(db, 'settings', DEFAULT_SETTINGS);
export const getProfile = (db) => getKv(db, 'profile', DEFAULT_PROFILE);
export const getTracks = (db) => mergeTracks(getKv(db, 'tracks', null));
export function getTemplates(db) {
  const t = getKv(db, 'templates', DEFAULT_TEMPLATES);
  return Object.fromEntries(Object.keys(DEFAULT_TEMPLATES).map((k) => [k, { ...DEFAULT_TEMPLATES[k], ...(t[k] || {}) }]));
}

export function isExcluded(db, { email, domain, siren }) {
  const q = db.prepare('SELECT 1 FROM exclusions WHERE kind = ? AND value = ?');
  return Boolean(
    (email && q.get('email', email)) ||
    (domain && q.get('domain', domain)) ||
    (siren && q.get('siren', siren))
  );
}

/** Vrai si cette adresse a déjà reçu une candidature (règle absolue : jamais deux fois la même adresse). */
export function emailAlreadyUsed(db, email) {
  return Boolean(db.prepare('SELECT 1 FROM applications WHERE email = ?').get(email || ''));
}

/** Vrai si ce domaine d'entreprise (hors messageries grand public) a déjà reçu une candidature spontanée. */
export function alreadyApplied(db, { email, domain }) {
  if (emailAlreadyUsed(db, email)) return true;
  if (isGenericDomain(domain)) return false;
  return Boolean(db.prepare('SELECT 1 FROM applications WHERE domain = ?').get(domain));
}

/**
 * Dernière candidature à cette entreprise pendant la période de « repos » (par domaine ou par nom),
 * ou null. Sert à ne pas écrire deux fois à la même entreprise.
 */
export function recentCompanyApplication(db, { domain, key, days }) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  if (domain && !isGenericDomain(domain)) {
    const r = db.prepare('SELECT company, email, created_at, track FROM applications WHERE domain = ? AND created_at > ? ORDER BY id DESC').get(domain, since);
    if (r) return r;
  }
  if (key && key.length >= 3) {
    const r = db.prepare('SELECT company, email, created_at, track FROM applications WHERE company_key = ? AND created_at > ? ORDER BY id DESC').get(key, since);
    if (r) return r;
  }
  return null;
}
