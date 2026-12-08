import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate } from '../src/template.js';
import { buildMime, encodeHeader } from '../src/mime.js';

test('remplit le modèle et retire les lignes vides', () => {
  const out = renderTemplate('Bonjour {{entreprise}},\nTél. {{telephone}}\n{{linkedin}}\nFin', { entreprise: 'Acme', telephone: '06', linkedin: '' });
  assert.equal(out, 'Bonjour Acme,\nTél. 06\nFin');
});

test('construit un e-mail avec le CV en pièce jointe', () => {
  const pdf = Buffer.from('%PDF-1.4 faux cv');
  const mime = buildMime({ to: 'rh@acme.fr', subject: 'Candidature – Développeur', body: 'Bonjour,\nCordialement', attachment: { filename: 'CV Élise.pdf', content: pdf, mimeType: 'application/pdf' } });
  assert.match(mime, /^To: rh@acme\.fr\r\n/m);
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /Content-Type: application\/pdf/);
  assert.ok(mime.includes(pdf.toString('base64')));
  const b64Body = mime.split('Content-Transfer-Encoding: base64\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, '');
  assert.equal(Buffer.from(b64Body, 'base64').toString('utf8'), 'Bonjour,\r\nCordialement');
  assert.equal(encodeHeader('abc'), 'abc');
});
