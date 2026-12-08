// Sources d'entreprises hors OpenStreetMap, pour tous les pays :
//  - Wikidata (base de données de Wikipédia) : entreprises informatiques avec site officiel ;
//  - recherche web (DuckDuckGo) : « ESN Tunis », « SSII Tunisie »… → sites à vérifier.
import fs from 'node:fs';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { fetchText } from './http.js';
import { registrableDomain } from './emails.js';
import { isDirectory, webSearchDetailed } from './search.js';
import { DATA_DIR } from './config.js';

const UA = 'JobPilot/1.0 (outil personnel de recherche d emploi)';
const CACHE_FILE = path.join(DATA_DIR, 'wikidata-cache.json');
const WEEK = 7 * 86400000;

const readCache = () => { try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return {}; } };

function company({ id, name, website, country, source, type = 'esn' }) {
  let domain = null;
  try { domain = registrableDomain(new URL(website).hostname); } catch { domain = null; }
  if (!domain || isDirectory(domain) || /(^|\.)(gov|gouv|nat)\.[a-z]{2,3}$/.test(domain)) return null;
  return {
    siren: id, name: (name || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || domain.split('.')[0],
    sigle: null, naf: source, type, city: '', postalCodes: [], headcount: null,
    website, knownDomain: domain, knownSource: source, osmEmail: null, country,
  };
}

/** Entreprises informatiques d'un pays selon Wikidata (mise en cache une semaine). */
export async function wikidataCompanies(countryCode, qid) {
  const cache = readCache();
  const hit = cache[countryCode];
  let rows = hit && Date.now() - Date.parse(hit.at) < WEEK ? hit.rows : null;
  if (!rows) {
    const q = `SELECT DISTINCT ?item ?itemLabel ?site WHERE {
      ?item wdt:P17 wd:${qid}; wdt:P856 ?site.
      { ?item wdt:P452 ?ind. VALUES ?ind { wd:Q11661 wd:Q638608 wd:Q1146969 wd:Q2539 wd:Q1057214 wd:Q7397 wd:Q880371 wd:Q4904247 } }
      UNION { ?item wdt:P31 ?cls. VALUES ?cls { wd:Q1058914 wd:Q2088357 wd:Q7397 wd:Q2311430 } }
      FILTER NOT EXISTS { ?item wdt:P576 ?dissolved }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
    } LIMIT 2000`;
    const res = await fetchText(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(q)}`, {
      timeoutMs: 60000, maxBytes: 20_000_000, headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json' },
    });
    if (!res.ok) {
      if (hit) rows = hit.rows; // ancienne liste plutôt que rien
      else throw new Error(`Wikidata ne répond pas (HTTP ${res.status || res.error})`);
    } else {
      rows = JSON.parse(res.text).results.bindings.map((b) => ({ id: b.item.value.split('/').pop(), name: b.itemLabel?.value, site: b.site.value }));
      cache[countryCode] = { at: new Date().toISOString(), rows };
      try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch { /* pas grave */ }
    }
  }
  const seen = new Set();
  return rows
    .filter((r) => !/^Q\d+$/.test(r.name || '')) // entrées sans nom
    .map((r) => company({ id: `wd:${r.id}`, name: r.name, website: r.site, country: countryCode, source: 'Wikidata' }))
    .filter((c) => c && !seen.has(c.knownDomain) && seen.add(c.knownDomain));
}

/** « Proxym Group | Software Engineering » → « Proxym Group » */
export const nameFromTitle = (title) => String(title || '').split(/\s[|–—-]\s|\s:\s/)[0].trim().slice(0, 80);

/**
 * Sites trouvés par recherche web pour un pays. Le site devra ensuite prouver qu'il s'agit
 * d'une entreprise informatique du pays (voir site.js), et afficher son adresse.
 */
export async function webSearchCompanies(countryCode, queries, { maxQueries = 6, log = () => {} } = {}) {
  const out = [];
  const seen = new Set();
  let n = 0;
  for (const q of queries) {
    if (n++ >= maxQueries) break;
    const results = await webSearchDetailed(q);
    if (results === null) { log('La recherche web est en pause (DuckDuckGo limite les requêtes) : réessaie plus tard.'); break; }
    for (const r of results) {
      const c = company({ id: '', name: nameFromTitle(r.title), website: r.url, country: countryCode, source: 'recherche web' });
      if (!c || seen.has(c.knownDomain)) continue;
      seen.add(c.knownDomain);
      c.siren = `web:${countryCode}:${c.knownDomain}`;
      c.webOnly = true;
      out.push(c);
    }
  }
  return out;
}

export const _test = { company, cheerio };
