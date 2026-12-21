// Interface JobPilot (JavaScript sans framework).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
const time = (iso) => new Date(iso).toLocaleTimeString('fr-FR');
const link = (url, text) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text || url)}</a>` : '');

let state = null;
let liveRunId = null;
let lastEventId = 0;

async function api(path, opts = {}) {
  const isForm = opts.body instanceof FormData;
  const res = await fetch(path, {
    ...opts,
    headers: opts.body && !isForm ? { 'Content-Type': 'application/json' } : {},
    body: opts.body && !isForm ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 4500);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const trackLabel = (id) => state?.tracks.find((t) => t.id === id)?.label || id || '';

// ---------- Navigation ----------
const VIEWS = ['tableau', 'coller', 'bidata', 'offres', 'candidatures', 'pistes', 'modeles', 'exclues', 'historique', 'profil', 'reglages'];
function route() {
  const id = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'tableau';
  for (const v of VIEWS) $('#' + v).hidden = v !== id;
  for (const a of $$('#nav a')) a.classList.toggle('active', a.getAttribute('href') === '#' + id);
  ({ offres: loadOffers, candidatures: loadApps, pistes: renderTracks, exclues: loadExcluded, historique: loadRuns, modeles: fillTemplates, profil: fillProfile, reglages: fillSettings }[id] || (() => {}))();
}
window.addEventListener('hashchange', guard(route));

async function refresh() {
  state = await api('/api/state');
  if (!$('#country-picker').children.length) renderCountries();
  renderDashboard();
  return state;
}

// ---------- Tableau de bord ----------
const STATUS_LABEL = {
  brouillon: 'Brouillon à envoyer', envoyé: 'Envoyé', réponse: 'Réponse reçue',
  brouillon_supprimé: 'Brouillon supprimé', déjà_contacté: 'Déjà contacté (Gmail)', création: 'En création',
  à_postuler: 'À postuler toi-même', postulé: 'Postulé', doublon: 'Doublon', ignorée: 'Ignorée', exclue: 'Exclue',
};

function renderDashboard() {
  const s = state.stats;
  const run = state.run;
  $('#tracks-today').innerHTML = state.tracks.map((t) => {
    const done = run?.used?.[t.id] ?? t.today;
    const pct = t.quota ? Math.min(100, Math.round((done / t.quota) * 100)) : 0;
    return `<div class="kpi"><b>${done}<span class="muted small"> / ${t.quota}</span></b><span>${esc(t.label)}${t.enabled ? '' : ' (désactivée)'}${t.hasCv ? '' : ' · <span class="warn">CV manquant</span>'}</span><div class="bar"><i style="width:${pct}%"></i></div></div>`;
  }).join('');

  $('#kpis').innerHTML = [
    [s.brouillon || 0, 'brouillons à envoyer'],
    [state.offers.à_postuler || 0, 'offres à postuler toi-même'],
    [(s.envoyé || 0) + (state.offers.postulé || 0), 'candidatures envoyées'],
    [s.réponse || 0, 'réponses reçues'],
  ].map(([n, l]) => `<div class="kpi"><b>${n}</b><span>${l}</span></div>`).join('');

  const steps = [
    [state.profile.validated, 'Valider ton profil', '#profil'],
    [state.tracks.every((t) => !t.enabled || t.hasCv), 'Importer le CV de chaque piste', '#pistes'],
    [state.gmail.hasCredentials, 'Importer le fichier d’identifiants Google', '#reglages'],
    [state.gmail.connected, 'Connecter Gmail', '#reglages'],
    [state.francetravail.configured, 'Connecter France Travail pour les offres (conseillé)', '#reglages'],
  ];
  const blocking = steps.slice(0, 4).filter((x) => !x[0]).length;
  $('#setup').hidden = steps.every((x) => x[0]);
  $('#setup').innerHTML = `<h2>Pour démarrer</h2><ol>${steps.map(([ok, l, h]) => `<li class="${ok ? 'done' : ''}"><a href="${h}">${l}</a></li>`).join('')}</ol>`;
  $('#btn-run').disabled = blocking > 0 || Boolean(run);
  for (const b of $$('.focus-btn')) {
    const t = state.tracks.find((x) => x.id === b.dataset.only);
    b.disabled = blocking > 0 || Boolean(run) || !t?.hasCv;
    b.title = t?.hasCv ? '' : 'CV manquant pour cette piste';
  }
  $('#btn-stop').hidden = !run;

  $('#run-step').textContent = run ? `En cours : ${run.step}` : 'Aucune exécution en cours';
  $('#run-meta').textContent = run ? `${run.drafts} brouillon(s), ${run.toApply} offre(s) à postuler, ${run.checked} entreprise(s) examinée(s)` : '';
  const parts = [];
  if (state.settings.schedule_enabled) parts.push(`Exécution automatique : ${state.settings.schedule_cron === '0 9 * * 1-5' ? 'du lundi au vendredi à 9h' : state.settings.schedule_cron}, ${(state.settings.scheduled_countries || ['FR']).map(flagOf).join(' ')}${state.nextRun ? ` (prochaine : ${fmt(state.nextRun)})` : ''}.`);
  if (state.lastSync) parts.push(`Statuts mis à jour le ${fmt(state.lastSync)}.`);
  if (state.search.ddgPausedUntil) parts.push(`Recherche web en pause jusqu’à ${time(state.search.ddgPausedUntil)} (DuckDuckGo limite les requêtes).`);
  $('#footnote').textContent = parts.join(' ');

  const banners = [];
  if (state.gmail.error) banners.push(`Gmail : ${state.gmail.error}. Reconnecte Gmail dans les réglages.`);
  $('#banner').hidden = !banners.length;
  $('#banner').textContent = banners.join(' ');
}

async function loadLive() {
  const latest = await api('/api/runs/latest');
  if (!latest) { $('#events').innerHTML = '<li class="skip">Aucune exécution pour l’instant.</li>'; return; }
  if (latest.id !== liveRunId) { liveRunId = latest.id; lastEventId = 0; $('#events').innerHTML = ''; }
  const events = await api(`/api/runs/${latest.id}/events?after=${lastEventId}`);
  for (const e of events) {
    lastEventId = e.id;
    $('#events').insertAdjacentHTML('afterbegin', `<li class="${e.level}"><time>${time(e.at)}</time>${esc(e.message)}</li>`);
  }
}

// ---------- Pays (drapeaux) ----------
let country = 'FR';
try { country = localStorage.getItem('jobpilot.country') || 'FR'; } catch { /* stockage indisponible */ }
const COUNTRY_HINT = {
  registre: 'Sources : registre officiel des entreprises, La Bonne Boîte (si connectée), sites carrières des ESN.',
  osm: 'Sources : OpenStreetMap ville par ville (ESN, éditeurs, cabinets avec un site web), puis vérification du site et sites carrières.',
};
function renderCountries() {
  const c = state.countries.find((x) => x.code === country) || state.countries[0];
  country = c.code;
  $('#country-picker').innerHTML = state.countries.map((x) => `<button type="button" data-country="${x.code}" class="${x.code === country ? 'selected' : ''}"><span class="f">${x.flag}</span>${esc(x.label)}</button>`).join('');
  $('#country-hint').textContent = `${c.flag} ${c.label} — ${COUNTRY_HINT[c.source] || ''} Les boutons ci-dessous lancent la recherche dans ce pays.`;
  $('#btn-run').textContent = `Lancer maintenant ${c.flag} (tout)`;
}
$('#country-picker').addEventListener('click', (e) => {
  const b = e.target.closest('[data-country]');
  if (!b) return;
  country = b.dataset.country;
  try { localStorage.setItem('jobpilot.country', country); } catch { /* stockage indisponible */ }
  renderCountries();
});
const flagOf = (code) => state?.countries.find((x) => x.code === (code || 'FR'))?.flag || '';

$('#btn-run').onclick = guard(async () => { await api('/api/run', { method: 'POST', body: { country } }); toast(`Exécution lancée ${flagOf(country)}`); await refresh(); await loadLive(); });
for (const b of $$('.focus-btn')) {
  b.onclick = guard(async () => {
    await api('/api/run', { method: 'POST', body: { only: b.dataset.only, country } });
    toast(`Recherche ciblée lancée ${flagOf(country)} : ${b.textContent.trim()}`);
    await refresh(); await loadLive();
  });
}
$('#btn-stop').onclick = guard(async () => { await api('/api/run/stop', { method: 'POST' }); toast('Arrêt demandé : l’élément en cours sera terminé'); });
$('#btn-sync').onclick = guard(async () => {
  const r = await api('/api/sync', { method: 'POST' });
  toast(`${r.sent} envoi(s) détecté(s), ${r.replies} réponse(s), ${r.removed} brouillon(s) supprimé(s)`);
  await refresh();
});

// ---------- Offres ----------
async function loadOffers() {
  const sel = $('#offer-track');
  if (sel.options.length === 1) {
    for (const t of state.tracks.filter((x) => x.kind === 'offres')) sel.insertAdjacentHTML('beforeend', `<option value="${t.id}">${esc(t.label)}</option>`);
  }
  const q = new URLSearchParams({ track: sel.value, status: $('#offer-status').value });
  const offers = await api(`/api/offers?${q}`);
  $('#offers-table tbody').innerHTML = offers.length ? offers.map((o) => `
    <tr>
      <td><span class="pill">${esc(trackLabel(o.track))}</span></td>
      <td>${link(o.url, o.title)}<br><span class="muted small">${esc([o.contract, o.city].filter(Boolean).join(' · '))} · ${esc(o.source)} · ${fmt(o.published_at || o.created_at)}</span></td>
      <td>${flagOf(o.country)} ${esc(o.company || '—')}</td>
      <td title="${esc(o.keywords)}">${o.score}</td>
      <td>${o.email ? esc(o.email) : link(o.apply_url, 'Postuler')}</td>
      <td><span class="pill ${esc(o.status)}">${esc(STATUS_LABEL[o.status] || o.status)}</span>${o.reason ? `<br><span class="muted small ${o.reason.startsWith('Attention') ? 'warn' : ''}">${esc(o.reason)}</span>` : ''}</td>
      <td class="small">${['à_postuler', 'ignorée', 'postulé'].includes(o.status) && !o.application_id ? `
        ${o.status !== 'postulé' ? `<button class="link" data-ostatus="postulé" data-id="${o.id}">J’ai postulé</button><br>` : ''}
        ${o.status !== 'ignorée' ? `<button class="link" data-ostatus="ignorée" data-id="${o.id}">Ignorer</button>` : `<button class="link" data-ostatus="à_postuler" data-id="${o.id}">Remettre</button>`}
        <br><a href="/api/cv/${esc(o.track)}" target="_blank">CV à utiliser</a>` : ''}</td>
    </tr>`).join('') : '<tr><td colspan="7" class="muted">Aucune offre ici pour l’instant.</td></tr>';
}
$('#offer-track').onchange = guard(loadOffers);
$('#offer-status').onchange = guard(loadOffers);

// ---------- Candidatures ----------
let apps = [];
async function loadApps() { apps = await api('/api/applications'); renderApps(); }
function renderApps() {
  const q = $('#app-filter').value.toLowerCase();
  const rows = apps.filter((a) => !q || `${a.company} ${a.email}`.toLowerCase().includes(q));
  $('#apps-table tbody').innerHTML = rows.length ? rows.map((a) => `
    <tr>
      <td>${flagOf(a.country)} <b>${esc(a.company)}</b><br><span class="muted small">${a.type === 'recruteur' ? 'Cabinet de recrutement' : a.type === 'offre' ? 'Réponse à une offre' : a.type === 'entreprise' ? 'Entreprise' : 'ESN'}${a.siren && /^\d{9}$/.test(a.siren) ? ' · SIREN ' + esc(a.siren) : ''}</span></td>
      <td>${esc(trackLabel(a.track))}</td>
      <td>${esc(a.email)}</td>
      <td>${link(a.proof_url)}<span class="excerpt">« ${esc((a.proof_excerpt || '').slice(0, 200))} »</span></td>
      <td><span class="pill ${esc(a.status)}">${esc(STATUS_LABEL[a.status] || a.status)}</span></td>
      <td class="small">${fmt(a.replied_at || a.sent_at || a.created_at)}</td>
      <td>${a.status === 'brouillon' ? '<a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener">Ouvrir Gmail</a>' : ''}</td>
    </tr>`).join('') : '<tr><td colspan="7" class="muted">Aucune candidature pour l’instant.</td></tr>';
}
$('#app-filter').oninput = renderApps;

// ---------- Pistes ----------
const joinList = (a) => (a || []).join(', ');
function renderTracks() {
  $('#tracks-list').innerHTML = state.tracks.map((t) => `
    <details class="card track" data-track="${t.id}" ${t.hasCv ? '' : 'open'}>
      <summary>
        <span><b>${esc(t.label)}</b> <span class="muted small">· ${t.today}/${t.quota} aujourd’hui · ${t.kind === 'spontane' ? 'ESN et cabinets, sans offre' : 'offres d’emploi'}</span></span>
        <span class="small">${t.hasCv ? `✓ CV · <a href="/api/cv/${t.id}" target="_blank">voir</a>` : '<span class="warn">CV manquant</span>'}</span>
      </summary>
      <div class="grid3">
        <label class="inline"><input type="checkbox" name="enabled" ${t.enabled ? 'checked' : ''}> Piste active</label>
        <label>Quota par jour <input type="number" name="quota" min="0" max="100" value="${t.quota}"></label>
      </div>
      <label>Poste visé (variable <code>{{poste}}</code>) <input name="poste" value="${esc(t.poste)}"></label>
      <form class="cv-form row wrap" data-track="${t.id}">
        <label class="inline">CV de cette piste (PDF) <input type="file" name="cv" accept="application/pdf" required></label>
        <button class="ghost">Importer</button>
      </form>
      ${t.kind === 'offres' ? `
        <label>Recherches France Travail (une recherche par ligne ou virgule) <textarea name="queries" rows="2">${esc(joinList(t.queries))}</textarea></label>
        <label>Mots-clés du titre (5 points chacun) <textarea name="title_keywords" rows="3">${esc(joinList(t.title_keywords))}</textarea></label>
        <label>Mots-clés de la description (1 point chacun) <textarea name="desc_keywords" rows="3">${esc(joinList(t.desc_keywords))}</textarea></label>
        <label>Mots qui écartent l’offre (dans le titre) <textarea name="exclude" rows="2">${esc(joinList(t.exclude))}</textarea></label>
        <h2>Modèle de réponse à une offre</h2>
        <p class="muted small">Variables en plus : ${state.offerTemplateVars.map((v) => `<code>{{${v}}}</code>`).join(' ')} (<code>{{reference}}</code> et <code>{{au_sein_de}}</code> sont vides si l’offre n’a pas de référence ou d’entreprise).</p>
        <label>Objet <input name="subject" value="${esc(t.template.subject)}"></label>
        <label>Message <textarea name="body" rows="16">${esc(t.template.body)}</textarea></label>
        <details><summary>Aperçu</summary><div class="preview"></div></details>
        <h2>Modèle de candidature spontanée ${esc(t.label)}</h2>
        <p class="muted small">Utilisé pour une entreprise sans offre, mais dont le site montre cette spécialité (ex. Power BI, décisionnel pour BI / Data).</p>
        <label>Objet <input name="spont_subject" value="${esc(t.spont_template.subject)}"></label>
        <label>Message <textarea name="spont_body" rows="14">${esc(t.spont_template.body)}</textarea></label>
      ` : '<p class="muted small">Les messages des candidatures spontanées sont dans « Modèles spontanés ».</p>'}
      <div class="row">
        <button class="primary" data-save-track="${t.id}">Enregistrer la piste</button>
        <button class="ghost" data-reset-track="${t.id}">Réglages d’origine</button>
      </div>
    </details>`).join('');
  for (const card of $$('[data-track].track')) {
    if (!$('[name=body]', card)) continue;
    const upd = () => trackPreview(card);
    card.addEventListener('input', () => { clearTimeout(card.t); card.t = setTimeout(upd, 300); });
    upd();
  }
}
async function trackPreview(card) {
  const r = await api('/api/templates/preview', { method: 'POST', body: { track: card.dataset.track, subject: $('[name=subject]', card).value, body: $('[name=body]', card).value } });
  $('.preview', card).textContent = `Objet : ${r.subject}\n\n${r.body}`;
}
function readTrack(card) {
  const v = (n) => $(`[name=${n}]`, card)?.value;
  const t = { id: card.dataset.track, enabled: $('[name=enabled]', card).checked, quota: v('quota'), poste: v('poste') };
  if ($('[name=queries]', card)) {
    Object.assign(t, { queries: v('queries'), title_keywords: v('title_keywords'), desc_keywords: v('desc_keywords'), exclude: v('exclude'), template: { subject: v('subject'), body: v('body') }, spont_template: { subject: v('spont_subject'), body: v('spont_body') } });
  }
  return t;
}

// ---------- Modèles spontanés ----------
function fillTemplates() {
  $('#vars').innerHTML = state.templateVars.map((v) => `<code>{{${v}}}</code>`).join(' ');
  for (const card of $$('[data-tpl]')) {
    const t = state.templates[card.dataset.tpl];
    $('[name=subject]', card).value = t.subject;
    $('[name=body]', card).value = t.body;
    preview(card);
  }
}
async function preview(card) {
  const r = await api('/api/templates/preview', { method: 'POST', body: { track: 'spontane', subject: $('[name=subject]', card).value, body: $('[name=body]', card).value } });
  $('.preview', card).textContent = `Objet : ${r.subject}\n\n${r.body}`;
}
for (const card of $$('[data-tpl]')) card.addEventListener('input', () => { clearTimeout(card.t); card.t = setTimeout(() => preview(card), 300); });
$('#tpl-save').onclick = guard(async () => {
  const body = {};
  for (const card of $$('[data-tpl]')) body[card.dataset.tpl] = { subject: $('[name=subject]', card).value, body: $('[name=body]', card).value };
  state.templates = await api('/api/templates', { method: 'POST', body });
  toast('Modèles enregistrés');
});
$('#tpl-reset').onclick = guard(async () => {
  if (!confirm('Remplacer tes modèles par ceux d’origine ?')) return;
  state.templates = await api('/api/templates/reset', { method: 'POST' });
  fillTemplates();
});

// ---------- Écartées ----------
const COMPANY_STATUS = { no_site: 'Site introuvable', no_email: 'Pas d’adresse', duplicate: 'Déjà contactée', excluded: 'Exclue', error: 'Erreur' };
async function loadExcluded() {
  const [ex, comps] = await Promise.all([api('/api/exclusions'), api('/api/companies' + ($('#comp-filter').value ? `?status=${$('#comp-filter').value}` : ''))]);
  $('#excl-list').innerHTML = ex.length ? ex.map((e) => `<li><span><b>${esc(e.value)}</b> <span class="muted small">${esc({ domain: 'domaine', email: 'adresse', siren: 'SIREN' }[e.kind])}${e.reason ? ' · ' + esc(e.reason) : ''}</span></span><button class="link" data-del="${e.id}">Retirer</button></li>`).join('') : '<li class="muted">Aucune exclusion.</li>';
  $('#comp-table tbody').innerHTML = comps.length ? comps.map((c) => `
    <tr>
      <td><b>${esc(c.name)}</b><br><span class="muted small">SIREN ${esc(c.siren)} · ${esc(c.headcount || '')}</span></td>
      <td>${esc(c.city)}</td>
      <td>${c.website ? link(c.website, c.domain) : '—'}</td>
      <td><span class="pill">${esc(COMPANY_STATUS[c.status] || c.status)}</span><br><span class="muted small">${esc(c.reason || '')}</span></td>
      <td>${['no_site', 'no_email', 'error'].includes(c.status) ? `<button class="link" data-retry="${esc(c.siren)}">Réessayer</button>` : ''}</td>
    </tr>`).join('') : '<tr><td colspan="5" class="muted">Rien ici.</td></tr>';
}
$('#comp-filter').onchange = guard(loadExcluded);
$('#excl-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  await api('/api/exclusions', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  e.target.reset();
  await loadExcluded();
});

// ---------- Clics (délégation) ----------
document.addEventListener('click', guard(async (e) => {
  const d = e.target.dataset || {};
  if (d.del) { await api(`/api/exclusions/${d.del}`, { method: 'DELETE' }); await loadExcluded(); }
  if (d.retry) { await api(`/api/companies/${d.retry}/retry`, { method: 'POST' }); toast('Elle sera réexaminée à la prochaine exécution'); await loadExcluded(); }
  if (d.run) await showRun(d.run);
  if (d.ostatus) { await api(`/api/offers/${d.id}/status`, { method: 'POST', body: { status: d.ostatus } }); await loadOffers(); await refresh(); }
  if (d.saveTrack) {
    e.preventDefault();
    const card = e.target.closest('.track');
    await api('/api/tracks', { method: 'POST', body: [readTrack(card)] });
    await refresh();
    toast('Piste enregistrée');
  }
  if (d.resetTrack) {
    e.preventDefault();
    if (!confirm('Remettre les mots-clés, le quota et le modèle d’origine pour cette piste ?')) return;
    await api(`/api/tracks/${d.resetTrack}/reset`, { method: 'POST' });
    await refresh(); renderTracks();
  }
}));
document.addEventListener('submit', guard(async (e) => {
  if (!e.target.classList.contains('cv-form')) return;
  e.preventDefault();
  await api(`/api/cv/${e.target.dataset.track}`, { method: 'POST', body: new FormData(e.target) });
  toast('CV importé');
  await refresh(); renderTracks();
}));

// ---------- Historique ----------
async function loadRuns() {
  const runs = await api('/api/runs');
  $('#runs-table tbody').innerHTML = runs.length ? runs.map((r) => `
    <tr><td>${r.id}</td><td>${fmt(r.started_at)}</td><td>${esc(r.trigger)}</td>
    <td>${esc(r.status)}${r.error ? `<br><span class="muted small">${esc(r.error)}</span>` : ''}</td>
    <td>${r.companies_checked}</td><td>${r.drafts_created}</td>
    <td><button class="link" data-run="${r.id}">Détail</button></td></tr>`).join('') : '<tr><td colspan="7" class="muted">Aucune exécution.</td></tr>';
}
async function showRun(id) {
  const events = await api(`/api/runs/${id}/events`);
  const box = $('#run-detail');
  box.hidden = false;
  $('h2', box).textContent = `Exécution n° ${id}`;
  $('.events', box).innerHTML = events.map((e) => `<li class="${e.level}"><time>${time(e.at)}</time>${esc(e.message)}</li>`).join('');
  box.scrollIntoView({ behavior: 'smooth' });
}

// ---------- Profil ----------
function fillProfile() {
  const f = $('#profile-form');
  for (const k of ['prenom', 'nom', 'telephone', 'linkedin', 'disponibilite', 'mobilite']) f.elements[k].value = state.profile[k] || '';
  $('#profile-state').textContent = state.profile.validated ? '✓ Profil validé' : 'Profil non validé';
}
$('#profile-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  state.profile = await api('/api/profile', { method: 'POST', body: { ...Object.fromEntries(new FormData(e.target)), validated: true } });
  toast('Profil validé');
  await refresh(); fillProfile();
});

// ---------- Réglages ----------
function fillSettings() {
  const g = state.gmail;
  $('#gmail-state').innerHTML = g.connected
    ? `<p>✓ Connecté à <b>${esc(g.email)}</b></p>`
    : `<p class="muted">${g.hasCredentials ? 'Identifiants importés. Clique sur « Connecter Gmail ».' : 'Étape 1 : importe le fichier JSON d’identifiants créé dans Google Cloud (voir le README).'}</p>`;
  $('#cred-form').hidden = g.connected;
  $('#gmail-connect').hidden = !g.hasCredentials || g.connected;
  $('#gmail-connect').textContent = g.connected ? 'Reconnecter Gmail' : 'Connecter Gmail';
  $('#gmail-disconnect').hidden = !g.connected;

  const ft = state.francetravail;
  $('#ft-state').innerHTML = !ft.configured
    ? '<p class="warn">Non connecté : les offres France Travail ne sont pas cherchées.</p>'
    : ft.tested_at
      ? `<p>✓ Connecté (identifiant ${esc(ft.client_id.slice(0, 16))}…), testé le ${fmt(ft.tested_at)}.<br>
          ${ft.apis?.labonneboite ? '✓' : '✗'} La Bonne Boîte (entreprises qui recrutent, pour les candidatures spontanées)<br>
          ${ft.apis?.offres ? '✓' : '✗'} Offres d’emploi${ft.apis?.offres ? '' : ' <span class="muted">— plus en libre-service, à demander via le formulaire de contact de francetravail.io</span>'}</p>`
      : `<p class="warn">Identifiants enregistrés (${esc(ft.client_id.slice(0, 16))}…) mais pas encore validés : ajoute l’API « La Bonne Boite v2 » à ton application sur francetravail.io, puis clique sur « Retester ».</p>`;
  $('#ft-retest').hidden = !ft.configured;
  $('#ft-form').elements.client_id.value = ft.client_id || '';
  $('#ft-form').elements.client_secret.value = '';
  $('#ft-remove').hidden = !ft.configured;

  const b = state.boards || {};
  $('#boards-state').innerHTML = `<p>${b.adzuna ? `✓ Adzuna connecté (${esc(b.adzuna_app_id)}), testé le ${fmt(b.adzuna_tested_at)}` : '✗ Adzuna non configuré'}<br>
    ${b.jooble ? `✓ Jooble connecté, testé le ${fmt(b.jooble_tested_at)}` : '✗ Jooble non configuré'}<br>
    ✓ Télétravail (sans clé)${b.remote_at ? `, dernière lecture le ${fmt(b.remote_at)}` : ''}</p>`;
  $('#boards-form').elements.adzuna_app_id.value = b.adzuna_app_id || '';
  $('#boards-form').elements.adzuna_app_key.value = '';
  $('#boards-form').elements.jooble_key.value = '';
  $('#adzuna-remove').hidden = !b.adzuna;
  $('#jooble-remove').hidden = !b.jooble;

  const s = state.settings;
  $('#naf-list').innerHTML = Object.entries(state.nafCodes).map(([code, info]) =>
    `<label><input type="checkbox" name="naf" value="${code}" ${s.naf_codes.includes(code) ? 'checked' : ''}> ${esc(info.label)} <span class="muted small">${code}</span></label>`).join('');
  const f = $('#settings-form');
  for (const cb of $$('[name=cat]', f)) cb.checked = s.categories.includes(cb.value);
  for (const cb of $$('[name=ct]', f)) cb.checked = s.contract_types.includes(cb.value);
  f.elements.departements.value = s.departements.join(', ');
  for (const k of ['max_companies_per_run', 'recheck_after_days', 'schedule_cron', 'company_cooldown_days', 'offers_published_days']) f.elements[k].value = s[k];
  f.elements.schedule_enabled.checked = s.schedule_enabled;
  loadList().catch((e) => toast(e.message, true));
  $('#sched-countries').innerHTML = state.countries.map((c) =>
    `<label><input type="checkbox" name="sc" value="${c.code}" ${(s.scheduled_countries || ['FR']).includes(c.code) ? 'checked' : ''}> ${c.flag} ${esc(c.label)}</label>`).join('');
}
$('#settings-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  const f = e.target;
  state.settings = await api('/api/settings', { method: 'POST', body: {
    naf_codes: $$('[name=naf]:checked', f).map((x) => x.value),
    categories: $$('[name=cat]:checked', f).map((x) => x.value),
    contract_types: $$('[name=ct]:checked', f).map((x) => x.value),
    departements: f.elements.departements.value.split(/[,;\s]+/).filter(Boolean),
    max_companies_per_run: f.elements.max_companies_per_run.value,
    recheck_after_days: f.elements.recheck_after_days.value,
    company_cooldown_days: f.elements.company_cooldown_days.value,
    offers_published_days: f.elements.offers_published_days.value,
    schedule_enabled: f.elements.schedule_enabled.checked,
    schedule_cron: f.elements.schedule_cron.value.trim(),
    scheduled_countries: $$('[name=sc]:checked', f).map((x) => x.value),
  } });
  toast('Réglages enregistrés');
});
$('#ft-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  toast('Test de la connexion France Travail…');
  await api('/api/francetravail', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  toast('France Travail connecté');
  await refresh(); fillSettings();
});
$('#boards-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  toast('Test des clés…');
  const r = await api('/api/boards', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
  toast(r.message);
  await refresh(); fillSettings();
});
for (const which of ['adzuna', 'jooble']) {
  $(`#${which}-remove`).onclick = guard(async () => { await api('/api/boards/remove', { method: 'POST', body: { which } }); await refresh(); fillSettings(); });
}
// ---------- Listes d'entreprises par pays ----------
let listCountry = 'TN';
async function loadList() {
  $('#list-country').innerHTML = state.countries.map((c) => `<button type="button" data-list-country="${c.code}" class="${c.code === listCountry ? 'selected' : ''}"><span class="f">${c.flag}</span>${esc(c.label)}</button>`).join('');
  const r = await api(`/api/lists/${listCountry}`);
  $('#list-text').value = r.text;
  $('#list-count').textContent = `${r.count} entreprise(s) dans la liste ${flagOf(listCountry)}`;
}
$('#list-country').addEventListener('click', guard(async (e) => {
  const b = e.target.closest('[data-list-country]');
  if (!b) return;
  listCountry = b.dataset.listCountry;
  await loadList();
}));
$('#list-save').onclick = guard(async () => {
  const r = await api(`/api/lists/${listCountry}`, { method: 'POST', body: { text: $('#list-text').value } });
  toast(`Liste ${flagOf(listCountry)} enregistrée : ${r.count} entreprise(s)`);
  await loadList();
});

