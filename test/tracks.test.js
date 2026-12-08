import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOffer, DEFAULT_TRACKS, mergeTracks } from '../src/tracks.js';
import { cleanTitle } from '../src/agent.js';
import { detectAts } from '../src/ats.js';
import { normalizeOffer } from '../src/francetravail.js';
import { startOfTodayParis } from '../src/db.js';

const cls = (title, description = '') => classifyOffer({ title, description }, DEFAULT_TRACKS)?.track || null;

test('range les offres dans la bonne piste (synonymes compris)', () => {
  assert.equal(cls('Consultant Power BI H/F', 'DAX, SQL'), 'data');
  assert.equal(cls('Data Analyst', 'SQL Python tableaux de bord'), 'data');
  assert.equal(cls('Consultant décisionnel', 'Power BI, ETL, SQL'), 'data');
  assert.equal(cls('Développeur Full-Stack Java/Angular', 'Spring Boot'), 'fullstack');
  assert.equal(cls('Ingénieur études et développement Java', 'Spring, Angular, SQL'), 'fullstack');
  assert.equal(cls('Testeur fonctionnel', 'recette, cas de test'), 'qa');
  assert.equal(cls('QA Engineer', 'Playwright, Cypress'), 'qa');
  assert.equal(cls('Ingénieur recette', 'tests fonctionnels, Jira'), 'qa');
});

test('écarte les offres hors sujet', () => {
  assert.equal(cls('Technicien data center', 'câblage'), null);
  assert.equal(cls('Stage développeur Java', 'Spring'), null);
  assert.equal(cls('Développeur PHP Symfony', 'PHP'), null);
  assert.equal(cls('Contrôle qualité agroalimentaire', 'tests laboratoire'), null);
  assert.equal(cls('Commercial grands comptes', 'data'), null);
  assert.equal(cls('Développeur', 'alternance de 24 mois, Java'), null);
});

test('nettoie les intitulés', () => {
  assert.equal(cleanTitle('Développeur Java H/F'), 'Développeur Java');
  assert.equal(cleanTitle('Consultant BI (F/H)'), 'Consultant BI');
  assert.equal(cleanTitle('Testeur (h / f) - '), 'Testeur');
});

test('repère les outils de recrutement des ESN', () => {
  assert.deepEqual(detectAts(['https://jobs.lever.co/acme/123']), { kind: 'lever', slug: 'acme' });
  assert.deepEqual(detectAts(['https://boards.greenhouse.io/acme']), { kind: 'greenhouse', slug: 'acme' });
  assert.deepEqual(detectAts(['https://acme.recruitee.com/o/dev']), { kind: 'recruitee', slug: 'acme' });
  assert.deepEqual(detectAts(['https://careers.smartrecruiters.com/AcmeSAS']), { kind: 'smartrecruiters', slug: 'AcmeSAS' });
  assert.deepEqual(detectAts(['https://apply.workable.com/acme/']), { kind: 'workable', slug: 'acme' });
  assert.deepEqual(detectAts(['https://acme.teamtailor.com/jobs']), { kind: 'teamtailor', slug: 'acme' });
  assert.equal(detectAts(['https://www.linkedin.com/company/acme']), null);
});

test('lit une offre France Travail (adresse, lien, entreprise)', () => {
  const o = normalizeOffer({ id: '123ABC', intitule: 'Dev', description: 'x', entreprise: { nom: 'ACME' }, lieuTravail: { libelle: '75 - Paris' },
    contact: { courriel: 'Pour postuler, utiliser le lien suivant : https://acme.fr/apply' } });
  assert.equal(o.email, null);
  assert.equal(o.apply_url, 'https://acme.fr/apply');
  const o2 = normalizeOffer({ id: '9', intitule: 'Dev', contact: { courriel: 'rh@acme.fr' } });
  assert.equal(o2.email, 'rh@acme.fr');
  assert.equal(o2.url, 'https://candidat.francetravail.fr/offres/recherche/detail/9');
});

test('les pistes enregistrées gardent les nouveaux réglages par défaut', () => {
  const t = mergeTracks([{ id: 'data', quota: 5 }]);
  assert.equal(t.length, 4);
  assert.equal(t.find((x) => x.id === 'data').quota, 5);
  assert.ok(t.find((x) => x.id === 'data').title_keywords.includes('power bi'));
  assert.equal(t.find((x) => x.id === 'qa').quota, 20);
});

test('début de journée à Paris', () => {
  assert.equal(startOfTodayParis(new Date('2026-11-25T10:00:00Z')), '2026-11-24T23:00:00.000Z'); // hiver : UTC+1
  assert.equal(startOfTodayParis(new Date('2026-07-01T10:00:00Z')), '2026-06-30T22:00:00.000Z'); // été : UTC+2
  assert.equal(startOfTodayParis(new Date('2026-11-25T23:30:00Z')), '2026-11-25T23:00:00.000Z'); // déjà le 26 à Paris
});
