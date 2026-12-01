'use strict';

/* ============================================================
   DÉTECTION DES SUITES — une seule fonction, partagée par le site
   (ajout d'un anime via la recherche) et par la GitHub Action
   « Détection des suites » (tools/detect-suites.js).

   Suites.detecter(anime, { collection, api }) consulte MyAnimeList
   (Jikan) et renvoie le statut de diffusion :
     'En Cours'      : l'anime est en diffusion ;
     'Suite à venir' : terminé (ou statut inconnu) ET MyAnimeList liste une
                       suite (saison ou film) « Not yet aired » ;
     'Terminé'       : terminé et aucune suite non sortie n'est annoncée ;
     null            : dans le doute (on ne change rien), voir `raison`.
   Et, pour une fiche vue (« Terminé ») : visionnage = 'En Visionnage' quand
   une saison de la même série est déjà sortie mais pas dans ta fiche
   (non_vues), null sinon (visionnage_doute dans le doute).
   Source : MyAnimeList (Jikan) ; AniList en secours si Jikan ne répond pas
   (mêmes identifiants MAL), indiqué dans `source`.

   Une suite déjà sortie ne compte pas. On suit les liens « Sequel » de
   MyAnimeList tant qu'on reste dans la même série (Saison 2, Part 2,
   film…). On s'arrête :
     - sur une fiche qui a sa propre fiche dans ta collection
       (Naruto → Naruto Shippuden : Naruto reste « Terminé ») ;
     - quand le titre principal change (autre série de la franchise).
   Fiches « Arrêté » : ignorées, aucune recherche.
   ============================================================ */
