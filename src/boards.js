// Sites d'offres d'emploi par API officielle (pas de récupération de pages) :
//  - Adzuna (clé gratuite, developer.adzuna.com) : France, Belgique ; filtre « publiée depuis N jours » côté API.
//  - Jooble (clé gratuite sur demande, jooble.org/api/about) : France, Belgique, Luxembourg, Tunisie.
//  - Télétravail sans clé : Arbeitnow, Remotive, Remote OK, Himalayas (offres ouvertes à l'Europe / au monde).
// Chaque offre garde son lien d'origine (les conditions de Remotive et Remote OK demandent de renvoyer vers elles).
// Une offre sans date de publication, ou plus vieille que le réglage (3 jours par défaut), est écartée.
import * as cheerio from 'cheerio';
import { fetchText } from './http.js';
import { extractEmails } from './emails.js';

const UA = { 'User-Agent': 'JobPilot/2.0 (personal job search tool)', Accept: 'application/json' };

/** Pays couverts par chaque site. */
export const ADZUNA_COUNTRIES = { FR: 'fr', BE: 'be' };
export const JOOBLE_COUNTRIES = {
  FR: { host: 'fr.jooble.org', location: 'France' },
  BE: { host: 'be.jooble.org', location: 'Belgique' },
  LU: { host: 'lu.jooble.org', location: 'Luxembourg' },
  TN: { host: 'tn.jooble.org', location: 'Tunisie' },
};

/** L'offre a-t-elle été publiée il y a au plus `days` jours ? Sans date fiable : non. */
export function isFresh(publishedAt, days, nowMs = Date.now()) {
  if (!publishedAt) return false;
  const t = new Date(publishedAt).getTime();
  if (Number.isNaN(t)) return false;
  return t <= nowMs + 3600000 && nowMs - t <= days * 86400000;
}

/** Texte brut depuis du HTML, même encodé deux fois (&lt;p&gt;…). */
export function plain(html) {
  if (!html) return '';
  let t = cheerio.load(`<div>${html}</div>`)('div').text();
  if (/<[a-z/][^>]*>/i.test(t)) t = cheerio.load(`<div>${t}</div>`)('div').text();
  return t.replace(/\s+/g, ' ').trim();
}

