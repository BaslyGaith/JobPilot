// JobPilot ne doit JAMAIS envoyer d'e-mail. Ce test échoue si une fonction d'envoi apparaît dans le code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.JOBPILOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-nosend-'));

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(path.join(dir, d.name)) : /\.(js|mjs|cjs|html)$/.test(d.name) ? [path.join(dir, d.name)] : []);
}

test('aucune fonction d’envoi Gmail dans le code', () => {
  const forbidden = [
    /\b(messages|drafts)\s*\.\s*send\b/,          // users.messages.send / users.drafts.send
    /\[\s*['"`]send['"`]\s*\]/,                    // accès détourné ['send']
    /gmail\.send\b/,                              // droit d'envoi
    /auth\/gmail\.modify\b/, /mail\.google\.com\/['"`]/, // droits complets
    /\bnodemailer\b/, /\bsmtp\b/i,                // autres façons d'envoyer
    /\/messages\/send\b/, /\/drafts\/send\b/,     // appel HTTP direct
  ];
  for (const f of [...files(path.join(root, 'src')), ...files(path.join(root, 'public'))]) {
    const code = fs.readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '');
    for (const re of forbidden) assert.ok(!re.test(code), `${path.relative(root, f)} contient ${re}`);
  }
});

test('le client Gmail ne propose que brouillons et lectures', async () => {
  const { safeGmail, SCOPES } = await import('../src/gmail.js');
  assert.deepEqual(Object.keys(safeGmail).sort(), ['alreadyInGmail', 'createDraft', 'draftExists', 'findReply', 'findSent']);
  assert.ok(Object.isFrozen(safeGmail));
  assert.deepEqual(SCOPES, [
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.readonly',
  ]);
});

test('seul src/gmail.js parle à Gmail', () => {
  for (const f of files(path.join(root, 'src'))) {
    if (f.endsWith('gmail.js')) continue;
    const code = fs.readFileSync(f, 'utf8');
    assert.ok(!/@googleapis\/gmail|googleapis/.test(code), `${path.relative(root, f)} importe l’API Gmail`);
  }
});
