// Lecture du site d'une entreprise : on vérifie qu'il est officiel, puis on y cherche une adresse.
import * as cheerio from 'cheerio';
import { fetchText, sleep } from './http.js';
import {
  registrableDomain, extractEmails, decodeCfEmail, textHasSiren, textHasName, domainMatchesName, nameTokens, normalize,
} from './emails.js';
import { detectAts } from './ats.js';
import { countryOf } from './countries.js';

/** Le texte contient-il ce code postal (« 75008 » ou « 75 008 ») ? */
export function textHasPostalCode(text, cp) {
  if (!/^\d{5}$/.test(cp || '')) return false;
  return new RegExp(`(?<!\\d)${cp.slice(0, 2)}[\\s\\u00a0]?${cp.slice(2)}(?!\\d)`).test(text);
}

// Pages où se trouvent les adresses. Les mentions légales sont souvent la seule source.
// (Belgique néerlandophone : vacatures, werken bij ; Luxembourg/Allemagne : impressum, kontakt.)
const INTERESTING = /(mentions?[-_ ]?l[eé]gales?|legal|imprint|impressum|disclaimer|contact|kontakt|nous[-_ ]?contacter|recrut|carri[eè]re|career|jobs?\b|emploi|vacature|werken|rejoi|join|candidat|talent|qui[-_ ]?sommes|a[-_ ]?propos|about|over[-_ ]?ons|cgu|cgv)/i;
const GUESSED_PATHS = ['/mentions-legales', '/mentions-legales/', '/contact', '/contact/', '/recrutement', '/carrieres', '/nous-rejoindre'];
const MAX_PAGES = 9;

function priority(url, text) {
  const s = `${url} ${text}`.toLowerCase();
  if (/mention|legal|imprint/.test(s)) return 0;
  if (/recrut|carri|career|job|emploi|rejoi|join|candidat|talent/.test(s)) return 1;
  if (/contact/.test(s)) return 2;
  return 3;
}

async function loadHome(domain) {
  for (const base of [`https://${domain}`, `https://www.${domain}`, `http://www.${domain}`]) {
    const res = await fetchText(base + '/');
    if (res.ok && res.text.trim()) return res;
  }
  return null;
}

/** Lit une page et renvoie son texte, et les adresses trouvées (texte, mailto, Cloudflare, JSON-LD). */
export function readPage(html, url) {
  const $ = cheerio.load(html);
  const emails = [];

  $('[data-cfemail]').each((_, el) => {
    const e = decodeCfEmail($(el).attr('data-cfemail') || '');
    if (e.includes('@')) $(el).replaceWith(e);
  });
  $('a[href^="/cdn-cgi/l/email-protection#"]').each((_, el) => {
    const e = decodeCfEmail(($(el).attr('href') || '').split('#')[1] || '');
    if (e.includes('@')) $(el).replaceWith(e);
  });
  $('a[href^="mailto:"]').each((_, el) => {
    const raw = decodeURIComponent(($(el).attr('href') || '').slice(7).split('?')[0]).trim();
    const context = $(el).parent().text().replace(/\s+/g, ' ').trim().slice(0, 200);
    for (const f of extractEmails(raw)) emails.push({ email: f.email, excerpt: context || `lien mailto: ${f.email}`, url });
  });
  const jsonLd = $('script[type="application/ld+json"]').map((_, el) => $(el).text()).get().join(' ');

  const links = [];
  $('a[href]').each((_, el) => {
    links.push({ href: $(el).attr('href'), text: $(el).text().trim().slice(0, 80) });
  });
  // Les outils de recrutement sont parfois intégrés en iframe ou en script.
  $('iframe[src], script[src]').each((_, el) => { links.push({ href: $(el).attr('src'), text: '', embed: true }); });

  $('script, style, noscript, svg').remove();
  const text = $('body').text().replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');
  for (const f of extractEmails(`${text}\n${jsonLd}`)) emails.push({ ...f, url });

  return { text, emails, links, title: $('title').text().trim() };
}

/**
 * Vérifie qu'un domaine est le site officiel de l'entreprise et y cherche des adresses.
 * @returns {Promise<null | {domain, website, proof, emails}>} null si le site n'est pas officiel
 */
