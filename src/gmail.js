// Accès Gmail — RÈGLE ABSOLUE : JobPilot ne fait QUE des brouillons et des lectures.
// Ce fichier est le seul à parler à Gmail, et il n'appelle jamais aucune fonction d'envoi.
// Le test test/no-send.test.js vérifie qu'aucune fonction d'envoi n'apparaît dans le code.
import fs from 'node:fs';
import { OAuth2Client } from 'google-auth-library';
import { gmail as gmailApi } from '@googleapis/gmail';
import { GOOGLE_CREDENTIALS_PATH, GOOGLE_TOKEN_PATH, HOST, PORT } from './config.js';
import { buildMime, toBase64Url } from './mime.js';

// gmail.compose : créer des brouillons. gmail.readonly : vérifier les doublons et les réponses.
// (Gmail refuse les libellés sur les brouillons : la piste se voit dans JobPilot et dans le nom du CV joint.)
export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.readonly',
];
export const REDIRECT_URI = `http://${HOST}:${PORT}/api/gmail/callback`;

function readCredentials() {
  if (!fs.existsSync(GOOGLE_CREDENTIALS_PATH)) return null;
  const raw = JSON.parse(fs.readFileSync(GOOGLE_CREDENTIALS_PATH, 'utf8'));
  const c = raw.installed || raw.web;
  if (!c?.client_id || !c?.client_secret) throw new Error('Fichier d’identifiants Google invalide (client_id / client_secret manquants)');
  return c;
}

function oauthClient() {
  const c = readCredentials();
  if (!c) return null;
  return new OAuth2Client({ clientId: c.client_id, clientSecret: c.client_secret, redirectUri: REDIRECT_URI });
}

export function saveCredentials(json) {
  const parsed = typeof json === 'string' ? JSON.parse(json) : json;
  const c = parsed.installed || parsed.web;
  if (!c?.client_id || !c?.client_secret) throw new Error('Ce n’est pas un fichier d’identifiants OAuth Google (client_id / client_secret manquants)');
  fs.writeFileSync(GOOGLE_CREDENTIALS_PATH, JSON.stringify(parsed, null, 2));
}

export function getAuthUrl() {
  const client = oauthClient();
  if (!client) throw new Error('Ajoute d’abord ton fichier d’identifiants Google (page Réglages)');
  return client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES });
}

export async function handleCallback(code) {
  const client = oauthClient();
  const { tokens } = await client.getToken(code);
  fs.writeFileSync(GOOGLE_TOKEN_PATH, JSON.stringify(tokens, null, 2));
}

export function disconnect() {
  if (fs.existsSync(GOOGLE_TOKEN_PATH)) fs.unlinkSync(GOOGLE_TOKEN_PATH);
}

let cached = null;
function api() {
  if (cached) return cached;
  const client = oauthClient();
  if (!client || !fs.existsSync(GOOGLE_TOKEN_PATH)) throw new Error('Gmail non connecté');
  client.setCredentials(JSON.parse(fs.readFileSync(GOOGLE_TOKEN_PATH, 'utf8')));
  client.on('tokens', (t) => {
    const old = JSON.parse(fs.readFileSync(GOOGLE_TOKEN_PATH, 'utf8'));
    fs.writeFileSync(GOOGLE_TOKEN_PATH, JSON.stringify({ ...old, ...t }, null, 2));
  });
  cached = gmailApi({ version: 'v1', auth: client });
  return cached;
}
let statusCache = null; // { at, value } : l'interface interroge l'état toutes les 3 s
export const resetClient = () => { cached = null; statusCache = null; };

export async function status() {
  const hasCredentials = fs.existsSync(GOOGLE_CREDENTIALS_PATH);
  const hasToken = fs.existsSync(GOOGLE_TOKEN_PATH);
  if (!hasCredentials || !hasToken) return { hasCredentials, connected: false };
  if (statusCache && Date.now() - statusCache.at < 60_000) return statusCache.value;
  let value;
  try {
    const { data } = await api().users.getProfile({ userId: 'me' });
    value = { hasCredentials, connected: true, email: data.emailAddress };
  } catch (err) {
    value = { hasCredentials, connected: false, error: /invalid_grant/.test(err.message) ? 'autorisation expirée' : err.message };
  }
  statusCache = { at: Date.now(), value };
  return value;
}

const quote = (s) => s.replace(/["\\]/g, '');

async function search(q, maxResults = 1) {
  const { data } = await api().users.messages.list({ userId: 'me', q, maxResults, includeSpamTrash: false });
  return data.messages || [];
}

/**
 * Seules opérations Gmail disponibles dans JobPilot. Aucune n'envoie de message.
 */
export const safeGmail = Object.freeze({
  /** Crée un brouillon (jamais envoyé : c'est toi qui cliques sur Envoyer dans Gmail). */
  async createDraft({ to, subject, body, attachment }) {
    const raw = toBase64Url(buildMime({ to, subject, body, attachment }));
    const { data } = await api().users.drafts.create({ userId: 'me', requestBody: { message: { raw } } });
    return { id: data.id, messageId: data.message?.id };
  },

  /**
   * Y a-t-il déjà un échange avec cette adresse (ou ce domaine d'entreprise) dans Gmail ?
   * Passer domain = null pour une messagerie grand public (@gmail.com…).
   */
  async alreadyInGmail({ email, domain }) {
    const terms = [`to:"${quote(email)}"`, `from:"${quote(email)}"`];
    if (domain) terms.push(`to:"${quote(domain)}"`, `from:"${quote(domain)}"`);
    const found = await search(`{${terms.join(' ')}} in:anywhere`);
    return found.length ? `message ${found[0].id}` : null;
  },

  async draftExists(draftId) {
    try {
      await api().users.drafts.get({ userId: 'me', id: draftId, format: 'minimal' });
      return true;
    } catch (err) {
      if (err.code === 404 || err.status === 404) return false;
      throw err;
    }
  },

  /** Date d'envoi (ms) si un message envoyé à cette adresse existe, sinon null. */
  async findSent(email) {
    const found = await search(`in:sent to:"${quote(email)}"`);
    if (!found.length) return null;
    const { data } = await api().users.messages.get({ userId: 'me', id: found[0].id, format: 'minimal' });
    return Number(data.internalDate);
  },

  /** Date (ms) de la dernière réponse reçue de ce domaine après une date, sinon null. */
  async findReply(domain, afterMs) {
    const after = Math.floor(afterMs / 1000);
    const found = await search(`from:"${quote(domain)}" after:${after} -in:sent -in:drafts`);
    if (!found.length) return null;
    const { data } = await api().users.messages.get({ userId: 'me', id: found[0].id, format: 'minimal' });
    return Number(data.internalDate);
  },
});
