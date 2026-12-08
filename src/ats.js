// Offres publiées par les ESN via leur outil de recrutement (données publiques).
// On repère l'outil sur le site officiel, puis on lit ses offres au format JSON ou RSS.
import * as cheerio from 'cheerio';
import { fetchText } from './http.js';

const PATTERNS = [
  { kind: 'lever', re: /jobs\.(?:eu\.)?lever\.co\/([a-z0-9-_.]+)/i },
  { kind: 'greenhouse', re: /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([a-z0-9-_]+)/i },
  { kind: 'recruitee', re: /\b([a-z0-9-]+)\.recruitee\.com/i },
  { kind: 'smartrecruiters', re: /(?:careers|jobs)\.smartrecruiters\.com\/([a-z0-9-_]+)/i },
  { kind: 'workable', re: /apply\.workable\.com\/([a-z0-9-_]+)/i },
  { kind: 'teamtailor', re: /\b([a-z0-9-]+)\.teamtailor\.com/i },
];
const IGNORED_SLUGS = new Set(['www', 'api', 'app', 'embed', 'jobs', 'careers', 'static', 'assets', 'cdn', 'v1', 'v0', 'boards']);

/** Cherche un lien vers un outil de recrutement dans les liens d'une page. */
export function detectAts(urls) {
  for (const u of urls) {
    for (const p of PATTERNS) {
      const m = String(u).match(p.re);
      if (m && !IGNORED_SLUGS.has(m[1].toLowerCase())) return { kind: p.kind, slug: m[1] };
    }
  }
  return null;
}

// Les grands groupes publient aussi des offres à l'étranger : on garde le pays visé (ou une ville non précisée).
export { inCountry } from './countries.js';
import { inCountry as inCountryFn } from './countries.js';
export const inFrance = (city) => inCountryFn(city, 'FR');

const strip = (html) => cheerio.load(`<div>${html || ''}</div>`)('div').text().replace(/\s+/g, ' ').trim();

async function json(url) {
  // Les grosses entreprises publient des centaines d'offres : on accepte jusqu'à 15 Mo.
  const r = await fetchText(url, { headers: { Accept: 'application/json' }, maxBytes: 15_000_000, timeoutMs: 30000 });
  if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
  return JSON.parse(r.text);
}

/** Récupère les offres ouvertes. Renvoie le format commun de JobPilot (sans e-mail : on postule par le lien). */
export async function fetchAtsOffers({ kind, slug }, company) {
  const base = { company: company.name, email: null, excerpt: '', source: kind };
  switch (kind) {
    case 'lever': {
      const data = await json(`https://api.lever.co/v0/postings/${slug}?mode=json`);
      return data.map((j) => ({ ...base, external_id: `${slug}:${j.id}`, title: j.text, description: j.descriptionPlain || strip(j.description), city: j.categories?.location || '', contract: j.categories?.commitment || '', url: j.hostedUrl, apply_url: j.applyUrl || j.hostedUrl, published_at: j.createdAt ? new Date(j.createdAt).toISOString() : null }));
    }
    case 'greenhouse': {
      const data = await json(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
      return (data.jobs || []).map((j) => ({ ...base, external_id: `${slug}:${j.id}`, title: j.title, description: strip(cheerio.load(j.content || '').text()), city: j.location?.name || '', contract: '', url: j.absolute_url, apply_url: j.absolute_url, published_at: j.updated_at || null }));
    }
    case 'recruitee': {
      const data = await json(`https://${slug}.recruitee.com/api/offers`);
      return (data.offers || []).map((j) => ({ ...base, external_id: `${slug}:${j.id}`, title: j.title, description: strip(j.description) + ' ' + strip(j.requirements), city: j.city || j.location || '', contract: j.employment_type_code || '', url: j.careers_url, apply_url: j.careers_apply_url || j.careers_url, published_at: j.published_at || null }));
    }
    case 'smartrecruiters': {
      const data = await json(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100`);
      return (data.content || []).map((j) => ({ ...base, external_id: `${slug}:${j.id}`, title: j.name, description: [j.function?.label, j.industry?.label, j.experienceLevel?.label].filter(Boolean).join(' '), city: j.location?.city || '', contract: j.typeOfEmployment?.label || '', url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`, apply_url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`, published_at: j.releasedDate || null }));
    }
    case 'workable': {
      const data = await json(`https://apply.workable.com/api/v1/widget/accounts/${slug}`);
      return (data.jobs || []).map((j) => ({ ...base, external_id: `${slug}:${j.shortcode}`, title: j.title, description: [j.department, j.function].filter(Boolean).join(' '), city: j.city || '', contract: j.employment_type || '', url: j.url || j.shortlink, apply_url: j.application_url || j.url, published_at: j.published_on || null }));
    }
    case 'teamtailor': {
      const r = await fetchText(`https://${slug}.teamtailor.com/jobs.rss`);
      if (!r.ok) throw new Error(`HTTP ${r.status || r.error}`);
      const $ = cheerio.load(r.text, { xmlMode: true });
      return $('item').map((_, it) => {
        const link = $(it).find('link').text().trim();
        return { ...base, external_id: `${slug}:${$(it).find('guid').text().trim() || link}`, title: $(it).find('title').text().trim(), description: strip($(it).find('description').text()), city: '', contract: '', url: link, apply_url: link, published_at: $(it).find('pubDate').text() ? new Date($(it).find('pubDate').text()).toISOString() : null };
      }).get();
    }
    default:
      return [];
  }
}