export async function inspectSite(domain, company) {
  const home = await loadHome(domain);
  if (!home) return null;

  const finalDomain = registrableDomain(new URL(home.url).hostname) || domain;
  const origin = new URL(home.url).origin;
  const pages = [{ url: home.url, html: home.text }];

  const first = readPage(home.text, home.url);
  const queue = [];
  const seen = new Set([home.url.replace(/\/$/, '')]);
  for (const l of first.links) {
    if (l.embed) continue;
    let abs;
    try { abs = new URL(l.href, home.url); } catch { continue; }
    if (!/^https?:$/.test(abs.protocol)) continue;
    if (registrableDomain(abs.hostname) !== finalDomain) continue;
    abs.hash = '';
    const key = abs.href.replace(/\/$/, '');
    if (seen.has(key) || !INTERESTING.test(`${abs.pathname} ${l.text}`)) continue;
    if (/\.(pdf|jpe?g|png|docx?|zip)$/i.test(abs.pathname)) continue;
    seen.add(key);
    queue.push({ url: abs.href, p: priority(abs.pathname, l.text) });
  }
  for (const p of GUESSED_PATHS) {
    const key = (origin + p).replace(/\/$/, '');
    if (!seen.has(key)) { seen.add(key); queue.push({ url: origin + p, p: priority(p, '') + 0.5 }); }
  }
  queue.sort((a, b) => a.p - b.p);

  const results = [{ ...first, url: home.url }];
  let fetched = 1;
  for (const item of queue) {
    if (fetched >= MAX_PAGES) break;
    await sleep(400);
    const res = await fetchText(item.url);
    fetched++;
    if (!res.ok || registrableDomain(new URL(res.url).hostname) !== finalDomain) continue;
    pages.push({ url: res.url, html: res.text });
    results.push({ ...readPage(res.text, res.url), url: res.url });
  }

  // Preuve que le site est officiel : le SIREN écrit sur le site (le plus sûr),
  // sinon le nom de l'entreprise sur le site ET dans le nom de domaine ET un code postal de l'entreprise
  // (sans ce dernier, « TENOR » serait pris pour tenor.com, le site de GIF).
  let proof = null;
  for (const r of results) {
    if (textHasSiren(r.text, company.siren)) {
      proof = { kind: 'siren', url: r.url, label: `SIREN ${company.siren} écrit sur ${r.url}` };
      break;
    }
  }
  if (!proof && domainMatchesName(finalDomain, company.name, company.sigle)) {
    const r = results.find((x) => textHasName(`${x.title}\n${x.text}`, company.name));
    const cp = r && results.map((x) => ({ x, cp: (company.postalCodes || []).find((c) => textHasPostalCode(x.text, c)) })).find((y) => y.cp);
    if (r && cp) proof = { kind: 'nom', url: r.url, label: `Nom « ${company.name} » sur ${r.url}, domaine ${finalDomain}, code postal ${cp.cp} sur ${cp.x.url}` };
  }
  // Hors de France : le site vient d'OpenStreetMap (lié à l'entreprise par la communauté OSM).
  // On exige en plus le nom de l'entreprise sur le site ou dans le domaine, et on note le n° légal du pays s'il est écrit.
  // Site trouvé par recherche web : on ne connaît pas le nom exact de l'entreprise, alors le site
  // doit lui-même montrer qu'il est celui d'une entreprise informatique du pays visé.
  if (!proof && company.webOnly && (finalDomain === company.knownDomain || domain === company.knownDomain)) {
    const all = results.map((x) => `${x.title}\n${x.text}`).join('\n');
    const C = countryOf(company.country);
    const itWords = (all.match(/informatique|logiciel|software|d[ée]veloppement|digital|num[ée]rique|ESN|SSII|IT services|consulting|data|cloud|web/gi) || []).length;
    const inCountryText = C.cityPattern.test(all) || (C.legalId && C.legalId.test(all));
    if (itWords >= 5 && inCountryText) {
      proof = { kind: 'web', url: results[0].url, label: `Site trouvé par recherche web : entreprise informatique (${itWords} mentions) située en ${C.label}` };
    }
    if (!proof) return null;
  }
  if (!proof && company.knownDomain && (finalDomain === company.knownDomain || domain === company.knownDomain)) {
    const named = results.find((x) => textHasName(`${x.title}\n${x.text}`, company.name));
    // Le lien site ↔ entreprise vient déjà d'OSM : le premier mot du nom dans le domaine suffit (ex. « Tik » → tik.tn).
    const first = nameTokens(company.name)[0] || normalize(company.name).split(' ')[0] || '';
    const label = finalDomain.split('.')[0].replace(/-/g, '');
    const firstInDomain = first.length >= 3 && label.startsWith(first);
    // Redirection vers un autre domaine (domaine à vendre, page de parking…) : le nom doit être sur le site.
    const redirected = finalDomain !== company.knownDomain;
    if (named || (!redirected && (firstInDomain || domainMatchesName(finalDomain, company.name, company.sigle)))) {
      const legalRe = company.country ? countryOf(company.country).legalId : null;
      const legal = legalRe && results.find((x) => legalRe.test(x.text));
      proof = { kind: 'osm', url: (named || results[0]).url, label: `Site indiqué dans ${company.knownSource || 'OpenStreetMap'} pour « ${company.name} »${named ? ', nom écrit sur le site' : ', nom dans le domaine'}${legal ? `, n° d’entreprise sur ${legal.url}` : ''}` };
    }
  }
  if (!proof) return null;

  const emails = [];
  const seenEmails = new Set();
  for (const r of results) {
    for (const e of r.emails) {
      if (seenEmails.has(e.email)) continue;
      seenEmails.add(e.email);
      emails.push(e);
    }
  }
  const ats = detectAts(results.flatMap((r) => r.links.map((l) => l.href || '')));
  // Texte du site (pour repérer la spécialité de l'entreprise : data, développement, test…).
  const text = results.map((r) => `${r.title}\n${r.text}`).join('\n').slice(0, 300_000);
  return { domain: finalDomain, website: origin, proof, emails, pagesRead: results.length, ats, text };
}
