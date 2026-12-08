// Essai sans Gmail : cherche quelques entreprises et affiche l'adresse qui serait choisie.
// Usage : node scripts/essai-recherche.js [code NAF] [département] [nombre]
import { searchCompanies } from '../src/companies.js';
import { findOfficialContact } from '../src/agent.js';

const [naf = '62.02A', dep = '92', n = '5'] = process.argv.slice(2);
const { companies } = await searchCompanies({ naf, departement: dep, categorie: 'PME', page: 2 });
for (const c of companies.slice(0, Number(n))) {
  const r = await findOfficialContact(c, (m) => console.log('   ·', m));
  console.log(`${c.name} (${c.siren}) → ${r.status}${r.email ? ' : ' + r.email.email : ''}${r.reason ? ' — ' + r.reason : ''}`);
  if (r.email) console.log(`   preuve : ${r.email.url}\n   extrait : « ${r.email.excerpt.slice(0, 160)} »`);
}
