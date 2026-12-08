// Pays couverts par JobPilot. La France a ses sources officielles (registre, La Bonne Boîte) ;
// les autres pays passent par OpenStreetMap, ville par ville.

export const COUNTRIES = {
  FR: {
    code: 'FR', flag: '🇫🇷', label: 'France', source: 'registre',
    // Pour filtrer les offres des sites carrières.
    cityPattern: /france|paris|lyon|lille|marseille|toulouse|nantes|bordeaux|rennes|strasbourg|nice|montpellier|grenoble|sophia|rouen|tours|orl[eé]ans|dijon|reims|metz|nancy|aix|annecy|brest|caen|clermont|limoges|angers|le mans|niort|pau|biarritz|la d[eé]fense|boulogne|levallois|issy|nanterre|courbevoie|neuilly|puteaux|montrouge|saint[- ]|[iî]le[- ]de[- ]france|t[eé]l[eé]travail|\b\d{5}\b/i,
  },
  BE: {
    code: 'BE', flag: '🇧🇪', label: 'Belgique', source: 'osm',
    cities: [
      { name: 'Bruxelles', lat: 50.8467, lon: 4.3525, radius: 12000 },
      { name: 'Anvers', lat: 51.2194, lon: 4.4025, radius: 10000 },
      { name: 'Gand', lat: 51.0543, lon: 3.7174, radius: 9000 },
      { name: 'Liège', lat: 50.6326, lon: 5.5797, radius: 9000 },
      { name: 'Louvain', lat: 50.8798, lon: 4.7005, radius: 7000 },
      { name: 'Louvain-la-Neuve / Wavre', lat: 50.6900, lon: 4.6000, radius: 9000 },
      { name: 'Namur', lat: 50.4674, lon: 4.8720, radius: 8000 },
      { name: 'Charleroi', lat: 50.4108, lon: 4.4446, radius: 9000 },
      { name: 'Mons', lat: 50.4542, lon: 3.9523, radius: 7000 },
      { name: 'Malines', lat: 51.0259, lon: 4.4776, radius: 6000 },
    ],
    wikidata: 'Q31',
    searchQueries: ['ESN Bruxelles', 'société de services informatiques Bruxelles', 'IT consultancy Brussels', 'ESN Liège', 'IT consultancy Antwerp', 'développement logiciel Namur', 'data consulting Belgium', 'software testing company Belgium'],
    // Numéro d'entreprise belge (BCE) ou n° de TVA BE, souvent dans les mentions légales.
    legalId: /\b(?:BE\s?)?0?[01]\d{2}[\s.]?\d{3}[\s.]?\d{3}\b|num[ée]ro d['’]entreprise|BCE|KBO|ondernemingsnummer/i,
    cityPattern: /belgi|bruxelles|brussel|brussels|anvers|antwerp|gand|gent|ghent|li[eè]ge|louvain|leuven|namur|charleroi|mons|malines|mechelen|wavre|hasselt|bruges|brugge|zaventem|diegem|\b[1-9]\d{3}\b/i,
  },
  LU: {
    code: 'LU', flag: '🇱🇺', label: 'Luxembourg', source: 'osm',
    // Petit pays : une seule recherche sur tout le territoire.
    cities: [{ name: 'Luxembourg (tout le pays)', area: 'LU' }],
    wikidata: 'Q32',
    searchQueries: ['ESN Luxembourg', 'société informatique Luxembourg', 'IT consulting Luxembourg', 'développement logiciel Luxembourg', 'data consulting Luxembourg', 'software testing Luxembourg'],
    // RCS Luxembourg B123456 ou n° de TVA LU.
    legalId: /\bRCS\b.{0,25}\bB\s?\d{3,6}\b|\bLU\s?\d{8}\b|registre de commerce/i,
    cityPattern: /luxemb|kirchberg|esch|strassen|bertrange|leudelange|howald|munsbach|capellen|mamer|\bL-\d{4}\b/i,
  },
  TN: {
    code: 'TN', flag: '🇹🇳', label: 'Tunisie', source: 'osm',
    // Peu d'entreprises dans OpenStreetMap : une seule recherche sur tout le pays.
    cities: [{ name: 'Tunisie (tout le pays)', area: 'TN' }],
    wikidata: 'Q948',
    // ESN tunisiennes, et ESN / éditeurs français avec un centre de développement en Tunisie.
    searchQueries: ['ESN Tunis', 'SSII Tunisie', 'société de développement informatique Tunis', 'centre de développement offshore Tunisie', 'ESN française centre de développement Tunis', 'nearshore Tunisie développement logiciel', 'société informatique Sfax', 'société informatique Sousse', 'data BI Tunisie société', 'société de test logiciel Tunisie'],
    // Matricule fiscal (ex. 1234567/A/M/000) ou identifiant RNE.
    legalId: /\b\d{6,7}\s?[/-]?\s?[A-Z]\s?[/-]\s?[A-Z]\s?[/-]\s?\d{3}\b|matricule fiscal|registre national des entreprises|\bRNE\b/i,
    cityPattern: /tunis|tunisie|tunisia|ariana|ben arous|manouba|la marsa|carthage|lac\b|berges du lac|charguia|technopole|el ghazala|sfax|sousse|monastir|mahdia|nabeul|hammamet|bizerte|kairouan|gab[eè]s|\b\d{4}\b/i,
  },
};

export const COUNTRY_CODES = Object.keys(COUNTRIES);
export const countryOf = (code) => COUNTRIES[code] || COUNTRIES.FR;

/** Une offre (ville) se trouve-t-elle dans ce pays ? Une ville non précisée est acceptée. */
export const inCountry = (city, code = 'FR') => !city || countryOf(code).cityPattern.test(city);
