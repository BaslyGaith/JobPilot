import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import cron from 'node-cron';
import {
  openDb, getSettings, getProfile, getTemplates, getTracks, setKv, getKv, now, DEFAULT_TEMPLATES,
} from './db.js';
import { PORT, HOST, ROOT_DIR, NAF_CODES, nafInfo, cvPath, CV_DIR } from './config.js';
import * as gmail from './gmail.js';
import { runAgent, currentRun, stopRun, usedToday } from './agent.js';
import { syncStatuses } from './sync.js';
import { renderTemplate, TEMPLATE_VARS, OFFER_TEMPLATE_VARS } from './template.js';
import { searchStatus } from './search.js';
import { DEFAULT_TRACKS } from './tracks.js';
import { testCredentials } from './francetravail.js';
import { testAdzuna, testJooble } from './boards.js';
import { COUNTRIES, COUNTRY_CODES } from './countries.js';
import { getList, saveList } from './lists.js';
import { analyzePosting, splitPostings, createPastedDraft } from './paste.js';
import { imageToText } from './ocr.js';

const db = openDb();
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const TRACK_IDS = DEFAULT_TRACKS.map((t) => t.id);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(ROOT_DIR, 'public')));

const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { res.status(400).json({ error: err.message }); }
};
const ftConfig = () => getKv(db, 'francetravail', { client_id: '', client_secret: '' });

// ---------- État général ----------
app.get('/api/state', wrap(async (_req, res) => {
  const stats = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM applications GROUP BY status').all().map((r) => [r.status, r.n]));
  const companies = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM companies GROUP BY status').all().map((r) => [r.status, r.n]));
  const offers = Object.fromEntries(db.prepare('SELECT status, COUNT(*) n FROM offers GROUP BY status').all().map((r) => [r.status, r.n]));
  const tracks = getTracks(db).map((t) => ({ ...t, hasCv: fs.existsSync(cvPath(t.id)), today: usedToday(db, t.id) }));
  const ft = ftConfig();
  res.json({
    profile: getProfile(db),
    settings: getSettings(db),
    templates: getTemplates(db),
    templateVars: TEMPLATE_VARS,
    offerTemplateVars: OFFER_TEMPLATE_VARS,
    countries: Object.values(COUNTRIES).map((c) => ({ code: c.code, flag: c.flag, label: c.label, source: c.source })),
    tracks,
    nafCodes: Object.fromEntries(Object.keys(NAF_CODES).map((k) => [k, nafInfo(k)])),
    gmail: await gmail.status(),
    francetravail: { configured: Boolean(ft.client_id && ft.client_secret), client_id: ft.client_id, tested_at: ft.tested_at || null, apis: ft.apis || null },
    boards: boardsState(),
    run: currentRun(),
    stats,
    companies,
    offers,
    lastSync: getKv(db, 'last_sync', null),
    search: searchStatus(),
    nextRun: nextRunLabel(),
  });
}));

// ---------- Profil ----------
app.post('/api/profile', wrap(async (req, res) => {
  const allowed = ['prenom', 'nom', 'telephone', 'linkedin', 'disponibilite', 'mobilite', 'validated'];
  const p = { ...getProfile(db) };
  for (const k of allowed) if (k in req.body) p[k] = k === 'validated' ? Boolean(req.body[k]) : String(req.body[k]).trim();
  if (p.validated && (!p.prenom || !p.nom)) throw new Error('Prénom et nom sont obligatoires pour valider le profil');
  setKv(db, 'profile', p);
  res.json(p);
}));

