// Fonctions pures (sans réseau) : extraction et choix des adresses, comparaison de noms.
// C'est ce code, pas une IA, qui décide si une adresse est gardée.

const TWO_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'com.au', 'co.jp', 'com.br', 'com.tn', 'co.ma', 'com.es', 'co.nz',
  'gouv.fr', 'asso.fr', 'com.fr', 'co.in', 'com.mx', 'com.tr', 'co.za',
]);

export function registrableDomain(host = '') {
  const h = host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  const parts = h.split('.');
  if (parts.length < 2) return null;
  const last2 = parts.slice(-2).join('.');
  if (TWO_LEVEL_SUFFIXES.has(last2) && parts.length >= 3) return parts.slice(-3).join('.');
  return last2;
}

export function normalize(s = '') {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' et ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const LEGAL_WORDS = new Set([
  'sas', 'sasu', 'sarl', 'sa', 'eurl', 'sci', 'snc', 'scop', 'selarl', 'groupe', 'group', 'holding',
  'france', 'societe', 'ste', 'et', 'de', 'des', 'du', 'la', 'le', 'les', 'l', 'd', 'the', 'and',
]);

/** Mots significatifs du nom (formes juridiques et petits mots retirés). */
export function nameTokens(name) {
  return normalize(name).split(' ').filter((w) => w.length >= 3 && !LEGAL_WORDS.has(w));
}

/** Le domaine ressemble-t-il au nom de l'entreprise ? (ex. « IT BUBBLY » → itbubbly.com) */
export function domainMatchesName(domain, name, sigle) {
  const label = (domain || '').split('.')[0].replace(/-/g, '');
  if (!label) return false;
  const tokens = nameTokens(name);
  const compact = tokens.join('');
  if (compact.length >= 3 && (label.includes(compact) || compact.includes(label) && label.length >= 4)) return true;
  if (sigle) {
    const s = normalize(sigle).replace(/ /g, '');
    if (s.length >= 3 && label.includes(s)) return true;
  }
  return tokens.some((t) => t.length >= 4 && label.includes(t));
}

/** Le texte contient-il le SIREN (aussi dans un SIRET ou un n° de TVA, avec espaces ou points) ? */
export function textHasSiren(text, siren) {
  if (!/^\d{9}$/.test(siren || '')) return false;
  const pattern = siren.split('').join('[\\s.\\u00a0\\u202f-]?');
  // SIREN seul ou en début de SIRET, ou dans un n° de TVA « FR 12 803619675 ».
  return new RegExp(`(?<!\\d)${pattern}|FR\\s?[0-9A-Z]{2}\\s?${pattern}`, 'i').test(text);
}

/** Le texte contient-il le nom complet de l'entreprise ? */
export function textHasName(text, name) {
  const tokens = nameTokens(name);
  if (!tokens.length) return false;
  const phrase = ` ${tokens.join(' ')} `;
  return ` ${normalize(text)} `.includes(phrase);
}

/** Décode les adresses protégées par Cloudflare (data-cfemail), très courantes sur les sites français. */
export function decodeCfEmail(hex) {
  try {
    const key = parseInt(hex.slice(0, 2), 16);
    let out = '';
    for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
    return out;
  } catch {
    return '';
  }
}