$('#ft-import').onclick =guard(async () => {
  const file = $('#ft-file').files[0];
  if (!file) throw new Error('Choisis d’abord le fichier JSON téléchargé sur francetravail.io');
  const fd = new FormData();
  fd.append('file', file);
  const r = await api('/api/francetravail/file', { method: 'POST', body: fd });
  if (r.tested) toast('France Travail connecté');
  else toast(`Identifiants enregistrés, mais le test a échoué : ${r.warning}`, true);
  await refresh(); fillSettings();
});
$('#ft-retest').onclick = guard(async () => {
  toast('Test de la connexion France Travail…');
  await api('/api/francetravail/retest', { method: 'POST' });
  toast('France Travail connecté');
  await refresh(); fillSettings();
});
$('#ft-remove').onclick =guard(async () => { await api('/api/francetravail/remove', { method: 'POST' }); await refresh(); fillSettings(); });
$('#cred-form').onsubmit = guard(async (e) => {
  e.preventDefault();
  await api('/api/google-credentials', { method: 'POST', body: new FormData(e.target) });
  toast('Identifiants importés');
  await refresh(); fillSettings();
});
$('#gmail-disconnect').onclick = guard(async () => { await api('/api/gmail/disconnect', { method: 'POST' }); await refresh(); fillSettings(); });

