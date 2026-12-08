// API « Offres d'emploi v2 » de France Travail (gratuite, compte sur https://francetravail.io).
import { fetchText, sleep } from './http.js';
import { extractEmails } from './emails.js';

const TOKEN_URL = 'https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire';
const SEARCH_URL = 'https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search';
const SCOPE = 'api_offresdemploiv2 o2dsoffre';

const tokens = new Map(); // `${clientId}|${scope}` → { value, expiresAt }

/** Demande un jeton pour un « scope » (une API). Une API non accordée fait échouer tout le jeton : un jeton par API. */
export async function requestToken({ client_id, client_secret }, scope) {
  const key = `${client_id}|${scope}`;
  const t = tokens.get(key);
  if (t && Date.now() < t.expiresAt - 60000) return { ok: true, value: t.value };
  const res = await fetchText(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id, client_secret, scope }),
  });
  if (!res.ok) return { ok: false, status: res.status || 0, error: res.error, body: res.text };
  const data = JSON.parse(res.text);
  tokens.set(key, { value: data.access_token, expiresAt: Date.now() + (data.expires_in || 1400) * 1000 });
  return { ok: true, value: data.access_token };
}
export const clearTokens = () => tokens.clear();

async function getToken(creds) {
  const res = await requestToken(creds, SCOPE);
  if (res.ok) return res.value;
  if (res.status === 400) {
    // Depuis fin 2026, l'API Offres d'emploi v2 n'est plus en libre-service : sans accès accordé, le « scope » est refusé.
    throw new Error("France Travail : accès à l'API « Offres d'emploi v2 » refusé (identifiants refusés, HTTP 400). Cette API n'est plus ouverte en libre-service sur francetravail.io : l'accès se demande via leur formulaire de contact. En attendant, JobPilot utilise les sites carrières des ESN.");
  }
  throw new Error(`France Travail : identifiants refusés (HTTP ${res.status || res.error}). Vérifie l'identifiant et la clé secrète.`);
}

/** Les offres d'emploi sont-elles accessibles avec ces identifiants ? */
export async function offersAvailable(creds) {
  return (await requestToken(creds, SCOPE)).ok;
}

/**
 * Teste les identifiants et dit quelles API sont accessibles.
 * Réussit si au moins une API utile (Offres d'emploi ou La Bonne Boîte) répond.
 */
export async function testCredentials(creds) {
  clearTokens();
  const { testLaBonneBoite } = await import('./labonneboite.js');
  const offres = await offersAvailable(creds);
  const lbb = await testLaBonneBoite(creds);
  if (!offres && !lbb.ok) {
    if (lbb.status === 401 || /invalid_client/.test(lbb.body || '')) throw new Error('France Travail : identifiant ou clé secrète incorrects.');
    throw new Error('France Travail : identifiants valides, mais aucune API utile n’est accordée. Ajoute « La Bonne Boite v2 » à ton application sur francetravail.io (« Offres d’emploi v2 » se demande désormais par formulaire).');
  }
  return { ok: true, offres, labonneboite: lbb.ok, sample: lbb.count ?? null };
}

// L'API accepte des mots-clés simples séparés par des virgules.
const toMotsCles = (q) => q.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9+#]+/g, ',').replace(/^,|,$/g, '');

/**
 * Cherche des offres. Renvoie des offres au format commun de JobPilot.
 */
export async function searchOffers(creds, { query, departements = [], publishedDays = 3, contractTypes = [], max = 150 }) {
  const access = await getToken(creds);
  const out = [];
  const depGroups = departements.length ? chunk(departements, 5) : [[]];
  for (const deps of depGroups) {
    for (let start = 0; start < max && start <= 3000; start += 150) {
      const params = new URLSearchParams({
        motsCles: toMotsCles(query),
        publieeDepuis: String(publishedDays),
        range: `${start}-${Math.min(start + 149, max - 1)}`,
      });
      if (deps.length) params.set('departement', deps.join(','));
      if (contractTypes.length) params.set('typeContrat', contractTypes.join(','));

      let res;
      for (let attempt = 0; attempt < 4; attempt++) {
        res = await fetchText(`${SEARCH_URL}?${params}`, { headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' } });
        if (res.status !== 429) break;
        await sleep(1500 * (attempt + 1));
      }
      if (res.status === 204 || (res.ok && !res.text.trim())) break;
      if (!res.ok) throw new Error(`France Travail : recherche « ${query} » refusée (HTTP ${res.status || res.error})`);
      const data = JSON.parse(res.text);
      const items = data.resultats || [];
      out.push(...items.map(normalizeOffer));
      if (items.length < 150) break;
      await sleep(250);
    }
  }
  return out;
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

export function normalizeOffer(o) {
  const page = `https://candidat.francetravail.fr/offres/recherche/detail/${encodeURIComponent(o.id)}`;
  const contact = o.contact || {};
  const contactText = [contact.courriel, contact.coordonnees1, contact.coordonnees2, contact.coordonnees3, contact.commentaire].filter(Boolean).join(' ');
  // L'adresse vient du bloc « contact » de l'offre ; à défaut, de la description.
  const fromContact = extractEmails(contactText);
  const fromDesc = fromContact.length ? [] : extractEmails(o.description || '');
  const found = fromContact[0] || fromDesc[0] || null;
  const urlInContact = (contactText.match(/https?:\/\/\S+/) || [])[0];
  const partner = o.origineOffre?.partenaires?.[0]?.url;
  return {
    source: 'francetravail',
    external_id: String(o.id),
    title: o.intitule || '',
    description: o.description || '',
    company: o.entreprise?.nom || '',
    city: o.lieuTravail?.libelle || '',
    contract: o.typeContratLibelle || o.typeContrat || '',
    url: o.origineOffre?.urlOrigine || page,
    apply_url: contact.urlPostulation || urlInContact || partner || o.origineOffre?.urlOrigine || page,
    email: found?.email || null,
    excerpt: found ? found.excerpt : '',
    published_at: o.dateCreation || null,
  };
}
