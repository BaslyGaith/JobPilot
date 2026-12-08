import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePosting, splitPostings, guessCompany, requiredYears, firstNameFromEmail, companyFromDomain, matchSkills, cleanPostingText,
} from '../src/paste.js';
import { DEFAULT_TRACKS } from '../src/tracks.js';

const profile = { prenom: 'Mohamed Gaith', nom: 'Basly', telephone: '+216 00 000 000', linkedin: '', disponibilite: 'immédiatement', mobilite: '' };
const SKOTT = `🚀 𝗡𝗼𝘂𝘃𝗲𝗹𝗹𝗲 𝗺𝗶𝘀𝘀𝗶𝗼𝗻 : 𝗗𝗮𝘁𝗮 𝗔𝗻𝗮𝗹𝘆𝘀𝘁 📊
Je cherche quelqu'un qui a commencé par la BI, qui s'est mis à dbt.
📍 Mission basée à Paris : candidatures depuis l'étranger non retenues
🤝 Candidatures en direct uniquement, sans sous-traitance
🧑‍💻 4 à 6 ans d'expérience
✅ SQL au quotidien, et dbt pour modéliser et transformer
✅ Une culture BI : Tableau (idéalement) ou Power BI
✅ Les bons réflexes d'industrialisation : Git, CI/CD
➕ Python, Snowflake, Airflow ou une expérience cloud sont un plus
📩 Intéressé(e) ? Envoyez-moi votre CV à elma.benhadj@skott.fr`;

test('annonce LinkedIn : e-mail, poste, piste, pièges et mail', () => {
  const r = analyzePosting(SKOTT, { tracks: DEFAULT_TRACKS, profile });
  assert.equal(r.email, 'elma.benhadj@skott.fr');
  assert.equal(r.title, 'Data Analyst');
  assert.equal(r.company, 'Skott');
  assert.equal(r.city, 'Paris');
  assert.equal(r.track, 'data');
  assert.deepEqual(r.years, { min: 4, max: 6 });
  assert.ok(r.flags.some((f) => f.level === 'bloquant' && /étranger/.test(f.label)));
  assert.ok(r.skills.missing.some((s) => s.skill === 'dbt' && s.kind === 'requis'));
  assert.ok(r.skills.have.some((s) => s.skill === 'sql'));
  assert.equal(r.verdict, 'faible');
  assert.match(r.body, /^Bonjour Elma,/);
  assert.match(r.subject, /Data Analyst/);
});

test('sans piège, un profil qui colle a un bon score', () => {
  const r = analyzePosting(`Nous recrutons un Développeur Full Stack Java / Angular (H/F)
CDI à Lyon, 3 ans d'expérience minimum.
Stack : Java, Spring Boot, Angular, SQL, Git, GitLab CI. Docker est un plus.
CV à recrutement@exemple-esn.fr`, { tracks: DEFAULT_TRACKS, profile });
  assert.equal(r.track, 'fullstack');
  assert.equal(r.email, 'recrutement@exemple-esn.fr');
  assert.equal(r.title, 'Développeur Full Stack Java / Angular');
  assert.equal(r.verdict, 'bon');
  assert.ok(r.skills.missing.some((s) => s.skill === 'docker' && s.kind === 'bonus'));
});

test('nom de l’entreprise trouvé dans le texte ou le domaine', () => {
  assert.equal(guessCompany('Talan recrute un Consultant Power BI ! CV à jobs@talan.com', 'talan.com'), 'Talan');
  assert.equal(guessCompany('Rejoignez Business & Decision en tant que Data Analyst. CV : rh.bd@gmail.com', 'gmail.com'), 'Business & Decision');
  assert.equal(guessCompany('#Hiring Data Engineer chez Capgemini Invent à Paris', 'capgemini.com'), 'Capgemini Invent');
  assert.equal(guessCompany('Nous recrutons un Data Analyst. CV à recrutement@acme-data.fr', 'acme-data.fr'), 'Acme Data');
});

test('rubrique BI / Data : la piste data est imposée', () => {
  const r = analyzePosting(`Nous recrutons un Développeur Java (H/F) chez Wevioo. Spring Boot, Angular. CV à jobs@wevioo.com`,
    { tracks: DEFAULT_TRACKS, profile, forceTrack: 'data' });
  assert.equal(r.track, 'data');
  assert.equal(r.company, 'Wevioo');
  assert.match(r.body, /Power BI/);
});

test('compétences « bonus » : seulement celles visées par « idéalement » ou « un plus »', () => {
  const kinds = (t) => Object.fromEntries([...matchSkills(t, 'data').have, ...matchSkills(t, 'data').missing].map((s) => [s.skill, s.kind]));
  assert.deepEqual(kinds('Vous maîtrisez Power BI, DAX, SQL et idéalement Azure Data Factory.'),
    { 'power bi': 'requis', dax: 'requis', sql: 'requis', 'azure data factory': 'bonus', azure: 'bonus' });
  assert.deepEqual(kinds('Une culture BI : Tableau (idéalement) ou Power BI'), { tableau: 'bonus', 'power bi': 'requis' });
  assert.deepEqual(kinds('Python, Snowflake sont un plus'), { python: 'bonus', snowflake: 'bonus' });
});

test('intitulé sans la ville ni le contrat', () => {
  const r = analyzePosting('🚀 Talan recrute un Consultant Power BI (H/F) à Paris !\nPower BI, DAX, SQL.\nCV à jobs@talan.com', { tracks: DEFAULT_TRACKS, profile });
  assert.equal(r.title, 'Consultant Power BI');
  assert.equal(r.company, 'Talan');
});

test('plusieurs annonces séparées par ---', () => {
  assert.equal(splitPostings(`${SKOTT}\n---\n${SKOTT}`).length, 2);
});

test('outils', () => {
  assert.deepEqual(requiredYears('3 ans minimum'), { min: 3, max: null });
  assert.deepEqual(requiredYears('Expérience : 2-4 ans'), { min: 2, max: 4 });
  assert.equal(firstNameFromEmail('elma.benhadj@skott.fr'), 'Elma');
  assert.equal(firstNameFromEmail('recrutement@skott.fr'), '');
  assert.equal(companyFromDomain('gmail.com'), '');
  assert.equal(cleanPostingText('𝗗𝗮𝘁𝗮'), 'Data');
  assert.equal(matchSkills('Stage', 'data').pct, null);
});
