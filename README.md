# Mon Animathèque

Ma collection d'anime : cartes, filtres, statistiques et liste « À voir ».
Le site est hébergé sur **Cloudflare Pages** et les données sont dans **Supabase**.
Tout le monde peut consulter la collection, mais seul le propriétaire connecté peut la modifier.

## Structure

| Fichier / dossier | Rôle |
|---|---|
| `index.html` | la page |
| `style.css` | l'apparence |
| `config.js` | **l'adresse + la clé publique de ta base Supabase** (à remplir) |
| `db.js` | tout ce qui lit/écrit dans la base |
| `app.js` | cartes, filtres, tri, stats, connexion |
| `add-anime.js` | ajout / modification (recherche MyAnimeList via Jikan) |
| `anime-sources.js` | MyAnimeList (Jikan) + AniList en secours, reconstitution des saisons (règle « Part X ») |
| `verification.js` | groupes de vérification, clôture des alertes ; partagé entre le site et la GitHub Action |
| `tools/verify-collection.js` | vérification de toute la collection (Action « Vérification de la collection ») |
| `tools/test-verification.js` | tests hors ligne : `node tools/test-verification.js` |
| `vendor/supabase.js` | librairie officielle Supabase (v2.119.2), hébergée avec le site |
| `data/` | tes données d'origine : servent au mode local et à l'import initial |
| `supabase/` | les scripts SQL pour créer la base (01 → 08, dans l'ordre ; 07 est optionnel) |
| `_headers` | en-têtes de sécurité lus par Cloudflare Pages |
| `.github/workflows/keepalive.yml` | empêche la mise en pause de la base gratuite |
| `tools/make-seed.js` | régénère `supabase/02-donnees.sql` depuis `data/` |

---

## Mise en ligne — étape par étape

### 1. Créer la base Supabase (≈ 10 min)

1. Crée un compte sur <https://supabase.com> → **New project** (région : *Europe – Paris/Frankfurt*). Garde le mot de passe de la base quelque part, même si on ne s'en sert pas ici.
2. Menu **SQL Editor** → *New query* → colle **tout** `supabase/01-schema.sql` → **Run**.
3. Nouvelle requête → colle `supabase/02-donnees.sql` → **Run** (importe tes 436 anime + 59 « à voir »).
4. **Authentication → Users → Add user → Create new user** : ton e-mail + un mot de passe solide, coche *Auto Confirm User*.
5. Ouvre `supabase/03-admin.sql`, remplace `TON-EMAIL@exemple.com` par ton e-mail → colle dans le SQL Editor → **Run**. La dernière ligne doit afficher ton e-mail.
6. Nouvelle requête → colle `supabase/04-promote.sql` → **Run** (passage « À voir » → collection en une seule opération).
7. **Authentication → Sign In / Providers** : désactive *Allow new users to sign up* (personne d'autre ne pourra créer de compte — et même s'il le faisait, il ne pourrait rien modifier).

### 2. Brancher le site sur la base

Dans Supabase, bouton **Connect** (en haut) ou **Project Settings → API Keys** : récupère
- l'**URL du projet** (`https://xxxx.supabase.co`)
- la clé **publishable** (`sb_publishable_…`) — ou l'ancienne clé **anon**.

Colle-les dans `config.js`. ⚠️ Jamais la clé *secret* / *service_role*.

### 3. Publier sur Cloudflare Pages (≈ 5 min)

**Option A — le plus simple (glisser-déposer)**
1. Compte sur <https://dash.cloudflare.com> → **Workers & Pages → Create → Pages → Upload assets** (« direct upload »).
2. Donne un nom au projet (il deviendra `nom.pages.dev`), puis glisse le **dossier du site**.
3. Pour mettre à jour le *code* plus tard : même écran → *Create new deployment*. (Les *données*, elles, se modifient directement depuis le site, sans redéployer.)

**Option B — via GitHub (recommandé à terme)**
1. Mets le dossier dans un dépôt GitHub.
2. Cloudflare → **Workers & Pages → Create → Pages → Connect to Git** → choisis le dépôt. *Build command* : vide. *Build output directory* : `/`.
3. Chaque `git push` redéploie le site automatiquement.
4. Active l'anti-pause : dépôt GitHub → **Settings → Secrets and variables → Actions** → ajoute `SUPABASE_URL` et `SUPABASE_KEY` (les mêmes valeurs que `config.js`). Onglet **Actions** → *Supabase keep-alive* → *Run workflow* pour tester.

### 4. Utiliser le site

- Bouton **🔑 Connexion** en haut à droite → ton e-mail + mot de passe.
- Une fois connecté : ajouter, modifier, supprimer, favoris, liste « à voir » — **tout est enregistré immédiatement en ligne**.
- **⬇ Sauvegarde** télécharge une copie complète en JSON (à faire de temps en temps).
- Tu peux aussi modifier les fiches à la main dans Supabase → **Table Editor**.

---

## Bon à savoir

- **Pause Supabase** : l'offre gratuite met le projet en pause après ~7 jours sans activité. Les visites du site et le workflow GitHub *keep-alive* l'évitent. Si ça arrive quand même : Supabase → ton projet → *Restore*.
- **Tester en local** : `python3 -m http.server 8000` dans le dossier puis <http://localhost:8000>. Si `config.js` est vide, le site tourne en *mode local* (lecture seule, données de `data/`).
- **Après l'import**, la vraie source de vérité est Supabase : les fichiers de `data/` ne sont plus mis à jour.
- 3 couvertures ne viennent pas de MyAnimeList (Castlevania #22 → Nautiljon, DOTA #44 et Arcane #112 → miniatures Google temporaires) : à remplacer par un lien plus stable si elles disparaissent.

## Vérification de la collection

Groupes (mode admin, pastille de couleur + filtre « Vérification » + tri « Vérification ») :

| Groupe | Pastille | Sens |
|---|---|---|
| Problème | rouge `!` | gros écart (épisodes ou année faux, mauvais anime, introuvable) |
| À vérifier | orange `?` | petit écart, correspondance incertaine, saisons qui ne collent pas, diffusion en cours |
| À confirmer | bleue `•` | aucun écart trouvé : il reste à valider |
| Validé | aucune | validé à la main (« Valider », « Pris en compte / Clore » ou validation en lot) |

- Une « Part 2 », « Partie 2 », « 2nd Cour », « Cour 2 »… n'est pas une nouvelle saison : ses épisodes s'ajoutent à la saison précédente.
- Une alerte close n'est rouverte que si les données de la source changent (nombre de fiches, d'épisodes, de films ou suites annoncées).
- Les fiches « Arrêté » sont hors vérification (pas de pastille, pas de recherche).
- « Suite à venir » (statut de diffusion) : tout ce qui est sorti est terminé (ou inconnu) et une saison ou un film est annoncé. Remplace « Terminé + Suite annoncée » ; le champ `suite_annoncee` reste synchronisé (déclencheur en base, `08-suite-a-venir.sql`).
- La fiche de la collection définit le périmètre d'une franchise : le suivi des suites s'arrête à tes autres fiches et quand le titre principal change (Fate/Zero ≠ Fate/stay night), sauf si les épisodes de ta fiche correspondent au total. « Titre de la saison - sous-titre » (SAO: Alicization - War of Underworld) = même saison, comme une « Part 2 ».
- Corrections automatiques (épisodes, saisons, films, année, studios vides, genres/thèmes depuis MyAnimeList) seulement quand c'est sûr ; un champ modifié depuis l'import d'origine (`data/`) n'est jamais écrasé.
- Pour enregistrer les résultats directement depuis l'Action : ajoute le secret `SUPABASE_SERVICE_KEY` (clé *secret* / *service_role*) dans GitHub, puis coche « Enregistrer les résultats en base » au lancement. Cette clé ne va **jamais** dans `config.js`.
