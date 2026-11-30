/* ============================================================
   ACCÈS AUX DONNÉES
   ------------------------------------------------------------
   Tout ce qui parle à la base passe par cet objet `DB`, pour que
   le reste du site n'ait pas à savoir d'où viennent les données.

   Deux modes :
   - "supabase" : config.js est rempli → lecture/écriture en ligne.
   - "local"    : config.js vide → lecture seule depuis data/*.js
                  (pratique pour tester sans connexion).
   ============================================================ */
const DB = (() => {
  const cfg = window.APP_CONFIG || {};
  const configured = Boolean(cfg.supabaseUrl && cfg.supabaseKey);
  const libLoaded = Boolean(window.supabase && window.supabase.createClient);
  const mode = (configured && libLoaded) ? 'supabase' : 'local';

  const client = mode === 'supabase'
    ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
        auth: { persistSession: true, autoRefreshToken: true }
      })
    : null;

  const LOCAL_FILES = [
    'data/animes-part1.js',
    'data/animes-part2.js',
    'data/animes-part3.js',
    'data/animes-part4.js',
    'data/animes-part5.js',
    'data/watchlist.js'
  ];

  /* ---------- conversion base (snake_case) <-> site (camelCase) ---------- */
  function animeFromRow(r){
    return {
      id: r.id,
      titre: r.titre,
      titreOriginal: r.titre_original ?? null,
      studios: r.studios || [],
      episodes: r.episodes ?? 0,
      saisons: r.saisons ?? 1,
      annee: r.annee ?? null,
      film: r.film ?? null,
      genres: r.genres || [],
      langues: r.langues || [],
      themes: r.themes || [],
      statutDiffusion: r.statut_diffusion,
      statutVisionnage: r.statut_visionnage,
      note: r.note,
      favori: !!r.favori,
      coverImage: r.cover_image ?? null,
      malId: r.mal_id ?? null,
      verifStatut: r.verif_statut ?? null,
      verifDetails: r.verif_details ?? null,
      verifAt: r.verif_at ?? null,
      verifCloture: r.verif_cloture ?? null,
      suiteAnnoncee: !!r.suite_annoncee
    };
  }

  function animeToRow(a){
    return {
      titre: a.titre,
      titre_original: a.titreOriginal ?? null,
      studios: a.studios || [],
      episodes: a.episodes ?? 0,
      saisons: a.saisons ?? 1,
      annee: a.annee ?? null,
      film: a.film ?? null,
      genres: a.genres || [],
      langues: a.langues || [],
      themes: a.themes || [],
      statut_diffusion: a.statutDiffusion,
      statut_visionnage: a.statutVisionnage,
      note: a.note,
      favori: !!a.favori,
      cover_image: a.coverImage ?? null,
      mal_id: a.malId ?? null,
      verif_statut: a.verifStatut ?? null,
      verif_details: a.verifDetails ?? null,
      verif_at: a.verifAt ?? null,
      verif_cloture: a.verifCloture ?? null,
      suite_annoncee: !!a.suiteAnnoncee
    };
  }

  function watchFromRow(r){
    return { id: r.id, titre: r.titre, coverImage: r.cover_image ?? null, statut: r.statut || 'À voir' };
  }

  /* ---------- helpers ---------- */
  function check({ data, error }){
    if(error) throw new Error(error.message || 'Erreur de la base de données');
    return data;
  }

  function requireOnline(){
    if(mode !== 'supabase') throw new Error('Mode local : la base en ligne n\'est pas configurée (config.js).');
  }

  // Supabase renvoie 1000 lignes max par requête : on pagine pour être
  // tranquille même quand la collection grandira.
  async function fetchAll(table){
    const PAGE = 1000;
    let from = 0;
    const rows = [];
    for(;;){
      const data = check(await client.from(table).select('*').order('id').range(from, from + PAGE - 1));
      rows.push(...data);
      if(data.length < PAGE) break;
      from += PAGE;
    }
    return rows;
  }

  function loadScript(src){
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Impossible de charger ${src}`));
      document.head.appendChild(s);
    });
  }

  let localLoaded = null;
  function loadLocalFiles(){
    if(!localLoaded){
      window.ANIMES_PARTS = [];
      localLoaded = LOCAL_FILES.reduce((p, f) => p.then(() => loadScript(f)), Promise.resolve());
    }
    return localLoaded;
  }

  /* ---------- lecture ---------- */
  async function loadAnimes(){
    if(mode === 'supabase') return (await fetchAll('animes')).map(animeFromRow);
    await loadLocalFiles();
    return (window.ANIMES_PARTS || []).flat();
  }

  async function loadWatchlist(){
    if(mode === 'supabase') return (await fetchAll('watchlist')).map(watchFromRow);
    await loadLocalFiles();
    return window.WATCHLIST_DATA || [];
  }

  /* ---------- écriture : collection ---------- */
  async function insertAnime(a){
    requireOnline();
    return animeFromRow(check(await client.from('animes').insert(animeToRow(a)).select().single()));
  }

  async function updateAnime(id, a){
    requireOnline();
    return animeFromRow(check(await client.from('animes').update(animeToRow(a)).eq('id', id).select().single()));
  }

  async function setFavori(id, favori){
    return patchAnime(id, { favori });
  }

  // Modification rapide depuis le dos de la carte : seuls les champs
  // passés sont envoyés (note, favori, statutVisionnage, langues…).
  async function patchAnime(id, partial){
    requireOnline();
    const full = animeToRow(partial);
    const row = {};
    Object.keys(partial).forEach(k => {
      const col = k.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
      row[col] = full[col];
    });
    return animeFromRow(check(await client.from('animes').update(row).eq('id', id).select().single()));
  }

  // "À voir" → collection : ajout de la fiche ET retrait de la liste dans
  // la même transaction côté base (fonction public.promote_watch).
  // Sans watchId, c'est un ajout simple.
  async function addToCollection(a, watchId = null){
    requireOnline();
    if(watchId === null) return insertAnime(a);
    return animeFromRow(check(await client.rpc('promote_watch', { p_watch_id: watchId, p_anime: animeToRow(a) })));
  }

  async function deleteAnime(id){
    requireOnline();
    check(await client.from('animes').delete().eq('id', id));
  }

  /* ---------- écriture : liste "à voir" ---------- */
  async function insertWatch(w){
    requireOnline();
    const row = { titre: w.titre, cover_image: w.coverImage ?? null, statut: w.statut || 'À voir' };
    return watchFromRow(check(await client.from('watchlist').insert(row).select().single()));
  }

  async function updateWatch(id, w){
    requireOnline();
    const row = {};
    if(w.titre !== undefined) row.titre = w.titre;
    if(w.coverImage !== undefined) row.cover_image = w.coverImage ?? null;
    if(w.statut !== undefined) row.statut = w.statut;
    return watchFromRow(check(await client.from('watchlist').update(row).eq('id', id).select().single()));
  }

  async function deleteWatch(id){
    requireOnline();
    check(await client.from('watchlist').delete().eq('id', id));
  }

  /* ---------- connexion ---------- */
  async function getUser(){
    if(mode !== 'supabase') return null;
    const { data } = await client.auth.getSession();
    return data.session ? data.session.user : null;
  }

  async function signIn(email, password){
    requireOnline();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if(error) throw new Error(error.message === 'Invalid login credentials' ? 'E-mail ou mot de passe incorrect.' : error.message);
    return data.user;
  }

  async function signOut(){
    if(mode !== 'supabase') return;
    await client.auth.signOut();
  }

  function onAuthChange(cb){
    if(mode !== 'supabase') return;
    // setTimeout : Supabase déconseille d'appeler la base directement
    // dans ce callback (risque de blocage).
    client.auth.onAuthStateChange((_event, session) => {
      setTimeout(() => cb(session ? session.user : null), 0);
    });
  }

  // Être connecté ne suffit pas : il faut figurer dans la table `admins`.
  // (La vraie protection est côté base, via les règles RLS — ceci sert
  // juste à afficher ou cacher les boutons.)
  async function isAdmin(user){
    if(mode !== 'supabase' || !user) return false;
    const { data, error } = await client.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
    return !error && !!data;
  }

  return {
    mode, configured, libLoaded,
    loadAnimes, loadWatchlist,
    insertAnime, updateAnime, patchAnime, setFavori, deleteAnime, addToCollection,
    insertWatch, updateWatch, deleteWatch,
    getUser, signIn, signOut, onAuthChange, isAdmin
  };
})();