// ---------- Pistes et CV ----------
app.post('/api/tracks', wrap(async (req, res) => {
  const incoming = Array.isArray(req.body) ? req.body : [];
  const current = getTracks(db);
  const list = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,\n]/)).map((s) => s.trim()).filter(Boolean);
  const saved = current.map((t) => {
    const b = incoming.find((x) => x.id === t.id);
    if (!b) return t;
    const out = { ...t };
    if ('enabled' in b) out.enabled = Boolean(b.enabled);
    if ('quota' in b) out.quota = Math.max(0, Math.min(100, Number(b.quota) || 0));
    if ('poste' in b) out.poste = String(b.poste).trim();
    if (t.kind === 'offres') {
      for (const k of ['queries', 'title_keywords', 'desc_keywords', 'exclude']) if (k in b) out[k] = list(b[k]);
      if (b.template) out.template = { subject: String(b.template.subject ?? t.template.subject), body: String(b.template.body ?? t.template.body) };
      if (b.spont_template) out.spont_template = { subject: String(b.spont_template.subject ?? t.spont_template.subject), body: String(b.spont_template.body ?? t.spont_template.body) };
    }
    return out;
  });
  setKv(db, 'tracks', saved);
  res.json(getTracks(db));
}));
app.post('/api/tracks/:id/reset', wrap(async (req, res) => {
  const saved = getTracks(db).map((t) => (t.id === req.params.id ? structuredClone(DEFAULT_TRACKS.find((d) => d.id === t.id)) : t));
  setKv(db, 'tracks', saved);
  res.json(getTracks(db));
}));

app.post('/api/cv/:track', upload.single('cv'), wrap(async (req, res) => {
  if (!TRACK_IDS.includes(req.params.track)) throw new Error('Piste inconnue');
  if (!req.file) throw new Error('Aucun fichier reçu');
  if (req.file.buffer.subarray(0, 5).toString() !== '%PDF-') throw new Error('Le CV doit être un fichier PDF');
  fs.writeFileSync(path.join(CV_DIR, `${req.params.track}.pdf`), req.file.buffer);
  res.json({ ok: true, size: req.file.size });
}));
app.get('/api/cv/:track', (req, res) => {
  const p = TRACK_IDS.includes(req.params.track) ? cvPath(req.params.track) : null;
  return p && fs.existsSync(p) ? res.type('pdf').sendFile(p) : res.status(404).end();
});

// ---------- Gmail ----------
app.post('/api/google-credentials', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new Error('Aucun fichier reçu');
  gmail.saveCredentials(req.file.buffer.toString('utf8'));
  gmail.resetClient();
  res.json({ ok: true });
}));
app.get('/api/gmail/auth', wrap(async (_req, res) => res.redirect(gmail.getAuthUrl())));
app.get('/api/gmail/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(String(req.query.error));
    await gmail.handleCallback(String(req.query.code));
    gmail.resetClient();
    res.redirect('/#reglages');
  } catch (err) {
    res.status(400).send(`Connexion Gmail impossible : ${err.message}. <a href="/#reglages">Retour</a>`);
  }
});
app.post('/api/gmail/disconnect', wrap(async (_req, res) => { gmail.disconnect(); gmail.resetClient(); res.json({ ok: true }); }));

