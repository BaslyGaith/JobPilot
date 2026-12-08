import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PORT = Number(process.env.JOBPILOT_PORT || 3210);
export const HOST = '127.0.0.1';
export const ROOT_DIR = root;
export const DATA_DIR = process.env.JOBPILOT_DATA_DIR || path.join(root, 'data');
export const DB_PATH = path.join(DATA_DIR, 'jobpilot.db');
export const CV_PATH = path.join(DATA_DIR, 'cv.pdf'); // v1 : un seul CV (sert de secours pour la piste spontanée)
export const CV_DIR = path.join(DATA_DIR, 'cv');
fs.mkdirSync(CV_DIR, { recursive: true });

/** Chemin du CV d'une piste ; pour la piste spontanée, l'ancien CV unique sert de secours. */
export function cvPath(trackId) {
  const p = path.join(CV_DIR, `${trackId}.pdf`);
  if (trackId === 'spontane' && !fs.existsSync(p) && fs.existsSync(CV_PATH)) return CV_PATH;
  return p;
}
export const GOOGLE_CREDENTIALS_PATH = path.join(DATA_DIR, 'google-credentials.json');
export const GOOGLE_TOKEN_PATH = path.join(DATA_DIR, 'google-token.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

// Codes NAF proposés dans les réglages.
export const NAF_CODES = {
  '62.02A': { label: 'Conseil en systèmes et logiciels informatiques (ESN)', type: 'esn' },
  '62.01Z': 'Programmation informatique',
  '62.02B': 'Tierce maintenance de systèmes informatiques',
  '62.03Z': 'Gestion d’installations informatiques',
  '62.09Z': 'Autres activités informatiques',
  '78.10Z': { label: 'Cabinets de recrutement / placement', type: 'recruteur' },
  '78.20Z': { label: 'Agences de travail temporaire (intérim)', type: 'recruteur' },
  '70.22Z': 'Conseil pour les affaires et la gestion',
};

export function nafInfo(code) {
  const v = NAF_CODES[code];
  if (!v) return { label: code, type: 'esn' };
  if (typeof v === 'string') return { label: v, type: 'esn' };
  return v;
}
