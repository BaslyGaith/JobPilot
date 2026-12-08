import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractEmails, pickBestEmail, scoreEmail, decodeCfEmail, fixGluedTld, textHasSiren, textHasName,
  domainMatchesName, registrableDomain, deobfuscate,
} from '../src/emails.js';
import { readPage } from '../src/site.js';
import { guessDomains, isDirectory, parseDdg } from '../src/search.js';

test('extrait les adresses avec un extrait comme preuve', () => {
  const r = extractEmails('Pour postuler : recrutement@acme.fr ou contact@acme.fr. Merci');
  assert.deepEqual(r.map((x) => x.email), ['recrutement@acme.fr', 'contact@acme.fr']);
  assert.match(r[0].excerpt, /Pour postuler/);
});

test('ignore les noms de fichiers qui ressemblent à des adresses', () => {
  assert.deepEqual(extractEmails('logo@2x.png icon@3x.webp'), []);
});

test('remet en forme les adresses masquées', () => {
  assert.equal(deobfuscate('rh [at] acme [point] fr'), 'rh@acme.fr');
  assert.equal(deobfuscate('rh(arobase)acme.fr'), 'rh@acme.fr');
  assert.deepEqual(extractEmails('écrire à jobs [at] acme [dot] com').map((x) => x.email), ['jobs@acme.com']);
});

test('corrige une adresse collée au mot suivant', () => {
  assert.equal(fixGluedTld('administration@zsphere.frdirecteur'), 'administration@zsphere.fr');
  assert.equal(fixGluedTld('contact@acme.com'), 'contact@acme.com');
  assert.equal(fixGluedTld('contact@acme.comtelephone'), 'contact@acme.com');
});

test('décode les adresses protégées par Cloudflare', () => {
  const key = 0x42;
  const hex = key.toString(16) + [...'rh@acme.fr'].map((c) => (c.charCodeAt(0) ^ key).toString(16).padStart(2, '0')).join('');
  assert.equal(decodeCfEmail(hex), 'rh@acme.fr');
  const page = readPage(`<body><a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="${hex}">[email&#160;protected]</a></body>`, 'https://acme.fr/');
  assert.deepEqual(page.emails.map((e) => e.email), ['rh@acme.fr']);
});

test('préfère les adresses de recrutement, rejette dpo, noreply, marketing', () => {
  assert.ok(scoreEmail('recrutement@a.fr') > scoreEmail('contact@a.fr'));
  assert.ok(scoreEmail('contact@a.fr') > scoreEmail('jean.dupont2@a.fr'));
  for (const bad of ['dpo@a.fr', 'noreply@a.fr', 'rgpd@a.fr', 'marketing@a.fr', 'news@a.fr', 'votre@email.fr', 'admin@a.fr']) {
    assert.equal(scoreEmail(bad), -1, bad);
  }
  assert.ok(scoreEmail('administration@a.fr') >= 0);
});

test('ne garde que les adresses du domaine officiel', () => {
  const found = [
    { email: 'support@zohocorp.com', excerpt: '' },
    { email: 'emil@yoursite.com', excerpt: '' },
    { email: 'contact@acme-conseil.fr', excerpt: '' },
    { email: 'rh@acme-conseil.fr', excerpt: '' },
  ];
  assert.equal(pickBestEmail(found, { domain: 'acme-conseil.fr', name: 'ACME CONSEIL' }).email, 'rh@acme-conseil.fr');
  assert.equal(pickBestEmail([{ email: 'contact@autre.com', excerpt: '' }], { domain: 'acme.fr', name: 'ACME' }), null);
  // domaine différent mais au nom de l'entreprise : accepté
  assert.equal(pickBestEmail([{ email: 'jobs@acme-group.com', excerpt: '' }], { domain: 'acme.fr', name: 'ACME' }).email, 'jobs@acme-group.com');
});

test('repère le SIREN même écrit avec des espaces, ou dans un SIRET / n° de TVA', () => {
  assert.ok(textHasSiren('RCS Nanterre 803 619 675', '803619675'));
  assert.ok(textHasSiren('SIRET : 80361967500031', '803619675'));
  assert.ok(textHasSiren('TVA FR12803619675', '803619675'));
  assert.ok(!textHasSiren('Tél. 1803619675', '803619675'));
  assert.ok(!textHasSiren('803 619 676', '803619675'));
});

test('compare noms et domaines', () => {
  assert.ok(domainMatchesName('itbubbly.com', 'IT BUBBLY'));
  assert.ok(domainMatchesName('soapeople.com', 'SOA PEOPLE SAS'));
  assert.ok(!domainMatchesName('welipro.com', 'GROUPE ALTHAYS'));
  assert.ok(textHasName('Bienvenue chez Soa People, expert SAP', 'SOA PEOPLE SAS'));
  assert.equal(registrableDomain('www.carrieres.acme.co.uk'), 'acme.co.uk');
});

test('devine les domaines et écarte les annuaires', () => {
  assert.deepEqual(guessDomains({ name: 'SOA PEOPLE SAS' }).slice(0, 4), ['soapeople.fr', 'soapeople.com', 'soa-people.fr', 'soa-people.com']);
  assert.ok(isDirectory('societe.com'));
  assert.ok(isDirectory('fr.linkedin.com'));
  assert.ok(!isDirectory('acme.fr'));
});

test('lit les résultats DuckDuckGo', () => {
  const html = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fitbubbly.com%2F&rut=x">IT Bubbly</a>';
  assert.deepEqual(parseDdg(html), ['https://itbubbly.com/']);
});