// ---------- France Travail ----------
app.post('/api/francetravail', wrap(async (req, res) => {
  const cur = ftConfig();
  const client_id = String(req.body.client_id ?? cur.client_id).trim();
  // La clé secrète n'est jamais renvoyée à l'interface : vide = garder l'actuelle.
  const client_secret = String(req.body.client_secret || '').trim() || cur.client_secret;
  if (!client_id || !client_secret) throw new Error('Identifiant et clé secrète obligatoires');
  const result = await testCredentials({ client_id, client_secret });
  setKv(db, 'francetravail', { client_id, client_secret, tested_at: now(), apis: apisOf(result) });
  res.json(result);
}));
const apisOf = (r) => ({ offres: Boolean(r.offres), labonneboite: Boolean(r.labonneboite) });
// Fichier JSON téléchargé sur francetravail.io (« Identifiant client », « Clé secrète »).
export function parseFranceTravailFile(text) {
  const data = JSON.parse(text.replace(/^﻿/, ''));
  const norm = (k) => k.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let client_id = '';
  let client_secret = '';
  for (const [k, v] of Object.entries(data)) {
    const n = norm(k);
    if (/identifiant|client_id|clientid/.test(n)) client_id = String(v).trim();
    else if (/secret/.test(n)) client_secret = String(v).trim();
  }
  if (!client_id || !client_secret) throw new Error('Fichier non reconnu : il faut « Identifiant client » et « Clé secrète »');
  return { client_id, client_secret };
}
app.post('/api/francetravail/file', upload.single('file'), wrap(async (req, res) => {
  if (!req.file) throw new Error('Aucun fichier reçu');
  const creds = parseFranceTravailFile(req.file.buffer.toString('utf8'));
  // On enregistre même si le test échoue (ex. API pas encore ajoutée à l'application) : il suffira de retester.
  setKv(db, 'francetravail', { ...creds, tested_at: null });
  try {
    const result = await testCredentials(creds);
    setKv(db, 'francetravail', { ...creds, tested_at: now(), apis: apisOf(result) });
    res.json({ ...result, tested: true });
  } catch (err) {
    res.json({ ok: true, tested: false, warning: err.message });
  }
}));
app.post('/api/francetravail/retest', wrap(async (_req, res) => {
  const cur = ftConfig();
  if (!cur.client_id || !cur.client_secret) throw new Error('Aucun identifiant enregistré');
  const result = await testCredentials(cur);
  setKv(db, 'francetravail', { ...cur, tested_at: now(), apis: apisOf(result) });
  res.json(result);
}));
// ---------- Sites d'offres (Adzuna, Jooble) ----------
const boardsConfig = () => getKv(db, 'boards', { adzuna_app_id: '', adzuna_app_key: '', jooble_key: '' });
const boardsState = () => {
  const b = boardsConfig();
  return {
    adzuna: Boolean(b.adzuna_app_id && b.adzuna_app_key), adzuna_app_id: b.adzuna_app_id || '', adzuna_tested_at: b.adzuna_tested_at || null,
    jooble: Boolean(b.jooble_key), jooble_tested_at: b.jooble_tested_at || null,
    remote_at: getKv(db, 'remote_boards_at', null),
  };
};
app.post('/api/boards', wrap(async (req, res) => {
  const cur = boardsConfig();
  const next = { ...cur };
  const id = String(req.body.adzuna_app_id ?? '').trim();
  const key = String(req.body.adzuna_app_key || '').trim(); // clés jamais renvoyées : vide = garder l'actuelle
  const jooble = String(req.body.jooble_key || '').trim();
  const msgs = [];
  if (id || key) {
    const creds = { app_id: id || cur.adzuna_app_id, app_key: key || cur.adzuna_app_key };
    if (!creds.app_id || !creds.app_key) throw new Error('Adzuna : « Application ID » et « Application Key » obligatoires');
    const r = await testAdzuna(creds);
    Object.assign(next, { adzuna_app_id: creds.app_id, adzuna_app_key: creds.app_key, adzuna_tested_at: now() });
    msgs.push(`Adzuna OK (${r.count} offre(s) test)`);
  }
  if (jooble) {
    const r = await testJooble(jooble);
    Object.assign(next, { jooble_key: jooble, jooble_tested_at: now() });
    msgs.push(`Jooble OK (${r.count} offre(s) test)`);
  }
  if (!msgs.length) throw new Error('Rien à enregistrer : colle au moins une clé');
  setKv(db, 'boards', next);
  res.json({ ok: true, message: msgs.join(' · '), boards: boardsState() });
}));
app.post('/api/boards/remove', wrap(async (req, res) => {
  const cur = boardsConfig();
  if (req.body.which === 'adzuna') Object.assign(cur, { adzuna_app_id: '', adzuna_app_key: '', adzuna_tested_at: null });
  if (req.body.which === 'jooble') Object.assign(cur, { jooble_key: '', jooble_tested_at: null });
  setKv(db, 'boards', cur);
  res.json({ ok: true });
}));

app.post('/api/francetravail/remove', wrap(async (_req, res) => { setKv(db, 'francetravail', { client_id: '', client_secret: '' }); res.json({ ok: true }); }));

