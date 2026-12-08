// API « La Bonne Boite v2 » de France Travail (gratuite) : entreprises avec un fort potentiel d'embauche,
// par métier (codes ROME) autour d'un point. Sert à prioriser les candidatures spontanées.
import { fetchText, sleep } from './http.js';
import { requestToken } from './francetravail.js';

const SEARCH_URL = 'https://api.francetravail.io/partenaire/labonneboite/v2/recherche';
// Le jeu de « scopes » exact n'est pas documenté publiquement : on essaie les deux connus.
const SCOPES = ['api_labonneboitev2 search office', 'api_labonneboitev2'];

// Métiers ROME de l'informatique : études et développement, conseil et MOA SI,
// expertise et support SI, production et exploitation SI.
export const DEFAULT_ROME = ['M1805', 'M1806', 'M1802', 'M1810'];

let workingScope = null;

async function token(creds) {
  const order = workingScope ? [workingScope, ...SCOPES.filter((s) => s !== workingScope)] : SCOPES;
  let last = null;
  for (const scope of order) {
    const r = await requestToken(creds, scope);
    if (r.ok) { workingScope = scope; return { ok: true, value: r.value }; }
    last = r;
    if (r.status === 401 || /invalid_client/.test(r.body || '')) break; // mauvais identifiants : inutile d'essayer l'autre
  }
  return { ok: false, status: last?.status, body: last?.body };
}

// ---------- Centre des départements (geo.api.gouv.fr, gratuit) ----------
const centres = new Map();
/** Centre de la commune la plus peuplée du département (ex. 69 → Lyon). */
export async function departementCentre(code) {
  if (centres.has(code)) return centres.get(code);
  const res = await fetchText(`https://geo.api.gouv.fr/departements/${encodeURIComponent(code)}/communes?fields=nom,centre,population&format=json`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`geo.api.gouv.fr : département ${code} introuvable`);
  const communes = JSON.parse(res.text).filter((c) => c.centre?.coordinates);
  communes.sort((a, b) => (b.population || 0) - (a.population || 0));
  const c = communes[0];
  if (!c) throw new Error(`département ${code} : pas de coordonnées`);
  const out = { nom: c.nom, longitude: c.centre.coordinates[0], latitude: c.centre.coordinates[1] };
  centres.set(code, out);
  return out;
}

export function normalizeCompany(raw) {
  const siret = String(raw.siret || '').replace(/\D/g, '');
  const naf = String(raw.naf || '').replace(/^(\d{2})(\d{2})([A-Z])$/, '$1.$2$3');
  return {
    siren: siret.slice(0, 9),
    siret,
    name: String(raw.company_name || raw.office_name || raw.name || '').replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim(),
    sigle: null,
    naf,
    // ESN / cabinet de recrutement / autre entreprise (banque, industrie…) : chacun a son modèle d'e-mail.
    type: naf.startsWith('78') ? 'recruteur' : /^(62|63)/.test(naf) ? 'esn' : 'entreprise',
    city: raw.city || '',
    postalCodes: raw.postcode ? [String(raw.postcode)] : [],
    headcount: raw.headcount_min != null ? `${raw.headcount_min}${raw.headcount_max ? `-${raw.headcount_max}` : '+'}` : null,
    hiringPotential: Number(raw.hiring_potential ?? 0),
  };
}

/**
 * Entreprises à fort potentiel d'embauche autour d'un département, triées par potentiel.
 * @returns {Promise<{companies: object[], hits: number}>}
 */
export async function searchLaBonneBoite(creds, { departement, rome = DEFAULT_ROME, distance = 30, page = 1, pageSize = 100 }) {
  const t = await token(creds);
  if (!t.ok) throw new Error(`La Bonne Boîte : accès refusé (HTTP ${t.status}). Ajoute « La Bonne Boite v2 » à ton application sur francetravail.io.`);
  const centre = await departementCentre(departement);
  const params = new URLSearchParams({
    latitude: String(centre.latitude), longitude: String(centre.longitude),
    distance: String(Math.min(199, Math.max(1, distance))), page: String(page), page_size: String(pageSize),
  });
  for (const r of rome) params.append('rome', r);
  let res;
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await fetchText(`${SEARCH_URL}?${params}`, { headers: { Authorization: `Bearer ${t.value}`, Accept: 'application/json' } });
    if (res.status !== 429) break;
    await sleep(1000 * (attempt + 1)); // 2 appels par seconde au maximum
  }
  if (res.status === 204) return { companies: [], hits: 0 };
  if (!res.ok) throw new Error(`La Bonne Boîte : recherche refusée (HTTP ${res.status || res.error})`);
  const data = JSON.parse(res.text);
  const items = data.items || data.companies || [];
  return {
    hits: data.hits ?? items.length,
    companies: items.map(normalizeCompany).filter((c) => /^\d{9}$/.test(c.siren) && c.name).sort((a, b) => b.hiringPotential - a.hiringPotential),
  };
}

export async function testLaBonneBoite(creds) {
  const t = await token(creds);
  if (!t.ok) return { ok: false, status: t.status, body: t.body };
  try {
    const r = await searchLaBonneBoite(creds, { departement: '75', pageSize: 5 });
    return { ok: true, count: r.hits };
  } catch (err) {
    return { ok: false, status: 0, body: err.message };
  }
}
