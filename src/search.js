// Trouver le site officiel sans API payante :
//  1. deviner le domaine à partir du nom (easyvista.com, easyvista.fr…)
//  2. recherche DuckDuckGo (version HTML), lente, avec pause si DuckDuckGo bloque.
// Le domaine trouvé n'est qu'un candidat : site.js vérifie ensuite qu'il est officiel.
import * as cheerio from 'cheerio';
import { fetchText, sleep } from './http.js';
import { registrableDomain, nameTokens, normalize } from './emails.js';

// Annuaires, réseaux sociaux, sites d'emploi : jamais le site officiel d'une entreprise.
export const NOT_OFFICIAL = [
  'societe.com', 'pappers.fr', 'infogreffe.fr', 'verif.com', 'manageo.fr', 'societeinfo.com',
  'data.gouv.fr', 'gouv.fr', 'insee.fr', 'lefigaro.fr', 'figaro.fr', 'kompass.com', 'pagesjaunes.fr',
  'linkedin.com', 'facebook.com', 'instagram.com', 'twitter.com', 'x.com', 'youtube.com', 'tiktok.com',
  'indeed.com', 'indeed.fr', 'welcometothejungle.com', 'glassdoor.fr', 'glassdoor.com', 'hellowork.com',
  'francetravail.fr', 'pole-emploi.fr', 'apec.fr', 'monster.fr', 'jobteaser.com', 'free-work.com',
  'malt.fr', 'wikipedia.org', 'mappy.com', 'google.com', 'bing.com', 'microsoft.com', 'duckduckgo.com',
  'corporama.com', 'dnb.com', 'b-reputation.com', 'score3.fr', 'entreprise.pro', 'annuaire-entreprises.fr',
  'bodacc.fr', 'societe.ninja', 'rubypayeur.com', 'trustpilot.com', 'zoominfo.com', 'crunchbase.com',
  'rocketreach.co', 'lusha.com', 'pinterest.com', 'github.com', 'medium.com', 'scribd.com',
  'jobijoba.com', 'optioncarriere.com', 'cadremploi.fr', 'regionsjob.com', 'meteojob.com',
  'chooseyourboss.com', 'imdb.com', 'justwatch.com', 'amazon.fr', 'amazon.com', 'leboncoin.fr',
  'annuaire.laposte.fr', 'infonet.fr', 'entreprises.lefigaro.fr', 'lesechos.fr', 'societe-ninja.fr',
  'pagespro.com', 'hoodspot.fr', 'cylex-locale.fr', 'tupalo.com', 'yelp.fr', 'waze.com',
];

export function isDirectory(domain) {
  return NOT_OFFICIAL.some((d) => domain === d || domain.endsWith('.' + d));
}

/** Domaines plausibles d'après le nom : « SOA PEOPLE SAS » → soapeople.com, soa-people.fr… */
export function guessDomains(company) {
  const tokens = nameTokens(company.name);
  const all = normalize(company.name).split(' ').filter(Boolean);
  const bases = new Set();
  if (tokens.length) {
    bases.add(tokens.join(''));
    if (tokens.length > 1) bases.add(tokens.join('-'));
    if (tokens.length > 2) bases.add(tokens.slice(0, 2).join(''));
  }
  if (company.sigle) bases.add(normalize(company.sigle).replace(/ /g, ''));
  if (all.length && all.join('') !== tokens.join('')) bases.add(all.filter((w) => !['sas', 'sasu', 'sarl', 'sa', 'eurl'].includes(w)).join(''));
  const out = [];
  for (const b of bases) {
    if (b.length < 3 || b.length > 40) continue;
    for (const tld of ['fr', 'com']) out.push(`${b}.${tld}`);
  }
  return out.slice(0, 6);
}

let ddgBlockedUntil = 0;
let lastSearch = 0;

async function politeWait() {
  // Une recherche toutes les 7 s au plus, pour ne pas être bloqué.
  const wait = lastSearch + 7000 - Date.now();
  if (wait > 0) await sleep(wait);
  lastSearch = Date.now();
}

export function parseDdg(html) {
  const $ = cheerio.load(html);
  const urls = [];
  $('a.result__a, a.result-link').each((_, a) => {
    let href = $(a).attr('href') || '';
    const m = href.match(/[?&]uddg=([^&]+)/);
    if (m) href = decodeURIComponent(m[1]);
    if (/^https?:\/\//.test(href)) urls.push(href);
  });
  return urls;
}

export function parseBing(html) {
  const $ = cheerio.load(html);
  const urls = [];
  $('li.b_algo h2 a, li.b_algo a.tilk').each((_, a) => {
    let href = ($(a).attr('href') || '').replace(/&amp;/g, '&');
    const m = href.match(/[?&]u=a1([^&]+)/);
    if (m) {
      try { href = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { /* ignore */ }
    }
    if (/^https?:\/\//.test(href) && !urls.includes(href)) urls.push(href);
  });
  return urls;
}

/** Résultats DuckDuckGo avec leur titre : [{ url, title }]. */
export function parseDdgDetailed(html) {
  const $ = cheerio.load(html);
  const out = [];
  $('a.result__a, a.result-link').each((_, a) => {
    let href = $(a).attr('href') || '';
    const m = href.match(/[?&]uddg=([^&]+)/);
    if (m) href = decodeURIComponent(m[1]);
    if (/^https?:\/\//.test(href)) out.push({ url: href, title: $(a).text().trim() });
  });
  return out;
}

async function ddgRaw(query) {
  if (Date.now() < ddgBlockedUntil) return null;
  await politeWait();
  const res = await fetchText('https://html.duckduckgo.com/html/', {
    method: 'POST',
    body: new URLSearchParams({ q: query, kl: 'fr-fr' }),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (!res.ok || res.status === 202 || /anomaly-modal|challenge-form/i.test(res.text)) {
    ddgBlockedUntil = Date.now() + 15 * 60 * 1000; // pause de 15 min
    return null;
  }
  return res.text;
}

async function ddg(query) {
  const html = await ddgRaw(query);
  return html === null ? null : parseDdg(html);
}

/** Recherche web avec titres ; null si DuckDuckGo est en pause. */
export async function webSearchDetailed(query) {
  const html = await ddgRaw(query);
  return html === null ? null : parseDdgDetailed(html);
}

// Bing et Mojeek bloquent les robots ; seul DuckDuckGo tolère quelques recherches lentes.
export async function webSearch(query) {
  return (await ddg(query)) || [];
}

export const searchStatus = () => ({ ddgPausedUntil: ddgBlockedUntil > Date.now() ? new Date(ddgBlockedUntil).toISOString() : null });

function domainsFrom(urls) {
  const out = [];
  for (const u of urls) {
    let host;
    try { host = new URL(u).hostname.toLowerCase(); } catch { continue; }
    const d = registrableDomain(host);
    if (d && !isDirectory(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * Renvoie les domaines candidats dans l'ordre où les essayer.
 * Les domaines devinés viennent d'abord (gratuits et rapides), la recherche web ensuite.
 */
export async function* candidateDomains(company) {
  const tried = new Set();
  for (const d of guessDomains(company)) {
    tried.add(d);
    yield { domain: d, source: 'deviné' };
  }
  for (const q of [`"${company.name}" ${company.siren}`, `"${company.name}" ${company.city || ''}`]) {
    const found = domainsFrom(await webSearch(q));
    for (const d of found.slice(0, 4)) {
      if (tried.has(d)) continue;
      tried.add(d);
      yield { domain: d, source: 'recherche web' };
    }
  }
}
