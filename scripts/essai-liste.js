// Essai sans Gmail : vérifie les entreprises suggérées pour la Tunisie (site + adresse).
import { TN_SUGGESTIONS } from '../src/lists.js';
import { findOfficialContact } from '../src/agent.js';
import { registrableDomain } from '../src/emails.js';

let ok = 0;
for (const [name, website] of TN_SUGGESTIONS) {
  const c = { siren: `list:TN:${name}`, name, website, knownDomain: registrableDomain(new URL(website).hostname), knownSource: 'ta liste', country: 'TN', postalCodes: [] };
  const r = await findOfficialContact(c);
  if (r.status === 'found') ok++;
  console.log(`${name.padEnd(28)} → ${r.status}${r.email ? ' : ' + r.email.email : ''}${r.status !== 'found' && r.reason ? ' — ' + r.reason.slice(0, 90) : ''}`);
}
console.log(`\n${ok}/${TN_SUGGESTIONS.length} avec une adresse utilisable`);