const toIso = (v) => {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Ajoute l'adresse e-mail éventuellement écrite dans la description. */
function withEmail(o) {
  const found = extractEmails(o.description || '')[0];
  return { ...o, email: found?.email || null, excerpt: found ? found.excerpt : '' };
}

async function getJson(url, opts = {}) {
  const r = await fetchText(url, { timeoutMs: 20000, maxBytes: 8_000_000, ...opts, headers: { ...UA, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
  return JSON.parse(r.text);
}

// ---------------------------------------------------------------- Adzuna

export async function searchAdzuna({ app_id, app_key }, country, query, days = 3, pages = 2) {
  const cc = ADZUNA_COUNTRIES[country];
  if (!cc) return [];
  const out = [];
  for (let page = 1; page <= pages; page++) {
    const params = new URLSearchParams({
      app_id, app_key, what: query, results_per_page: '50', max_days_old: String(days), sort_by: 'date',
    });
    const data = await getJson(`https://api.adzuna.com/v1/api/jobs/${cc}/search/${page}?${params}`);
    const items = data.results || [];
    out.push(...items.map((j) => withEmail({
      source: 'adzuna',
      external_id: String(j.id),
      title: plain(j.title),
      description: plain(j.description),
      company: j.company?.display_name || '',
      city: j.location?.display_name || '',
      contract: [j.contract_type, j.contract_time].filter(Boolean).join(' '),
      url: j.redirect_url,
      apply_url: j.redirect_url,
      published_at: toIso(j.created),
    })));
    if (items.length < 50) break;
  }
  return out;
}

/** Vérifie une clé Adzuna avec une petite recherche. */
export async function testAdzuna(creds) {
  try {
    const r = await searchAdzuna(creds, 'FR', 'developpeur', 3, 1);
    return { ok: true, count: r.length };
  } catch (err) {
    throw new Error(`Adzuna : clé refusée ou service indisponible (${err.message}). Vérifie l’« Application ID » et l’« Application Key » sur developer.adzuna.com.`);
  }
}

// ---------------------------------------------------------------- Jooble

export async function searchJooble(key, country, query, days = 3) {
  const c = JOOBLE_COUNTRIES[country];
  if (!c) return [];
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const body = JSON.stringify({ keywords: query, location: c.location, datecreatedfrom: since, page: '1', ResultOnPage: '50' });
  let data;
  let lastErr;
  // Le service régional d'abord (ex. fr.jooble.org), puis le service général avec le pays en lieu.
  for (const host of [c.host, 'jooble.org']) {
    try {
      data = await getJson(`https://${host}/api/${encodeURIComponent(key)}`, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
      break;
    } catch (err) { lastErr = err; }
  }
  if (!data) throw lastErr;
  return (data.jobs || []).map((j) => withEmail({
    source: 'jooble',
    external_id: String(j.id ?? j.link),
    title: plain(j.title),
    description: plain(j.snippet),
    company: j.company || '',
    city: j.location || '',
    contract: j.type || '',
    url: j.link,
    apply_url: j.link,
    published_at: toIso(j.updated),
  }));
}

export async function testJooble(key) {
  try {
    const r = await searchJooble(key, 'FR', 'developpeur', 7);
    return { ok: true, count: r.length };
  } catch (err) {
    throw new Error(`Jooble : clé refusée ou service indisponible (${err.message}).`);
  }
}

// ---------------------------------------------------------------- Télétravail (sans clé)

// Lieux compatibles avec un candidat basé en Tunisie, prêt à travailler pour l'Europe.
const REMOTE_OK_RE = /worldwide|anywhere|global|international|europe|\beu\b|emea|\bcet\b|france|tunisi|africa|afrique|mena|belgi|luxemb|germany|deutschland|remote$/i;
/** Une offre en télétravail est-elle ouverte depuis la Tunisie / l'Europe ? Vide = monde entier. */
export function remoteLocationOk(loc) {
  const parts = (Array.isArray(loc) ? loc : String(loc || '').split(/[,;/|]+/)).map((s) => String(s).trim()).filter(Boolean);
  if (!parts.length) return true;
  return parts.some((p) => REMOTE_OK_RE.test(p));
}

const REMOTE_BOARDS = {
  async arbeitnow() {
    const data = await getJson('https://www.arbeitnow.com/api/job-board-api');
    return (data.data || []).filter((j) => j.remote).map((j) => ({
      source: 'arbeitnow', external_id: j.slug, title: plain(j.title), description: plain(j.description),
      company: j.company_name || '', city: `Télétravail (${j.location || 'Allemagne'})`, contract: (j.job_types || []).join(' '),
      // Le lieu indiqué est celui de l'entreprise : on garde toutes les offres en télétravail.
      url: j.url, apply_url: j.url, published_at: toIso(j.created_at), location: '',
    }));
  },
  async remotive() {
    // Conditions de Remotive : 4 appels par jour au plus (JobPilot en fait 1 toutes les 6 h au plus).
    const data = await getJson('https://remotive.com/api/remote-jobs?category=software-dev');
    const qa = await getJson('https://remotive.com/api/remote-jobs?category=qa').catch(() => ({ jobs: [] }));
    const dataJobs = await getJson('https://remotive.com/api/remote-jobs?category=data').catch(() => ({ jobs: [] }));
    return [...(data.jobs || []), ...(qa.jobs || []), ...(dataJobs.jobs || [])].map((j) => ({
      source: 'remotive', external_id: String(j.id), title: plain(j.title), description: plain(j.description),
      company: j.company_name || '', city: `Télétravail (${j.candidate_required_location || 'monde'})`, contract: j.job_type || '',
      url: j.url, apply_url: j.url, published_at: toIso(j.publication_date), location: j.candidate_required_location,
    }));
  },
  async remoteok() {
    const data = await getJson('https://remoteok.com/api');
    return (Array.isArray(data) ? data : []).filter((j) => j.id && j.position).map((j) => ({
      source: 'remoteok', external_id: String(j.id), title: plain(j.position), description: `${plain(j.description)} ${(j.tags || []).join(' ')}`,
      company: j.company || '', city: `Télétravail (${j.location || 'monde'})`, contract: '',
      url: j.url, apply_url: j.apply_url || j.url, published_at: toIso(j.date || j.epoch), location: j.location,
    }));
  },
  async himalayas() {
    const out = [];
    let cursor = null;
    for (let i = 0; i < 3; i++) {
      const data = await getJson(`https://himalayas.app/jobs/api?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      for (const j of data.jobs || []) {
        out.push({
          source: 'himalayas', external_id: String(j.guid || j.applicationLink), title: plain(j.title), description: `${plain(j.description)} ${(j.categories || []).join(' ')}`,
          company: j.companyName || '', city: `Télétravail (${(j.locationRestrictions || []).join(', ') || 'monde'})`, contract: j.employmentType || '',
          url: j.applicationLink || j.guid, apply_url: j.applicationLink || j.guid, published_at: toIso(j.pubDate), location: j.locationRestrictions || [],
        });
      }
      cursor = data.nextCursor;
      if (!cursor) break;
    }
    return out;
  },
};

/**
 * Offres en télétravail de tous les sites sans clé, récentes et ouvertes depuis la Tunisie / l'Europe.
 * @returns {Promise<{offers: object[], errors: string[], counts: Record<string, number>}>}
 */
export async function fetchRemoteOffers(days = 3, nowMs = Date.now()) {
  const offers = [];
  const errors = [];
  const counts = {};
  for (const [name, fn] of Object.entries(REMOTE_BOARDS)) {
    try {
      const list = (await fn()).filter((o) => isFresh(o.published_at, days, nowMs) && remoteLocationOk(o.location));
      counts[name] = list.length;
      offers.push(...list.map(({ location, ...o }) => withEmail(o)));
    } catch (err) {
      errors.push(`${name} : ${err.message}`);
    }
  }
  return { offers, errors, counts };
}
