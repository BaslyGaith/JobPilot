// Les 4 pistes : chacune a son CV, ses mots-clés, son modèle d'e-mail et son quota quotidien.
// Le classement des offres se fait par mots-clés (synonymes compris), sans IA.
import { normalize } from './emails.js';

const PITCH = {
  data: `Ingénieur diplômé d'ESPRIT (master en Data Science) avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, j'ai conçu plus de 40 tableaux de bord Power BI (DAX, Power Query, DirectQuery) pour une centaine d'utilisateurs métiers, réalisé des analyses SQL et de qualité des données, et automatisé des flux ETL en Python. Je suis certifié Microsoft Fabric Analytics Engineer (DP-600).`,
  fullstack: `Ingénieur diplômé d'ESPRIT (génie logiciel) avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, je développe en Java (Spring Boot, API REST) et Angular, avec SQL, Maven et des pipelines GitLab CI. J'ai notamment conçu et déployé de bout en bout SIMEG, une plateforme ERP à 6 modules (Spring Boot 3, Angular 17, MySQL, Redis, OAuth2).`,
  qa: `Ingénieur diplômé d'ESPRIT avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, je conçois et exécute des tests automatisés (Selenium, Playwright) et des tests fonctionnels et de recette (UAT), j'intègre les contrôles qualité dans les pipelines GitLab CI (SonarQube) et je valide les données en SQL. Mon profil de développeur Java facilite les échanges avec les équipes de développement.`,
};

function offerTemplate(track) {
  return {
    subject: 'Candidature : {{intitule}} – {{prenom}} {{nom}}',
    body:
`Bonjour,

Je vous adresse ma candidature pour le poste de {{intitule}}{{reference}}{{au_sein_de}}.

${PITCH[track]}

{{mobilite}}
Vous trouverez mon CV en pièce jointe. Je suis disponible {{disponibilite}} pour un échange.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`,
  };
}

/** Candidature spontanée orientée vers un domaine (ESN spécialisée data, développement ou test). */
function spontTemplate(track) {
  return {
    subject: 'Candidature spontanée – {{poste}} – {{prenom}} {{nom}}',
    body:
`Bonjour,

Je me permets de vous adresser ma candidature spontanée pour un poste de {{poste}} au sein de {{entreprise}}.

${PITCH[track]}

{{mobilite}}
Vous trouverez mon CV en pièce jointe. Je suis disponible {{disponibilite}} et j'aurais plaisir à échanger avec vous sur vos projets.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`,
  };
}

// Mots qui révèlent la spécialité d'une entreprise sur son site (sans accents, en minuscules).
const SITE_KEYWORDS = {
  data: ['power bi', 'powerbi', 'business intelligence', 'decisionnel', 'informatique decisionnelle', 'data analyst', 'data engineer', 'data engineering', 'data science', 'data scientist', 'big data', 'datawarehouse', 'data warehouse', 'entrepot de donnees', 'etl', 'qlik', 'qlik sense', 'talend', 'snowflake', 'databricks', 'microsoft fabric', 'dataviz', 'data visualisation', 'analytics', 'reporting', 'tableaux de bord', 'gouvernance des donnees', 'data management', 'ssis', 'business objects'],
  fullstack: ['full stack', 'fullstack', 'developpement web', 'developpement logiciel', 'developpement d applications', 'applications web', 'application web', 'developpement sur mesure', 'java', 'jee', 'spring', 'angular', 'react', 'vue js', 'javascript', 'typescript', 'node js', 'nodejs', 'microservices', 'api rest', 'devops', 'developpeurs'],
  qa: ['recette', 'qa', 'quality assurance', 'assurance qualite', 'qualite logicielle', 'testing', 'tests fonctionnels', 'tests automatises', 'test automation', 'automatisation des tests', 'tests de non regression', 'non regression', 'selenium', 'cypress', 'playwright', 'istqb', 'homologation', 'validation logicielle', 'cahier de recette', 'testeurs'],
};

/** Spécialités d'un site : nombre de mots-clés distincts trouvés par piste. */
export function siteSpecialties(text) {
  const t = ` ${normalize(text || '')} `;
  return Object.fromEntries(Object.entries(SITE_KEYWORDS).map(([id, kws]) => [id, kws.filter((k) => t.includes(` ${normalize(k)} `))]));
}

