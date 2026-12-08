// Revérifie, avec les règles actuelles, le site officiel d'entreprises déjà contactées.
// Usage : node scripts/reverifier.js <siren> <domaine> [<siren> <domaine> ...]
import { fetchText } from '../src/http.js';
import { inspectSite } from '../src/site.js';

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  const [siren, domain] = [args[i], args[i + 1]];
  const res = await fetchText(`https://recherche-entreprises.api.gouv.fr/search?q=${siren}&per_page=1`, { headers: { Accept: 'application/json' } });
  const r = JSON.parse(res.text).results?.[0];
  if (!r) { console.log(`${siren} : introuvable`); continue; }
  const company = {
    siren, name: (r.nom_raison_sociale || r.nom_complet).replace(/\s*\(.*?\)\s*/g, ' ').trim(), sigle: r.sigle,
    postalCodes: [...new Set([r.siege?.code_postal, ...(r.matching_etablissements || []).map((e) => e.code_postal)].filter(Boolean))],
  };
  const s = await inspectSite(domain, company);
  console.log(`${company.name} (${company.postalCodes.join(', ')}) → ${domain} : ${s ? 'OK — ' + s.proof.label : 'REFUSÉ (ni SIREN, ni code postal sur le site)'}`);
}
