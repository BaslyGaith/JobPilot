// Entreprises informatiques d'un pays via OpenStreetMap (API Overpass, gratuite), ville par ville.
// OSM donne le nom et le site web ; JobPilot vérifie ensuite le site et y cherche l'adresse e-mail.
import fs from 'node:fs';
import path from 'node:path';
import { fetchText, sleep } from './http.js';
import { DATA_DIR } from './config.js';
import { registrableDomain } from './emails.js';

// Plusieurs serveurs publics : ils sont parfois surchargés (HTTP 502/504).
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
// Overpass refuse les identités de navigateur (HTTP 406) : on se présente honnêtement.
const UA = 'JobPilot/1.0 (outil personnel de recherche d emploi)';
const OFFICES = 'it|software|company|consulting|telecommunication|employment_agency|recruitment';

export function overpassQuery({ lat, lon, radius, area }) {
  // « area » : tout un (petit) pays par son code ISO ; sinon un cercle autour d'une ville.
  if (area) {
    return `[out:json][timeout:90];
area["ISO3166-1"="${area}"][admin_level=2]->.a;
nwr(area.a)["office"~"^(${OFFICES})$"]["name"]["website"];
out tags 1000;`;
  }
  // Rectangle autour de la ville (bien plus rapide pour Overpass qu'un cercle « around »).
  const dLat = radius / 111320;
  const dLon = radius / (111320 * Math.cos((lat * Math.PI) / 180));
  const bbox = [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map((v) => v.toFixed(4)).join(',');
  return `[out:json][timeout:90];
nwr["office"~"^(${OFFICES})$"]["name"]["website"](${bbox});
out tags 1000;`;
}

/** Transforme un élément OSM en entreprise au format JobPilot. */
export function normalizeOsm(el, countryCode) {
  const t = el.tags || {};
  let website = (t.website || t['contact:website'] || '').trim();
  if (website && !/^https?:\/\//i.test(website)) website = `http://${website}`;
  let domain = null;
  try { domain = registrableDomain(new URL(website).hostname); } catch { domain = null; }
  const office = t.office || '';
  const postcode = t['addr:postcode'] || '';
  // Nom en caractères latins si possible (en Tunisie, « name » est souvent en arabe) ; sans la partie entre parenthèses.
  const latin = (s) => s && /[a-z]/i.test(s) && !/[؀-ۿ]/.test(s);
  const rawName = [t['name:fr'], t['name:en'], t['name:latin'], t.brand, t.name, t['official_name']].find(latin) || t.name || '';
  return {
    siren: `osm:${el.type}/${el.id}`, // identifiant unique (pas de SIREN hors de France)
    name: rawName.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim(),
    sigle: null,
    naf: `osm:${office}`,
    type: /employment_agency|recruitment/.test(office) ? 'recruteur' : /it|software|consulting|telecommunication/.test(office) ? 'esn' : 'entreprise',
    city: t['addr:city'] || '',
    postalCodes: postcode ? [postcode] : [],
    headcount: null,
    website,
    knownDomain: domain,
    osmEmail: (t.email || t['contact:email'] || '').toLowerCase() || null,
    country: countryCode,
    // Les ESN et éditeurs d'abord, puis les cabinets, puis les autres entreprises.
    priority: /it|software/.test(office) ? 0 : /consulting|telecommunication/.test(office) ? 1 : /employment_agency|recruitment/.test(office) ? 2 : 3,
  };
}

function toCompanies(elements, countryCode) {
  const seen = new Set();
  return (elements || [])
    .map((el) => normalizeOsm(el, countryCode))
    // Sites publics (agences pour l'emploi de l'État…) : pas des employeurs à démarcher.
    .filter((c) => c.name && c.knownDomain && !/(^|\.)(gov|gouv|nat)\.[a-z]{2,3}$/.test(c.knownDomain))
    .filter((c) => !seen.has(c.knownDomain) && seen.add(c.knownDomain))
    .sort((a, b) => a.priority - b.priority);
}

// Mémoire de secours : dernière réponse reçue pour chaque ville (les serveurs OSM sont souvent saturés).
const CACHE_FILE = path.join(DATA_DIR, 'osm-cache.json');
function readCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch { return {}; }
}
function writeCache(key, elements) {
  const cache = readCache();
  cache[key] = { at: new Date().toISOString(), elements };
  try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch { /* pas grave */ }
}

/**
 * Entreprises autour d'une ville. Essaie plusieurs serveurs Overpass ;
 * s'ils sont tous saturés, reprend la dernière liste reçue (avec { fromCache: true }).
 */
export async function osmCompanies(city, countryCode) {
  const query = overpassQuery(city);
  const key = `${countryCode}|${city.name}`;
  const body = new URLSearchParams({ data: query });
  let lastErr = null;
  for (const url of OVERPASS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchText(url, { method: 'POST', body, timeoutMs: 60000, maxBytes: 20_000_000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': UA } });
      if (res.ok) {
        const data = JSON.parse(res.text);
        writeCache(key, data.elements || []);
        return toCompanies(data.elements, countryCode);
      }
      lastErr = `HTTP ${res.status || res.error}`;
      await sleep(4000);
    }
  }
  const cached = readCache()[key];
  if (cached) {
    const list = toCompanies(cached.elements, countryCode);
    list.fromCache = cached.at;
    return list;
  }
  throw new Error(`OpenStreetMap ne répond pas (${lastErr}) et aucune liste n’est en mémoire : réessaie plus tard`);
}