// ---------- Démarrage ----------
(async () => {
  try {
    await refresh();
    route();
    await loadLive();
  } catch (e) { toast(e.message, true); }
  setInterval(async () => {
    try {
      const wasRunning = Boolean(state?.run);
      await refresh();
      if (state.run || wasRunning) {
        await loadLive();
        if (!$('#candidatures').hidden) await loadApps();
        if (!$('#offres').hidden) await loadOffers();
      }
    } catch { /* serveur arrêté */ }
  }, 3000);
})();

// ---------- Coller une annonce (toutes pistes) et Annonce BI / Data ----------
// Les deux rubriques partagent le même code ; la rubrique BI / Data force la piste « data » (CV BI / Data).
const VERDICT_LABEL = { bon: 'Bonne correspondance', moyen: 'Correspondance moyenne', faible: 'Correspondance faible' };
const pastePages = [];

function setupPastePage({ section, prefix, forcedTrack = null }) {
  const page = { section, prefix, forcedTrack, images: [], results: [] };
  pastePages.push(page);
  const el = (id) => $(`#${prefix}-${id}`);

  const showThumbs = () => {
    el('thumbs').innerHTML = page.images.map((f, i) => `<figure><img src="${URL.createObjectURL(f)}" alt="capture ${i + 1}"><button type="button" class="ghost" data-rm="${i}" title="Retirer">×</button></figure>`).join('');
  };
  page.addImages = (files) => {
    for (const f of files) if (f.type.startsWith('image/')) page.images.push(f);
    page.images = page.images.slice(0, 10);
    showThumbs();
  };
  el('files').onchange = (e) => { page.addImages(e.target.files); e.target.value = ''; };
  el('thumbs').onclick = (e) => {
    const i = e.target.dataset.rm;
    if (i == null) return;
    page.images.splice(Number(i), 1);
    showThumbs();
  };
  const drop = el('drop');
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); page.addImages(e.dataTransfer.files); };

  el('form').onsubmit = guard(async (e) => {
    e.preventDefault();
    const fd = new FormData();
    fd.append('text', el('text').value);
    if (forcedTrack) fd.append('track', forcedTrack);
    for (const f of page.images) fd.append('images', f, f.name || 'capture.png');
    el('go').disabled = true;
    el('wait').hidden = false;
    try {
      page.results = await api('/api/paste/analyze', { method: 'POST', body: fd });
    } finally {
      el('go').disabled = false;
      el('wait').hidden = true;
    }
    renderPasteResults(page);
  });

  el('results').addEventListener('change', (e) => {
    if (e.target.dataset.f !== 'track') return;
    e.target.closest('.card').querySelector('[data-cvlink]').href = `/api/cv/${e.target.value}`;
  });
  el('results').addEventListener('click', guard(async (e) => {
    const i = e.target.dataset.draft;
    if (i == null) return;
    const card = e.target.closest('.card');
    const r = page.results[Number(i)];
    const f = (name) => card.querySelector(`[data-f="${name}"]`);
    const body = {
      email: f('email').value.trim(), track: forcedTrack || f('track').value, title: f('title').value, company: f('company').value,
      subject: f('subject').value, body: f('body').value, force: f('force').checked,
      excerpt: r.text, city: r.city, score: r.score, verdict: r.verdict, keywords: r.keywords.join(', '),
    };
    if (r.flags.some((x) => x.level === 'bloquant') && !confirm('L’annonce contient un point bloquant (voir en rouge). Créer le brouillon quand même ?')) return;
    e.target.disabled = true;
    try {
      const res = await api('/api/paste/draft', { method: 'POST', body });
      card.querySelector('[data-done]').innerHTML = `<p class="paste-done">✅ Brouillon créé pour ${esc(res.email)} avec « ${esc(res.cv)} ». <a href="https://mail.google.com/mail/u/0/#drafts" target="_blank" rel="noopener">Ouvrir mes brouillons Gmail</a></p>`;
      await refresh();
    } catch (err) {
      e.target.disabled = false;
      throw err;
    }
  }));
}