// ---------- Exécutions ----------
function startRun(trigger, only = null, country = 'FR') {
  runAgent(db, gmail.safeGmail, trigger, { only, country }).catch((err) => console.error('[JobPilot]', err.message));
}
/** Lancement planifié : les pays cochés, l'un après l'autre. */
async function runScheduledCountries() {
  for (const country of getSettings(db).scheduled_countries || ['FR']) {
    if (currentRun()) return;
    try { await runAgent(db, gmail.safeGmail, 'planifié', { country }); } catch (err) { console.error('[JobPilot]', err.message); }
  }
}
app.post('/api/run', wrap(async (req, res) => {
  if (currentRun()) throw new Error('Une exécution est déjà en cours');
  if (!getProfile(db).validated) throw new Error('Valide d’abord ton profil (page Profil)');
  const country = req.body?.country ? String(req.body.country) : 'FR';
  if (!COUNTRY_CODES.includes(country)) throw new Error('Pays inconnu');
  // « only » : recherche ciblée sur une seule piste (data, fullstack, qa ou spontane).
  const only = req.body?.only ? String(req.body.only) : null;
  if (only && !TRACK_IDS.includes(only)) throw new Error('Piste inconnue');
  if (only && !fs.existsSync(cvPath(only))) throw new Error('Importe d’abord le CV de cette piste (page Pistes et CV)');
  if (!only && !getTracks(db).some((t) => t.enabled && fs.existsSync(cvPath(t.id)))) throw new Error('Importe au moins un CV (page Pistes)');
  const g = await gmail.status();
  if (!g.connected) throw new Error('Connecte d’abord Gmail (page Réglages)');
  startRun('manuel', only, country);
  res.json({ ok: true });
}));
app.post('/api/run/stop', wrap(async (_req, res) => { stopRun(); res.json({ ok: true }); }));

