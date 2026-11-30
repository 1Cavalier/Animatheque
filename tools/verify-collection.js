#!/usr/bin/env node
'use strict';
/* ============================================================
   VÉRIFICATION DE LA COLLECTION
   Compare chaque fiche de la base à MyAnimeList (Jikan), avec AniList
   en secours, et produit results.json :
     - pastille : valide / a_verifier / incoherent + écarts relevés
     - suite annoncée (suite prévue mais pas encore sortie)
     - genres et thèmes manquants (ajout seulement, jamais de retrait)
     - statut de diffusion d'après la source
   Ce script ne modifie PAS la base : il ne fait que lire et écrire
   results.json. L'application en base se fait à part.

   Lancement : SUPABASE_URL=… SUPABASE_KEY=… node tools/verify-collection.js
   Options (variables d'environnement) :
     ONLY_IDS=1,2,3   ne vérifier que ces fiches
     LIMIT=20         ne vérifier que les N premières
   ============================================================ */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// On réutilise exactement le code du site (anime-sources.js).
const ctx = { fetch, AbortController, setTimeout, clearTimeout, console, Promise, URL };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'anime-sources.js'), 'utf8') + ';this.AnimeAPI = AnimeAPI;', ctx);
const AnimeAPI = ctx.AnimeAPI;
// Rythme prudent : Jikan limite à 60 requêtes/minute.
AnimeAPI.configure({ jikanGapMs: 1100, anilistGapMs: 2100, retries: 4 });

const norm = v => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const titleKey = v => norm(v).replace(/[^a-z0-9]+/g, '');
const malImageKey = url => { const m = String(url || '').match(/\/images\/anime\/\d+\/\d+/); return m ? m[0] : null; };
const uniq = list => [...new Set(list)];

// Les valeurs publiques du site (config.js) servent par défaut : la clé
// publique ne permet que la lecture, l'écriture reste protégée par la base.
function publicConfig(){
  const src = fs.readFileSync(path.join(__dirname, '..', 'config.js'), 'utf8');
  const pick = k => (src.match(new RegExp(k + ":\\s*'([^']+)'")) || [])[1];
  return { url: pick('supabaseUrl'), key: pick('supabaseKey') };
}

