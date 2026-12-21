// L'agent : chaque piste jusqu'à son quota du jour.
//  1. Offres d'emploi (France Travail, puis outils de recrutement des ESN déjà visitées) → pistes BI/Data, Full Stack, QA
//  2. Candidatures spontanées aux ESN et cabinets → piste spontanée
// Il crée des brouillons Gmail avec le bon CV. Il n'envoie jamais rien.
import fs from 'node:fs';
import { searchCompanies, headcountLabel } from './companies.js';
import { candidateDomains } from './search.js';
import { inspectSite } from './site.js';
import { pickBestEmail, registrableDomain } from './emails.js';
import { renderTemplate } from './template.js';
import { classifyOffer, siteSpecialties } from './tracks.js';
import { searchOffers, offersAvailable } from './francetravail.js';
import { searchLaBonneBoite } from './labonneboite.js';
import { fetchAtsOffers } from './ats.js';
import { searchAdzuna, searchJooble, fetchRemoteOffers, isFresh, ADZUNA_COUNTRIES, JOOBLE_COUNTRIES } from './boards.js';
import { countryOf, inCountry } from './countries.js';
import { osmCompanies } from './osm.js';
import { listCompanies } from './lists.js';
import { wikidataCompanies, webSearchCompanies } from './discover.js';
import {
  getSettings, getProfile, getTemplates, getTracks, getKv, setKv, isExcluded, alreadyApplied, emailAlreadyUsed,
  recentCompanyApplication, isGenericDomain, companyKey, startOfTodayParis, now,
} from './db.js';
import { cvPath } from './config.js';

const MAX_DOMAINS_PER_COMPANY = 7;
const ATS_COMPANIES_PER_RUN = 40;

/**
 * Cherche le site officiel d'une entreprise et la meilleure adresse qui y est écrite.
 * @returns {Promise<{status:'found'|'no_site'|'no_email', site?, email?, reason?}>}
 */
const PROOF_LABEL = { siren: 'SIREN trouvé', nom: 'nom + domaine + code postal', osm: 'site indiqué, vérifié', web: 'entreprise informatique du pays, vérifiée sur son site' };

export async function findOfficialContact(company, log = () => {}) {
  let tried = 0;
  // Hors de France, le site est connu (OpenStreetMap) : on ne cherche pas ailleurs.
  const candidates = company.knownDomain ? (async function* one() { yield { domain: company.knownDomain, source: company.knownSource || 'OpenStreetMap' }; }()) : candidateDomains(company);
  for await (const { domain, source } of candidates) {
    if (++tried > MAX_DOMAINS_PER_COMPANY) break;
    const site = await inspectSite(domain, company);
    if (!site) continue;
    log(`site officiel : ${site.website} (${PROOF_LABEL[site.proof.kind] || site.proof.kind}, ${source})${site.ats ? `, offres sur ${site.ats.kind}` : ''}`);
    let email = pickBestEmail(site.emails, { domain: site.domain, name: company.name, sigle: company.sigle });
    // Adresse indiquée dans OpenStreetMap, acceptée seulement si elle est sur le domaine du site vérifié.
    if (!email && company.osmEmail) {
      email = pickBestEmail([{ email: company.osmEmail, excerpt: `adresse indiquée pour « ${company.name} » dans OpenStreetMap`, url: `https://www.openstreetmap.org/${company.siren.replace(/^osm:/, '')}` }], { domain: site.domain, name: company.name, sigle: company.sigle });
    }
    if (!email) {
      return { status: 'no_email', site, reason: site.emails.length ? `adresses écartées : ${site.emails.map((e) => e.email).join(', ')}` : `aucune adresse sur ${site.pagesRead} pages lues` };
    }
    return { status: 'found', site, email };
  }
  return { status: 'no_site', reason: company.knownDomain ? `le site ${company.knownDomain} ne correspond pas à « ${company.name} » ou ne répond pas` : `${tried} domaines essayés, aucun avec le SIREN ou le nom` };
}

let current = null; // exécution en cours (une seule à la fois)
export const currentRun = () => current;
export function stopRun() {
  if (current) current.stopRequested = true;
}

/** « Développeur Java H/F » → « Développeur Java » */
export const cleanTitle = (t) => (t || '').replace(/\(?\s*\b[hf]\s*\/\s*[hf]\b\s*\)?/gi, '').replace(/\s*[-–]\s*$/, '').replace(/\s{2,}/g, ' ').trim();

