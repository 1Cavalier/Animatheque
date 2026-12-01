#!/usr/bin/env node
'use strict';
/* ============================================================
   DÉTECTION DES SUITES sur toute la collection
   (GitHub Action « Détection des suites », ou en local :
    node tools/detect-suites.js)

   Pour chaque fiche non « Arrêté » : Suites.detecter() (suites.js)
   donne le statut de diffusion d'après MyAnimeList (AniList en secours).
   Changent seulement : statut_diffusion, et statut_visionnage
   « Terminé » → « En Visionnage » quand une saison est sortie mais pas
   dans la fiche. Dans le doute, rien ne change.

   Variables d'environnement :
     SUPABASE_URL, SUPABASE_KEY   lecture (par défaut : config.js, clé publique)
     SUPABASE_SERVICE_KEY         écriture (secret GitHub, jamais dans le dépôt)
     APPLY=true                   enregistre les changements (sinon : rapport seul)
     ONLY_IDS=1,2,3               ne traite que ces fiches
     PROGRESS_FILE                progression (défaut : suites-progress.json) —
                                  relancer reprend là où ça s'est arrêté
     PROGRESS_MAX_AGE_H           au-delà, une progression est ignorée (défaut 24)
     COLLECTION_FILE              lire la collection depuis un export JSON (lignes de
                                  la table animes) au lieu de la base — rapport seul
   Sorties : suites-rapport.json, suites-rapport.md, suites-changements.sql
   ============================================================ */
const fs = require('fs');
const path = require('path');
const AnimeAPI = require('../anime-sources.js');
const Suites = require('../suites.js');

const root = path.join(__dirname, '..');
const env = process.env;
const fromConfig = key => (fs.readFileSync(path.join(root, 'config.js'), 'utf8').match(new RegExp(`${key}:\\s*'([^']*)'`)) || [])[1] || '';
const URL_ = (env.SUPABASE_URL || fromConfig('supabaseUrl')).replace(/\/$/, '');
const READ_KEY = env.SUPABASE_KEY || fromConfig('supabaseKey');
const SERVICE_KEY = env.SUPABASE_SERVICE_KEY || '';
const APPLY = env.APPLY === 'true';
const ONLY = new Set((env.ONLY_IDS || '').split(/[,\s]+/).filter(Boolean).map(Number));
const PROGRESS_FILE = env.PROGRESS_FILE || path.join(root, 'suites-progress.json');
const MAX_AGE_MS = (Number(env.PROGRESS_MAX_AGE_H) || 24) * 3600e3;
const MAX_ERREURS_DE_SUITE = 5;

// Jikan : 3 requêtes/s maximum → une requête toutes les 400 ms ; AniList (secours) : 30/min.
AnimeAPI.configure({ jikanGapMs: 400, anilistGapMs: 2100, retries: 4 });

async function rest(method, pathQuery, key, body){
  const res = await fetch(`${URL_}/rest/v1/${pathQuery}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: body ? JSON.stringify(body) : undefined
  });
  if(!res.ok) throw new Error(`Supabase ${method} ${res.status} : ${await res.text()}`);
  return res.json();
}

async function chargerCollection(){
  const rows = [];
  if(env.COLLECTION_FILE) rows.push(...JSON.parse(fs.readFileSync(env.COLLECTION_FILE, 'utf8')));
  else for(let from = 0; ; from += 1000){
    const page = await rest('GET', `animes?select=id,titre,titre_original,annee,mal_id,saisons,episodes,film,statut_diffusion,statut_visionnage&order=id&offset=${from}&limit=1000`, READ_KEY);
    rows.push(...page);
    if(page.length < 1000) break;
  }
  return rows.map(r => ({ id: r.id, titre: r.titre, titreOriginal: r.titre_original, annee: r.annee, malId: r.mal_id,
    saisons: r.saisons, episodes: r.episodes, film: r.film,
    statutDiffusion: r.statut_diffusion, statutVisionnage: r.statut_visionnage }));
}

function lireProgression(){
  try{
    const p = JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf8'));
    if(Date.now() - Date.parse(p.debut) < MAX_AGE_MS) return p;
    console.log('Progression trop ancienne : on repart de zéro.');
  } catch(err){ /* pas de progression */ }
  return { debut: new Date().toISOString(), resultats: {} };
}
const ecrireProgression = p => fs.writeFileSync(PROGRESS_FILE, JSON.stringify(p, null, 1));

const sql = s => `'${String(s).replace(/'/g, "''")}'`;

