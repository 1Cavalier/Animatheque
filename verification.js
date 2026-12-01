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

  /*
    La source a-t-elle changé depuis la validation ? Oui s'il y a plus de
    fiches (nouvelle saison), un autre nombre d'épisodes, plus de films ou
    une nouvelle suite annoncée (une suite qui sort ajoute une fiche : elle
    est vue par le nombre de fiches ou de films).
  */
  function sourceChanged(before, now){
    if(before === now) return false;
    const [fb, eb, mb, ab] = String(before).split('|');
    const [fn, en, mn, an] = String(now).split('|');
    if(fb !== fn || eb !== en || mb !== mn) return true;
    const A = new Set((ab || '').split(';').filter(Boolean));
    return (an || '').split(';').filter(Boolean).some(t => !A.has(t));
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
      if(before && now && !sourceChanged(before, now)) return 'valide';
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
      const score = i => (a.annee && i.year ? Math.abs(i.year - a.annee) : 50) + ((i.type === 'TV' || i.type === 'ONA') ? 0 : 0.5)
        + (isSpinoffVersion(i) && !SPINOFF.test(a.titre + ' ' + (a.titreOriginal || '')) ? 20 : 0);
      const best = exact.sort((x, y) => score(x) - score(y))[0];
      const far = a.annee && best.year && Math.abs(best.year - a.annee) > 1;
      const spin = isSpinoffVersion(best) && !SPINOFF.test(a.titre + ' ' + (a.titreOriginal || ''));
      return { entry: best, how: far ? 'titre (année différente)' : spin ? 'titre (version dérivée)' : 'titre', uncertain: !!(far || spin) };
    }
    const guess = candidates.find(i => (i.type === 'TV' || i.type === 'ONA') && a.annee && Math.abs((i.year || 0) - a.annee) <= 1);
    return guess ? { entry: guess, how: 'proche', uncertain: true } : null;
  }
  // Versions dérivées (mini-anime, chibi, récap…) : jamais retenues à la
  // place de la série, sauf si ta fiche les nomme.
  const SPINOFF = /\b(?:mini\s*anime|chibi|petit|recap|picture drama|specials?)\b/i;
  const isSpinoffVersion = i => [i.title, i.titleRomaji, i.titleEnglish].some(t => SPINOFF.test(t || ''));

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
    Choix du périmètre : la fiche de ta collection définit ce qu'elle couvre.
    franchise() renvoie le périmètre complet (tous les liens suite/préquelle,
    sauf tes autres fiches) et, si le titre principal change en route, un
    périmètre « même série » (f.core). On garde celui dont le total
    d'épisodes correspond à ta fiche ; sinon, le périmètre « même série »,
    et la fiche est signalée comme ambiguë (rien n'est corrigé).
  */
  const near = (x, y) => Math.abs((x || 0) - (y || 0)) <= Math.max(2, Math.round((y || 0) * 0.1));
  // « 220 en base = Naruto seul ? » : le nombre en base correspond-il aux
  // premières saisons seulement ?
  function prefixHint(e, f){
    let sum = 0;
    for(const [i, g] of f.seasonGroups.entries()){
      sum += g.reduce((s, x) => s + (x.episodes || 0), 0);
      if(sum === e && i < f.seasonGroups.length - 1) return ` ${e} en base = « ${f.seasonGroups.slice(0, i + 1).map(g => g[0].title).join(' » + « ')} » seul${i ? 's' : ''} ?`;
    }
    return '';
  }
  function pickScope(a, full){
    const core = full.core;
    if(!core) return { f: full, ambigu: null, note: null };
    const outsideTitles = core.outside.map(e => e.title).join(', ');
    const e = a.episodes || 0;
    if(!near(e, core.episodes) && near(e, full.episodes))
      return { f: full, ambigu: null, note: `Ta fiche couvre aussi ${outsideTitles} (${full.episodes} ép. au total = ta fiche).` };
    if(near(e, core.episodes) || core.episodes === full.episodes) return { f: core, ambigu: null, note: null };
    return { f: core, note: null,
      ambigu: `Franchise complexe : ${core.episodes} ép. pour la série seule, ${full.episodes} en ajoutant ${outsideTitles} ; ${e} en base.${prefixHint(e, core)} Valeurs laissées telles quelles, à trancher.` };
  }

  // Franchise « longue ou complexe » : plus de 3 saisons, plus de 100
  // épisodes, ou une frontière (autre fiche, autre série) rencontrée.
  const isComplex = (f, full) => f.seasonGroups.length > 3 || f.episodes > 100
    || (full.excluded || []).length > 0 || !!full.core;

  /*
    Vérifie UNE fiche (format camelCase du site) auprès des sources.
    api     : AnimeAPI (anime-sources.js)
    isOther : (fiche source) => true si elle appartient à un AUTRE anime
              de la collection (Naruto → Boruto…)
    Renvoie { id, statut, mal_id, suite_annoncee, change, details }
    ou { id, exclu: 'Arrêté' } pour une fiche hors vérification.
    `change` = corrections sûres (noms de colonnes de la base) ; `statut`
    est le verdict APRÈS ces corrections, à passer ensuite par decide().
    Fonction réutilisable telle quelle par une future Action de détection
    des suites (elle ne lit ni n'écrit la base).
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
    const full = await api.franchise(m.entry, { isOther, minYear });
    const scope = pickScope(a, full);
    const f = scope.f;
    const complex = isComplex(f, full);
    const sure = !m.uncertain && !scope.ambigu;
    const finished = f.statutDiffusion !== 'En Cours' && !f.episodesIncomplete && !f.truncated;

    const change = {};
    const modifs = [];
    const corrections = {};
    const fixed = { ...a };
    const set = (col, key, value, label) => {
      const txt = `${label} : ${Array.isArray(a[key]) ? a[key].join(', ') || '—' : a[key] ?? '—'} → ${Array.isArray(value) ? value.join(', ') : value}`;
      change[col] = value; fixed[key] = value; modifs.push(txt);
      corrections[col] = { key, label, avant: a[key] ?? null, apres: value, texte: txt };
    };

    // ---- Corrections des données factuelles (seulement si sûr) ----
    if(sure && finished && f.seasons.length){
      const E = f.episodes, e = a.episodes || 0;
      const byCover = m.how === 'jaquette';
      // Épisodes : petit écart si la correspondance est sûre ; gros écart
      // seulement si la jaquette est exactement celle de la source et que la
      // série est simple (une seule saison, rien d'exclu).
      if(E > 0 && e !== E && !complex){
        const small = near(e, E);
        const simpleBig = byCover && f.seasonGroups.length === 1 && !(full.excluded || []).length;
        if(small || simpleBig) set('episodes', 'episodes', E, 'Épisodes');
      }
      // Saisons : uniquement quand les épisodes collent (même périmètre).
      const s = a.saisons || 1;
      if(s !== f.saisons && fixed.episodes === E){
        const partsZone = f.parts.length && s > f.saisons && s <= f.seasons.length;
        const longEntry = f.seasons.some(x => (x.episodes || 0) > 30);
        // Une « Part 2 » écrite en toutes lettres comptée comme saison → on corrige.
        if(partsZone && s > f.saisonsStrictes) set('saisons', 'saisons', f.saisonsStrictes, 'Saisons (règle « Part X »)');
        // Sinon (« Gate 2 », « - The Second Act »…) : écart expliqué, on laisse.
        else if(!partsZone && !complex && !longEntry) set('saisons', 'saisons', f.saisons, 'Saisons');
      }
      // Films : jamais corrigés automatiquement (les films récapitulatifs
      // sont souvent rangés dans les suites) ; l'écart est signalé.
      const films = a.film || 0;
      // Année de la première saison.
      if(!complex && f.year && a.annee && a.annee !== f.year && (Math.abs(a.annee - f.year) <= 1 || byCover)) set('annee', 'annee', f.year, 'Année');
      // Studios : seulement si la fiche n'en a aucun.
      if(!(a.studios || []).length && f.studios.length) set('studios', 'studios', f.studios, 'Studios');
    }
    // Genres/thèmes : seulement depuis MyAnimeList (AniList en a d'autres).
    if(!m.uncertain && (f.base || m.entry).source === 'jikan'){
      const have = new Set((a.genres || []).map(titleKey));
      const addG = f.genres.filter(g => !have.has(titleKey(g)));
      const haveT = new Set((a.themes || []).map(titleKey));
      const addT = f.themes.filter(t => !haveT.has(titleKey(t)));
      if(addG.length){ change.genres = [...(a.genres || []), ...addG]; modifs.push(`Genres ajoutés : ${addG.join(', ')}`); }
      if(addT.length){ change.themes = [...(a.themes || []), ...addT]; modifs.push(`Thèmes ajoutés : ${addT.join(', ')}`); }
    }
    if(!m.uncertain && !scope.ambigu){
      const next = nextDiffusion(a.statutDiffusion, f);
      if(next && next !== a.statutDiffusion){
        change.statut_diffusion = next;
        modifs.push(`Diffusion : ${a.statutDiffusion} → ${next}`);
      }
    }

    // Verdict sur la fiche corrigée.
    const verdict = api.assess(fixed, f, { uncertain: m.uncertain });
    const notes = [...verdict.notes];
    if(scope.note) notes.push(scope.note);
    let ecarts = verdict.ecarts;
    let statut = verdict.statut;
    if(scope.ambigu){ ecarts = [scope.ambigu, ...ecarts]; statut = statut === 'a_confirmer' ? 'a_verifier' : statut; }
    // Franchise longue/complexe : jamais « Problème » sur un simple calcul
    // d'épisodes ou de saisons, on explique et on laisse trancher.
    if(complex && statut === 'probleme' && !m.uncertain && !ecarts.some(x => x.startsWith('Année'))){
      statut = 'a_verifier';
    }
    if(complex) ecarts = ecarts.map(x => x.startsWith('Épisodes') ? `${x}${prefixHint(fixed.episodes || 0, f)} Franchise longue/complexe (${f.seasons.length} fiche${f.seasons.length > 1 ? 's' : ''} TV) : laissé tel quel.` : x);
    const base = f.base || m.entry;
    return {
      id: a.id,
      statut,
      mal_id: base.malId || null,
      suite_annoncee: f.suiteAnnoncee,
      change,
      corrections,
      complexe: complex,
      details: api.details(f, {
        correspondance: m.how,
        titre_source: base.title,
        ecarts,
        notes,
        modifs
      })
    };
  }

  /*
    Tes champs sont intouchables : une correction d'épisodes, saisons,
    films, année ou studios est abandonnée si la valeur actuelle diffère de
    l'import d'origine (dossier data/), c.-à-d. si tu l'as corrigée à la
    main, ou si la fiche a été ajoutée après l'import. L'écart est alors
    signalé (« À vérifier ») au lieu d'être corrigé.
    original : la fiche d'origine (camelCase) ou null. Modifie `result`.
  */
  const sameVal = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
  function protectManual(result, anime, original){
    if(!result || result.exclu || !result.corrections) return result;
    for(const [col, c] of Object.entries(result.corrections)){
      if(original && sameVal(original[c.key], anime[c.key])) continue;
      delete result.change[col];
      delete result.corrections[col];
      const d = result.details;
      d.modifs = (d.modifs || []).filter(x => x !== c.texte);
      d.ecarts = [...(d.ecarts || []), `${c.label} : ${Array.isArray(c.avant) ? c.avant.join(', ') : c.avant ?? '—'} en base (${original ? 'corrigé à la main' : 'fiche ajoutée après l\'import'}), ${Array.isArray(c.apres) ? c.apres.join(', ') : c.apres} d'après la source — laissé tel quel.`];
      if(result.statut === 'a_confirmer') result.statut = 'a_verifier';
    }
    return result;
  }

  // Statut de diffusion proposé d'après la source (null = ne rien changer).
  function nextDiffusion(current, f){
    if(current === 'Abandonné') return null;
    // Tout ce qui est sorti est terminé (ou inconnu) + une suite annoncée → « Suite à venir »
    if(f.suiteAnnoncee && ['Terminé', 'Suite à venir', 'Inconnu'].includes(f.statutDiffusion)) return 'Suite à venir';
    if(f.statutDiffusion === 'Inconnu') return null;
    return f.statutDiffusion;
  }

  return { GROUPS, WORK_GROUPS, isExcluded, group, fingerprint, sourceChanged, closePatch, decide, findMatch, pickScope, isComplex, verifyAnime, protectManual, nextDiffusion, titleKey, makeOwnerIndex };
})();

if(typeof module !== 'undefined') module.exports = Verification;