app.get('/api/runs', (_req, res) => res.json(db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 100').all()));
app.get('/api/runs/:id/events', (req, res) => {
  const after = Number(req.query.after || 0);
  res.json(db.prepare('SELECT * FROM run_events WHERE run_id = ? AND id > ? ORDER BY id').all(Number(req.params.id), after));
});
app.get('/api/runs/latest', (_req, res) => res.json(db.prepare('SELECT * FROM runs ORDER BY id DESC LIMIT 1').get() || null));

// ---------- Candidatures, offres, entreprises, exclusions ----------
app.get('/api/applications', (_req, res) => res.json(db.prepare('SELECT * FROM applications ORDER BY id DESC').all()));

app.get('/api/offers', (req, res) => {
  const where = [];
  const args = [];
  if (req.query.track) { where.push('track = ?'); args.push(String(req.query.track)); }
  if (req.query.status) { where.push('status = ?'); args.push(String(req.query.status)); }
  res.json(db.prepare(`SELECT * FROM offers ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 1000`).all(...args));
});
app.post('/api/offers/:id/status', wrap(async (req, res) => {
  const status = String(req.body.status);
  if (!['postulé', 'ignorée', 'à_postuler'].includes(status)) throw new Error('Statut inconnu');
  const o = db.prepare('SELECT * FROM offers WHERE id = ?').get(Number(req.params.id));
  if (!o) throw new Error('Offre introuvable');
  if (o.status === 'brouillon' || o.application_id) throw new Error('Cette offre a un brouillon Gmail : son statut se met à jour tout seul');
  db.prepare('UPDATE offers SET status = ? WHERE id = ?').run(status, o.id);
  res.json({ ok: true });
}));

app.get('/api/companies', (req, res) => {
  const status = req.query.status;
  const rows = status
    ? db.prepare('SELECT * FROM companies WHERE status = ? ORDER BY checked_at DESC LIMIT 500').all(status)
    : db.prepare("SELECT * FROM companies WHERE status != 'draft' ORDER BY checked_at DESC LIMIT 500").all();
  res.json(rows);
});
app.post('/api/companies/:siren/retry', wrap(async (req, res) => {
  db.prepare("DELETE FROM companies WHERE siren = ? AND status != 'draft'").run(req.params.siren);
  res.json({ ok: true });
}));
app.get('/api/exclusions', (_req, res) => res.json(db.prepare('SELECT * FROM exclusions ORDER BY id DESC').all()));
app.post('/api/exclusions', wrap(async (req, res) => {
  const kind = String(req.body.kind || '');
  let value = String(req.body.value || '').trim().toLowerCase();
  if (!['domain', 'email', 'siren'].includes(kind)) throw new Error('Type d’exclusion inconnu');
  if (kind === 'domain') value = value.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  if (!value) throw new Error('Valeur vide');
  db.prepare('INSERT OR IGNORE INTO exclusions (kind, value, reason, created_at) VALUES (?, ?, ?, ?)').run(kind, value, req.body.reason || null, now());
  res.json({ ok: true });
}));
app.delete('/api/exclusions/:id', (req, res) => {
  db.prepare('DELETE FROM exclusions WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Modèles et réglages ----------
app.post('/api/templates', wrap(async (req, res) => {
  const t = getTemplates(db);
  for (const k of Object.keys(DEFAULT_TEMPLATES)) {
    if (req.body[k]) t[k] = { subject: String(req.body[k].subject ?? t[k].subject), body: String(req.body[k].body ?? t[k].body) };
  }
  setKv(db, 'templates', t);
  res.json(t);
}));
app.post('/api/templates/reset', wrap(async (_req, res) => { setKv(db, 'templates', DEFAULT_TEMPLATES); res.json(DEFAULT_TEMPLATES); }));
app.post('/api/templates/preview', wrap(async (req, res) => {
  const track = getTracks(db).find((t) => t.id === req.body.track) || getTracks(db)[0];
  const vars = {
    ...getProfile(db), poste: track.poste, entreprise: 'Exemple Conseil', ville: 'Paris',
    intitule: 'Développeur Full Stack Java / Angular', reference: ' (réf. 123ABCD)', au_sein_de: ' au sein de Exemple Conseil',
  };
  res.json({ subject: renderTemplate(String(req.body.subject || ''), vars), body: renderTemplate(String(req.body.body || ''), vars) });
}));

// ---------- Coller une annonce (texte ou captures) ----------
app.post('/api/paste/analyze', upload.array('images', 10), wrap(async (req, res) => {
  const texts = splitPostings(req.body.text || '');
  for (const f of req.files || []) {
    if (!/^image\//.test(f.mimetype)) throw new Error(`${f.originalname} n’est pas une image`);
    const t = (await imageToText(f.buffer)).trim();
    if (t.length > 30) texts.push(t);
  }
  if (!texts.length) throw new Error('Colle le texte d’une annonce ou ajoute une capture d’écran.');
  const tracks = getTracks(db);
  const profile = getProfile(db);
  const results = texts.map((text) => {
    const forceTrack = TRACK_IDS.includes(req.body.track) ? req.body.track : null;
    const r = analyzePosting(text, { tracks, profile, years: Number(profile.annees_experience) || 4, forceTrack });
    r.cvAvailable = fs.existsSync(cvPath(r.track));
    r.alreadyUsed = r.email ? Boolean(db.prepare('SELECT 1 FROM applications WHERE email = ?').get(r.email)) : false;
    r.text = text;
    return r;
  });
  res.json(results);
}));
app.post('/api/paste/draft', wrap(async (req, res) => {
  const g = await gmail.status();
  if (!g.connected) throw new Error('Connecte d’abord Gmail (Réglages)');
  res.json(await createPastedDraft(db, gmail.safeGmail, req.body || {}));
}));

app.post('/api/settings', wrap(async (req, res) => {
  const s = { ...getSettings(db) };
  const b = req.body;
  if (Array.isArray(b.naf_codes)) s.naf_codes = b.naf_codes.filter((c) => /^\d{2}\.\d{2}[A-Z]$/.test(c));
  if (Array.isArray(b.departements)) s.departements = b.departements.map(String).map((d) => d.trim().toUpperCase()).filter((d) => /^(\d{2,3}|2A|2B)$/.test(d));
  if (Array.isArray(b.categories)) s.categories = b.categories.filter((c) => ['PME', 'ETI', 'GE'].includes(c));
  if (Array.isArray(b.contract_types)) s.contract_types = b.contract_types.filter((c) => ['CDI', 'CDD', 'MIS', 'SAI', 'LIB'].includes(c));
  const bounds = { max_companies_per_run: [1, 500], recheck_after_days: [1, 365], company_cooldown_days: [1, 365] };
  for (const [k, [lo, hi]] of Object.entries(bounds)) if (k in b) s[k] = Math.max(lo, Math.min(hi, Number(b[k]) || lo));
  if ('offers_published_days' in b) s.offers_published_days = [1, 3, 7, 14, 31].includes(Number(b.offers_published_days)) ? Number(b.offers_published_days) : 3;
  if (Array.isArray(b.scheduled_countries)) {
    s.scheduled_countries = b.scheduled_countries.filter((c) => COUNTRY_CODES.includes(c));
    if (!s.scheduled_countries.length) s.scheduled_countries = ['FR'];
  }
  if ('schedule_enabled' in b) s.schedule_enabled = Boolean(b.schedule_enabled);
  if ('schedule_cron' in b) {
    if (!cron.validate(String(b.schedule_cron))) throw new Error('Horaire invalide (format cron)');
    s.schedule_cron = String(b.schedule_cron);
  }
  if (!s.naf_codes.length) throw new Error('Choisis au moins un type d’entreprise');
  setKv(db, 'settings', s);
  schedule();
  res.json(s);
}));

// ---------- Listes d'entreprises par pays ----------
app.get('/api/lists/:country', wrap(async (req, res) => {
  if (!COUNTRY_CODES.includes(req.params.country)) throw new Error('Pays inconnu');
  const rows = getList(db, req.params.country);
  res.json({ count: rows.length, text: rows.map((r) => `${r.name} ; ${r.website}`).join('\n') });
}));
app.post('/api/lists/:country', wrap(async (req, res) => {
  if (!COUNTRY_CODES.includes(req.params.country)) throw new Error('Pays inconnu');
  const rows = saveList(db, req.params.country, String(req.body.text || ''));
  res.json({ count: rows.length });
}));

app.post('/api/sync',wrap(async (_req, res) => res.json(await syncStatuses(db, gmail.safeGmail))));

// ---------- Planification ----------
let job = null;
function schedule() {
  job?.stop();
  job = null;
  const s = getSettings(db);
  if (!s.schedule_enabled) return;
  job = cron.schedule(s.schedule_cron, async () => {
    if (currentRun()) return;
    const g = await gmail.status();
    if (!g.connected || !getProfile(db).validated) {
      console.log('[JobPilot] Exécution planifiée ignorée : profil ou Gmail manquant');
      return;
    }
    runScheduledCountries();
  }, { timezone: 'Europe/Paris' });
}
function nextRunLabel() {
  const s = getSettings(db);
  if (!s.schedule_enabled) return null;
  try { return job?.getNextRun?.()?.toISOString?.() || null; } catch { return null; }
}

// Synchronisation des statuts toutes les 30 minutes.
cron.schedule('*/30 * * * *', async () => {
  try { if ((await gmail.status()).connected) await syncStatuses(db, gmail.safeGmail); } catch (err) { console.error('[JobPilot] sync :', err.message); }
});

// Une exécution interrompue par un arrêt du serveur est marquée comme telle.
db.prepare("UPDATE runs SET status = 'arrêté', finished_at = ? WHERE status = 'en_cours'").run(now());
db.prepare("DELETE FROM applications WHERE status = 'création'").run();

const server = app.listen(PORT, HOST, () => {
  schedule();
  console.log(`JobPilot est prêt : http://${HOST}:${PORT}`);
  console.log('Laisse cette fenêtre ouverte pour que l’exécution planifiée tourne.');
});
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nJobPilot est DÉJÀ ouvert (adresse http://${HOST}:${PORT} occupée).`);
    console.error('Ferme l’autre fenêtre JobPilot (ou toutes), puis relance JobPilot.bat.\n');
  } else {
    console.error('[JobPilot] Démarrage impossible :', err.message);
  }
  process.exit(1);
});
