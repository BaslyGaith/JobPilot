// Liste des entreprises via l'API publique et gratuite de l'État :
// https://recherche-entreprises.api.gouv.fr (aucune clé nécessaire, 7 requêtes/s max).
import { fetchText, sleep } from './http.js';
import { nafInfo } from './config.js';

const API = 'https://recherche-entreprises.api.gouv.fr/search';
const PER_PAGE = 25;

export async function searchCompanies({ naf, departement, categorie, page }) {
  const params = new URLSearchParams({
    activite_principale: naf,
    etat_administratif: 'A',
    per_page: String(PER_PAGE),
    page: String(page),
  });
  if (departement) params.set('departement', departement);
  if (categorie) params.set('categorie_entreprise', categorie);

  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetchText(`${API}?${params}`, { headers: { Accept: 'application/json' } });
    if (res.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`API entreprises : HTTP ${res.status || res.error}`);
    const data = JSON.parse(res.text);
    return {
      totalPages: data.total_pages || 0,
      companies: (data.results || [])
        // Il faut au moins un salarié : une société sans employé ne recrute pas.
        .filter((r) => r.siege?.caractere_employeur !== 'N')
        .map((r) => ({
          siren: r.siren,
          name: cleanName(r.nom_raison_sociale || r.nom_complet),
          fullName: r.nom_complet,
          sigle: r.sigle || null,
          naf,
          type: nafInfo(naf).type,
          city: r.siege?.libelle_commune || r.siege?.adresse?.replace(/^.*\d{5}\s*/, '') || '',
          // Codes postaux du siège et des établissements : preuve d'adresse sur le site officiel.
          postalCodes: [...new Set([r.siege?.code_postal, ...(r.matching_etablissements || []).map((e) => e.code_postal)].filter(Boolean))],
          headcount: r.tranche_effectif_salarie || r.siege?.tranche_effectif_salarie || null,
        })),
    };
  }
  throw new Error('API entreprises : trop de requêtes, réessaie plus tard');
}

function cleanName(name = '') {
  return name.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

// Codes INSEE des tranches d'effectif → texte lisible.
const TRANCHES = {
  '00': '0', '01': '1-2', '02': '3-5', '03': '6-9', '11': '10-19', '12': '20-49',
  '21': '50-99', '22': '100-199', '31': '200-249', '32': '250-499', '41': '500-999',
  '42': '1000-1999', '51': '2000-4999', '52': '5000-9999', '53': '10000+',
};
export const headcountLabel = (code) => (code && TRANCHES[code] ? `${TRANCHES[code]} salariés` : '');
