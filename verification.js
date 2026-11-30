'use strict';

/* ============================================================
   VÉRIFICATION D'UNE FICHE — code partagé
   Utilisé par le site (pastilles, filtres, bouton « Valider ») ET par
   tools/verify-collection.js (GitHub Action). Une future mise à jour
   automatique (détection régulière des suites) n'a qu'à appeler
   Verification.verifyAnime() puis Verification.decide() pour chaque fiche.

   Groupes (colonne verif_statut) :
     probleme    : gros écart (épisodes/année clairement faux, introuvable)
     a_verifier  : petit écart, correspondance incertaine, diffusion en cours…
     a_confirmer : l'automate n'a rien trouvé d'anormal → reste à valider
     valide      : validé à la main (bouton « Valider » ou « Clore »)
     null        : jamais vérifié, ou fiche « Arrêté » (hors vérification)
   ============================================================ */
const Verification = (() => {
  const GROUPS = {
    probleme:    { label: 'Problème',    pluriel: 'problèmes',   icon: '!', order: 0 },
    a_verifier:  { label: 'À vérifier',  pluriel: 'à vérifier',  icon: '?', order: 1 },
    a_confirmer: { label: 'À confirmer', pluriel: 'à confirmer', icon: '•', order: 2 },
    valide:      { label: 'Validé',      pluriel: 'validés',     icon: '✓', order: 3 },
    non_verifie: { label: 'Non vérifié', pluriel: 'non vérifiés', icon: '',  order: 4 },
    arrete:      { label: 'Arrêté (hors vérification)', pluriel: 'arrêtés', icon: '', order: 5 }
  };
  const WORK_GROUPS = ['probleme', 'a_verifier', 'a_confirmer'];

  // Statut de visionnage « Arrêté » : anime lâché, plus aucune vérification.
  const isExcluded = a => (a.statutVisionnage ?? a.statut_visionnage) === 'Arrêté';

  // Groupe d'affichage d'une fiche (format du site, camelCase).
  function group(a){
    if(isExcluded(a)) return 'arrete';
    return GROUPS[a.verifStatut] ? a.verifStatut : 'non_verifie';
  }

  /*
    Empreinte des données de la source : ne dépend que des données
    brutes (nombre de fiches TV/ONA, épisodes, films, suites annoncées),
    pas des règles de calcul. Une alerte close reste close tant que cette
    empreinte ne change pas. Marche aussi avec les anciens rapports
    (où « saisons » était le nombre de fiches).
  */
  function fingerprint(d){
    if(!d || !d.source) return null;
    const avenir = (d.a_venir || []).map(x => typeof x === 'string' ? x : x?.titre).filter(Boolean).sort();
    return [d.nb_fiches ?? d.saisons ?? '', d.episodes ?? '', d.films ?? '', avenir.join(';')].join('|');
  }

  // Valider / Clore : la fiche passe en « Validé » avec une trace.
  function closePatch(a, now = new Date()){
    const d = a.verifDetails;
    return {
      verifStatut: 'valide',
      verifCloture: {
        date: now.toISOString(),
        groupe: a.verifStatut || null,
        ecarts: d?.ecarts || [],
        empreinte: fingerprint(d)
      }
    };
  }

  /*
    Décide du statut à enregistrer après une nouvelle vérification.
    anime  : la fiche actuelle (camelCase)
    result : { statut, details } calculé par verifyAnime()
    Renvoie le statut final (null pour une fiche « Arrêté »).
  */
  function decide(anime, result){
    if(isExcluded(anime)) return null;
    if(anime.verifStatut === 'valide'){
      // Rien à signaler : la validation tient.
      if(result.statut === 'a_confirmer') return 'valide';
      // Alerte close : on ne la rouvre que si la source a changé depuis.
      const before = anime.verifCloture?.empreinte;
      const now = fingerprint(result.details);
      if(before && now && before === now) return 'valide';
    }
    return result.statut;
  }

  /* ---------- Recherche de la fiche correspondante ---------- */
  const norm = v => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const titleKey = v => norm(v).replace(/[^a-z0-9]+/g, '');
  const malImageKey = url => { const m = String(url || '').match(/\/images\/anime\/\d+\/\d+/); return m ? m[0] : null; };
  const uniq = list => [...new Set(list)];

  // isOther / isMine : frontières entre tes fiches (voir makeOwnerIndex).
  async function findMatch(api, a, { isOther = null, isMine = null } = {}){
    const imgKey = malImageKey(a.coverImage);
    const wanted = new Set([a.titre, a.titreOriginal].filter(Boolean).map(titleKey));
    const candidates = [];
    const exact = [];
    for(const q of uniq([a.titreOriginal, a.titre].filter(Boolean))){
      const found = (await api.search(q, 10)).items;
      // Une fiche qui appartient à une autre de tes fiches n'est jamais retenue.
      const items = isOther ? found.filter(i => !isOther(i)) : found;
      candidates.push(...items);
      const byImg = imgKey && items.find(i => malImageKey(i.cover) === imgKey);
      if(byImg) return { entry: byImg, how: 'jaquette', uncertain: false };
      exact.push(...items.filter(i => [i.title, ...(i.altTitles || [])].some(t => wanted.has(titleKey(t))) || (isMine && isMine(i))));
      if(exact.length && !a.annee) break;
    }
    // Plusieurs versions du même titre (remake, film…) : on prend celle dont
    // l'année est la plus proche de la fiche, en préférant les séries TV.
    if(exact.length){
      const score = i => (a.annee && i.year ? Math.abs(i.year - a.annee) : 50) + ((i.type === 'TV' || i.type === 'ONA') ? 0 : 0.5);
      const best = exact.sort((x, y) => score(x) - score(y))[0];
      const far = a.annee && best.year && Math.abs(best.year - a.annee) > 1;
      return { entry: best, how: far ? 'titre (année différente)' : 'titre', uncertain: !!far };
    }
    const guess = candidates.find(i => (i.type === 'TV' || i.type === 'ONA') && a.annee && Math.abs((i.year || 0) - a.annee) <= 1);
    return guess ? { entry: guess, how: 'proche', uncertain: true } : null;
  }

  /*
    Frontières entre tes fiches : tu sépares parfois une même franchise en
    plusieurs fiches (Naruto / Boruto, SAO / SAO Progressive…). Une fiche
    de la source appartient à la fiche de ta collection dont le titre est
    identique, ou dont le titre est le début le plus long du sien :
      « Boruto: Naruto Next Generations » → ta fiche « Boruto »
      « Naruto: Shippuden »               → ta fiche « Naruto »
      « Sword Art Online Progressive … »  → ta fiche « SAO: Progressive »
    Renvoie (fiche de la collection) => isOther(fiche source) pour franchise().
  */
  const MIN_PREFIX = 5; // « K », « Fate »… trop courts pour servir de début de titre
  function makeOwnerIndex(animes){
    const keys = [];
    for(const a of animes) for(const t of [a.titre, a.titreOriginal]){
      const k = titleKey(t);
      if(k) keys.push({ k, id: a.id, titre: a.titre });
    }
    function ownerOf(entry){
      let best = null;
      for(const t of [entry.title, entry.titleEnglish, entry.titleRomaji, ...(entry.altTitles || [])]){
        const tk = titleKey(t);
        if(!tk) continue;
        for(const c of keys){
          const exact = tk === c.k;
          if(!exact && (c.k.length < MIN_PREFIX || !tk.startsWith(c.k))) continue;
          const score = exact ? 10000 + c.k.length : c.k.length;
          if(!best || score > best.score) best = { ...c, score };
        }
      }
      return best;
    }
    const isOtherFor = anime => entry => {
      const o = ownerOf(entry);
      return o && o.id !== anime.id ? `ta fiche séparée « ${o.titre} » (#${o.id})` : null;
    };
    // true si la fiche source appartient à CETTE fiche (titre identique ou qui commence pareil)
    isOtherFor.mineFor = anime => entry => ownerOf(entry)?.id === anime.id;
    return isOtherFor;
  }

  /*
    Vérifie UNE fiche (format camelCase du site) auprès des sources.
    api     : AnimeAPI (anime-sources.js)
    isOther : (fiche source) => true si elle appartient à un AUTRE anime
              de la collection (Naruto → Boruto…)
    Renvoie { id, statut, mal_id, suite_annoncee, change, details }
    ou { id, exclu: 'Arrêté' } pour une fiche hors vérification.
    `statut` est le verdict brut : passer ensuite par decide().
  */
  async function verifyAnime(api, a, { isOther = null, isMine = null } = {}){
    if(isExcluded(a)) return { id: a.id, exclu: 'Arrêté' };
    const m = await findMatch(api, a, { isOther, isMine });
    if(!m){
      return { id: a.id, statut: 'probleme', mal_id: null, suite_annoncee: false, change: {},
        details: { source: null, ecarts: ['Introuvable sur MyAnimeList et AniList : à vérifier à la main.'] } };
    }
    // Les préquelles sorties avant ta fiche n'en font pas partie.
    const minYear = a.annee && !m.uncertain ? a.annee - 1 : null;
    const f = await api.franchise(m.entry, { isOther, minYear });
    const verdict = api.assess(a, f, { uncertain: m.uncertain });

    const change = {};
    const modifs = [];
    // Genres/thèmes : seulement depuis MyAnimeList (AniList en a d'autres).
    if(!m.uncertain && (f.base || m.entry).source === 'jikan'){
      const have = new Set((a.genres || []).map(titleKey));
      const addG = f.genres.filter(g => !have.has(titleKey(g)));
      const haveT = new Set((a.themes || []).map(titleKey));
      const addT = f.themes.filter(t => !haveT.has(titleKey(t)));
      if(addG.length){ change.genres = [...a.genres, ...addG]; modifs.push(`Genres ajoutés : ${addG.join(', ')}`); }
      if(addT.length){ change.themes = [...a.themes, ...addT]; modifs.push(`Thèmes ajoutés : ${addT.join(', ')}`); }
    }
    if(!m.uncertain){
      const next = nextDiffusion(a.statutDiffusion, f);
      if(next && next !== a.statutDiffusion){
        change.statut_diffusion = next;
        modifs.push(`Diffusion : ${a.statutDiffusion} → ${next}`);
      }
    }
    const base = f.base || m.entry;
    return {
      id: a.id,
      statut: verdict.statut,
      mal_id: base.malId || null,
      suite_annoncee: f.suiteAnnoncee,
      change,
      details: api.details(f, {
        correspondance: m.how,
        titre_source: base.title,
        ecarts: verdict.ecarts,
        notes: verdict.notes,
        modifs
      })
    };
  }

  // Statut de diffusion proposé d'après la source (null = ne rien changer).
  function nextDiffusion(current, f){
    if(current === 'Abandonné') return null;
    // « Inconnu » + suite annoncée → « Suite à venir »
    if(current === 'Inconnu' && f.suiteAnnoncee) return 'Suite à venir';
    // « Suite à venir » reste tant que la source dit « terminé » avec une suite prévue.
    if(current === 'Suite à venir' && f.suiteAnnoncee && (f.statutDiffusion === 'Terminé' || f.statutDiffusion === 'Inconnu')) return null;
    if(f.statutDiffusion === 'Inconnu') return null;
    return f.statutDiffusion;
  }

  return { GROUPS, WORK_GROUPS, isExcluded, group, fingerprint, closePatch, decide, findMatch, verifyAnime, nextDiffusion, titleKey, makeOwnerIndex };
})();

if(typeof module !== 'undefined') module.exports = Verification;
