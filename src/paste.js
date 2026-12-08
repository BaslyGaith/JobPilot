// « Coller une annonce » : tu colles le texte d'une publication (LinkedIn ou autre) ou une capture,
// JobPilot y trouve l'e-mail, devine le poste, le compare à ton CV et prépare le brouillon.
// Tout se fait par mots-clés, sans IA ni API payante.
import { extractEmails, scoreEmail, registrableDomain, normalize } from './emails.js';
import { classifyOffer, scoreForTrack, GLOBAL_EXCLUDE } from './tracks.js';
import { renderTemplate } from './template.js';
import crypto from 'node:crypto';
import {
  isGenericDomain, isExcluded, emailAlreadyUsed, recentCompanyApplication, companyKey, now,
  getTracks, getProfile, getSettings,
} from './db.js';
import { cvAttachment } from './agent.js';

// Compétences que l'on sait repérer dans une annonce (sans accents, en minuscules).
export const SKILLS = [
  // Data / BI
  'power bi', 'dax', 'power query', 'sql', 'mysql', 'postgresql', 'oracle', 'sql server', 'python', 'r', 'etl', 'elt',
  'dbt', 'tableau', 'looker', 'qlik', 'qlik sense', 'snowflake', 'databricks', 'bigquery', 'redshift', 'airflow', 'spark',
  'microsoft fabric', 'azure data factory', 'ssis', 'ssas', 'ssrs', 'talend', 'informatica', 'power automate', 'excel',
  'data warehouse', 'modelisation', 'data quality', 'qualite des donnees', 'kpi', 'reporting', 'dataviz', 'pandas',
  // Développement
  'java', 'spring', 'spring boot', 'hibernate', 'jpa', 'maven', 'angular', 'react', 'vue js', 'typescript', 'javascript',
  'node js', 'nodejs', 'api rest', 'microservices', 'redis', 'oauth2', 'swagger', 'kafka', 'php', 'c#', '.net', 'go',
  // Outils et méthodes
  'git', 'gitlab', 'github', 'ci cd', 'jenkins', 'docker', 'kubernetes', 'terraform', 'linux', 'jira', 'agile', 'scrum',
  'aws', 'azure', 'gcp', 'cloud',
  // Test
  'selenium', 'playwright', 'cypress', 'cucumber', 'postman', 'jmeter', 'robot framework', 'xray', 'squash', 'sonarqube',
  'tests automatises', 'tests fonctionnels', 'recette', 'uat', 'non regression', 'istqb', 'bdd', 'gherkin',
];

// Ce que tes CV contiennent, par piste (repris de tes 4 CV ; modifiable ici).
export const CV_SKILLS = {
  data: ['power bi', 'dax', 'power query', 'sql', 'mysql', 'python', 'etl', 'microsoft fabric', 'power automate', 'excel',
    'modelisation', 'data quality', 'qualite des donnees', 'kpi', 'reporting', 'dataviz', 'git', 'gitlab', 'ci cd', 'jira',
    'agile', 'scrum', 'java', 'cloud', 'azure'],
  fullstack: ['java', 'spring', 'spring boot', 'angular', 'typescript', 'javascript', 'api rest', 'sql', 'mysql', 'maven',
    'redis', 'oauth2', 'swagger', 'git', 'gitlab', 'ci cd', 'jira', 'agile', 'scrum', 'python', 'hibernate', 'jpa', 'microservices'],
  qa: ['selenium', 'playwright', 'tests automatises', 'tests fonctionnels', 'recette', 'uat', 'non regression', 'sql', 'mysql',
    'gitlab', 'ci cd', 'sonarqube', 'jira', 'java', 'agile', 'scrum', 'git', 'postman', 'python'],
  spontane: ['java', 'spring boot', 'spring', 'angular', 'sql', 'mysql', 'python', 'power bi', 'dax', 'etl', 'git', 'gitlab',
    'ci cd', 'jira', 'agile', 'scrum', 'selenium', 'playwright', 'api rest', 'typescript', 'javascript', 'redis', 'oauth2'],
};