// Mots qui écartent une offre, quelle que soit la piste (titre ou description).
export const GLOBAL_EXCLUDE = ['stage', 'stagiaire', 'alternance', 'alternant', 'alternante', 'apprenti', 'apprentie', 'apprentissage', 'contrat pro', 'professionnalisation'];
// Métiers hors IT qui écartent une offre s'ils sont dans le titre.
export const NON_IT_TITLES = ['compensation', 'fp a', 'finance', 'financial', 'comptable', 'accountant', 'accounting', 'controleur de gestion', 'paie', 'payroll',
  'juriste', 'legal', 'avocat', 'sales', 'account executive', 'account manager', 'commercial', 'business developer', 'marketing', 'advocate',
  'recruteur', 'recruiter', 'talent acquisition', 'charge de recrutement', 'ressources humaines', 'hr business partner', 'office manager',
  'assistant', 'assistante', 'support client', 'customer success', 'customer support', 'acheteur', 'buyer', 'logisticien', 'chauffeur'];

export const DEFAULT_TRACKS = [
  {
    id: 'spontane',
    kind: 'spontane',
    label: 'Candidature spontanée',
    enabled: true,
    quota: 20,
    poste: 'Ingénieur Logiciel (Java, Angular, SQL, Data)',
  },
  {
    id: 'data',
    kind: 'offres',
    label: 'BI / Data',
    enabled: true,
    quota: 20,
    poste: 'Consultant BI & Data',
    queries: ['power bi', 'consultant bi', 'data analyst', 'business intelligence', 'decisionnel', 'data engineer', 'analytics engineer', 'developpeur bi'],
    title_keywords: ['data', 'bi', 'business intelligence', 'power bi', 'powerbi', 'decisionnel', 'decisionnelle', 'reporting', 'dataviz', 'data visualisation', 'analytics', 'data analyst', 'analyste de donnees', 'analyste bi', 'bi analyst', 'analyste decisionnel', 'fabric', 'tableau', 'qlik', 'etl', 'talend', 'datawarehouse', 'data warehouse', 'big data', 'dax', 'sql', 'data quality', 'qualite des donnees', 'data steward', 'data scientist', 'kpi'],
    desc_keywords: ['power bi', 'dax', 'power query', 'sql', 'etl', 'microsoft fabric', 'fabric', 'azure data factory', 'databricks', 'snowflake', 'python', 'modelisation', 'kpi', 'tableaux de bord', 'tableau de bord', 'dashboards', 'data warehouse', 'entrepot de donnees', 'ssis', 'ssas', 'dbt', 'spark', 'power automate', 'excel', 'qualite des donnees', 'reporting'],
    exclude: ['data entry', 'saisie', 'datacenter', 'data center', 'technicien', 'cablage', 'commercial', 'vendeur', 'business developer', 'comptable', 'controleur de gestion', 'actuaire'],
    template: offerTemplate('data'),
    spont_template: spontTemplate('data'),
  },
  {
    id: 'fullstack',
    kind: 'offres',
    label: 'Full Stack',
    enabled: true,
    quota: 20,
    poste: 'Développeur Full Stack Java / Angular',
    queries: ['full stack', 'fullstack', 'developpeur java', 'java angular', 'spring boot', 'developpeur angular', 'ingenieur developpement java', 'concepteur developpeur'],
    title_keywords: ['full stack', 'fullstack', 'developpeur', 'developpeuse', 'developer', 'ingenieur logiciel', 'ingenieur developpement', 'ingenieur etudes et developpement', 'software engineer', 'concepteur developpeur', 'java', 'jee', 'j2ee', 'spring', 'angular', 'react', 'javascript', 'typescript', 'node', 'nodejs', 'backend', 'back end', 'frontend', 'front end', 'web', 'api'],
    desc_keywords: ['java', 'spring boot', 'spring', 'angular', 'typescript', 'javascript', 'api rest', 'rest', 'microservices', 'sql', 'mysql', 'postgresql', 'maven', 'gitlab', 'jenkins', 'docker', 'hibernate', 'jpa', 'react', 'node', 'swagger', 'redis', 'oauth2', 'git', 'scrum', 'agile'],
    exclude: ['embarque', 'embarquee', 'c++', 'ios', 'android', 'swift', 'kotlin', 'salesforce', 'sap', 'wordpress', 'php', 'commercial', 'automaticien', 'plc', 'firmware', 'unity', 'jeu video', 'marketing', 'seo', 'designer', 'graphiste', 'webdesigner', 'redacteur'],
    template: offerTemplate('fullstack'),
    spont_template: spontTemplate('fullstack'),
  },
  {
    id: 'qa',
    kind: 'offres',
    label: 'QA / Test',
    enabled: true,
    quota: 20,
    poste: 'Ingénieur QA Automatisation & Fonctionnel',
    queries: ['testeur', 'ingenieur qa', 'test automatise', 'automatisation des tests', 'recette', 'selenium', 'playwright', 'ingenieur test logiciel'],
    title_keywords: ['qa', 'quality assurance', 'testeur', 'testeuse', 'test', 'tests', 'recette', 'recetteur', 'recetteuse', 'qualite logicielle', 'automaticien de test', 'automatisation des tests', 'test automation', 'sdet', 'homologation', 'istqb', 'test engineer', 'ingenieur test', 'ingenieur qa', 'qa engineer', 'analyste test', 'consultant test', 'validation logicielle'],
    desc_keywords: ['selenium', 'playwright', 'cypress', 'cucumber', 'robot framework', 'postman', 'jmeter', 'xray', 'testlink', 'squash', 'jira', 'non regression', 'tests fonctionnels', 'tests automatises', 'recette', 'uat', 'bdd', 'gherkin', 'istqb', 'cahier de tests', 'cas de test', 'plan de test', 'anomalies', 'sql', 'gitlab', 'sonarqube'],
    exclude: ['banc de test', 'essais', 'laboratoire', 'electronique', 'mecanique', 'controle qualite', 'qualite hse', 'hse', 'qhse', 'agroalimentaire', 'pharmaceutique', 'medical', 'automobile', 'aeronautique', 'cablage', 'metrologie', 'commercial'],
    template: offerTemplate('qa'),
    spont_template: spontTemplate('qa'),
  },
];