async function loadAnimes(){
  const pub = publicConfig();
  const url = process.env.SUPABASE_URL || pub.url;
  const key = process.env.SUPABASE_KEY || pub.key;
  if(!url || !key) throw new Error('SUPABASE_URL et SUPABASE_KEY sont requis');
  const all = [];
  for(let from = 0; ; from += 1000){
    const res = await fetch(`${url}/rest/v1/animes?select=*&order=id`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + 999}` }
    });
    if(!res.ok) throw new Error(`Lecture de la base impossible : HTTP ${res.status}`);
    const rows = await res.json();
    all.push(...rows);
    if(rows.length < 1000) break;
  }
  return all.map(r => ({
    id: r.id, titre: r.titre, titreOriginal: r.titre_original, episodes: r.episodes, saisons: r.saisons,
    annee: r.annee, film: r.film, genres: r.genres || [], themes: r.themes || [],
    statutDiffusion: r.statut_diffusion, coverImage: r.cover_image
  }));
}

async function findMatch(a){
  const imgKey = malImageKey(a.coverImage);
  const wanted = new Set([a.titre, a.titreOriginal].filter(Boolean).map(titleKey));
  const candidates = [];
  const exact = [];
  for(const q of uniq([a.titreOriginal, a.titre].filter(Boolean))){
    const { items } = await AnimeAPI.search(q, 10);
    candidates.push(...items);
    const byImg = imgKey && items.find(i => malImageKey(i.cover) === imgKey);
    if(byImg) return { entry: byImg, how: 'jaquette', uncertain: false };
    exact.push(...items.filter(i => [i.title, ...(i.altTitles || [])].some(t => wanted.has(titleKey(t)))));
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

async function main(){
  let animes = await loadAnimes();
  // Titres de toutes les fiches : sert à ne pas « avaler » un autre anime
  // de la collection qui serait la suite officielle (Naruto → Boruto…).
  const owner = new Map();
  for(const a of animes) for(const t of [a.titre, a.titreOriginal].filter(Boolean)) owner.set(titleKey(t), a.id);

  if(process.env.ONLY_IDS) {
    const ids = new Set(process.env.ONLY_IDS.split(',').map(Number));
    animes = animes.filter(a => ids.has(a.id));
  }
  if(process.env.LIMIT) animes = animes.slice(0, Number(process.env.LIMIT));

  const out = [];
  const started = Date.now();
  for(const [i, a] of animes.entries()){
    const label = `[${i + 1}/${animes.length}] #${a.id} ${a.titre}`;
    try{
      const m = await findMatch(a);
      if(!m){
        out.push({ id: a.id, statut: 'a_verifier', mal_id: null, suite_annoncee: false,
          details: { source: null, ecarts: ['Introuvable sur MyAnimeList et AniList : à vérifier à la main.'] } });
        console.log(`${label} → introuvable`);
        continue;
      }
      const isOther = e => [e.title, ...(e.altTitles || [])].some(t => {
        const id = owner.get(titleKey(t));
        return id !== undefined && id !== a.id;
      });
      const f = await AnimeAPI.franchise(m.entry, { isOther });
      const verdict = AnimeAPI.assess(a, f, { uncertain: m.uncertain });

      const change = {};
      const modifs = [];
      // Genres/thèmes : seulement depuis MyAnimeList (AniList en a d'autres).
      if(!m.uncertain && (f.base || m.entry).source === 'jikan'){
        const have = new Set(a.genres.map(titleKey));
        const addG = f.genres.filter(g => !have.has(titleKey(g)));
        const haveT = new Set(a.themes.map(titleKey));
        const addT = f.themes.filter(t => !haveT.has(titleKey(t)));
        if(addG.length){ change.genres = [...a.genres, ...addG]; modifs.push(`Genres ajoutés : ${addG.join(', ')}`); }
        if(addT.length){ change.themes = [...a.themes, ...addT]; modifs.push(`Thèmes ajoutés : ${addT.join(', ')}`); }
      }
      if(!m.uncertain){
        if(f.statutDiffusion !== 'Inconnu' && a.statutDiffusion !== 'Abandonné' && f.statutDiffusion !== a.statutDiffusion){
          change.statut_diffusion = f.statutDiffusion;
          modifs.push(`Diffusion : ${a.statutDiffusion} → ${f.statutDiffusion}`);
        }
      }
      const base = f.base || m.entry;
      out.push({
        id: a.id,
        statut: verdict.statut,
        mal_id: base.malId || null,
        suite_annoncee: f.suiteAnnoncee,
        change,
        details: AnimeAPI.details(f, {
          correspondance: m.how,
          titre_source: base.title,
          ecarts: verdict.ecarts,
          modifs
        })
      });
      console.log(`${label} → ${verdict.statut}${f.suiteAnnoncee ? ' · suite annoncée' : ''}${verdict.ecarts.length ? ' · ' + verdict.ecarts.join(' / ') : ''}`);
    } catch(err){
      out.push({ id: a.id, error: String(err.message || err) });
      console.log(`${label} → ERREUR ${err.message}`);
    }
    if((i + 1) % 25 === 0) fs.writeFileSync('results.json', JSON.stringify(out, null, 1));
  }
  fs.writeFileSync('results.json', JSON.stringify(out, null, 1));
  // Copie lisible depuis le journal de l'Action (une ligne par fiche).
  if(process.env.PRINT_RESULTS) for(const r of out) console.log('@@R ' + JSON.stringify(r));
  const count = k => out.filter(r => r.statut === k).length;
  console.log(`\nTerminé en ${Math.round((Date.now() - started) / 60000)} min : ` +
    `${count('valide')} valides, ${count('a_verifier')} à vérifier, ${count('incoherent')} incohérents, ` +
    `${out.filter(r => r.suite_annoncee).length} suites annoncées, ${out.filter(r => r.error).length} erreurs.`);
}

main().catch(err => { console.error(err); process.exit(1); });