// Pièges : bloquants (l'annonce t'écarte) ou à vérifier.
const FLAGS = [
  { level: 'bloquant', label: 'Candidatures depuis l’étranger refusées', re: /(candidatures?|profils?)[^.\n]{0,40}(depuis|de|a|à) l[’']?(etranger|étranger)[^.\n]{0,30}(non|pas|refus|exclu)|(non|pas)[^.\n]{0,25}(depuis|de) l[’']?(etranger|étranger)|r[ée]sid(ant|er|ence) en france (obligatoire|exig|requis|uniquement)|d[ée]j[aà] (bas[ée]e?|install[ée]e?|r[ée]sident) en (france|[iî]le[- ]de[- ]france)/i },
  { level: 'bloquant', label: 'Pas de sponsoring de visa / titre de séjour exigé', re: /(sans|pas de|aucun) (sponsor|parrainage)|visa sponsorship (is )?not|autorisation de travail (en france|europ)[^.\n]{0,20}(obligatoire|requise|exig)|ne (pouvons|peut) pas (sponsor|parrainer)/i },
  { level: 'bloquant', label: 'Habilitation / nationalité exigée', re: /habilitation (secret|confidentiel|d[ée]fense)|habilitable|nationalit[ée] (fran[cç]aise|europ[ée]enne) (exig|requise|obligatoire)/i },
  { level: 'bloquant', label: 'Stage ou alternance', re: new RegExp(`\\b(${GLOBAL_EXCLUDE.join('|')})\\b`, 'i') },
  { level: 'attention', label: 'Candidatures en direct seulement (pas via une ESN) : réponds en ton nom', re: /sans sous[- ]?traitance|pas d[’' ]esn|pas de soci[ée]t[ée]s? de conseil|en direct uniquement/i },
  { level: 'attention', label: 'Mission freelance / portage', re: /\b(freelance|ind[ée]pendant|portage|tjm|\bsasu\b)/i },
  { level: 'info', label: 'Télétravail possible', re: /t[ée]l[ée]travail|remote|full remote|hybride/i },
];

/**
 * Dans une ligne, quelles compétences sont « bonus » ?
 * - ligne qui commence par ➕ : toutes ;
 * - « Python, Snowflake sont un plus » / « … apprécié » / « … un atout » : celles écrites AVANT ;
 * - « Tableau (idéalement) ou Power BI » : seulement celle juste avant la parenthèse ;
 * - « SQL, idéalement Azure » / « de préférence … » / « bonus : … » : celles écrites APRÈS.
 * Les positions sont celles du texte normalisé (` ${normalize(line)} `).
 */
export function bonusRule(line) {
  if (/^\s*(?:➕|\+)/u.test(line)) return () => 'bonus';
  const n = ` ${normalize(line)} `;
  const before = n.search(/ (un plus|est un plus|sont un plus|un atout|atout|apprecie|appreciee|apprecies|appreciees) /);
  const paren = /\(\s*id[ée]alement\s*\)/i.test(line) ? n.indexOf(' idealement ') : -1;
  const after = paren < 0 ? n.search(/ (idealement|de preference|souhaite|souhaitee|souhaites|nice to have|bonus) /) : -1;
  return (pos, skill = '') => {
    if (pos < 0) return 'requis';
    if (before >= 0 && pos < before) return 'bonus';
    // Seule la compétence juste avant « (idéalement) » est un bonus.
    if (paren >= 0 && pos < paren && pos + normalize(skill).length + 1 === paren) return 'bonus';
    if (after >= 0 && pos > after) return 'bonus';
    return 'requis';
  };
}

/** Sépare plusieurs annonces collées d'un coup (ligne « --- » ou « ==== »). */
export function splitPostings(text) {
  return String(text || '').split(/\n\s*(?:-{3,}|={3,}|_{3,})\s*\n/).map((s) => s.trim()).filter((s) => s.length > 30);
}

/** Lettres « 𝗚𝗿𝗮𝘀𝘀𝗲𝘀 » de LinkedIn → lettres normales, et puces/émojis retirés en début de ligne. */
export function cleanPostingText(text) {
  return String(text || '').normalize('NFKC').replace(/\r/g, '').replace(/[​-‍﻿]/g, '');
}

const has = (text, kw) => ` ${normalize(text)} `.includes(` ${normalize(kw)} `);

/** Années d'expérience demandées : « 4 à 6 ans », « 3+ ans », « minimum 5 ans ». */
export function requiredYears(text) {
  const t = normalize(text);
  let m = t.match(/(\d{1,2}) (?:a|à|-|et) (\d{1,2}) ans/) || t.match(/(?<!\d )(\d{1,2}) (\d{1,2}) ans\b/);
  if (m) return { min: Number(m[1]), max: Number(m[2]) };
  m = t.match(/(?:minimum|au moins|plus de|min) (\d{1,2}) ans/) || t.match(/(\d{1,2}) ans (?:minimum|d experience|d exp|ou plus)/) || t.match(/(\d{1,2}) years/);
  if (m) return { min: Number(m[1]), max: null };
  return null;
}

/** Intitulé du poste : la première ligne courte qui contient un mot-clé de poste. */
const ROLE_RE = /\b((?:senior |junior |lead |tech lead )?(?:data (?:analyst|engineer|scientist|steward|architect)|analytics engineer|business analyst|bi (?:analyst|developer|engineer)|consultant(?:e)? (?:bi|data|d[ée]cisionnel|power bi|qa|test|java|fonctionnel)[^,.\n:!?]{0,25}|d[ée]veloppeu(?:r|se) [^,.\n:!?]{2,40}|ing[ée]nieur(?:e)? (?:qa|test|data|bi|logiciel|d[ée]veloppement|[ée]tudes)[^,.\n:!?]{0,35}|software (?:engineer|developer)[^,.\n:!?]{0,25}|full ?stack (?:developer|engineer)[^,.\n:!?]{0,25}|testeu(?:r|se)[^,.\n:!?]{0,25}|qa (?:engineer|analyst|lead)|test (?:engineer|lead|manager)|automaticien(?:ne)? de test[^,.\n:!?]{0,20}|chef de projet [^,.\n:!?]{2,30}|analyste [^,.\n:!?]{2,30}))/i;

/** « Consultant Power BI à Paris en CDI ! » → « Consultant Power BI » */
const stripPlace = (t) => t.replace(/\s+(?:à|a|au|en|sur|chez|pour|basée?s? à|bas[ée] à|-|–|—)\s+(?:[A-ZÀ-Ý]|CDI|CDD|freelance|t[ée]l[ée]travail|remote|full remote|hybride|\d).*$/u, '').replace(/[!?.,;:]+$/, '').trim();

export function guessTitle(text, tracks) {
  const words = [...new Set(tracks.flatMap((t) => t.title_keywords || []))];
  const lines = text.split('\n').map((l) => l.replace(/^[^\p{L}\p{N}]+/u, '').trim()).filter((l) => l && l.length <= 140);
  // 1) Un intitulé de métier connu dans les premières lignes (« Data Analyst », « Développeur Java… »).
  for (const l of lines.slice(0, 12)) {
    const m = l.match(ROLE_RE);
    if (m) {
      const t = stripPlace(m[1]).replace(/\s*\(?\s*\b[hf]\s*\/\s*[hf]\b\s*\)?/gi, '').replace(/[\p{Extended_Pictographic}]/gu, '').replace(/[\s\-–—(/]+$/, '').trim();
      if (t.length >= 3) return t;
    }
  }
  // 2) Sinon, une ligne courte qui annonce le poste (« Nous recrutons : … »).
  const pattern = /(?:mission|poste|offre|recrute|recrutons|recherche|cherche|hiring|cdi|cdd|opportunit[ée])\s*(?:un|une|des|d['’]un|d['’]une|:|-|–)?\s*(?:\(?e\)?\s*)?:?\s*(.{3,80})/i;
  for (const l of lines.slice(0, 8)) {
    const n = normalize(l);
    if (!words.some((w) => ` ${n} `.includes(` ${normalize(w)} `))) continue;
    const m = l.match(pattern);
    if (!m) continue;
    let title = stripPlace(m[1]).replace(/[^\p{L}\p{N})+#./&' -]+$/u, '').replace(/[\p{Extended_Pictographic}\u{1F300}-\u{1FAFF}]/gu, '').trim();
    title = title.replace(/^(nouvelle|new)\s+/i, '').replace(/\s*\(?\s*\b[hf]\s*\/\s*[hf]\b\s*\)?/gi, '').trim();
    if (title.length >= 3 && title.length <= 60 && !/\bqui\b|\bque\b/i.test(title)) return title;
  }
  return '';
}

/** Ville : la première grande ville française citée, ou « télétravail ». */
const CITIES = ['Paris', 'Lyon', 'Marseille', 'Toulouse', 'Nantes', 'Lille', 'Bordeaux', 'Rennes', 'Strasbourg', 'Montpellier', 'Nice', 'Grenoble',
  'Sophia Antipolis', 'La Défense', 'Niort', 'Tours', 'Rouen', 'Bruxelles', 'Luxembourg', 'Tunis', 'Sousse', 'Sfax', 'Genève', 'Lausanne'];
export function guessCity(text) {
  for (const c of CITIES) if (new RegExp(`(?<![\\p{L}])${c}(?![\\p{L}])`, 'iu').test(text)) return c;
  return '';
}

/** « elma.benhadj@skott.fr » → « Elma » (pour « Bonjour Elma, »). */
export function firstNameFromEmail(email) {
  const local = (email || '').split('@')[0];
  const m = local.match(/^([a-z]{3,15})[._-][a-z]{2,20}$/i);
  if (!m || scoreEmail(email) !== 1) return '';
  return m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
}

/** « skott.fr » → « Skott » */
export function companyFromDomain(domain) {
  if (!domain || isGenericDomain(domain)) return '';
  const label = domain.split('.')[0].replace(/[-_]+/g, ' ');
  return label.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

/**
 * Compare l'annonce à ton CV pour une piste.
 * Une compétence demandée vaut 2 points, une compétence « bonus » 1 point.
 */
export function matchSkills(text, trackId) {
  const lines = text.split('\n');
  const mine = new Set(CV_SKILLS[trackId] || CV_SKILLS.spontane);
  const asked = new Map();
  for (const line of lines) {
    const kindOf = bonusRule(line);
    const n = ` ${normalize(line)} `;
    for (const s of SKILLS) {
      if (s === 'r' || s === 'go') { if (!new RegExp(`(^|[\\s,(/])${s === 'r' ? 'R' : 'Go'}([\\s,)/]|$)`).test(line)) continue; }
      else if (!has(line, s)) continue;
      const bonus = kindOf(n.indexOf(` ${normalize(s)} `), s) === 'bonus';
      // Une compétence vue une fois comme obligatoire reste obligatoire.
      if (!asked.has(s) || !bonus) asked.set(s, bonus ? 'bonus' : 'requis');
    }
  }
  // « sql » est aussi dans « mysql » : on ne compte pas les deux.
  if (asked.has('mysql') && asked.has('sql')) asked.delete('mysql');
  const have = [];
  const missing = [];
  let got = 0;
  let total = 0;
  for (const [s, kind] of asked) {
    const w = kind === 'bonus' ? 1 : 2;
    total += w;
    const ok = mine.has(s) || (s === 'sql' && mine.has('mysql'));
    if (ok) { got += w; have.push({ skill: s, kind }); } else missing.push({ skill: s, kind });
  }
  return { pct: total ? Math.round((got / total) * 100) : null, have, missing };
}

/**
 * Analyse complète d'une annonce collée.
 * @returns {{ok:boolean, error?:string, ...}}
 */
// Mots en majuscule qui ne sont pas des noms d'entreprise.
const NOT_COMPANY = new Set(['nous', 'notre', 'vous', 'votre', 'je', 'il', 'elle', 'mission', 'poste', 'cdi', 'cdd', 'freelance', 'paris', 'lyon',
  'france', 'linkedin', 'bonjour', 'hello', 'hiring', 'data', 'bi', 'power', 'sql', 'python', 'tableau', 'nouvelle', 'nouveau', 'urgent', 'opportunite',
  'client', 'un', 'une', 'le', 'la', 'les', 'des', 'mon', 'ma', 'mes', 'son', 'sa', 'ses', 'ce', 'cette', 'h', 'f', 'ia', 'it', 'esn', 'ssii', 'startup', 'equipe']);

/**
 * Nom de l'entreprise : d'abord dans le texte (« chez Skott », « Skott recrute », « #Skott », « rejoindre Skott »),
 * en préférant celui qui ressemble au domaine de l'adresse ; sinon le domaine (skott.fr → Skott).
 */
export function guessCompany(text, domain) {
  const fromDomain = companyFromDomain(domain);
  // Un mot de nom propre ; un point n'y entre que s'il est suivi d'une lettre (« Capgemini.io », pas « Wevioo. »).
  const W = "[A-ZÀ-Ý0-9][\\p{L}0-9&'’-]*(?:\\.[\\p{L}0-9]+)*";
  const NAME = `(${W}(?:\\s(?:${W}|de|du|des|&)){0,3})`;
  const patterns = [
    new RegExp(`(?:[Cc]hez|[Rr]ejoindre|[Rr]ejoignez|[Rr]ejoins|[Ii]nt[ée]grer|[Aa]u sein (?:de|d['’])|[Pp]our le compte (?:de|d['’])|[Ll]e groupe|[Ll]a soci[ée]t[ée])\\s+${NAME}`, 'gu'),
    new RegExp(`${NAME}\\s+(?:recrute|recherche|is hiring|cherche|renforce)`, 'gu'),
    new RegExp(`#${NAME}`, 'gu'),
  ];
  const found = [];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const name = m[1].replace(/[.'’-]+$/, '').trim();
      const words = normalize(name).split(' ');
      if (!name || words.every((w) => NOT_COMPANY.has(w)) || NOT_COMPANY.has(words[0]) || name.length > 40) continue;
      found.push(name);
    }
  }
  if (fromDomain) {
    const label = normalize(fromDomain).replace(/ /g, '');
    const same = found.find((n) => { const c = normalize(n).replace(/ /g, ''); return c.includes(label) || label.includes(c); });
    return same || fromDomain;
  }
  return found[0] || '';
}

export function analyzePosting(rawText, { tracks, profile, years = 4, forceTrack = null }) {
  const text = cleanPostingText(rawText);
  const emails = extractEmails(text)
    .map((e) => ({ email: e.email, score: scoreEmail(e.email) }))
    .filter((e) => e.score >= 0)
    .sort((a, b) => b.score - a.score);
  const title = guessTitle(text, tracks);
  const offerTracks = tracks.filter((t) => t.kind === 'offres' && t.enabled);

  // Piste : la meilleure selon les mots-clés, sinon la candidature générale.
  const best = classifyOffer({ title, description: text }, offerTracks);
  let trackId = forceTrack && tracks.some((t) => t.id === forceTrack) ? forceTrack : best?.track;
  if (!trackId) {
    const scored = offerTracks.map((t) => ({ t, r: scoreForTrack({ title, description: text }, t) })).sort((a, b) => b.r.score - a.r.score);
    trackId = scored[0] && scored[0].r.score >= 4 ? scored[0].t.id : 'spontane';
  }
  const track = tracks.find((t) => t.id === trackId);

  const skills = matchSkills(text, trackId);
  const yearsAsked = requiredYears(text);
  const flags = FLAGS.filter((f) => f.re.test(text)).map(({ level, label }) => ({ level, label }));
  if (yearsAsked && years < yearsAsked.min) flags.push({ level: years + 1 < yearsAsked.min ? 'bloquant' : 'attention', label: `${yearsAsked.min} ans d’expérience demandés, tu en as ${years}` });
  if (yearsAsked && yearsAsked.max && years > yearsAsked.max + 2) flags.push({ level: 'attention', label: `Poste pour ${yearsAsked.min} à ${yearsAsked.max} ans d’expérience : tu es au-dessus` });

  // Score global : compétences (70), expérience (15), absence de piège bloquant (15).
  const skillPart = skills.pct == null ? 40 : skills.pct * 0.7;
  const yearsPart = !yearsAsked ? 12 : years >= yearsAsked.min ? 15 : years + 1 >= yearsAsked.min ? 8 : 0;
  const blocking = flags.filter((f) => f.level === 'bloquant');
  const score = Math.max(0, Math.min(100, Math.round(skillPart + yearsPart + (blocking.length ? 0 : 15)) - blocking.length * 20));
  const verdict = blocking.length ? 'faible' : score >= 65 ? 'bon' : score >= 45 ? 'moyen' : 'faible';

  const email = emails[0]?.email || '';
  const domain = email ? registrableDomain(email.split('@')[1]) : '';
  const company = guessCompany(text, domain);
  const city = guessCity(text);
  const draft = email && track ? buildDraft({ track, profile, title, company, email }) : null;

  return {
    ok: true, title, company, city, email, emails: emails.map((e) => e.email), domain,
    track: trackId, trackLabel: track?.label || trackId, keywords: best ? [...best.titleHits, ...best.descHits] : [],
    skills, years: yearsAsked, flags, score, verdict,
    subject: draft?.subject || '', body: draft?.body || '',
    excerpt: text.slice(0, 500),
  };
}

/** Prépare l'objet et le texte du mail avec le modèle de la piste. */
export function buildDraft({ track, profile, title, company, email }) {
  const intitule = title || track.poste;
  const vars = {
    ...profile, poste: track.poste, intitule, entreprise: company || '', ville: '',
    reference: '', au_sein_de: company ? ` au sein de ${company}` : '',
  };
  const tpl = track.kind === 'offres' ? track.template : { subject: 'Candidature : {{intitule}} – {{prenom}} {{nom}}', body: null };
  const subject = renderTemplate(tpl.subject, vars);
  let body = tpl.body ? renderTemplate(tpl.body, vars) : renderTemplate(SPONT_ANSWER, vars);
  const first = firstNameFromEmail(email);
  if (first) body = body.replace(/^Bonjour,/, `Bonjour ${first},`);
  return { subject, body };
}

// Réponse à une annonce quand aucune piste précise ne correspond (CV général).
const SPONT_ANSWER = `Bonjour,

Je vous adresse ma candidature pour le poste de {{intitule}}{{au_sein_de}}.

Ingénieur diplômé d'ESPRIT avec 4 ans d'expérience chez Vermeg, éditeur de logiciels pour la banque et l'assurance, je développe en Java (Spring Boot) et Angular, je conçois des tableaux de bord Power BI et j'automatise des tests (Selenium, Playwright).

{{mobilite}}
Vous trouverez mon CV en pièce jointe. Je suis disponible {{disponibilite}} pour un échange.

Bien cordialement,
{{prenom}} {{nom}}
{{telephone}}
{{linkedin}}`;

/**
 * Crée le brouillon Gmail d'une annonce collée, après les mêmes contrôles que les lancements :
 * exclusions, adresse déjà contactée, entreprise contactée depuis moins de 60 jours, échange déjà dans Gmail.
 * Rien n'est envoyé : le brouillon attend dans Gmail.
 */
export async function createPastedDraft(db, gmail, input) {
  const email = String(input.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) throw new Error('Adresse e-mail invalide');
  const subject = String(input.subject || '').trim();
  const body = String(input.body || '').trim();
  if (!subject || !body) throw new Error('Objet et texte du mail obligatoires');
  const track = getTracks(db).find((t) => t.id === input.track);
  if (!track) throw new Error('Piste inconnue');
  const profile = getProfile(db);
  const settings = getSettings(db);
  const title = String(input.title || track.poste).trim();
  const company = String(input.company || '').trim();
  const domain = registrableDomain(email.split('@')[1]) || '';
  const companyDomain = isGenericDomain(domain) ? null : domain;
  const key = companyKey(company);

  if (isExcluded(db, { email, domain: companyDomain })) throw new Error(`${email} est dans tes exclusions (page Écartées)`);
  if (emailAlreadyUsed(db, email)) throw new Error(`${email} a déjà reçu une candidature : JobPilot ne contacte jamais deux fois la même adresse`);
  if (!input.force) {
    const recent = recentCompanyApplication(db, { domain: companyDomain, key, days: settings.company_cooldown_days });
    if (recent) throw new Error(`Entreprise déjà contactée le ${recent.created_at.slice(0, 10)} (${recent.email}). Coche « Créer quand même » si c'est un autre poste.`);
    const inGmail = await gmail.alreadyInGmail({ email, domain: companyDomain });
    if (inGmail) throw new Error(`Il y a déjà un échange avec ${companyDomain || email} dans Gmail. Coche « Créer quand même » si tu veux quand même un brouillon.`);
  }

  const attachment = cvAttachment(track, profile);
  if (!attachment) throw new Error(`CV manquant pour la piste ${track.label} (page Pistes et CV)`);
  const excerpt = String(input.excerpt || '').slice(0, 1000);
  const externalId = crypto.createHash('sha1').update(`${email}|${excerpt}`).digest('hex').slice(0, 16);

  // Réservation de l'adresse AVANT le brouillon : la contrainte UNIQUE empêche tout doublon.
  const appId = db.prepare(`INSERT INTO applications (company, type, email, domain, proof_url, proof_excerpt, subject, status, created_at, track, company_key, cv_name, country)
                            VALUES (?, 'offre', ?, ?, '', ?, ?, 'création', ?, ?, ?, ?, ?)`)
    .run(company || title, email, domain, `Annonce collée : ${excerpt.slice(0, 300)}`, subject, now(), track.id, key, attachment.filename, input.country || 'FR').lastInsertRowid;
  let draft;
  try {
    draft = await gmail.createDraft({ to: email, subject, body, attachment });
  } catch (err) {
    db.prepare('DELETE FROM applications WHERE id = ?').run(appId);
    throw err;
  }
  const offer = db.prepare(`INSERT OR IGNORE INTO offers (source, external_id, track, score, keywords, title, company, company_key, city, contract, url, apply_url, email, excerpt, status, reason, application_id, published_at, created_at, run_id)
                            VALUES ('annonce collée', ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', ?, ?, 'brouillon', ?, ?, NULL, ?, NULL)`)
    .run(externalId, track.id, Number(input.score) || null, String(input.keywords || ''), title, company, key, String(input.city || ''),
      email, excerpt, input.verdict ? `Correspondance ${input.score} % (${input.verdict})` : null, appId, now());
  db.prepare("UPDATE applications SET gmail_draft_id = ?, gmail_message_id = ?, status = 'brouillon', offer_id = ? WHERE id = ?")
    .run(draft.id, draft.messageId, offer.changes ? offer.lastInsertRowid : null, appId);
  return { ok: true, draftId: draft.id, email, track: track.label, cv: attachment.filename };
}
