'use strict';

/* ============================================================
   SOURCES DE DONNÉES ANIME
   1. Jikan (copie non officielle de MyAnimeList) — source principale,
      mêmes noms de genres/thèmes et mêmes jaquettes que la collection.
   2. AniList — secours automatique quand Jikan ne répond pas.

   Toutes les fiches sont converties dans un format commun :
   { source, malId, alId, title, titleEnglish, titleRomaji, type,
     episodes, year, status, studios, genres, themes, cover, smallCover }
   type   : 'TV' | 'ONA' | 'Movie' | 'OVA' | 'Special' | 'Autre'
   status : 'finished' | 'airing' | 'upcoming' | 'cancelled' | 'unknown'
   ============================================================ */
const AnimeAPI = (() => {
  const JIKAN = 'https://api.jikan.moe/v4';
  const ANILIST = 'https://graphql.anilist.co';
  const TIMEOUT_MS = 10000;
  const MAX_ENTRIES = 25; // garde-fou : jamais plus de 25 fiches par franchise
  // Réglages modifiables (le script de vérification en masse ralentit le
  // rythme et insiste davantage en cas d'erreur).
  const cfg = { jikanGapMs: 400, anilistGapMs: 700, retries: 1 };

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Une requête à la fois par service, avec un écart minimum
  // (Jikan : 3 req/s max ; AniList : 30 à 90 req/min).
  function makeQueue(gapKey){
    let last = 0, chain = Promise.resolve();
    return fn => {
      const run = chain.then(async () => {
        const wait = last + cfg[gapKey] - Date.now();
        if(wait > 0) await sleep(wait);
        try{ return await fn(); } finally { last = Date.now(); }
      });
      chain = run.catch(() => {});
      return run;
    };
  }
  const jikanQueue = makeQueue('jikanGapMs');
  const anilistQueue = makeQueue('anilistGapMs');

  async function fetchJson(url, options = {}, attempt = 1){
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try{
      res = await fetch(url, { ...options, signal: ctrl.signal });
    } catch(err){
      throw new Error(err.name === 'AbortError' ? 'délai dépassé' : 'service injoignable');
    } finally {
      clearTimeout(timer);
    }
    if(!res.ok){
      // 429 = trop de requêtes, 5xx = panne passagère : une seule nouvelle tentative
      if((res.status === 429 || res.status >= 500) && attempt <= cfg.retries){
        const retryAfter = Number(res.headers.get('Retry-After'));
        await sleep(retryAfter > 0 && retryAfter < 30 ? retryAfter * 1000 : 1500 * 2 ** (attempt - 1));
        return fetchJson(url, options, attempt + 1);
      }
      throw new Error(`réponse HTTP ${res.status}`);
    }
    return res.json();
  }

  /* ---------- Jikan ---------- */
  const JIKAN_TYPES = { 'TV': 'TV', 'ONA': 'ONA', 'Movie': 'Movie', 'OVA': 'OVA', 'Special': 'Special', 'TV Special': 'Special' };
  const JIKAN_STATUS = { 'Finished Airing': 'finished', 'Currently Airing': 'airing', 'Not yet aired': 'upcoming' };

  function fromJikan(item){
    const jpg = item.images?.jpg || {};
    return {
      source: 'jikan',
      malId: item.mal_id,
      alId: null,
      title: item.title_english || item.title || '',
      titleEnglish: item.title_english || null,
      titleRomaji: item.title || null,
      altTitles: [...new Set([...(item.titles || []).map(t => t.title), ...(item.title_synonyms || [])].filter(Boolean))],
      type: JIKAN_TYPES[item.type] || 'Autre',
      rawType: item.type || '',
      episodes: Number.isInteger(item.episodes) ? item.episodes : null,
      year: item.aired?.prop?.from?.year || item.year || null,
      status: JIKAN_STATUS[item.status] || 'unknown',
      studios: (item.studios || []).map(s => s.name),
      genres: (item.genres || []).map(g => g.name),
      themes: (item.themes || []).map(t => t.name),
      cover: jpg.large_image_url || jpg.image_url || null,
      smallCover: jpg.small_image_url || jpg.image_url || null,
      // seulement présent avec /anime/{id}/full
      links: (item.relations || []).flatMap(rel =>
        (rel.entry || []).filter(e => e.type === 'anime').map(e => ({ relation: rel.relation, id: e.mal_id })))
    };
  }

  const jikanGet = path => jikanQueue(() => fetchJson(JIKAN + path));

  async function searchJikan(q, limit){
    const json = await jikanGet(`/anime?q=${encodeURIComponent(q)}&limit=${limit}`);
    return (json.data || []).map(fromJikan);
  }

  async function fullJikan(malId){
    const json = await jikanGet(`/anime/${malId}/full`);
    return fromJikan(json.data);
  }

  /* ---------- AniList ---------- */
  const AL_FORMATS = { TV: 'TV', TV_SHORT: 'TV', ONA: 'ONA', MOVIE: 'Movie', OVA: 'OVA', SPECIAL: 'Special' };
  const AL_STATUS = { FINISHED: 'finished', RELEASING: 'airing', NOT_YET_RELEASED: 'upcoming', CANCELLED: 'cancelled', HIATUS: 'airing' };
  // AniList range parmi ses genres des catégories que MyAnimeList classe en thèmes.
  const AL_GENRE_TO_THEME = new Set(['Mahou Shoujo', 'Mecha', 'Music', 'Psychological']);
  const AL_GENRE_RENAME = { 'Thriller': 'Suspense' };
  // Étiquettes AniList qui correspondent à un thème MyAnimeList.
  const AL_TAG_TO_THEME = {
    'Isekai': 'Isekai', 'School': 'School', 'Military': 'Military', 'Reincarnation': 'Reincarnation',
    'Female Harem': 'Harem', 'Male Harem': 'Reverse Harem', 'Vampire': 'Vampire', 'Survival': 'Survival',
    'Super Power': 'Super Power', 'Samurai': 'Samurai', 'Mythology': 'Mythology', 'Martial Arts': 'Martial Arts',
    'Space': 'Space', 'Video Games': 'Video Game', 'Gore': 'Gore', 'Villainess': 'Villainess',
    'Urban Fantasy': 'Urban Fantasy', 'Detective': 'Detective', 'Delinquents': 'Delinquents',
    'Historical': 'Historical', 'Iyashikei': 'Iyashikei', 'Workplace': 'Workplace', 'Parody': 'Parody',
    'Time Manipulation': 'Time Travel', 'Time Loop': 'Time Travel', 'Yakuza': 'Organized Crime',
    'Mafia': 'Organized Crime', 'Idol': 'Idols (Female)', 'Racing': 'Racing', 'Medicine': 'Medical',
    'Otaku Culture': 'Otaku Culture', 'Love Triangle': 'Love Polygon', 'Childcare': 'Childcare',
    'Crossdressing': 'Crossdressing', 'Gender Bending': 'Magical Sex Shift', 'Pets': 'Pets',
    'Adult Cast': 'Adult Cast', 'Anthropomorphism': 'Anthropomorphic', 'Cute Girls Doing Cute Things': 'CGDCT'
  };

  const AL_FIELDS = `
    id idMal format episodes status seasonYear startDate { year }
    title { romaji english } synonyms
    coverImage { large medium }
    genres tags { name rank }
    studios(isMain: true) { nodes { name } }`;

  function fromAniList(m){
    const genres = [], themes = [];
    for(const g of m.genres || []){
      if(AL_GENRE_TO_THEME.has(g)) themes.push(g);
      else genres.push(AL_GENRE_RENAME[g] || g);
    }
    for(const t of m.tags || []){
      if(t.rank >= 60 && AL_TAG_TO_THEME[t.name]) themes.push(AL_TAG_TO_THEME[t.name]);
    }
    return {
      source: 'anilist',
      malId: m.idMal || null,
      alId: m.id,
      title: m.title?.english || m.title?.romaji || '',
      titleEnglish: m.title?.english || null,
      titleRomaji: m.title?.romaji || null,
      altTitles: [...new Set([m.title?.english, m.title?.romaji, ...(m.synonyms || [])].filter(Boolean))],
      type: AL_FORMATS[m.format] || 'Autre',
      rawType: m.format || '',
      episodes: Number.isInteger(m.episodes) ? m.episodes : null,
      year: m.startDate?.year || m.seasonYear || null,
      status: AL_STATUS[m.status] || 'unknown',
      studios: (m.studios?.nodes || []).map(s => s.name),
      genres: [...new Set(genres)],
      themes: [...new Set(themes)],
      cover: m.coverImage?.large || null,
      smallCover: m.coverImage?.medium || m.coverImage?.large || null,
      links: (m.relations?.edges || [])
        .filter(e => e.node?.type === 'ANIME')
        .map(e => ({ relation: e.relationType === 'SEQUEL' ? 'Sequel' : e.relationType === 'PREQUEL' ? 'Prequel' : e.relationType, id: e.node.id }))
    };
  }

  const anilistPost = (query, variables) => anilistQueue(async () => {
    const json = await fetchJson(ANILIST, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ query, variables })
    });
    if(json.errors?.length) throw new Error(json.errors[0].message || 'erreur AniList');
    return json.data;
  });

  async function searchAniList(q, limit){
    const data = await anilistPost(
      `query($q:String,$n:Int){ Page(perPage:$n){ media(search:$q, type:ANIME, sort:SEARCH_MATCH){ ${AL_FIELDS} } } }`,
      { q, n: limit });
    return (data.Page?.media || []).map(fromAniList);
  }

  async function fullAniList(alId){
    const data = await anilistPost(
      `query($id:Int){ Media(id:$id, type:ANIME){ ${AL_FIELDS} relations { edges { relationType node { id type } } } } }`,
      { id: alId });
    return fromAniList(data.Media);
  }

  /* ---------- API publique ---------- */
  let lastSource = 'jikan';

  // Cherche sur Jikan, puis sur AniList si Jikan est en panne.
  async function search(q, limit = 8){
    try{
      const items = await searchJikan(q, limit);
      lastSource = 'jikan';
      return { source: 'jikan', items };
    } catch(jikanErr){
      try{
        const items = await searchAniList(q, limit);
        lastSource = 'anilist';
        return { source: 'anilist', items, fallbackReason: jikanErr.message };
      } catch(alErr){
        throw new Error(`MyAnimeList : ${jikanErr.message} · AniList : ${alErr.message}`);
      }
    }
  }

  /*
    Reconstitue la franchise à partir d'une fiche : on suit les liens
    « suite » et « préquelle » dans les deux sens (fiche choisie = n'importe
    quelle saison). Les OVA, spéciaux et histoires parallèles sont ignorés.
  */
  const fullCache = new Map();
  async function getFullCached(source, id){
    const key = source + ':' + id;
    if(!fullCache.has(key)){
      const p = (source === 'anilist' ? fullAniList : fullJikan)(id);
      fullCache.set(key, p);
      p.catch(() => fullCache.delete(key));
    }
    return fullCache.get(key);
  }

  // isOther(fiche) → raison (texte) si la fiche appartient à un AUTRE anime
  // de la collection (ex. Boruto à la suite de Naruto, SAO Progressive à
  // côté de SAO) : on s'arrête alors à cette frontière.
  // minYear : les préquelles sorties avant cette année ne font pas partie
  // de la fiche (ex. Fate/stay night 2006 n'est pas dans Fate/Zero 2011).
  async function franchise(entry, { isOther = null, minYear = null } = {}){
    const source = entry.source;
    const startId = source === 'anilist' ? entry.alId : entry.malId;
    const seen = new Map();
    const stopped = [];
    const stoppedIds = new Set();
    const queue = [startId];
    while(queue.length && seen.size < MAX_ENTRIES){
      const id = queue.shift();
      if(seen.has(id) || stoppedIds.has(id)) continue;
      const full = await getFullCached(source, id);
      if(id !== startId){
        const other = isOther && isOther(full);
        const before = minYear && full.year && full.year < minYear;
        if(other || before){
          stoppedIds.add(id);
          stopped.push({ ...full, reason: other ? (typeof other === 'string' ? other : 'autre fiche de la collection') : `sorti avant ta fiche (${full.year})` });
          continue;
        }
      }
      seen.set(id, full);
      for(const l of full.links){
        if((l.relation === 'Sequel' || l.relation === 'Prequel') && !seen.has(l.id)) queue.push(l.id);
      }
    }
    const byDate = list => [...list].sort((a, b) =>
      (a.year ?? 9999) - (b.year ?? 9999) || (a.malId ?? a.alId) - (b.malId ?? b.alId));
    const entries = byDate(seen.values());
    const truncated = seen.size >= MAX_ENTRIES && queue.length > 0;
    const summary = summarize(entries, truncated);
    summary.excluded = stopped;
    summary.start = seen.get(startId);

    // Périmètre « même série » : on ne traverse pas une fiche dont le titre
    // principal change (Fate/Zero → Fate/stay night, Dragon Ball → Dragon
    // Ball Z…). Le périmètre complet reste disponible : la vérification
    // choisit celui qui correspond à ta fiche (voir Verification.pickScope).
    const start = seen.get(startId);
    const core = new Map([[startId, start]]);
    const coreQueue = [start];
    const rootStopped = new Map();
    while(coreQueue.length){
      const cur = coreQueue.shift();
      for(const l of cur.links){
        if(l.relation !== 'Sequel' && l.relation !== 'Prequel') continue;
        const next = seen.get(l.id);
        if(!next || core.has(l.id)) continue;
        // Un OVA / spécial n'est jamais compté : on le traverse quel que soit son titre.
        const transparent = !['TV', 'ONA', 'Movie'].includes(next.type);
        if(transparent || sameSeries(start, next)){ core.set(l.id, next); coreQueue.push(next); }
        else rootStopped.set(l.id, next);
      }
    }
    if(core.size < seen.size){
      const c = summarize(byDate(core.values()), truncated);
      // Une suite annoncée reste une suite même si son titre change
      // (« … Season III », « Gate 2: … ») : on la reprend du périmètre complet.
      if(!c.suiteAnnoncee && summary.suiteAnnoncee){
        c.upcoming = summary.upcoming;
        c.suiteAnnoncee = true;
        if(c.statutDiffusion === 'Terminé' || c.statutDiffusion === 'Inconnu') c.statutDiffusion = 'Suite à venir';
      }
      const outside = entries.filter(e => !core.has(source === 'anilist' ? e.alId : e.malId));
      c.excluded = [...stopped, ...outside.map(e => ({ ...e, reason: rootStopped.has(source === 'anilist' ? e.alId : e.malId) ? 'autre série (le titre change)' : 'au-delà d\'une autre série' }))];
      c.start = start;
      c.outside = outside;
      summary.core = c;
    }
    return summary;
  }

  /*
    Titre principal d'une fiche : le titre sans les marques de saison
    (« Season 2 », « 2nd Season », « II », « Part 2 », « Final Season »…),
    et sans le sous-titre après « : » ou « - » quand ce qui précède est assez
    long (« Naruto: Shippuuden » → naruto, « Re:Zero kara… » → rezerokara…).
    Deux fiches sont de la même série si l'un de leurs titres principaux est identique.
  */
  const SEASON_MARKS = [
    /\(\s*(?:tv|\d{4})\s*\)/gi,
    /\b(?:season|saison|series)\s*(?:\d+|[ivx]+)\b/gi,
    /\b\d+\s*(?:st|nd|rd|th|e|ème)\s+(?:season|saison)\b/gi,
    /\b(?:second|third|fourth|fifth|sixth|final|the final)\s+(?:season|saison|chapters?)\b/gi,
    /\b(?:part|partie|cour)\s*(?:\d+|[ivx]+)\b/gi,
    /\b(?:2nd|3rd|[4-9]th|second|third)\s+(?:cour|part)\b/gi,
    /\s(?:ii|iii|iv|v|vi|vii|viii|ix|x)\b/gi,
    /\s\d{1,2}\s*$/g,
    /\s\d{1,2}(?=\s*[:：])/g
  ];
  function rootKey(title){
    let t = String(title || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for(const re of SEASON_MARKS) t = t.replace(re, ' ');
    const key = v => v.replace(/[^a-z0-9]+/g, '');
    const cut = t.split(/\s*[:：]\s*|\s+-\s+/)[0];
    return key(cut).length >= 4 ? key(cut) : key(t);
  }
  function rootKeys(e){
    return new Set([e.title, e.titleEnglish, e.titleRomaji].filter(Boolean).map(rootKey).filter(Boolean));
  }
  function sameSeries(a, b){
    const ra = rootKeys(a);
    for(const k of rootKeys(b)) if(ra.has(k)) return true;
    return false;
  }

  const union = lists => [...new Set(lists.flat().filter(Boolean))];

  /*
    « Part 2 », « Partie 2 », « 2nd Cour », « Cour 2 »… : ce n'est PAS une
    nouvelle saison, c'est la suite de la saison précédente (ses épisodes
    s'additionnent, le nombre de saisons ne change pas).
    « Part 3: Stardust Crusaders » (numéro suivi de deux-points) est un
    arc nommé, pas un découpage de saison : on ne le rattache pas.
  */
  const PART_PATTERNS = [
    /\bpart(?:ie)?\s*\.?\s*(?:[2-9]|1\d|ii|iii|iv|v|vi|two|three|four|deux|trois)\b(?!\s*:)/i,
    /\b(?:2nd|3rd|[4-9]th|second|third|fourth|2e|2[eè]me|deuxi[eè]me|troisi[eè]me)\s+(?:cour|part|partie|half)\b/i,
    /\bcour\s*(?:[2-9]|ii|iii|iv)\b/i,
    /第\s*[2-9２-９二三四]\s*(?:クール|部)/
  ];
  function isPart(entry){
    const titles = [entry.title, entry.titleEnglish, entry.titleRomaji].filter(Boolean);
    return titles.some(t => PART_PATTERNS.some(re => re.test(t)));
  }

  // Regroupe les fiches TV/ONA en saisons : une « Part X » rejoint la
  // saison qui la précède (les fiches sont déjà triées par date).
  function groupSeasons(tvEntries){
    const groups = [];
    for(const e of tvEntries){
      const last = groups[groups.length - 1];
      if(last && (isPart(e) || isContinuation(last[0], e))) last.push(e);
      else groups.push([e]);
    }
    return groups;
  }
  // « Part X » certaine : le titre affiché dit lui-même « Part 2 », « 2nd Cour »…
  // (et pas seulement un autre titre ou un « - sous-titre »). Seules ces
  // parties-là servent à CORRIGER un nombre de saisons ; les autres
  // expliquent seulement un écart.
  function isSurePart(e){
    return PART_PATTERNS.some(re => re.test(e.title || ''));
  }

  /*
    « Sword Art Online: Alicization - War of Underworld » après « Sword Art
    Online: Alicization », « Bleach: Sennen Kessen-hen - Ketsubetsu-tan »
    après « Bleach: Sennen Kessen-hen » : le titre de la saison, puis « - »
    et un sous-titre = deuxième partie de la même saison (comme une « Part 2 »).
    Un simple « : » (« Kimetsu no Yaiba: Yuukaku-hen ») reste une nouvelle saison.
  */
  const lowTitles = e => [e.title, e.titleEnglish, e.titleRomaji].filter(Boolean).map(t => String(t).toLowerCase().trim());
  function isContinuation(head, e){
    const heads = lowTitles(head);
    return lowTitles(e).some(t => heads.some(h => h.length >= 6 && t.startsWith(h) && /^\s*[-–—]\s*\S/.test(t.slice(h.length))));
  }

  // Applique les règles de la collection : 1 fiche TV/ONA = 1 saison (sauf
  // les « Part X », rattachées à la saison précédente), les films sont
  // comptés à part, les épisodes sont additionnés.
  function summarize(entries, truncated = false){
    // Une suite annoncée mais pas encore sortie ne compte ni comme saison
    // ni comme film : elle allume seulement « suite annoncée ».
    const released = entries.filter(e => e.status !== 'upcoming');
    // Une « suite » = une saison (TV/ONA) ou un film ; les OVA/spéciaux annoncés ne comptent pas.
    const upcoming = entries.filter(e => e.status === 'upcoming' && (e.type === 'TV' || e.type === 'ONA' || e.type === 'Movie'));
    const seasons = released.filter(e => e.type === 'TV' || e.type === 'ONA'); // toutes les fiches TV/ONA
    const seasonGroups = groupSeasons(seasons);
    const parts = seasonGroups.flatMap(g => g.slice(1));                     // fiches rattachées
    const movies = released.filter(e => e.type === 'Movie');
    const base = seasons[0] || released[0] || entries[0];
    const episodesKnown = seasons.filter(e => e.episodes !== null);
    const airing = entries.some(e => e.status === 'airing');
    // « Suite à venir » : tout ce qui est sorti est terminé (ou statut
    // inconnu) ET une saison ou un film est annoncé.
    let statutDiffusion = airing ? 'En Cours'
      : entries.length && entries.every(e => e.status === 'cancelled') ? 'Abandonné'
      : upcoming.length && released.length ? 'Suite à venir'
      : released.some(e => e.status === 'finished') ? 'Terminé'
      : upcoming.length ? 'En Cours' : 'Inconnu';
    return {
      entries,
      seasons,
      seasonGroups,
      parts,
      movies,
      truncated,
      base,
      episodes: episodesKnown.reduce((s, e) => s + e.episodes, 0),
      episodesIncomplete: episodesKnown.length < seasons.length,
      saisons: Math.max(seasonGroups.length, 1),
      saisonsStrictes: Math.max(seasons.length - parts.filter(isSurePart).length, 1),
      films: movies.length,
      // Les « Part X » sont désormais comptées automatiquement : la
      // remarque du formulaire ne sert qu'à montrer ce qui a été rattaché.
      needsCheck: false,
      year: Math.min(...entries.map(e => e.year || 9999)) === 9999 ? null : Math.min(...entries.map(e => e.year || 9999)),
      studios: union(entries.map(e => e.studios)),
      genres: union(entries.map(e => e.genres)),
      themes: union(entries.map(e => e.themes)),
      upcoming,
      suiteAnnoncee: upcoming.length > 0,
      statutDiffusion
    };
  }

  /*
    Compare une fiche de la collection à ce qui a été trouvé.
    Renvoie { statut: 'probleme' | 'a_verifier' | 'a_confirmer', ecarts: [...], notes: [...] }
    - probleme    : épisodes ou année clairement différents
    - a_verifier  : petit écart, saisons qui ne collent pas, diffusion en
                    cours, correspondance incertaine
    - a_confirmer : aucun écart (ou seulement des écarts expliqués par les
                    règles, ex. « Part 2 » rattachée) → reste à valider à la main
    `notes` = écarts expliqués (affichés pour info, ils ne comptent pas).
    « Validé » n'est jamais donné par l'automate : seul un clic le donne.
  */
  function assess(anime, f, { uncertain = false } = {}){
    const probleme = [], check = [], notes = [];
    if(uncertain) check.push('Correspondance incertaine : vérifie que c\'est le bon anime.');
    if(f.seasons.length === 0 && f.movies.length) {
      // film seul : on ne compare que l'année
    } else {
      const E = f.episodes, e = anime.episodes || 0;
      const diff = Math.abs(e - E);
      const enCours = f.statutDiffusion === 'En Cours';
      if(f.episodesIncomplete || enCours){
        if(!f.episodesIncomplete && e > E + 30 && E > 0) probleme.push(`Épisodes : ${e} en base, ${E} sortis d'après la source.`);
        else if(diff) check.push(`Épisodes : ${e} en base, ${E}${f.episodesIncomplete ? '+' : ''} d'après la source (diffusion en cours).`);
        else check.push('Diffusion en cours : le nombre d\'épisodes va encore évoluer.');
      } else if(E > 0 && diff > Math.max(2, Math.round(E * 0.1))){
        probleme.push(`Épisodes : ${e} en base, ${E} d'après la source.`);
      } else if(diff){
        check.push(`Épisodes : ${e} en base, ${E} d'après la source.`);
      }
      const s = anime.saisons || 1;
      const partTitles = f.parts.map(p => `« ${p.title} »`).join(', ');
      if(s !== f.saisons){
        // Écart expliqué uniquement par des « Part X » comptées comme saisons :
        // pas d'alerte, la vérification corrige le nombre de saisons.
        if(f.parts.length && s > f.saisons && s <= f.seasons.length) notes.push(`Saisons : ${s} en base, ${f.saisons} avec la règle « Part X » — ${partTitles} ${f.parts.length > 1 ? 'peuvent être rattachées' : 'peut être rattachée'} à la saison précédente.`);
        else if(f.seasons.length > 1) check.push(`Saisons : ${s} en base, ${f.saisons} d'après la source (${f.seasons.length} fiches${f.parts.length ? `, dont ${f.parts.length} « Part X » rattachée${f.parts.length > 1 ? 's' : ''}` : ''}).`);
        else check.push(`Saisons : ${s} en base, 1 seule fiche sur la source${(f.episodes || 0) > 30 ? ' (longue série : peut-être découpée en saisons à la diffusion)' : ''}.`);
      } else if(f.parts.length){
        notes.push(`${partTitles} : même saison que la précédente (épisodes additionnés).`);
      }
    }
    if(anime.annee && f.year && Math.abs(anime.annee - f.year) > 1) probleme.push(`Année : ${anime.annee} en base, ${f.year} d'après la source.`);
    const films = anime.film || 0;
    const filmsCommeEpisodes = f.seasons.length === 0 && (anime.episodes || 0) + films >= f.films;
    if(f.films > films && !filmsCommeEpisodes) check.push(`Films : ${films} en base, ${f.films} trouvé(s) dans la suite de la série.`);
    else if(f.films > films) notes.push(`${f.films} film${f.films > 1 ? 's' : ''} compté${f.films > 1 ? 's' : ''} comme épisode${f.films > 1 ? 's' : ''} dans ta fiche.`);
    if(f.truncated) check.push('Franchise très longue : seules les 25 premières fiches ont été lues.');
    // Pas sûr que ce soit le bon anime : on ne conclut pas à un problème.
    const statut = probleme.length && !uncertain ? 'probleme' : (probleme.length || check.length) ? 'a_verifier' : 'a_confirmer';
    return { statut, ecarts: [...probleme, ...check], notes };
  }

  // Résumé compact enregistré en base (colonne verif_details).
  function details(f, extra = {}){
    const parts = new Set(f.parts);
    const brief = e => ({ titre: e.title, annee: e.year, type: e.rawType || e.type, episodes: e.episodes, statut: e.status, mal_id: e.malId, ...(parts.has(e) ? { partie: true } : {}) });
    return {
      source: f.base?.source === 'anilist' ? 'AniList' : 'MyAnimeList',
      saisons: f.saisons, nb_fiches: f.seasons.length, episodes: f.episodes, films: f.films,
      statut_diffusion: f.statutDiffusion, suite_annoncee: f.suiteAnnoncee,
      fiches: [...f.seasons, ...f.movies].map(brief),
      a_venir: f.upcoming.map(e => e.title),
      hors_franchise: (f.excluded || []).map(e => e.reason ? `${e.title} — ${e.reason}` : e.title),
      ...extra
    };
  }

  function configure(opts){ Object.assign(cfg, opts); }
  function clearCache(){ fullCache.clear(); }

  return { search, franchise, summarize, assess, details, configure, clearCache, isPart, isContinuation, sameSeries, rootKey, get lastSource(){ return lastSource; } };
})();