const phrase = (s) => ` ${normalize(s)} `;
const has = (text, kw) => text.includes(phrase(kw));

/**
 * Note une offre pour une piste.
 * Un mot-clé dans le titre vaut 5 points (15 max), un mot-clé dans la description 1 point (8 max).
 */
export function scoreForTrack(offer, track) {
  const title = phrase(offer.title || '');
  const desc = phrase(offer.description || '');
  for (const kw of [...GLOBAL_EXCLUDE, ...NON_IT_TITLES, ...(track.exclude || [])]) {
    if (has(title, kw)) return { score: 0, excluded: kw, titleHits: [], descHits: [] };
  }
  for (const kw of GLOBAL_EXCLUDE) {
    if (has(desc, kw)) return { score: 0, excluded: kw, titleHits: [], descHits: [] };
  }
  const titleHits = (track.title_keywords || []).filter((kw) => has(title, kw));
  const descHits = (track.desc_keywords || []).filter((kw) => has(desc, kw));
  const score = Math.min(15, titleHits.length * 5) + Math.min(8, descHits.length);
  return { score, titleHits, descHits };
}

/** Range l'offre dans la piste la plus pertinente, ou null si aucune ne correspond assez. */
export function classifyOffer(offer, tracks) {
  let best = null;
  for (const t of tracks) {
    if (t.kind !== 'offres' || !t.enabled) continue;
    const r = scoreForTrack(offer, t);
    // Sans mot-clé dans le titre (ex. « Consultant H/F »), la description doit être très claire.
    const relevant = r.score >= 7 && (r.titleHits.length > 0 || r.descHits.length >= 8);
    if (!relevant) continue;
    if (!best || r.score > best.score) best = { track: t.id, ...r };
  }
  return best;
}

export function mergeTracks(saved) {
  if (!Array.isArray(saved)) return structuredClone(DEFAULT_TRACKS);
  return DEFAULT_TRACKS.map((d) => {
    const s = saved.find((x) => x.id === d.id) || {};
    return {
      ...structuredClone(d), ...s, id: d.id, kind: d.kind,
      template: d.template ? { ...d.template, ...(s.template || {}) } : undefined,
      spont_template: d.spont_template ? { ...d.spont_template, ...(s.spont_template || {}) } : undefined,
    };
  });
}