function renderPasteResults(page) {
  const tracks = state?.tracks || [];
  const forced = tracks.find((t) => t.id === page.forcedTrack);
  $(`#${page.prefix}-results`).innerHTML = page.results.map((r, i) => {
    const chips = (list, cls) => list.map((s) => `<span class="chip ${cls} ${s.kind === 'bonus' ? 'bonus' : ''}" title="${s.kind === 'bonus' ? 'un plus' : 'demandé'}">${esc(s.skill)}${s.kind === 'bonus' ? ' (+)' : ''}</span>`).join('');
    const emailField = r.emails.length > 1
      ? `<select data-f="email">${r.emails.map((m) => `<option>${esc(m)}</option>`).join('')}</select>`
      : `<input data-f="email" value="${esc(r.email)}" placeholder="adresse e-mail (introuvable dans l’annonce)">`;
    const trackField = forced
      ? `<input value="${esc(forced.label)} (CV ${esc(forced.label)}${forced.hasCv ? '' : ' manquant !'})" disabled>`
      : `<select data-f="track">${tracks.map((t) => `<option value="${t.id}" ${t.id === r.track ? 'selected' : ''}>${esc(t.label)}${t.hasCv ? '' : ' (CV manquant)'}</option>`).join('')}</select>`;
    return `
    <div class="card" data-i="${i}">
      <div class="paste-head">
        <div>
          <h2>${esc(r.title || 'Poste non reconnu')}${r.company ? ` · ${esc(r.company)}` : ''}${r.city ? ` <span class="muted small">📍 ${esc(r.city)}</span>` : ''}</h2>
          <div class="muted small">${forced ? `CV joint : <b>${esc(forced.label)}</b>` : `Piste : <b>${esc(r.trackLabel)}</b>`}${r.years ? ` · Expérience demandée : ${r.years.min}${r.years.max ? ` à ${r.years.max}` : '+'} ans` : ''}</div>
        </div>
        <div style="text-align:right">
          <div class="score-ring ${r.verdict}">${r.score} %</div>
          <div class="small ${r.verdict === 'bon' ? '' : 'warn'}">${VERDICT_LABEL[r.verdict]}</div>
          ${r.skills.pct != null ? `<div class="muted small">Compétences : ${r.skills.pct} %</div>` : ''}
        </div>
      </div>
      ${r.flags.map((f) => `<div class="flag-line ${f.level}">${f.level === 'bloquant' ? '⛔' : f.level === 'attention' ? '⚠️' : 'ℹ️'} ${esc(f.label)}</div>`).join('')}
      ${r.skills.have.length || r.skills.missing.length ? `
        <div class="small" style="margin-top:8px">Ce que tu as : <span class="skills">${chips(r.skills.have, 'have') || '<span class="muted">—</span>'}</span></div>
        <div class="small">Ce qui manque à ton CV : <span class="skills">${chips(r.skills.missing, 'miss') || '<span class="muted">rien 🎉</span>'}</span></div>` : ''}
      ${r.alreadyUsed ? `<div class="flag-line bloquant">⛔ ${esc(r.email)} a déjà reçu une candidature : JobPilot ne la recontactera pas.</div>` : ''}
      ${!r.email ? '<div class="flag-line attention">⚠️ Pas d’adresse e-mail dans l’annonce : écris-la à la main ou postule par le lien de l’annonce.</div>' : ''}
      ${!r.company ? '<div class="flag-line attention">⚠️ Entreprise non trouvée dans l’annonce : écris son nom à la main.</div>' : ''}
      <div class="grid2" style="margin-top:12px">
        <label>À ${emailField}</label>
        <label>${forced ? 'CV joint' : 'Piste et CV joint'} ${trackField}</label>
        <label>Intitulé <input data-f="title" value="${esc(r.title)}"></label>
        <label>Entreprise <input data-f="company" value="${esc(r.company)}"></label>
      </div>
      <label>Objet <input data-f="subject" value="${esc(r.subject)}"></label>
      <label>Message (modifie-le librement)<textarea data-f="body" class="paste-body">${esc(r.body)}</textarea></label>
      <div class="row" style="margin-top:10px">
        <button type="button" class="primary" data-draft="${i}" ${r.alreadyUsed ? 'disabled' : ''}>Créer le brouillon Gmail</button>
        <label class="inline small"><input type="checkbox" data-f="force"> Créer quand même (entreprise déjà contactée pour un autre poste)</label>
        <a href="/api/cv/${esc(r.track)}" target="_blank" class="small" data-cvlink>Voir le CV joint</a>
      </div>
      <div data-done></div>
    </div>`;
  }).join('');
}

setupPastePage({ section: 'coller', prefix: 'paste' });
setupPastePage({ section: 'bidata', prefix: 'bi', forcedTrack: 'data' });

// Ctrl+V d'une capture : elle va dans la rubrique affichée.
document.addEventListener('paste', (e) => {
  const page = pastePages.find((p) => !$('#' + p.section).hidden);
  if (!page) return;
  const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (imgs.length) { e.preventDefault(); page.addImages(imgs); }
});
