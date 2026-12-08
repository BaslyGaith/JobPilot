// Essai sans Gmail pour un pays : entreprises OpenStreetMap → site vérifié → adresse choisie.
// Usage : node scripts/essai-pays.js LU 8      (ou BE 8 pour Bruxelles)
import { COUNTRIES } from '../src/countries.js';
import { osmCompanies } from '../src/osm.js';
import { findOfficialContact } from '../src/agent.js';

const [code = 'LU', n = '8'] = process.argv.slice(2);
const C = COUNTRIES[code];
const city = C.cities[0];
const companies = await osmCompanies(city, code);
console.log(`${C.flag} ${city.name} : ${companies.length} entreprises avec site dans OpenStreetMap\n`);
let found = 0;
for (const c of companies.slice(0, Number(n))) {
  const r = await findOfficialContact(c);
  if (r.status === 'found') found++;
  console.log(`${c.name} [${c.type}] ${c.website}\n   → ${r.status}${r.email ? ' : ' + r.email.email : ''}${r.reason ? ' — ' + r.reason : ''}${r.site ? `\n   preuve site : ${r.site.proof.label}` : ''}`);
}
console.log(`\n${found}/${Math.min(Number(n), companies.length)} avec une adresse utilisable`);
