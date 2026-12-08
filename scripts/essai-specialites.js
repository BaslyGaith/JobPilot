// Essai sans Gmail : spécialité (Data / Full Stack / QA) des vraies ESN, d'après leur site.
// Usage : node scripts/essai-specialites.js [département] [page] [nombre]
import { searchCompanies } from '../src/companies.js';
import { findOfficialContact } from '../src/agent.js';
import { siteSpecialties } from '../src/tracks.js';

const [dep = '69', page = '3', n = '12'] = process.argv.slice(2);
const { companies } = await searchCompanies({ naf: '62.02A', departement: dep, categorie: 'PME', page: Number(page) });
const stats = { data: 0, fullstack: 0, qa: 0, aucune: 0, sansAdresse: 0 };
for (const c of companies.slice(0, Number(n))) {
  const r = await findOfficialContact(c);
  if (r.status !== 'found') { stats.sansAdresse++; console.log(`${c.name} → ${r.status}`); continue; }
  const s = siteSpecialties(r.site.text);
  const best = Object.entries(s).sort((a, b) => b[1].length - a[1].length)[0];
  const ok = best[1].length >= 2 ? best[0] : 'aucune';
  stats[ok]++;
  console.log(`${c.name} → ${r.email.email} | data ${s.data.length}, fullstack ${s.fullstack.length}, qa ${s.qa.length} ⇒ ${ok}${ok !== 'aucune' ? ` (${best[1].slice(0, 4).join(', ')})` : ''}`);
}
console.log('\nBilan :', stats);
