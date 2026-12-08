# JobPilot

JobPilot mène chaque jour une campagne de candidatures en France, sur **4 pistes**, chacune avec **son CV** et **son quota** (20 par défaut) :

| Piste | Cible | CV joint |
|---|---|---|
| Candidature spontanée | ESN et cabinets de recrutement (sans offre) | CV général |
| BI / Data | Offres d'emploi Power BI, data analyst, décisionnel, data engineer… | CV BI & Data |
| Full Stack | Offres développeur Java, Angular, Spring, full stack… | CV Full Stack |
| QA / Test | Offres testeur, QA, recette, automatisation des tests… | CV QA |

Il prépare dans ton Gmail des **brouillons avec le bon CV joint**, triés par libellé « JobPilot/… ». Ensuite, c'est toi qui relis et qui cliques sur « Envoyer ».

- **100 % gratuit** : aucune IA payante, aucune clé API à payer.
- **Jamais d'envoi** : le code n'a pas de fonction d'envoi, et un test le vérifie (`test/no-send.test.js`).
- **Jamais deux fois la même adresse** : chaque adresse e-mail n'est contactée qu'une fois, toutes pistes confondues. Avant chaque brouillon, Gmail est aussi vérifié.
- **Une entreprise = une candidature par période** : 60 jours par défaut. Si une ESN a une offre BI et une offre QA ouvertes, seule la plus pertinente reçoit un brouillon.
- **Adresses prouvées** : pour une candidature spontanée, l'adresse doit être écrite sur le site officiel (preuve : URL et extrait). Pour une offre, elle vient de l'offre elle-même.

## Les offres d'emploi (pistes BI / Data, Full Stack, QA)

