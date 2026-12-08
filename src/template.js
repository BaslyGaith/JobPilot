/** Remplace {{variable}} par sa valeur ; les lignes restées vides à cause d'une variable vide sont retirées. */
export function renderTemplate(tpl, vars) {
  return tpl
    .split('\n')
    .map((line) => {
      let hadVar = false;
      let allEmpty = true;
      const out = line.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => {
        hadVar = true;
        const v = vars[k] == null ? '' : String(vars[k]);
        if (v.trim()) allEmpty = false;
        return v;
      });
      return hadVar && allEmpty && out.trim() === '' ? null : out;
    })
    .filter((l) => l !== null)
    .join('\n')
    .replace(/[ \t]+$/gm, '');
}

export const TEMPLATE_VARS = ['entreprise', 'ville', 'prenom', 'nom', 'poste', 'telephone', 'linkedin', 'disponibilite', 'mobilite'];
// Variables en plus pour les réponses à une offre.
export const OFFER_TEMPLATE_VARS = ['intitule', 'reference', 'au_sein_de'];