const Suites = (() => {
  const MAX_FICHES = 25;            // garde-fou : jamais plus de 25 fiches lues par anime
  const SUITE_TYPES = ['TV', 'ONA', 'Movie'];

  const norm = v => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const titleKey = v => norm(v).replace(/[^a-z0-9]+/g, '');
  const titlesOf = e => [e.title, e.titleEnglish, e.titleRomaji, ...(e.altTitles || [])].filter(Boolean);
  const isArrete = a => (a.statutVisionnage ?? a.statut_visionnage) === 'Arrêté';

  // Index de tes AUTRES fiches : par identifiant MyAnimeList et par titre exact.
  function autresFiches(anime, collection){
    const ids = new Map(), titres = new Map();
    for(const c of collection || []){
      if(c.id === anime.id) continue;
      const mal = c.malId ?? c.mal_id;
      if(mal) ids.set(Number(mal), c);
      for(const t of [c.titre, c.titreOriginal ?? c.titre_original]){
        const k = titleKey(t);
        if(k) titres.set(k, c);
      }
    }
    return entry => ids.get(entry.malId) || titlesOf(entry).map(t => titres.get(titleKey(t))).find(Boolean) || null;
  }

  // La fiche MyAnimeList trouvée est-elle bien celle de l'anime ? (titre ou année)
  function correspond(anime, entry){
    const voulus = new Set([anime.titre, anime.titreOriginal ?? anime.titre_original].filter(Boolean).map(titleKey));
    if(titlesOf(entry).some(t => voulus.has(titleKey(t)))) return true;
    return !!(anime.annee && entry.year && Math.abs(anime.annee - entry.year) <= 1);
  }

  // Fiche sans identifiant MyAnimeList : recherche par titre, titre exact obligatoire.
  async function chercher(api, anime){
    const voulus = new Set([anime.titre, anime.titreOriginal ?? anime.titre_original].filter(Boolean).map(titleKey));
    for(const q of [anime.titreOriginal ?? anime.titre_original, anime.titre].filter(Boolean)){
      const items = await api.searchMal(q, 10);
      const exacts = items.filter(i => titlesOf(i).some(t => voulus.has(titleKey(t))));
      const proches = anime.annee ? exacts.filter(i => i.year && Math.abs(i.year - anime.annee) <= 1) : exacts;
      if(proches.length === 1) return proches[0].malId;
      if(proches.length > 1) return null;   // plusieurs versions : doute
    }
    return null;
  }

  const brief = e => ({ titre: e.title, mal_id: e.malId, type: e.rawType || e.type, statut: e.rawStatus || e.status, annee: e.year });
  const doute = (raison, extra = {}) => ({ statut: null, raison, ...extra });

  /*
    anime      : la fiche (format du site, camelCase, ou de la base, snake_case)
    collection : toutes tes fiches (pour respecter tes fiches séparées)
    api        : AnimeAPI (anime-sources.js) — getMal(id), searchMal(q, n), sameSeries(a, b)
  */
  async function detecter(anime, { collection = [], api } = {}){
    if(isArrete(anime)) return { statut: null, ignore: true, raison: 'Arrêté : ignoré' };
    let malId = Number(anime.malId ?? anime.mal_id) || null;
    let viaRecherche = false;
    if(!malId){
      malId = await chercher(api, anime);
      viaRecherche = true;
      if(!malId) return doute('Introuvable sur MyAnimeList (pas d\'identifiant, aucun titre exact unique).');
    }
    const depart = await api.getMal(malId);
    if(!viaRecherche && !correspond(anime, depart))
      return doute(`La fiche MyAnimeList #${malId} (« ${depart.title} », ${depart.year ?? '?'}) ne ressemble pas à ton anime.`, { mal_id: malId });
    if(depart.status === 'upcoming') return doute('L\'anime lui-même n\'est pas encore sorti.', { mal_id: malId });

    const autre = autresFiches(anime, collection);
    const lues = new Map([[malId, depart]]);
    const aSuivre = [depart];
    const aVenir = [];          // suites non sorties (saison ou film)
    const enDiffusion = [];     // fiches de la série en cours de diffusion
    const doutes = [];
    const serie = [depart];     // fiches déjà sorties de la même série (pour le visionnage)
    if(depart.status === 'airing') enDiffusion.push(depart);

    while(aSuivre.length){
      const cur = aSuivre.shift();
      for(const l of cur.links || []){
        if(l.relation !== 'Sequel' || lues.has(l.id)) continue;
        if(lues.size >= MAX_FICHES){ doutes.push('Franchise trop longue (plus de 25 fiches).'); break; }
        const s = await api.getMal(l.id);
        lues.set(l.id, s);
        const fiche = autre(s);
        if(fiche) continue;                       // a sa propre fiche dans ta collection
        // OVA / spéciaux déjà sortis : traversés quel que soit leur titre (comme pour les saisons).
        const principal = SUITE_TYPES.includes(s.type);
        const memeSerie = api.sameSeries(depart, s) || (SUITE_TYPES.includes(cur.type) && api.sameSeries(cur, s));
        if(s.status === 'upcoming'){
          if(!SUITE_TYPES.includes(s.type)) continue;            // OVA / spécial annoncé : ne compte pas
          if(memeSerie) aVenir.push(s);
          else doutes.push(`Suite annoncée au titre différent : « ${s.title} » (${s.rawType || s.type}).`);
          continue;
        }
        if(principal && !memeSerie) continue;     // autre série de la franchise : on s'arrête
        if(s.status === 'airing' && principal) enDiffusion.push(s);
        serie.push(s);
        aSuivre.push(s);                          // suite déjà sortie : on continue derrière
      }
    }

    const base = { mal_id: malId, fiches_lues: lues.size, source: depart.source === 'anilist' ? 'AniList' : 'MyAnimeList',
      ...visionnage(anime, serie, api, doutes) };
    if(enDiffusion.length) return { statut: 'En Cours', ...base, en_diffusion: enDiffusion.map(brief) };
    if(doutes.length) return doute(doutes.join(' '), { ...base, a_venir: aVenir.map(brief) });
    const fini = depart.status === 'finished' || depart.status === 'unknown';
    if(!fini) return doute(`Statut MyAnimeList inattendu : ${depart.rawStatus || depart.status}.`, base);
    if(aVenir.length) return { statut: 'Suite à venir', ...base, a_venir: aVenir.map(brief) };
    if(depart.status === 'unknown') return doute('Statut inconnu sur MyAnimeList et aucune suite annoncée.', base);
    return { statut: 'Terminé', ...base };
  }

  /*
    Saisons déjà sorties mais pas encore vues : la même série compte plus
    de saisons sorties (règle « Part X » : une Part 2 reste la même saison)
    que ta fiche, ET les épisodes de ta fiche ne couvrent que ses premières
    saisons. Seulement pour une fiche « Terminé » (visionnage) ; les films
    ne comptent pas (ils sont seulement listés).
    Renvoie { visionnage: 'En Visionnage' | null, non_vues, visionnage_doute }.
  */
  function visionnage(anime, serie, api, doutes){
    if((anime.statutVisionnage ?? anime.statut_visionnage) !== 'Terminé') return {};
    const tri = [...serie].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || String(a.malId).localeCompare(String(b.malId), undefined, { numeric: true }));
    const f = api.summarize(tri);
    const fs = anime.saisons || 1, fe = anime.episodes || 0;
    const films = f.movies.map(m => m.title);
    const filmsNonVus = f.films > (anime.film || 0) ? films : [];
    if(f.seasonGroups.length <= fs) return filmsNonVus.length ? { films_sortis: filmsNonVus } : {};
    const nonVues = f.seasonGroups.slice(fs).map(g => g.map(e => e.title).join(' + '));
    const epsVus = f.seasonGroups.slice(0, fs).flat().reduce((s, e) => s + (e.episodes || 0), 0);
    const marge = Math.max(2, Math.round(epsVus * 0.1));
    const res = { saisons_sorties: f.seasonGroups.length, non_vues: nonVues, ...(filmsNonVus.length ? { films_sortis: filmsNonVus } : {}) };
    if(doutes.length) return { ...res, visionnage: null, visionnage_doute: 'Franchise ambiguë : ' + doutes.join(' ') };
    if(fe > epsVus + marge)
      return { ...res, visionnage: null, visionnage_doute: `Ta fiche a ${fs} saison${fs > 1 ? 's' : ''} mais ${fe} ép. (plus que les ${epsVus} ép. de ses ${fs} premières saisons) : elle couvre peut-être déjà la suite.` };
    return { ...res, visionnage: 'En Visionnage' };
  }

  return { detecter };
})();

if(typeof module !== 'undefined') module.exports = Suites;