/** Remet en forme les adresses écrites « contact [at] societe [point] fr ». */
export function deobfuscate(text) {
  return text
    .replace(/\s*(?:\[|\(|\{)\s*(?:at|arobase|@)\s*(?:\]|\)|\})\s*/gi, '@')
    .replace(/\s+(?:at|arobase)\s+(?=[a-z0-9-]+\s*(?:\[|\(|\{)?\s*(?:dot|point)\b)/gi, '@')
    .replace(/\s*(?:\[|\(|\{)\s*(?:dot|point)\s*(?:\]|\)|\})\s*/gi, '.')
    .replace(/(@[a-z0-9-]+)\s+(?:dot|point)\s+([a-z]{2,6})\b/gi, '$1.$2');
}

const EMAIL_RE = /[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,12}/gi;
const KNOWN_TLDS = ['fr', 'com', 'net', 'org', 'eu', 'io', 'co', 'tech', 'info', 'biz', 'paris', 'consulting',
  'group', 'digital', 'solutions', 'services', 'cloud', 'ai', 'app', 'dev', 'it', 'de', 'be', 'ch', 'lu', 'uk',
  'es', 'tn', 'ma', 'ca', 'us', 'nl', 'pro', 'agency', 'partners', 'systems', 'software', 'expert', 'work',
  'jobs', 'careers', 'fund', 'finance', 'bzh', 'alsace', 'corsica', 'immo', 'tel', 'me', 'tv', 'one'];

/**
 * Corrige une adresse collée au mot suivant dans la page :
 * « contact@societe.frDirecteur » est lu « contact@societe.frdirecteur » → « contact@societe.fr ».
 */
export function fixGluedTld(email) {
  const at = email.lastIndexOf('@');
  const labels = email.slice(at + 1).split('.');
  const tld = labels[labels.length - 1];
  if (KNOWN_TLDS.includes(tld)) return email;
  const prefix = KNOWN_TLDS.filter((t) => tld.startsWith(t)).sort((a, b) => b.length - a.length)[0];
  if (prefix && labels.length >= 2) {
    labels[labels.length - 1] = prefix;
    return `${email.slice(0, at + 1)}${labels.join('.')}`;
  }
  // TLD inconnu mais plausible (2 à 6 lettres) : on garde ; sinon on rejette.
  return tld.length <= 6 ? email : null;
}

const FILE_EXT =/\.(png|jpe?g|gif|svg|webp|avif|css|js|ico|pdf|mp4|woff2?)$/i;

/**
 * Trouve les adresses dans un texte, avec un extrait autour de chacune (la preuve).
 * @returns {{email:string, excerpt:string}[]}
 */
export function extractEmails(text) {
  const clean = deobfuscate(text.replace(/ /g, ' '));
  const found = new Map();
  for (const m of clean.matchAll(EMAIL_RE)) {
    const email = fixGluedTld(m[0].toLowerCase().replace(/^mailto:/, ''));
    if (!email) continue;
    if (FILE_EXT.test(email) || found.has(email)) continue;
    const start = Math.max(0, m.index - 80);
    const excerpt = clean.slice(start, m.index + m[0].length + 80).replace(/\s+/g, ' ').trim();
    found.set(email, { email, excerpt });
  }
  return [...found.values()];
}

// Adresses à ne jamais utiliser pour une candidature.
const BAD_LOCAL = /^(no-?reply|ne-?pas-?repondre|donotreply|dpo|rgpd|gdpr|privacy|cnil|donnees|data-?protection|abuse|postmaster|webmaster|hostmaster|admin$|root$|news|actu|events?$|compta|comptabilite|factur|billing|invoice|accounting|paiement|legal|juridique|support|hotline|helpdesk|sav|presse|press|media|marketing|newsletter|unsubscribe|wordpress)/i;
// Adresses d'exemple recopiées dans un formulaire (« votre@email.fr »).
const PLACEHOLDER_LOCAL = /^(test|exemple|example|email|mail|votre|votremail|vous|nom|prenom|nom\.prenom|prenom\.nom|john\.doe|jean\.dupont|user|username|name|xxx)$/i;
// Domaines d'exemple ou de parking (« office@domainname.de »).
export const PLACEHOLDER_DOMAIN = /^(domainname|domain|example|exemple|yourdomain|votredomaine|yoursite|monsite|sedoparking|parkingcrew|dan|afternic|hugedomains)\./i;
const RECRUIT_LOCAL = /(recrut|recrue|rh$|^rh|hr$|^hr|drh|job|career|carriere|candidat|talent|emploi|staffing|sourcing|cv)/i;
const CONTACT_LOCAL = /^(contact|info|infos|hello|bonjour|accueil|commercial|business|direction|team|equipe|office|paris|lyon|agence)/i;

/** Score d'une adresse : plus c'est haut, mieux c'est. -1 = à rejeter. */
export function scoreEmail(email) {
  const [local] = email.split('@');
  if (BAD_LOCAL.test(local) || PLACEHOLDER_LOCAL.test(local)) return -1;
  // Adresses « vie privée » même au milieu (acces-cnil@, exercice-rgpd@, data.privacy@…).
  if (/cnil|rgpd|gdpr|privacy|dpo\b|donnees-?perso|data-?protection|unsubscribe|desinscri|marketing|newsletter|press|billing|factur/i.test(local)) return -1;
  if (RECRUIT_LOCAL.test(local)) return 3;
  if (CONTACT_LOCAL.test(local)) return 2;
  if (/^[a-z]+[.-][a-z]+$/.test(local)) return 1; // prenom.nom : une vraie personne
  return 0.5;
}

/**
 * Choisit la meilleure adresse parmi celles trouvées sur le site officiel.
 * Règle : l'adresse doit être sur le domaine du site (ou un domaine au nom de l'entreprise).
 */
export function pickBestEmail(found, { domain, name, sigle }) {
  const ok = found
    .map((f) => {
      const emailDomain = registrableDomain(f.email.split('@')[1]);
      const sameDomain = emailDomain === domain;
      const namedDomain = !sameDomain && domainMatchesName(emailDomain, name, sigle);
      return { ...f, emailDomain, score: scoreEmail(f.email), sameDomain, namedDomain };
    })
    .filter((f) => f.score >= 0 && (f.sameDomain || f.namedDomain) && !PLACEHOLDER_DOMAIN.test(f.emailDomain || ''))
    .sort((a, b) => b.score - a.score || Number(b.sameDomain) - Number(a.sameDomain) || a.email.length - b.email.length);
  return ok[0] || null;
}