async function main(){
  if(!env.COLLECTION_FILE && (!URL_ || !READ_KEY)) throw new Error('SUPABASE_URL / SUPABASE_KEY manquants.');
  if(env.COLLECTION_FILE && APPLY) throw new Error('COLLECTION_FILE : rapport seul (APPLY impossible).');
  if(APPLY && !SERVICE_KEY) console.warn('⚠ APPLY demandé mais SUPABASE_SERVICE_KEY absent : rapport seul, rien n\'est enregistré.');
  const collection = await chargerCollection();
  const prog = lireProgression();
  const aTraiter = collection.filter(a => !ONLY.size || ONLY.has(a.id));
  console.log(`${collection.length} fiches, ${aTraiter.length} à traiter, ${Object.keys(prog.resultats).length} déjà faites (progression).`);

  let erreursDeSuite = 0;
  for(const [i, a] of aTraiter.entries()){
    if(prog.resultats[a.id]) continue;
    if(a.statutVisionnage === 'Arrêté'){
      prog.resultats[a.id] = { id: a.id, titre: a.titre, avant: a.statutDiffusion, apres: null, ignore: true };
      continue;                                      // aucune recherche
    }
    try{
      const r = await Suites.detecter(a, { collection, api: AnimeAPI });
      prog.resultats[a.id] = { id: a.id, titre: a.titre, avant: a.statutDiffusion, apres: r.statut, vis_avant: a.statutVisionnage, ...r, statut: undefined };
      erreursDeSuite = 0;
      console.log(`[${i + 1}/${aTraiter.length}] #${a.id} ${a.titre} (${r.source || '?'}) : ${a.statutDiffusion} → ${r.statut ?? `inchangé (${r.raison})`}${r.visionnage ? ` · visionnage → En cours (${r.non_vues.join(', ')})` : ''}`);
    } catch(err){
      erreursDeSuite++;
      console.log(`[${i + 1}/${aTraiter.length}] #${a.id} ${a.titre} : erreur (${err.message}), sera retentée à la prochaine reprise`);
      if(erreursDeSuite >= MAX_ERREURS_DE_SUITE){
        ecrireProgression(prog);
        throw new Error(`${MAX_ERREURS_DE_SUITE} erreurs de suite : arrêt. Relance pour reprendre (progression gardée).`);
      }
      continue;
    }
    ecrireProgression(prog);
  }
  ecrireProgression(prog);

  // Changements : seul statut_diffusion, jamais une fiche « Abandonné » (choix manuel).
  const res = Object.values(prog.resultats).filter(r => !ONLY.size || ONLY.has(r.id));
  const manquants = aTraiter.filter(a => !prog.resultats[a.id]);
  const changements = res.filter(r => r.apres && r.apres !== r.avant && r.avant !== 'Abandonné');
  const doutes = res.filter(r => !r.ignore && !r.apres);
  const vision = res.filter(r => r.visionnage === 'En Visionnage' && r.vis_avant === 'Terminé');
  const visionDoutes = res.filter(r => r.visionnage_doute);

  fs.writeFileSync(path.join(root, 'suites-changements.sql'),
    '-- Détection des suites : seul statut_diffusion change (fiche inchangée entre-temps, jamais « Arrêté »)\n' +
    changements.map(r => `update public.animes set statut_diffusion = ${sql(r.apres)} where id = ${r.id} and statut_diffusion = ${sql(r.avant)} and statut_visionnage <> 'Arrêté';`).join('\n') + '\n' +
    '-- Saison déjà sortie mais pas dans la fiche : visionnage « Terminé » → « En Visionnage »\n' +
    vision.map(r => `update public.animes set statut_visionnage = 'En Visionnage' where id = ${r.id} and statut_visionnage = 'Terminé';`).join('\n') + '\n');

  if(APPLY && SERVICE_KEY){
    for(const r of changements){
      if(r.applique) continue;
      const rows = await rest('PATCH', `animes?id=eq.${r.id}&statut_diffusion=eq.${encodeURIComponent(r.avant)}&statut_visionnage=neq.${encodeURIComponent('Arrêté')}`,
        SERVICE_KEY, { statut_diffusion: r.apres });
      r.applique = rows.length === 1;
      prog.resultats[r.id].applique = r.applique;
      ecrireProgression(prog);
    }
    for(const r of vision){
      if(r.vis_applique) continue;
      const rows = await rest('PATCH', `animes?id=eq.${r.id}&statut_visionnage=eq.${encodeURIComponent('Terminé')}`, SERVICE_KEY, { statut_visionnage: 'En Visionnage' });
      r.vis_applique = rows.length === 1;
      prog.resultats[r.id].vis_applique = r.vis_applique;
      ecrireProgression(prog);
    }
  }

  const compte = list => list.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
  const apresFinal = collection.map(a => { const r = prog.resultats[a.id]; return r && changements.includes(r) ? r.apres : a.statutDiffusion; });
  const rapport = {
    date: new Date().toISOString(),
    enregistre: APPLY && !!SERVICE_KEY,
    avant: compte(collection.map(a => a.statutDiffusion)),
    apres: compte(apresFinal),
    changements: changements.map(r => ({ id: r.id, titre: r.titre, avant: r.avant, apres: r.apres, a_venir: r.a_venir, en_diffusion: r.en_diffusion, applique: r.applique })),
    doutes: doutes.map(r => ({ id: r.id, titre: r.titre, statut: r.avant, raison: r.raison })),
    visionnage: vision.map(r => ({ id: r.id, titre: r.titre, non_vues: r.non_vues, source: r.source, applique: r.vis_applique })),
    visionnage_doutes: visionDoutes.map(r => ({ id: r.id, titre: r.titre, raison: r.visionnage_doute, non_vues: r.non_vues })),
    films_sortis: res.filter(r => r.films_sortis).map(r => ({ id: r.id, titre: r.titre, films: r.films_sortis })),
    sources: res.reduce((m, r) => (r.source && (m[r.source] = (m[r.source] || 0) + 1), m), {}),
    non_traitees: manquants.map(a => ({ id: a.id, titre: a.titre })),
    ignorees_arrete: res.filter(r => r.ignore).length
  };
  fs.writeFileSync(path.join(root, 'suites-rapport.json'), JSON.stringify(rapport, null, 1));

  const suite = r => (r.a_venir || []).map(s => `« ${s.titre} » (${s.type})`).join(', ');
  const md = [
    `# Détection des suites — ${rapport.date.slice(0, 10)}`, '',
    rapport.enregistre ? 'Changements **enregistrés** en base.' : 'Rapport seul : **rien n\'a été enregistré**.', '',
    `Avant : ${JSON.stringify(rapport.avant)}  `, `Après : ${JSON.stringify(rapport.apres)}`, '',
    `## Changements (${changements.length})`, '',
    ...changements.map(r => `- #${r.id} ${r.titre} : ${r.avant} → **${r.apres}**${r.apres === 'Suite à venir' ? ` — ${suite(r)}` : ''}`), '',
    `## Laissées telles quelles par doute (${doutes.length})`, '',
    ...doutes.map(r => `- #${r.id} ${r.titre} (${r.avant}) : ${r.raison}`), '',
    `## Visionnage → En cours : saison sortie, pas dans ta fiche (${vision.length})`, '',
    ...vision.map(r => `- #${r.id} ${r.titre} — non vu : ${r.non_vues.join(', ')}${r.source === 'AniList' ? ' (AniList)' : ''}`), '',
    `## Visionnage laissé tel quel par doute (${visionDoutes.length})`, '',
    ...visionDoutes.map(r => `- #${r.id} ${r.titre} : ${r.visionnage_doute}`), '',
    `Sources : ${JSON.stringify(rapport.sources)}`, '',
    ...(manquants.length ? [`## Non traitées (erreur réseau, ${manquants.length}) : relancer pour reprendre`, '', ...manquants.map(a => `- #${a.id} ${a.titre}`), ''] : [])
  ].join('\n');
  fs.writeFileSync(path.join(root, 'suites-rapport.md'), md);
  if(env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n');
  console.log('\n' + md);
  if(manquants.length) process.exitCode = 1;
}

main().catch(err => { console.error(err.message); process.exit(1); });