export function cvAttachment(track, profile) {
  const file = cvPath(track.id);
  if (!fs.existsSync(file)) return null;
  const filename = `CV ${profile.prenom} ${profile.nom}${track.id === 'spontane' ? '' : ` - ${track.label.replace(/\//g, '-')}`}.pdf`.replace(/\s+/g, ' ').trim();
  return { filename, content: fs.readFileSync(file), mimeType: 'application/pdf' };
}

/** Nombre d'éléments déjà comptés aujourd'hui pour cette piste (pour le quota quotidien). */
export function usedToday(db, trackId, country = null) {
  const since = startOfTodayParis();
  const cc = country ? " AND COALESCE(country, 'FR') = @country" : '';
  if (trackId === 'spontane') {
    return db.prepare(`SELECT COUNT(*) n FROM applications WHERE track = 'spontane' AND offer_id IS NULL AND status != 'déjà_contacté' AND created_at >= @since${cc}`).get({ since, country }).n;
  }
  // Offres de la piste + candidatures spontanées orientées vers cette piste (sans offre).
  const offers = db.prepare(`SELECT COUNT(*) n FROM offers WHERE track = @track AND status IN ('brouillon', 'à_postuler', 'postulé', 'réponse') AND created_at >= @since${cc}`).get({ track: trackId, since, country }).n;
  const spont = db.prepare(`SELECT COUNT(*) n FROM applications WHERE track = @track AND offer_id IS NULL AND status != 'déjà_contacté' AND created_at >= @since${cc}`).get({ track: trackId, since, country }).n;
  return offers + spont;
}

/**
 * Lance une exécution complète.
 * @param {import('better-sqlite3').Database} db
 * @param {{createDraft: Function, alreadyInGmail: Function}} gmail
 */
export async function runAgent(db, gmail, trigger = 'manuel', { only = null, country = 'FR' } = {}) {
  if (current) throw new Error('Une exécution est déjà en cours');
  const profile = getProfile(db);
  if (!profile.validated) throw new Error('Valide d’abord ton profil (page Profil).');
  const C = countryOf(country);

  const label = [trigger, only, `${C.flag} ${C.label}`].filter(Boolean).join(' · ');
  const runId = db.prepare("INSERT INTO runs (trigger, started_at, status) VALUES (?, ?, 'en_cours')").run(label, now()).lastInsertRowid;
  const logStmt = db.prepare('INSERT INTO run_events (run_id, at, level, message) VALUES (?, ?, ?, ?)');
  const log = (level, message) => logStmt.run(runId, now(), level, message);
  // Recherche ciblée : une seule piste active pour cette exécution, les autres à quota 0.
  const tracks = getTracks(db).map((t) => (only && t.id !== only ? { ...t, enabled: false, quota: 0 } : only ? { ...t, enabled: true } : t));
  const ctx = {
    db, gmail, runId, log, profile, tracks, only, country: C.code,
    settings: getSettings(db),
    templates: getTemplates(db),
    // Lancement manuel : une série complète à chaque clic (le quota vaut pour cette exécution).
    // Lancement planifié : le quota vaut pour la journée, par pays.
    used: Object.fromEntries(tracks.map((t) => [t.id, trigger === 'manuel' ? 0 : usedToday(db, t.id, C.code)])),
  };
  ctx.remaining = (t) => Math.max(0, t.quota - ctx.used[t.id]);

  current = { runId, trigger, startedAt: now(), checked: 0, drafts: 0, toApply: 0, stopRequested: false, step: 'démarrage', used: ctx.used, quotas: Object.fromEntries(tracks.map((t) => [t.id, t.quota])) };
  const bump = () => db.prepare('UPDATE runs SET companies_checked = ?, drafts_created = ? WHERE id = ?').run(current.checked, current.drafts, runId);
  ctx.bump = bump;

  try {
    log('info', trigger === 'manuel'
      ? `${C.flag} ${C.label} · Début (manuel${only ? ', recherche ciblée' : ''}) : objectif de cette exécution ${tracks.filter((t) => t.enabled).map((t) => `${t.label} ${t.quota}`).join(' · ')}.`
      : `${C.flag} ${C.label} · Début (planifié). Déjà fait aujourd’hui : ${tracks.map((t) => `${t.label} ${ctx.used[t.id]}/${t.quota}`).join(' · ')}.`);

    const offerTracks = tracks.filter((t) => t.kind === 'offres' && t.enabled);
    const usable = offerTracks.filter((t) => {
      if (!fs.existsSync(cvPath(t.id))) { log('error', `${t.label} : CV manquant (page Pistes), piste ignorée.`); return false; }
      return true;
    });
    const ft = getKv(db, 'francetravail', { client_id: '', client_secret: '' });
    ctx.ft = ft.client_id && ft.client_secret ? ft : null;
    if (tracks.every((t) => !t.enabled || ctx.remaining(t) <= 0)) {
      log('info', 'Les quotas du jour sont déjà atteints pour toutes les pistes : rien à faire. Pour en faire plus aujourd’hui, augmente les quotas dans « Pistes et CV ».');
    }

    // 1. Offres France Travail (France seulement, si l'API est accordée) : brouillon si l'offre donne un e-mail.
    if (C.code === 'FR' && usable.some((t) => ctx.remaining(t) > 0)) {
      if (!ctx.ft) log('info', 'France Travail n’est pas configuré (page Réglages).');
      else if (await offersAvailable(ctx.ft)) await francetravailPhase(ctx, usable, ctx.ft);
      else log('info', 'Offres France Travail : l’API « Offres d’emploi v2 » n’est pas accordée à ton application (elle se demande désormais par formulaire). Les offres viennent des sites carrières des ESN.');
    }

    // 1 bis. Sites d'offres (Adzuna, Jooble, télétravail) : offres publiées depuis peu, avant le spontané.
    if (!current.stopRequested && usable.some((t) => ctx.remaining(t) > 0)) await boardsPhase(ctx, usable);

    // 2. ESN et entreprises avec une adresse vérifiée : si l'une a une offre ouverte qui correspond à une piste,
    //    le brouillon répond à l'offre avec le CV de la piste ; sinon, candidature spontanée avec le CV général.
    const sp = tracks.find((t) => t.id === 'spontane');
    const offersLeft = usable.some((t) => ctx.remaining(t) > 0);
    if (!current.stopRequested && (sp.enabled || (only && offersLeft))) {
      if (only && only !== 'spontane') {
        log('info', `Recherche ciblée ${tracks.find((t) => t.id === only).label} : je visite les ESN et je garde celles qui ont une offre ouverte ou une spécialité ${tracks.find((t) => t.id === only).label} sur leur site.`);
      } else if (ctx.remaining(sp) <= 0) {
        log('info', `Candidatures spontanées : quota du jour atteint (${ctx.used.spontane}/${sp.quota}). ${offersLeft ? 'Je cherche quand même des ESN avec une offre ouverte en BI/Data, Full Stack ou QA.' : 'Augmente-le dans « Pistes et CV » pour en faire plus aujourd’hui.'}`);
      }
      if (ctx.remaining(sp) > 0 && !fs.existsSync(cvPath('spontane'))) log('error', 'Candidature spontanée : CV manquant (page Pistes), piste ignorée.');
      else if (ctx.remaining(sp) > 0 || offersLeft) await spontaneousPhase(ctx, sp);
    }

    // 3. Autres offres des sites carrières (sans e-mail) → « À postuler toi-même ».
    if (!current.stopRequested && usable.some((t) => ctx.remaining(t) > 0)) await atsPhase(ctx, usable);

    const status = current.stopRequested ? 'arrêté' : 'terminé';
    db.prepare('UPDATE runs SET finished_at = ?, status = ?, companies_checked = ?, drafts_created = ? WHERE id = ?')
      .run(now(), status, current.checked, current.drafts, runId);
    log('info', `Fin : ${current.drafts} brouillon(s) créé(s) dans Gmail, ${current.toApply} offre(s) à postuler toi-même. ${trigger === 'manuel' ? 'Cette exécution' : 'Aujourd’hui'} : ${tracks.map((t) => `${t.label} ${ctx.used[t.id]}/${t.quota}`).join(' · ')}.`);
  } catch (err) {
    db.prepare("UPDATE runs SET finished_at = ?, status = 'erreur', error = ?, companies_checked = ?, drafts_created = ? WHERE id = ?")
      .run(now(), err.message, current.checked, current.drafts, runId);
    log('error', `Exécution interrompue : ${err.message}`);
  } finally {
    // Pays de tout ce qui a été créé pendant cette exécution.
    db.prepare('UPDATE applications SET country = ? WHERE run_id = ?').run(C.code, runId);
    db.prepare('UPDATE offers SET country = ? WHERE run_id = ?').run(C.code, runId);
    current = null;
  }
  return runId;
}

// ---------------------------------------------------------------- Offres

async function francetravailPhase(ctx, tracks, ft) {
  const { log, settings } = ctx;
  const found = new Map();
  for (const t of tracks) {
    if (ctx.remaining(t) <= 0) continue;
    for (const q of t.queries || []) {
      if (current.stopRequested) return;
      current.step = `France Travail · ${t.label} · « ${q} »`;
      try {
        const offers = await searchOffers(ft, {
          query: q,
          departements: settings.departements,
          publishedDays: settings.offers_published_days,
          contractTypes: settings.contract_types,
          max: 300,
        });
        for (const o of offers) found.set(o.external_id, o);
      } catch (err) {
        log('error', err.message);
        if (/identifiants/.test(err.message)) return;
      }
    }
  }
  log('info', `France Travail : ${found.size} offre(s) récente(s) trouvée(s).`);
  await processOffers(ctx, [...found.values()], tracks);
}

const REMOTE_EVERY_MS = 6 * 3600000; // Remotive demande 4 appels par jour au plus

/** Offres récentes des sites d'emploi (API officielles). Sans e-mail → « À postuler toi-même ». */
export async function boardsPhase(ctx, tracks) {
  const { db, log, settings, country } = ctx;
  const days = Number(settings.offers_published_days) || 3;
  const keys = getKv(db, 'boards', { adzuna_app_id: '', adzuna_app_key: '', jooble_key: '' });
  const active = tracks.filter((t) => ctx.remaining(t) > 0);
  const found = new Map();
  const add = (list) => { for (const o of list) if (isFresh(o.published_at, days)) found.set(`${o.source}|${o.external_id}`, o); };
  const counts = [];

  const byQuery = async (name, fn) => {
    let n = 0;
    for (const t of active) {
      for (const q of t.queries || []) {
        if (current?.stopRequested) return;
        if (current) current.step = `${name} · ${t.label} · « ${q} »`;
        try {
          const list = await fn(q);
          n += list.length;
          add(list);
        } catch (err) {
          log('error', `${name} : ${err.message}`);
          return;
        }
      }
    }
    counts.push(`${name} ${n}`);
  };

  if (ADZUNA_COUNTRIES[country]) {
    if (keys.adzuna_app_id && keys.adzuna_app_key) await byQuery('Adzuna', (q) => searchAdzuna({ app_id: keys.adzuna_app_id, app_key: keys.adzuna_app_key }, country, q, days, 1));
    else log('info', 'Adzuna n’est pas configuré (page Réglages) : clé gratuite sur developer.adzuna.com.');
  }
  if (JOOBLE_COUNTRIES[country]) {
    if (keys.jooble_key) await byQuery('Jooble', (q) => searchJooble(keys.jooble_key, country, q, days));
    else log('info', 'Jooble n’est pas configuré (page Réglages) : clé gratuite sur jooble.org/api/about.');
  }

  // Télétravail : une fois toutes les 6 heures au plus, quel que soit le pays de l'exécution.
  const last = getKv(db, 'remote_boards_at', null);
  if (!current?.stopRequested && (!last || Date.now() - new Date(last).getTime() > REMOTE_EVERY_MS)) {
    if (current) current.step = 'Offres en télétravail (Arbeitnow, Remotive, Remote OK, Himalayas)';
    const r = await fetchRemoteOffers(days);
    setKv(db, 'remote_boards_at', now());
    for (const e of r.errors) log('skip', `Télétravail · ${e}`);
    add(r.offers);
    counts.push(`télétravail ${r.offers.length} (${Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  }

  if (!counts.length) return;
  log('info', `Sites d’offres (publiées depuis ${days} jour(s) au plus) : ${counts.join(' · ')} → ${found.size} offre(s) distincte(s).`);
  await processOffers(ctx, [...found.values()], tracks);
}

async function atsPhase(ctx, tracks) {
  const { db, log } = ctx;
  if (!tracks.some((t) => ctx.remaining(t) > 0)) return;
  const since = new Date(Date.now() - 20 * 3600000).toISOString();
  const companies = db.prepare("SELECT siren, name, ats FROM companies WHERE ats IS NOT NULL AND COALESCE(country, 'FR') = ? AND (ats_checked_at IS NULL OR ats_checked_at < ?) ORDER BY ats_checked_at LIMIT ?")
    .all(ctx.country, since, ATS_COMPANIES_PER_RUN);
  if (!companies.length) return;
  const all = [];
  for (const c of companies) {
    if (current.stopRequested) return;
    const ats = JSON.parse(c.ats);
    current.step = `Offres de ${c.name} (${ats.kind})`;
    try {
      const offers = await fetchAtsOffers(ats, c);
      // Seulement les offres récentes (réglage « Offres publiées depuis », 3 jours par défaut).
      all.push(...offers.filter((o) => inCountry(o.city, ctx.country) && isFresh(o.published_at, Number(ctx.settings.offers_published_days) || 3)));
    } catch (err) {
      log('skip', `${c.name} : offres ${ats.kind} illisibles (${err.message})`);
    }
    db.prepare('UPDATE companies SET ats_checked_at = ? WHERE siren = ?').run(now(), c.siren);
  }
  log('info', `Sites carrières des ESN : ${all.length} offre(s) lue(s) chez ${companies.length} entreprise(s).`);
  await processOffers(ctx, all, tracks);
}

/** Classe les offres, puis les traite par pertinence (celles avec e-mail d'abord) jusqu'aux quotas. */
export async function processOffers(ctx, offers, tracks) {
  const { db } = ctx;
  const known = db.prepare('SELECT 1 FROM offers WHERE source = ? AND external_id = ?');
  const ranked = [];
  for (const o of offers) {
    if (known.get(o.source, o.external_id)) continue;
    const c = classifyOffer(o, tracks);
    if (c) ranked.push({ o, c });
  }
  ranked.sort((a, b) => Number(Boolean(b.o.email)) - Number(Boolean(a.o.email)) || b.c.score - a.c.score
    || String(b.o.published_at || '').localeCompare(String(a.o.published_at || '')));
  for (const { o, c } of ranked) {
    if (current.stopRequested) return;
    const track = tracks.find((t) => t.id === c.track);
    if (ctx.remaining(track) <= 0) continue;
    try {
      await handleOffer(ctx, o, c, track);
    } catch (err) {
      ctx.log('error', `${o.title} (${o.company || 'entreprise non précisée'}) : ${err.message}`);
      if (/invalid_grant|unauthorized|401|Gmail non connecté/i.test(err.message)) throw err;
    }
  }
}

async function handleOffer(ctx, o, c, track) {
  const { db, gmail, log, profile, settings, runId } = ctx;
  const title = cleanTitle(o.title);
  const key = companyKey(o.company);
  const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
  // Même poste publié sur plusieurs sites : on ne le traite qu'une fois.
  if (key && db.prepare('SELECT 1 FROM offers WHERE company_key = ? AND lower(title) = lower(?) AND created_at > ?').get(key, title, since30)) return;

  const insertOffer = (status, extra = {}) => db.prepare(`
    INSERT INTO offers (source, external_id, track, score, keywords, title, company, company_key, city, contract, url, apply_url, email, excerpt, status, reason, application_id, published_at, created_at, run_id)
    VALUES (@source, @external_id, @track, @score, @keywords, @title, @company, @company_key, @city, @contract, @url, @apply_url, @email, @excerpt, @status, @reason, @application_id, @published_at, @created_at, @run_id)`)
    .run({
      source: o.source, external_id: o.external_id, track: track.id, score: c.score,
      keywords: [...c.titleHits, ...c.descHits].join(', '), title, company: o.company || '', company_key: key,
      city: o.city || '', contract: o.contract || '', url: o.url || '', apply_url: o.apply_url || '', email: o.email || null,
      excerpt: o.excerpt || '', status, reason: null, application_id: null, published_at: o.published_at || null,
      created_at: now(), run_id: runId, ...extra,
    }).lastInsertRowid;
  const who = `${title}${o.company ? ` · ${o.company}` : ''}`;

  if (o.email) {
    const email = o.email.toLowerCase();
    const domain = registrableDomain(email.split('@')[1]) || '';
    const companyDomain = isGenericDomain(domain) ? null : domain;
    if (isExcluded(db, { email, domain: companyDomain })) {
      insertOffer('exclue', { reason: `${email} est dans tes exclusions` });
      return;
    }
    if (emailAlreadyUsed(db, email)) {
      insertOffer('doublon', { reason: `${email} a déjà reçu une candidature` });
      log('skip', `${who} : ${email} déjà contacté`);
      return;
    }
    const recent = recentCompanyApplication(db, { domain: companyDomain, key, days: settings.company_cooldown_days });
    if (recent) {
      insertOffer('doublon', { reason: `entreprise déjà contactée le ${recent.created_at.slice(0, 10)} (${recent.email})` });
      log('skip', `${who} : entreprise déjà contactée le ${recent.created_at.slice(0, 10)}`);
      return;
    }
    const inGmail = await gmail.alreadyInGmail({ email, domain: companyDomain });
    if (inGmail) {
      db.prepare(`INSERT OR IGNORE INTO applications (company, type, email, domain, proof_url, proof_excerpt, status, created_at, run_id, track, company_key)
                  VALUES (?, 'offre', ?, ?, ?, ?, 'déjà_contacté', ?, ?, ?, ?)`)
        .run(o.company || title, email, domain, o.url, o.excerpt, now(), runId, track.id, key);
      insertOffer('doublon', { reason: `échange déjà présent dans Gmail avec ${companyDomain || email}` });
      log('skip', `${who} : déjà un échange dans Gmail`);
      return;
    }

    const vars = {
      ...profile, poste: track.poste, intitule: title, entreprise: o.company || '', ville: o.city || '',
      reference: o.source === 'francetravail' ? ` (réf. ${o.external_id})` : '',
      au_sein_de: o.company ? ` au sein de ${o.company}` : '',
    };
    const subject = renderTemplate(track.template.subject, vars);
    const body = renderTemplate(track.template.body, vars);
    const attachment = cvAttachment(track, profile);

    // Réservation de l'adresse AVANT le brouillon : la contrainte UNIQUE empêche tout doublon.
    const appId = db.prepare(`INSERT INTO applications (company, type, email, domain, proof_url, proof_excerpt, subject, status, created_at, run_id, track, company_key, cv_name)
                              VALUES (?, 'offre', ?, ?, ?, ?, ?, 'création', ?, ?, ?, ?, ?)`)
      .run(o.company || title, email, domain, o.url, o.excerpt, subject, now(), runId, track.id, key, attachment.filename).lastInsertRowid;
    let draft;
    try {
      draft = await gmail.createDraft({ to: email, subject, body, attachment });
    } catch (err) {
      db.prepare('DELETE FROM applications WHERE id = ?').run(appId);
      throw err;
    }
    const offerId = insertOffer('brouillon', { application_id: appId });
    db.prepare("UPDATE applications SET gmail_draft_id = ?, gmail_message_id = ?, status = 'brouillon', offer_id = ? WHERE id = ?")
      .run(draft.id, draft.messageId, offerId, appId);
    ctx.used[track.id]++;
    current.drafts++;
    ctx.bump();
    log('ok', `${track.label} · ${who} : brouillon créé pour ${email} (score ${c.score})`);
    return;
  }

  if (o.apply_url) {
    const recent = recentCompanyApplication(db, { domain: null, key, days: settings.company_cooldown_days });
    insertOffer('à_postuler', { reason: recent ? `Attention : entreprise déjà contactée le ${recent.created_at.slice(0, 10)} (${recent.email})` : null });
    ctx.used[track.id]++;
    current.toApply++;
    log('info', `${track.label} · ${who} : à postuler toi-même (lien, score ${c.score})`);
  }
}

/**
 * Meilleure offre ouverte de cette entreprise pour une piste d'offres qui a encore du quota (et un CV), ou null.
 */
async function bestAtsOffer(ctx, ats, company) {
  const tracks = ctx.tracks.filter((t) => t.kind === 'offres' && t.enabled && ctx.remaining(t) > 0 && fs.existsSync(cvPath(t.id)));
  if (!tracks.length) return null;
  let offers;
  try {
    offers = (await fetchAtsOffers(ats, company)).filter((o) => inCountry(o.city, ctx.country));
  } catch {
    return null; // offres illisibles : candidature spontanée classique
  }
  const known = ctx.db.prepare('SELECT 1 FROM offers WHERE source = ? AND external_id = ?');
  let best = null;
  for (const o of offers) {
    if (known.get(o.source, o.external_id)) continue;
    const c = classifyOffer(o, tracks);
    if (c && (!best || c.score > best.c.score)) best = { o, c, track: tracks.find((t) => t.id === c.track) };
  }
  return best;
}

/**
 * Piste correspondant à la spécialité du site (mots-clés distincts trouvés), parmi les pistes qui ont du quota et un CV.
 * Seuil : 2 mots-clés pour une recherche ciblée ou quand le quota spontané est plein ; 3 sinon
 * (une ESN généraliste garde alors la candidature spontanée avec le CV général).
 */
function siteSpecialty(ctx, text, spontTrack) {
  if (!text) return null;
  const found = siteSpecialties(text);
  const best = ctx.tracks
    .filter((t) => t.kind === 'offres' && t.enabled && ctx.remaining(t) > 0 && fs.existsSync(cvPath(t.id)))
    .map((t) => ({ track: t, hits: found[t.id] || [] }))
    .sort((a, b) => b.hits.length - a.hits.length)[0];
  const need = ctx.only || ctx.remaining(spontTrack) <= 0 ? 2 : 3;
  return best && best.hits.length >= need ? best : null;
}

// ---------------------------------------------------------------- Candidatures spontanées

async function spontaneousPhase(ctx, track) {
  const { db, gmail, log, profile, settings, templates, runId } = ctx;
  const attachment = cvAttachment(track, profile);
  const saveCompanyStmt = db.prepare(`
    INSERT INTO companies (siren, name, naf, type, city, headcount, website, domain, site_proof, status, reason, checked_at, ats, country)
    VALUES (@siren, @name, @naf, @type, @city, @headcount, @website, @domain, @site_proof, @status, @reason, @checked_at, @ats, @country)
    ON CONFLICT(siren) DO UPDATE SET website = excluded.website, domain = excluded.domain, site_proof = excluded.site_proof,
      status = excluded.status, reason = excluded.reason, checked_at = excluded.checked_at, ats = COALESCE(excluded.ats, companies.ats)`);
  const saveCompany = { run: (row) => saveCompanyStmt.run({ country: ctx.country, ...row }) };
  const recentlyChecked = db.prepare("SELECT 1 FROM companies WHERE siren = ? AND (status IN ('draft','duplicate','excluded') OR checked_at > ?)");
  const recheckBefore = new Date(Date.now() - settings.recheck_after_days * 86400000).toISOString();
  let checked = 0;
  const offerTracksLeft = () => ctx.tracks.some((t) => t.kind === 'offres' && t.enabled && ctx.remaining(t) > 0 && fs.existsSync(cvPath(t.id)));
  // Quota spontané plein : on ne cherche plus que des offres ouvertes, sur moins d'entreprises.
  // (sauf recherche ciblée : là, c'est tout l'objet de l'exécution).
  const maxCompanies = () => (ctx.remaining(track) > 0 || ctx.only ? settings.max_companies_per_run : Math.min(60, settings.max_companies_per_run));
  const done = () => current.stopRequested || (ctx.remaining(track) <= 0 && !offerTracksLeft()) || checked >= maxCompanies();

  /** Traite une entreprise : site officiel → adresse → doublons → brouillon. */
  async function handleCompany(c, naf, source) {
            if (recentlyChecked.get(c.siren, recheckBefore)) return;

            checked++;
            current.checked++;
            current.step = `${c.name} (${c.city})`;
            ctx.bump();
            const row = { siren: c.siren, name: c.name, naf, type: c.type, city: c.city, headcount: c.hiringPotential != null ? (c.headcount ? `${c.headcount} salariés` : '') : headcountLabel(c.headcount), website: null, domain: null, site_proof: null, status: 'error', reason: null, checked_at: now(), ats: null };

            if (isExcluded(db, { siren: c.siren })) {
              saveCompany.run({ ...row, status: 'excluded', reason: 'SIREN exclu' });
              return;
            }

            try {
              const r = await findOfficialContact(c, (m) => log('info', `${c.name} : ${m}`));
              if (r.site) Object.assign(row, { website: r.site.website, domain: r.site.domain, site_proof: r.site.proof.label, ats: r.site.ats ? JSON.stringify(r.site.ats) : null });

              if (r.status !== 'found') {
                saveCompany.run({ ...row, status: r.status, reason: r.reason });
                log('skip', `${c.name} : ${r.status === 'no_site' ? 'site officiel introuvable' : 'pas d’adresse utilisable'} (${r.reason})`);
                return;
              }

              const email = r.email.email;
              const domain = r.site.domain;
              const ckey = companyKey(c.name);
              if (isExcluded(db, { email, domain })) {
                saveCompany.run({ ...row, status: 'excluded', reason: `${email} exclu` });
                log('skip', `${c.name} : ${email} est dans tes exclusions`);
                return;
              }
              const recent = recentCompanyApplication(db, { domain, key: ckey, days: settings.company_cooldown_days });
              if (alreadyApplied(db, { email, domain }) || recent) {
                saveCompany.run({ ...row, status: 'duplicate', reason: recent ? `déjà contactée le ${recent.created_at.slice(0, 10)} (${recent.email})` : `déjà candidaté (${email} ou ${domain})` });
                log('skip', `${c.name} : déjà contactée (${domain})`);
                return;
              }
              const inGmail = await gmail.alreadyInGmail({ email, domain });
              if (inGmail) {
                db.prepare(`INSERT OR IGNORE INTO applications (siren, company, type, email, domain, proof_url, proof_excerpt, status, created_at, run_id, track, company_key)
                            VALUES (?, ?, ?, ?, ?, ?, ?, 'déjà_contacté', ?, ?, 'spontane', ?)`)
                  .run(c.siren, c.name, c.type, email, domain, r.email.url, r.email.excerpt, now(), runId, ckey);
                saveCompany.run({ ...row, status: 'duplicate', reason: `échange déjà présent dans Gmail : ${inGmail}` });
                log('skip', `${c.name} : déjà un échange avec ${domain} dans Gmail`);
                return;
              }

              // L'ESN a-t-elle une offre ouverte qui correspond à une piste (BI/Data, Full Stack, QA) ?
              // Si oui, le brouillon répond à cette offre, avec le CV de la piste, à l'adresse vérifiée.
              const match = r.site.ats ? await bestAtsOffer(ctx, r.site.ats, c) : null;
              // Sinon : la spécialité de l'entreprise d'après son site (data, développement, test).
              // Une ESN orientée data reçoit une candidature spontanée « BI / Data » avec le CV BI & Data, etc.
              const spec = match ? null : siteSpecialty(ctx, r.site.text, track);
              if (!match && !spec && ctx.remaining(track) <= 0) {
                // Rien qui corresponde à la piste visée : on la garde pour un autre jour (non marquée).
                log('skip', `${c.name} : ni offre ni spécialité ${ctx.only ? ctx.tracks.find((t) => t.id === ctx.only)?.label : 'correspondante'} sur son site, gardée pour une prochaine candidature`);
                return;
              }
              const useTrack = match ? match.track : spec ? spec.track : track;
              const att = match || spec ? cvAttachment(useTrack, profile) : attachment;
              let subject;
              let body;
              if (match) {
                const title = cleanTitle(match.o.title);
                const vars = { ...profile, poste: match.track.poste, intitule: title, entreprise: c.name, ville: c.city, reference: '', au_sein_de: ` au sein de ${c.name}` };
                subject = renderTemplate(match.track.template.subject, vars);
                body = renderTemplate(match.track.template.body, vars);
              } else if (spec) {
                const vars = { ...profile, poste: spec.track.poste, entreprise: c.name, ville: c.city };
                subject = renderTemplate(spec.track.spont_template.subject, vars);
                body = renderTemplate(spec.track.spont_template.body, vars);
              } else {
                const vars = { ...profile, poste: track.poste, entreprise: c.name, ville: c.city };
                const tpl = templates[c.type] || templates.esn;
                subject = renderTemplate(tpl.subject, vars);
                body = renderTemplate(tpl.body, vars);
              }

              const appId = db.prepare(`INSERT INTO applications (siren, company, type, email, domain, proof_url, proof_excerpt, subject, status, created_at, run_id, track, company_key, cv_name)
                                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'création', ?, ?, ?, ?, ?)`)
                .run(c.siren, c.name, c.type, email, domain, r.email.url, r.email.excerpt, subject, now(), runId, useTrack.id, ckey, att.filename).lastInsertRowid;
              try {
                const draft = await gmail.createDraft({ to: email, subject, body, attachment: att });
                db.prepare("UPDATE applications SET gmail_draft_id = ?, gmail_message_id = ?, status = 'brouillon' WHERE id = ?")
                  .run(draft.id, draft.messageId, appId);
              } catch (err) {
                db.prepare('DELETE FROM applications WHERE id = ?').run(appId);
                throw err;
              }
              saveCompany.run({ ...row, status: 'draft', reason: email });
              current.drafts++;
              if (match) {
                const offerId = db.prepare(`INSERT OR IGNORE INTO offers (source, external_id, track, score, keywords, title, company, company_key, city, contract, url, apply_url, email, excerpt, status, application_id, published_at, created_at, run_id)
                                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'brouillon', ?, ?, ?, ?)`)
                  .run(match.o.source, match.o.external_id, match.track.id, match.c.score, [...match.c.titleHits, ...match.c.descHits].join(', '), cleanTitle(match.o.title), c.name, ckey, match.o.city || c.city, match.o.contract || '', match.o.url || '', match.o.apply_url || '', email, r.email.excerpt, appId, match.o.published_at || null, now(), runId).lastInsertRowid;
                db.prepare('UPDATE applications SET offer_id = ? WHERE id = ?').run(offerId, appId);
                ctx.used[match.track.id]++;
                ctx.bump();
                log('ok', `${match.track.label} · ${c.name} : brouillon pour l’offre « ${cleanTitle(match.o.title)} » envoyé à ${email}, avec le CV ${match.track.label} (preuve : ${r.email.url})`);
              } else if (spec) {
                ctx.used[spec.track.id]++;
                ctx.bump();
                log('ok', `${spec.track.label} · ${c.name} : candidature spontanée ${spec.track.label} pour ${email}, avec le CV ${spec.track.label} (site : ${spec.hits.slice(0, 4).join(', ')}) (preuve : ${r.email.url})`);
              } else {
                ctx.used.spontane++;
                ctx.bump();
                log('ok', `Spontanée · ${c.name} : brouillon créé pour ${email}${source ? ` (${source})` : ''} (preuve : ${r.email.url})`);
              }
            } catch (err) {
              saveCompany.run({ ...row, status: 'error', reason: err.message });
              log('error', `${c.name} : ${err.message}`);
              if (/invalid_grant|unauthorized|401|Gmail non connecté/i.test(err.message)) throw err;
            }
  }

  const saveCursor = (key, page, exhausted) => db.prepare('INSERT INTO cursors (key, page, exhausted) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET page = excluded.page, exhausted = excluded.exhausted')
    .run(key, page, exhausted);
  const deps = settings.departements.length ? settings.departements : [''];

  log('info', `Candidatures spontanées : objectif ${ctx.remaining(track)} brouillon(s).`);

  const C = countryOf(ctx.country);

  // 0. Ta liste d'entreprises pour ce pays (page Réglages), en premier.
  const mine = listCompanies(db, C.code);
  if (mine.length) {
    const fresh = mine.filter((c) => !recentlyChecked.get(c.siren, recheckBefore));
    log('info', `${C.flag} Ta liste : ${mine.length} entreprise(s), ${fresh.length} pas encore vue(s).`);
    for (const c of fresh) {
      if (done()) break;
      current.step = `${C.flag} Ta liste · ${c.name}`;
      await handleCompany(c, c.naf, 'ta liste');
    }
  }

  // Hors de France : entreprises d'OpenStreetMap, ville par ville (les ESN et éditeurs d'abord).
  if (C.source === 'osm') {
    let failures = 0;
    for (const city of C.cities) {
      if (done()) break;
      current.step = `${C.flag} OpenStreetMap · ${city.name}`;
      let companies;
      try {
        companies = await osmCompanies(city, C.code);
      } catch (err) {
        failures++;
        log('error', `${C.flag} ${city.name} : ${err.message}`);
        continue;
      }
      const fresh = companies.filter((c) => !recentlyChecked.get(c.siren, recheckBefore));
      log('info', `${C.flag} ${city.name} : ${companies.length} entreprise(s) avec un site dans OpenStreetMap${companies.fromCache ? ` (serveur saturé : liste en mémoire du ${companies.fromCache.slice(0, 10)})` : ''}, ${fresh.length} pas encore vue(s).`);
      for (const c of fresh) {
        if (done()) break;
        await handleCompany(c, c.naf, `OpenStreetMap, ${city.name}`);
      }
    }
    // Puis Wikidata (entreprises informatiques connues du pays).
    if (!done() && C.wikidata) {
      current.step = `${C.flag} Wikidata`;
      try {
        const wd = await wikidataCompanies(C.code, C.wikidata);
        const fresh = wd.filter((c) => !recentlyChecked.get(c.siren, recheckBefore));
        log('info', `${C.flag} Wikidata : ${wd.length} entreprise(s) informatique(s), ${fresh.length} pas encore vue(s).`);
        for (const c of fresh) {
          if (done()) break;
          await handleCompany(c, c.naf, 'Wikidata');
        }
      } catch (err) {
        failures++;
        log('error', `${C.flag} ${err.message}`);
      }
    }

    // Enfin la recherche web (« ESN Tunis », « SSII Tunisie »…) : le site doit prouver qu'il est
    // celui d'une entreprise informatique du pays, et afficher son adresse.
    if (!done() && C.searchQueries?.length) {
      current.step = `${C.flag} Recherche web`;
      const found = await webSearchCompanies(C.code, C.searchQueries, { maxQueries: 8, log: (m) => log('info', `${C.flag} ${m}`) });
      const fresh = found.filter((c) => !recentlyChecked.get(c.siren, recheckBefore) && !db.prepare('SELECT 1 FROM companies WHERE domain = ?').get(c.knownDomain));
      log('info', `${C.flag} Recherche web : ${found.length} site(s) trouvé(s), ${fresh.length} nouveau(x) à vérifier.`);
      for (const c of fresh) {
        if (done()) break;
        await handleCompany(c, c.naf, 'recherche web');
      }
    }

    if (!done() && !current.stopRequested) {
      log('info', failures
        ? `${C.flag} ${C.label} : une source n’a pas répondu (${failures}). Relance plus tard, ou ajoute des entreprises à ta liste ${C.flag} (Réglages).`
        : `${C.flag} ${C.label} : toutes les entreprises trouvées ont été vues pour l’instant. Ajoute-en dans ta liste ${C.flag} (Réglages) ; la recherche web en trouvera d’autres aux prochains lancements.`);
    }
    return;
  }

  // 1. D'abord les entreprises qui recrutent le plus (La Bonne Boîte), si France Travail est connecté.
  if (ctx.ft) {
    for (const dep of deps.filter(Boolean).length ? deps.filter(Boolean) : ['75']) {
      const key = `lbb|${dep}`;
      let page = (db.prepare('SELECT page FROM cursors WHERE key = ?').get(key) || { page: 1 }).page;
      for (let n = 0; n < 5 && !done(); n++) {
        current.step = `La Bonne Boîte · dép. ${dep} · page ${page}`;
        let res;
        try {
          res = await searchLaBonneBoite(ctx.ft, { departement: dep, rome: settings.lbb_rome, distance: settings.lbb_distance, page, pageSize: 100 });
        } catch (err) {
          log('info', `${err.message} : candidatures spontanées sans La Bonne Boîte.`);
          ctx.ft = null;
          break;
        }
        if (page === 1 && n === 0) log('info', `La Bonne Boîte · dép. ${dep} : ${res.hits} entreprise(s) qui recrutent en informatique.`);
        for (const c of res.companies) {
          if (done()) break;
          await handleCompany(c, c.naf, `La Bonne Boîte, potentiel ${c.hiringPotential}/100`);
        }
        // Fin de liste : on repart du début la prochaine fois (les entreprises déjà vues sont sautées).
        page = res.companies.length < 100 ? 1 : page + 1;
        saveCursor(key, page, 0);
        if (page === 1) break;
      }
      if (!ctx.ft || done()) break;
    }
  }

  // 2. Puis le registre des entreprises (ESN et cabinets), page par page.
  for (const naf of settings.naf_codes) {
    for (const dep of deps) {
      for (const cat of settings.categories.length ? settings.categories : ['']) {
        const key = `${naf}|${dep}|${cat}`;
        let cursor = db.prepare('SELECT page, exhausted FROM cursors WHERE key = ?').get(key) || { page: 1, exhausted: 0 };
        if (cursor.exhausted) continue;

        while (true) {
          if (current.stopRequested) { log('info', 'Arrêt demandé.'); return; }
          if (done()) return;
          current.step = `ESN ${naf} · dép. ${dep || 'tous'} · page ${cursor.page}`;
          const { companies, totalPages } = await searchCompanies({ naf, departement: dep, categorie: cat, page: cursor.page });
          for (const c of companies) {
            if (done()) return;
            await handleCompany(c, naf);
          }
          cursor = { page: cursor.page + 1, exhausted: cursor.page >= totalPages ? 1 : 0 };
          saveCursor(key, cursor.page, cursor.exhausted);
          if (cursor.exhausted) { log('info', `Plus d’entreprises pour ${naf} · dép. ${dep || 'tous'}.`); break; }
        }
      }
    }
  }
}
