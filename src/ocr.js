// Lecture du texte d'une capture d'écran (OCR Tesseract, gratuit, sur ton PC).
// La première fois, les données de langue (français + anglais, ~15 Mo) sont téléchargées puis gardées dans data/ocr.
import fs from 'node:fs';
import path from 'node:path';
import { createWorker } from 'tesseract.js';
import { DATA_DIR } from './config.js';

const CACHE = path.join(DATA_DIR, 'ocr');
let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    fs.mkdirSync(CACHE, { recursive: true });
    workerPromise = createWorker(['fra', 'eng'], 1, {
      cachePath: CACHE,
      // Sans ce gestionnaire, une image illisible ferait planter tout le serveur.
      errorHandler: (err) => console.error('[JobPilot] OCR :', err?.message || err),
    }).catch((err) => { workerPromise = null; throw err; });
  }
  return workerPromise;
}

/** Texte lu dans une image (PNG, JPG, WebP…). */
export async function imageToText(buffer) {
  const worker = await getWorker();
  const { data } = await worker.recognize(buffer);
  // L'OCR lit souvent « @ » comme « ® » ou « (@ » : on remet les adresses en forme.
  return (data.text || '')
    .replace(/\s*[®©]\s*/g, '@')
    .replace(/(\S)\s+@\s+(\S)/g, '$1@$2')
    .replace(/[|]/g, 'l');
}
