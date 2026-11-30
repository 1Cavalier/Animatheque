#!/usr/bin/env node
'use strict';
/* ============================================================
   VÉRIFICATION DE LA COLLECTION
   Compare chaque fiche de la base à MyAnimeList (Jikan), avec AniList
   en secours, et produit results.json :
     - groupe : probleme / a_verifier / a_confirmer (ou valide si une
       alerte close n'a pas bougé depuis sa clôture)
     - suite annoncée (suite prévue mais pas encore sortie)
     - genres et thèmes manquants (ajout seulement, jamais de retrait)
     - statut de diffusion d'après la source
   Les fiches « Arrêté » sont ignorées (aucune recherche).

   Par défaut, ce script ne modifie PAS la base (lecture avec la clé
   publique). Avec APPLY=1 ET la clé service dans SUPABASE_SERVICE_KEY
   (secret GitHub, jamais dans le site), il enregistre aussi les résultats.

   Lancement : node tools/verify-collection.js
   Options (variables d'environnement) :
     ONLY_IDS=1,2,3   ne vérifier que ces fiches
     LIMIT=20         ne vérifier que les N premières
     APPLY=1          écrire les résultats en base (clé service requise)
   ============================================================ */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// On réutilise exactement le code du site (anime-sources.js + verification.js).
const ctx = { fetch, AbortController, setTimeout, clearTimeout, console, Promise, URL };
vm.createContext(ctx);
for(const f of ['anime-sources.js', 'verification.js']){
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
}
vm.runInContext('this.AnimeAPI = AnimeAPI; this.Verification = Verification;', ctx);
const { AnimeAPI, Verification } = ctx;
// Rythme prudent : Jikan limite à 60 requêtes/minute.
AnimeAPI.configure({ jikanGapMs: 1100, anilistGapMs: 2100, retries: 4 });

// Les valeurs publiques du site (config.js) servent par défaut : la clé
// publique ne permet que la lecture, l'écriture reste protégée par la base.
function publicConfig(){
  const src = fs.readFileSync(path.join(__dirname, '..', 'config.js'), 'utf8');
  const pick = k => (src.match(new RegExp(k + ":\\s*'([^']+)'")) || [])[1];
  return { url: pick('supabaseUrl'), key: pick('supabaseKey') };
}
const pub = publicConfig();
const SB_URL = process.env.SUPABASE_URL || pub.url;
const SB_KEY = process.env.SUPABASE_KEY || pub.key;

async function loadAnimes(){
  if(!SB_URL || !SB_KEY) throw new Error('SUPABASE_URL et SUPABASE_KEY sont requis');
  const all = [];
  for(let from = 0; ; from += 1000){
    const res = await fetch(`${SB_URL}/rest/v1/animes?select=*&order=id`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, Range: `${from}-${from + 999}` }
    });
    if(!res.ok) throw new Error(`Lecture de la base impossible : HTTP ${res.status}`);
    const rows = await res.json();
    all.push(...rows);
    if(rows.length < 1000) break;
  }
  return all.map(r => ({
    id: r.id, titre: r.titre, titreOriginal: r.titre_original, episodes: r.episodes, saisons: r.saisons,
    annee: r.annee, film: r.film, genres: r.genres || [], themes: r.themes || [],
    statutDiffusion: r.statut_diffusion, statutVisionnage: r.statut_visionnage, coverImage: r.cover_image,
    verifStatut: r.verif_statut, verifCloture: r.verif_cloture
  }));
}

// Écriture en base (APPLY=1) : uniquement avec la clé service, fournie
// par un secret de l'Action. Ne jamais la mettre dans le site.
async function applyResult(r){
  const key = process.env.SUPABASE_SERVICE_KEY;
  const row = r.exclu ? { verif_statut: null } : {
    verif_statut: r.statut, verif_details: r.details, verif_at: new Date().toISOString(),
    mal_id: r.mal_id, suite_annoncee: r.suite_annoncee, ...r.change
  };
  const res = await fetch(`${SB_URL}/rest/v1/animes?id=eq.${r.id}`, {
    method: 'PATCH',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
    body: JSON.stringify(row)
  });
  if(!res.ok) throw new Error(`écriture #${r.id} : HTTP ${res.status} ${await res.text()}`);
}

async function main(){
  const apply = process.env.APPLY === '1' || process.env.APPLY === 'true';
  if(apply && !process.env.SUPABASE_SERVICE_KEY) throw new Error('APPLY=1 demande le secret SUPABASE_SERVICE_KEY');

  let animes = await loadAnimes();
  // Titres de toutes les fiches : sert à ne pas « avaler » un autre anime
  // de la collection qui serait la suite officielle (Naruto → Boruto…).
  const owner = new Map();
  for(const a of animes) for(const t of [a.titre, a.titreOriginal].filter(Boolean)) owner.set(Verification.titleKey(t), a.id);

  if(process.env.ONLY_IDS){
    const ids = new Set(process.env.ONLY_IDS.split(',').map(Number));
    animes = animes.filter(a => ids.has(a.id));
  }
  if(process.env.LIMIT) animes = animes.slice(0, Number(process.env.LIMIT));

  const out = [];
  const started = Date.now();
  for(const [i, a] of animes.entries()){
    const label = `[${i + 1}/${animes.length}] #${a.id} ${a.titre}`;
    try{
      const isOther = e => [e.title, ...(e.altTitles || [])].some(t => {
        const id = owner.get(Verification.titleKey(t));
        return id !== undefined && id !== a.id;
      });
      const r = await Verification.verifyAnime(AnimeAPI, a, { isOther });
      if(r.exclu){
        out.push(r);
        console.log(`${label} → ignoré (Arrêté)`);
      } else {
        r.statut_brut = r.statut;
        r.statut = Verification.decide(a, r);
        out.push(r);
        console.log(`${label} → ${r.statut}${r.statut !== r.statut_brut ? ` (alerte close, source inchangée)` : ''}` +
          `${r.suite_annoncee ? ' · suite annoncée' : ''}${r.details.ecarts.length ? ' · ' + r.details.ecarts.join(' / ') : ''}`);
      }
      if(apply) await applyResult(out[out.length - 1]);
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
    `${count('probleme')} problèmes, ${count('a_verifier')} à vérifier, ${count('a_confirmer')} à confirmer, ` +
    `${count('valide')} validés (inchangés), ${out.filter(r => r.exclu).length} arrêtés ignorés, ` +
    `${out.filter(r => r.suite_annoncee).length} suites annoncées, ${out.filter(r => r.error).length} erreurs` +
    `${apply ? ' — résultats enregistrés en base.' : '.'}`);
}

main().catch(err => { console.error(err); process.exit(1); });
