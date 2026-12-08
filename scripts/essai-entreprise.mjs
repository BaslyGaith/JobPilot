// Essai : nom de l'entreprise deviné dans quelques annonces typiques.
import { guessCompany } from '../src/paste.js';

const cases = [
  ['Envoyez-moi votre CV à elma.benhadj@skott.fr', 'skott.fr'],
  ['Talan recrute un Consultant Power BI ! CV à jobs@talan.com', 'talan.com'],
  ['Rejoignez Business & Decision en tant que Data Analyst. CV : rh.bd@gmail.com', 'gmail.com'],
  ['Pour notre client, un grand groupe bancaire, nous recherchons un consultant BI. CV à sara@hays.fr', 'hays.fr'],
  ['#Hiring Data Engineer chez Capgemini Invent à Paris — contact : marie.dupont@capgemini.com', 'capgemini.com'],
  ['Nous recrutons un Data Analyst (H/F). Envoyez votre CV à recrutement@acme-data.fr', 'acme-data.fr'],
];
for (const [t, d] of cases) console.log(guessCompany(t, d).padEnd(28), '←', t.slice(0, 60));
