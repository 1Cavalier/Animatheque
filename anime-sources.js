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

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  // Une requête à la fois par service, avec un écart minimum
  // (Jikan : 3 req/s max ; AniList : 30 à 90 req/min).
  function makeQueue(gapMs){
    let last = 0, chain = Promise.resolve();
    return fn => {
      const run = chain.then(async () => {
        const wait = last + gapMs - Date.now();
        if(wait > 0) await sleep(wait);
        try{ return await fn(); } finally { last = Date.now(); }
      });
      chain = run.catch(() => {});
      return run;
    };
  }
  const jikanQueue = makeQueue(400);
  const anilistQueue = makeQueue(700);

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
      if((res.status === 429 || res.status >= 500) && attempt < 2){
        const retryAfter = Number(res.headers.get('Retry-After'));
        await sleep(retryAfter > 0 && retryAfter < 10 ? retryAfter * 1000 : 1500);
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
    title { romaji english }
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
  async function franchise(entry){
    const getFull = entry.source === 'anilist' ? fullAniList : fullJikan;
    const startId = entry.source === 'anilist' ? entry.alId : entry.malId;
    const seen = new Map();
    const queue = [startId];
    while(queue.length && seen.size < MAX_ENTRIES){
      const id = queue.shift();
      if(seen.has(id)) continue;
      const full = await getFull(id);
      seen.set(id, full);
      for(const l of full.links){
        if((l.relation === 'Sequel' || l.relation === 'Prequel') && !seen.has(l.id)) queue.push(l.id);
      }
    }
    const entries = [...seen.values()].sort((a, b) =>
      (a.year ?? 9999) - (b.year ?? 9999) || (a.malId ?? a.alId) - (b.malId ?? b.alId));
    return summarize(entries, seen.size >= MAX_ENTRIES && queue.length > 0);
  }

  const union = lists => [...new Set(lists.flat().filter(Boolean))];

  // Applique les règles de la collection : 1 fiche TV/ONA = 1 saison, les
  // films sont comptés à part, les épisodes sont additionnés.
  function summarize(entries, truncated = false){
    const seasons = entries.filter(e => e.type === 'TV' || e.type === 'ONA');
    const movies = entries.filter(e => e.type === 'Movie');
    const base = seasons[0] || entries[0];
    const episodesKnown = seasons.filter(e => e.episodes !== null);
    const live = entries.some(e => e.status === 'airing' || e.status === 'upcoming');
    return {
      entries,
      seasons,
      movies,
      truncated,
      base,
      episodes: episodesKnown.reduce((s, e) => s + e.episodes, 0),
      episodesIncomplete: episodesKnown.length < seasons.length,
      saisons: Math.max(seasons.length, 1),
      films: movies.length,
      // Une seule fiche (même de 48 épisodes) = 1 saison, rien à vérifier.
      // Plusieurs fiches (ex. 24 + 12 + 12) : une « Part 2 » peut être la
      // même saison → nombre proposé, à vérifier à la main.
      needsCheck: seasons.length > 1,
      year: Math.min(...entries.map(e => e.year || 9999)) === 9999 ? null : Math.min(...entries.map(e => e.year || 9999)),
      studios: union(entries.map(e => e.studios)),
      genres: union(entries.map(e => e.genres)),
      themes: union(entries.map(e => e.themes)),
      statutDiffusion: live ? 'En Cours'
        : entries.length && entries.every(e => e.status === 'cancelled') ? 'Abandonné'
        : entries.some(e => e.status === 'finished') ? 'Terminé' : 'Inconnu'
    };
  }

  return { search, franchise, summarize, get lastSource(){ return lastSource; } };
})();