1. **France Travail** (API « Offres d'emploi v2 », gratuite) : JobPilot lance les recherches de chaque piste (« power bi », « développeur java », « testeur »…) sur les offres récentes, dans tes départements.
2. **Sites carrières des ESN** : quand JobPilot visite une ESN, il repère son outil de recrutement (Lever, Greenhouse, Recruitee, SmartRecruiters, Workable, Teamtailor) et lit ses offres publiques en France.
3. **Classement par mots-clés, sans IA** : un mot-clé dans le titre vaut 5 points, dans la description 1 point. Les synonymes comptent, et les accents et majuscules sont ignorés. Une offre est gardée à partir de 7 points et va dans la piste où elle a le meilleur score. Stages, alternances et métiers hors IT (finance, vente, RH…) sont écartés. Tout est modifiable dans « Pistes et CV ».
4. **Selon le contact de l'offre :**
   - **avec un e-mail** : brouillon Gmail avec le CV de la piste et le modèle de réponse à une offre ;
   - **sans e-mail** (lien « Postuler ») : la page **Offres** la garde dans « À postuler toi-même », avec le lien et le CV à utiliser. Clique sur « J'ai postulé » une fois fait.
5. Les offres avec e-mail passent en premier, puis les autres par score, **jusqu'au quota du jour** de chaque piste.

### Connecter France Travail (gratuit, 5 minutes)

1. Crée un compte sur <https://francetravail.io>.
2. Crée une **application**, et ajoute-lui l'API **« Offres d'emploi v2 »**.
3. Copie l'**identifiant client** et la **clé secrète**.
4. Dans JobPilot, va dans **Réglages → France Travail**, colle-les, puis clique sur **Enregistrer et tester**.

Sans France Travail, JobPilot cherche quand même les offres sur les sites carrières des ESN.

## Coller une annonce (LinkedIn, e-mail…)

JobPilot ne lit pas LinkedIn tout seul : LinkedIn l'interdit et pourrait bloquer ton compte. Copie plutôt le texte de la publication, ou fais une capture d'écran, puis dépose-le dans la page **📋 Coller une annonce**. Tu peux aussi faire Ctrl+V ou glisser l'image.

JobPilot fait alors le reste :

- il trouve l'adresse e-mail ;
- il devine l'intitulé du poste et choisit la piste, donc le CV ;
- il calcule un **score de correspondance** : 70 points pour les compétences demandées comparées à ton CV, 15 pour l'expérience et 15 si aucun point bloquant n'est trouvé ;
- il signale les points bloquants, comme « pas de candidature depuis l'étranger », « stage » ou « habilitation » ;
- il prépare le mail, que tu modifies si besoin avant de créer le brouillon Gmail.

Les doublons sont contrôlés comme pour les lancements. Les captures sont lues sur ton PC, gratuitement, avec Tesseract. La première fois, JobPilot télécharge environ 15 Mo de données de langue dans `data/ocr`.

Les compétences de chaque CV sont listées au début de `src/paste.js` (`CV_SKILLS`).

La rubrique **📊 Annonce BI / Data** fonctionne de la même façon, avec deux différences :

- le mail est toujours écrit avec ton **CV BI / Data** ;
- le nom de l'entreprise est cherché dans le texte (« chez Talan », « Talan recrute », « Rejoignez … », « #Talan ») avant d'être déduit du domaine de l'adresse.

## Les candidatures spontanées : comment ça marche

1. **Liste des entreprises** : l'API publique de l'État [recherche-entreprises.api.gouv.fr](https://recherche-entreprises.api.gouv.fr) fournit les sociétés actives par code d'activité (NAF), département et taille. Elle est gratuite et sans clé.
   - `62.02A` : ESN (conseil en systèmes informatiques)
   - `78.10Z` : cabinets de recrutement
   - `78.20Z` : intérim, et d'autres codes au choix dans les réglages
2. **Site officiel** : JobPilot devine d'abord le domaine à partir du nom (`soapeople.com`, `acme-conseil.fr`…), puis cherche sur DuckDuckGo. Le site n'est accepté que si :
   - le **SIREN** de l'entreprise est écrit dessus (en général dans les mentions légales),
   - **ou** le nom complet de l'entreprise y figure **et** dans le nom de domaine.
3. **Adresse** : il lit l'accueil, les **mentions légales** (souvent la seule source), et les pages contact et recrutement.
   - Il décode les adresses masquées : `[at]`, `[point]`, protection Cloudflare.
   - Il ne garde que les adresses du domaine officiel, de préférence `recrutement@`, `rh@` ou `jobs@`, sinon `contact@`.
   - Il écarte `dpo@`, `noreply@`, `marketing@`, etc.
4. **Brouillon Gmail** : l'objet et le message viennent de tes modèles, et ton CV est joint.
5. **Suivi** : toutes les 30 minutes, JobPilot regarde si tu as envoyé un brouillon (statut « Envoyé ») et si l'entreprise a répondu (statut « Réponse reçue »).

Les entreprises sans adresse vérifiable sont gardées dans « Écartées », pour ne pas les réexaminer à chaque fois. Elles sont réexaminées après 60 jours (réglable).

## Installation

Il faut **Node.js 20 ou plus récent** ([nodejs.org](https://nodejs.org)).

```powershell
cd jobpilot
npm install
npm start
```

Ouvre ensuite <http://127.0.0.1:3210>. Sous Windows, tu peux aussi double-cliquer sur **`JobPilot.bat`**.

## Connecter Gmail (gratuit, environ 10 minutes, une seule fois)

L'API Gmail est gratuite. Il faut seulement créer des identifiants à ton nom dans Google Cloud, sans carte bancaire.

1. Va sur <https://console.cloud.google.com> et crée un projet (par exemple « JobPilot »).
2. **API et services → Bibliothèque** : cherche **Gmail API**, puis clique sur **Activer**.
3. **API et services → Écran de consentement OAuth** (ou « Google Auth Platform ») :
   - type **Externe**, nom de l'application « JobPilot », ton adresse e-mail ;
   - dans **Audience** (ou « Utilisateurs test »), **ajoute ton adresse Gmail** comme utilisateur test.
4. **Identifiants → Créer des identifiants → ID client OAuth** :
   - type d'application : **Application de bureau** ;
   - crée-le, puis **télécharge le fichier JSON**.
5. Dans JobPilot, va dans **Réglages → Gmail**, importe ce fichier JSON, puis clique sur **Connecter Gmail**.
   - Google affiche « Google n'a pas validé cette application » : clique sur **Paramètres avancés → Accéder à JobPilot**. C'est normal, puisque c'est ta propre application.

> **Reconnexion chaque semaine ?** Tant que l'application est « En test » dans Google Cloud, Google coupe l'accès au bout de 7 jours. Il suffit alors de recliquer sur « Connecter Gmail ». Pour éviter ça, va dans **Audience** et clique sur **Publier l'application** : pour un usage personnel, aucune validation Google n'est nécessaire.

JobPilot demande trois droits :
- **créer des brouillons** (`gmail.compose`) ;
- **lire** (`gmail.readonly`), pour les doublons et les réponses ;
- **gérer les libellés** (`gmail.labels`), pour trier les brouillons par piste.

Si tu étais connecté avant l'ajout des libellés, clique une fois sur **Reconnecter Gmail**.

## Première utilisation

1. **Profil** : remplis ton profil, ajoute si tu veux une phrase sur ta mobilité, puis clique sur **Enregistrer et valider**.
2. **Pistes et CV** : importe le CV de chaque piste. Vérifie le poste visé, le quota, les mots-clés et le modèle de réponse aux offres.
3. **Réglages** : connecte Gmail et France Travail, puis choisis les départements, les contrats, la taille des ESN et la période sans recontacter une entreprise.
4. **Modèles spontanés** : adapte les messages pour les ESN et les cabinets de recrutement.
5. **Tableau de bord → Lancer maintenant** : tu vois la progression en direct, piste par piste.
6. Relis chaque brouillon dans Gmail (libellés JobPilot/…) et envoie ceux qui te conviennent. Dans **Offres**, postule aux offres « À postuler toi-même ».

## Lancement automatique

Par défaut, JobPilot se lance **du lundi au vendredi à 9h** (réglable). Il continue jusqu'à atteindre le quota de chaque piste, ou jusqu'à ce qu'il n'y ait plus rien à trouver. **L'application doit être ouverte à ce moment-là.** Pour qu'elle démarre avec Windows :

1. Appuie sur `Win + R`, tape `shell:startup` et valide.
2. Dans ce dossier, crée un raccourci vers `JobPilot.bat`.

## Essayer la recherche sans Gmail

```powershell
node scripts/essai-recherche.js 62.02A 75 5
```

Cette commande affiche, pour 5 ESN de Paris, l'adresse qui serait choisie avec sa preuve. Elle ne crée aucun brouillon.

## Tests

```powershell
npm test
```

Les tests vérifient notamment que :

- aucune fonction d'envoi n'existe dans le code ;
- le client Gmail ne propose que brouillons et lectures ;
- une deuxième exécution ne recontacte personne ;
- une adresse n'est jamais contactée deux fois, et une entreprise une seule fois par période ;
- chaque offre va dans la bonne piste, avec le bon CV, dans la limite du quota du jour ;
- les exclusions sont respectées ;
- l'extraction d'adresses et la vérification du SIREN fonctionnent.

## Limites à connaître

- **Environ 1 entreprise sur 3** affiche une adresse sur son site. Les autres n'ont qu'un formulaire : elles sont écartées, jamais devinées.
- **Beaucoup d'offres n'ont pas d'e-mail.** Une partie de chaque quota finit donc dans « À postuler toi-même », avec le lien.
- **LinkedIn, Indeed, Welcome to the Jungle, HelloWork et l'APEC ne sont pas lus** : ils interdisent les robots.
- **Les offres des sites carrières** peuvent être partout en France : le filtre des départements ne s'applique qu'à France Travail et aux ESN.
- **DuckDuckGo** limite les recherches automatiques. JobPilot ralentit et se met en pause 15 minutes s'il est bloqué. Les domaines devinés continuent d'être essayés pendant ce temps.
- **Une exécution prend du temps**, environ 20 à 40 secondes par entreprise, pour rester discret avec les sites visités.
- **Les données restent sur ton ordinateur**, dans le dossier `data/` : base SQLite, CV, jeton Gmail. Ne partage pas ce dossier.

## Structure

```
src/
  server.js      serveur web, API et planification
  agent.js       une exécution : offres puis candidatures spontanées, piste par piste
  tracks.js      les 4 pistes : mots-clés, modèles, classement des offres
  francetravail.js  API Offres d'emploi v2 de France Travail
  ats.js         offres publiques des outils de recrutement (Lever, Greenhouse…)
  companies.js   API publique recherche-entreprises.api.gouv.fr
  search.js      domaines devinés et recherche DuckDuckGo
  site.js        lecture du site et preuve SIREN ou nom
  emails.js      extraction et choix des adresses (fonctions pures)
  gmail.js       seul fichier qui parle à Gmail : brouillons et lectures uniquement
  mime.js        construction de l'e-mail avec pièce jointe
  sync.js        suivi des envois et des réponses
  db.js          base SQLite
public/          interface web
test/            tests (npm test)
```
