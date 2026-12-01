#!/usr/bin/env node
'use strict';
/* Tests hors ligne de Suites.detecter() : MyAnimeList simulé.
   Usage : node tools/test-suites.js */
const assert = require('assert');
const AnimeAPI = require('../anime-sources.js');
const Suites = require('../suites.js');

// Fiches MyAnimeList simulées (format de anime-sources.js)
const MAL = {};
const fiche = (malId, title, type, status, sequels = [], year = 2020) =>
  (MAL[malId] = { malId, title, titleEnglish: null, titleRomaji: title, altTitles: [], type, rawType: type, status, year,
    links: sequels.map(id => ({ relation: 'Sequel', id })) });

fiche(1, 'Frieren', 'TV', 'finished', [2], 2023);
fiche(2, 'Frieren 2nd Season', 'TV', 'airing', [], 2026);                 // saison 2 en cours
fiche(10, 'Kaiju No. 8', 'TV', 'finished', [11], 2024);
fiche(11, 'Kaiju No. 8 Season 3', 'TV', 'upcoming', [], null);            // saison annoncée
fiche(20, 'Chainsaw Man', 'TV', 'finished', [21], 2022);
fiche(21, 'Chainsaw Man Movie: Reze-hen', 'Movie', 'finished', [22], 2025);
fiche(22, 'Chainsaw Man: Shikaku-hen', 'Movie', 'upcoming', [], null);    // film annoncé (derrière un film déjà sorti)
fiche(30, 'Erased', 'TV', 'finished', [], 2016);                          // aucune suite
fiche(31, 'Erased Recap', 'Special', 'upcoming', [], null);
MAL[30].links.push({ relation: 'Side story', id: 31 });
fiche(40, 'Naruto', 'TV', 'finished', [41], 2002);
fiche(41, 'Naruto: Shippuuden', 'TV', 'finished', [42], 2007);
fiche(42, 'Boruto: Naruto Next Generations', 'TV', 'finished', [43], 2017);
fiche(43, 'Boruto: Two Blue Vortex', 'TV', 'upcoming', [], null);
fiche(50, 'Gate', 'TV', 'finished', [51], 2015);
fiche(51, 'Totally Different Show', 'TV', 'upcoming', [], null);          // suite au titre différent → doute
fiche(60, 'Some Other Anime', 'TV', 'finished', [], 1999);

let appels = 0;
const api = {
  getMal: async id => { appels++; if(!MAL[id]) throw new Error('absent'); return MAL[id]; },
  searchMal: async q => Object.values(MAL).filter(e => e.title.toLowerCase() === q.toLowerCase()),
  sameSeries: AnimeAPI.sameSeries
};
const A = (id, titre, malId, extra = {}) => ({ id, titre, malId, annee: MAL[malId]?.year ?? null, statutVisionnage: 'Terminé', statutDiffusion: 'Terminé', ...extra });

const collection = [
  A(1, 'Frieren', 1), A(2, 'Kaiju No. 8', 10), A(3, 'Chainsaw Man', 20), A(4, 'Erased', 30),
  A(5, 'Naruto', 40), A(6, 'Naruto Shippuden', 41), A(7, 'Boruto', 42, { statutVisionnage: 'Arrêté' }),
  A(8, 'Gate', 50), A(9, 'Mauvais identifiant', 60, { annee: 2015 })
];
const run = a => Suites.detecter(a, { collection, api });

const tests = [
  ['anime en cours (saison 2 en diffusion)', 1, r => assert.strictEqual(r.statut, 'En Cours')],
  ['terminé + saison annoncée', 2, r => { assert.strictEqual(r.statut, 'Suite à venir'); assert.strictEqual(r.a_venir[0].titre, 'Kaiju No. 8 Season 3'); }],
  ['terminé + film annoncé', 3, r => { assert.strictEqual(r.statut, 'Suite à venir'); assert.strictEqual(r.a_venir[0].type, 'Movie'); }],
  ['terminé sans suite (spécial annoncé ignoré)', 4, r => assert.strictEqual(r.statut, 'Terminé')],
  ['Naruto (Shippuden a sa fiche) reste Terminé', 5, r => assert.strictEqual(r.statut, 'Terminé')],
  ['Naruto Shippuden : Boruto sorti, autre série → Terminé', 6, r => assert.strictEqual(r.statut, 'Terminé')],
  ['suite au titre différent → doute, rien ne change', 8, r => { assert.strictEqual(r.statut, null); assert.match(r.raison, /titre différent/); }],
  ['identifiant MAL qui ne correspond pas → doute', 9, r => { assert.strictEqual(r.statut, null); assert.match(r.raison, /ne ressemble pas/); }]
];

(async () => {
  let ok = 0;
  for(const [nom, id, check] of tests){
    const r = await run(collection.find(a => a.id === id));
    try{ check(r); ok++; console.log(`✓ ${nom}`); }
    catch(err){ console.log(`✗ ${nom} : ${JSON.stringify(r)}`); process.exitCode = 1; }
  }
  // Naruto seul dans la collection (sans fiche Shippuden) : Shippuden est sorti, Boruto est une autre série → Terminé
  const seul = await Suites.detecter(A(5, 'Naruto', 40), { collection: [A(5, 'Naruto', 40)], api });
  try{ assert.strictEqual(seul.statut, 'Terminé'); ok++; console.log('✓ Naruto sans fiche Shippuden : suite déjà sortie ne compte pas'); }
  catch(err){ console.log(`✗ Naruto seul : ${JSON.stringify(seul)}`); process.exitCode = 1; }
  // Arrêté : aucune recherche
  appels = 0;
  const arrete = await run(collection.find(a => a.id === 7));
  try{ assert.strictEqual(arrete.statut, null); assert.ok(arrete.ignore); assert.strictEqual(appels, 0); ok++; console.log('✓ anime « Arrêté » : ignoré, aucune requête'); }
  catch(err){ console.log(`✗ Arrêté : ${JSON.stringify(arrete)} (${appels} appels)`); process.exitCode = 1; }
  // Sans identifiant MAL : recherche par titre exact
  const sansId = await Suites.detecter({ id: 99, titre: 'Kaiju No. 8', annee: 2024, statutVisionnage: 'Terminé' }, { collection, api });
  try{ assert.strictEqual(sansId.statut, 'Suite à venir'); ok++; console.log('✓ sans identifiant MAL : retrouvé par le titre'); }
  catch(err){ console.log(`✗ sans identifiant : ${JSON.stringify(sansId)}`); process.exitCode = 1; }
  console.log(`\n${ok}/${tests.length + 3} tests réussis`);
})();
