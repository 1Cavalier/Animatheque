#!/usr/bin/env node
'use strict';
/* Tests hors ligne (aucun appel réseau) : node tools/test-verification.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ctx = { fetch: () => { throw new Error('pas de réseau dans les tests'); }, AbortController, setTimeout, clearTimeout, console, Promise, URL };
vm.createContext(ctx);
for(const f of ['anime-sources.js', 'verification.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
vm.runInContext('this.AnimeAPI = AnimeAPI; this.Verification = Verification;', ctx);
const { AnimeAPI, Verification } = ctx;

let id = 1;
const E = (title, year, episodes, { type = 'TV', status = 'finished', romaji = null } = {}) =>
  ({ source: 'jikan', malId: id++, title, titleEnglish: title, titleRomaji: romaji || title, type, rawType: type, episodes, year, status, studios: [], genres: [], themes: [] });

let ok = 0;
function test(name, fn){ try{ fn(); ok++; console.log('✓ ' + name); } catch(err){ console.log('✗ ' + name + '\n   ' + err.message); process.exitCode = 1; } }

// 1. Série avec « Part 2 » (exemple de la consigne)
test('S1 (24) + S2 (12) + S2 Part 2 (12) = 2 saisons, 48 épisodes', () => {
  const f = AnimeAPI.summarize([E('Hero Saga', 2019, 24), E('Hero Saga Season 2', 2021, 12), E('Hero Saga Season 2 Part 2', 2022, 12)]);
  assert.strictEqual(f.saisons, 2); assert.strictEqual(f.episodes, 48); assert.strictEqual(f.parts.length, 1);
  const v = AnimeAPI.assess({ episodes: 48, saisons: 2, annee: 2019, film: 0 }, f);
  assert.strictEqual(v.statut, 'a_confirmer', JSON.stringify(v));
  assert.strictEqual(v.ecarts.length, 0); assert.strictEqual(v.notes.length, 1);
});

// 2. Série avec « 2nd Cour »
test('S1 (12) + « 2nd Cour » (12) = 1 saison, 24 épisodes', () => {
  const f = AnimeAPI.summarize([E('Blade Kingdom', 2020, 12), E('Blade Kingdom 2nd Cour', 2020, 12)]);
  assert.strictEqual(f.saisons, 1); assert.strictEqual(f.episodes, 24);
  assert.strictEqual(AnimeAPI.assess({ episodes: 24, saisons: 1, annee: 2020 }, f).statut, 'a_confirmer');
});

// 3. Vraie saison 2
test('S1 (12) + « 2nd Season » (12) = 2 saisons (vraie saison 2)', () => {
  const f = AnimeAPI.summarize([E('Moon Diary', 2018, 12), E('Moon Diary 2nd Season', 2020, 12)]);
  assert.strictEqual(f.saisons, 2); assert.strictEqual(f.episodes, 24); assert.strictEqual(f.parts.length, 0);
  assert.strictEqual(AnimeAPI.assess({ episodes: 24, saisons: 2, annee: 2018 }, f).statut, 'a_confirmer');
  // la base dit 1 saison → à vérifier
  assert.strictEqual(AnimeAPI.assess({ episodes: 24, saisons: 1, annee: 2018 }, f).statut, 'a_verifier');
});

test('Écart de saisons dû seulement à une « Part 2 » comptée en base → à vérifier, message explicite', () => {
  const f = AnimeAPI.summarize([E('Hero Saga', 2019, 24), E('Hero Saga Season 2', 2021, 12), E('Hero Saga Season 2 Part 2', 2022, 12)]);
  const v = AnimeAPI.assess({ episodes: 48, saisons: 3, annee: 2019 }, f);
  assert.strictEqual(v.statut, 'a_verifier'); assert.match(v.ecarts[0], /n'est pas une nouvelle saison/);
});

test('Variantes reconnues comme « Part X »', () => {
  for(const t of ['Re:Zero 2nd Season Part 2', 'Shingeki no Kyojin: The Final Season Part 2', 'Mushoku Tensei II Part 2', 'Titre Partie 2', 'Titre Cour 2', 'Titre Second Cour', 'Titre Part II', 'Titre 2nd Part', 'Titre 第2クール', 'Spy x Family Part 2'])
    assert.ok(AnimeAPI.isPart({ title: t }), t);
  for(const t of ['Titre 2nd Season', 'Hataraku Maou-sama!! (The Devil is a Part-Timer!)', 'JoJo no Kimyou na Bouken Part 3: Stardust Crusaders', 'Titre Season 2', 'Titre Part 1', 'Titre Final Season'])
    assert.ok(!AnimeAPI.isPart({ title: t, titleRomaji: t, titleEnglish: t }), t);
});

test('« Part 2 » sans saison avant elle = une saison', () => {
  const f = AnimeAPI.summarize([E('Odd Show Part 2', 2020, 12)]);
  assert.strictEqual(f.saisons, 1);
});

test('Gros écart d\'épisodes → probleme ; petit écart → a_verifier', () => {
  const f = AnimeAPI.summarize([E('X', 2015, 24)]);
  assert.strictEqual(AnimeAPI.assess({ episodes: 12, saisons: 1, annee: 2015 }, f).statut, 'probleme');
  assert.strictEqual(AnimeAPI.assess({ episodes: 23, saisons: 1, annee: 2015 }, f).statut, 'a_verifier');
  assert.strictEqual(AnimeAPI.assess({ episodes: 24, saisons: 1, annee: 2009 }, f).statut, 'probleme');
});

test('Diffusion en cours → a_verifier', () => {
  const f = AnimeAPI.summarize([E('Y', 2025, 12, { status: 'airing' })]);
  assert.strictEqual(AnimeAPI.assess({ episodes: 12, saisons: 1, annee: 2025 }, f).statut, 'a_verifier');
});

test('Suite annoncée : « Inconnu » → « Suite à venir »', () => {
  const f = AnimeAPI.summarize([E('Z', 2020, 12), E('Z Season 2', 2027, null, { status: 'upcoming' })]);
  assert.strictEqual(f.suiteAnnoncee, true); assert.strictEqual(f.saisons, 1);
  assert.strictEqual(Verification.nextDiffusion('Inconnu', f), 'Suite à venir');
  assert.strictEqual(Verification.nextDiffusion('Suite à venir', f), null);
  assert.strictEqual(Verification.nextDiffusion('Terminé', f), 'Terminé');
});

test('Alerte close : pas rouverte si la source n\'a pas changé, rouverte sinon', () => {
  const details = { source: 'MyAnimeList', saisons: 2, nb_fiches: 3, episodes: 48, films: 0, a_venir: [], ecarts: ['Épisodes : 47 en base, 48 d\'après la source.'] };
  const a = { id: 1, statutVisionnage: 'Terminé', verifStatut: 'a_verifier', verifDetails: details };
  const patch = Verification.closePatch(a, new Date('2026-11-30T12:00:00Z'));
  assert.strictEqual(patch.verifStatut, 'valide');
  assert.strictEqual(patch.verifCloture.date, '2026-11-30T12:00:00.000Z');
  assert.deepStrictEqual([...patch.verifCloture.ecarts], details.ecarts);
  const closed = { ...a, ...patch };
  assert.strictEqual(Verification.decide(closed, { statut: 'a_verifier', details: { ...details } }), 'valide');
  assert.strictEqual(Verification.decide(closed, { statut: 'a_verifier', details: { ...details, nb_fiches: 4, episodes: 60 } }), 'a_verifier');
  assert.strictEqual(Verification.decide(closed, { statut: 'a_verifier', details: { ...details, a_venir: ['Saison 3'] } }), 'a_verifier');
  assert.strictEqual(Verification.decide(closed, { statut: 'a_confirmer', details: { ...details, episodes: 60 } }), 'valide');
  // ancien rapport : « saisons » = nombre de fiches → même empreinte que nb_fiches
  assert.strictEqual(Verification.fingerprint({ source: 'MyAnimeList', saisons: 3, episodes: 48, films: 0, a_venir: [] }), Verification.fingerprint(details));
});

test('« Automate valide » ≠ validé : a_confirmer reste a_confirmer', () => {
  assert.strictEqual(Verification.decide({ statutVisionnage: 'Terminé', verifStatut: 'a_confirmer' }, { statut: 'a_confirmer', details: {} }), 'a_confirmer');
});

test('Fiche « Arrêté » : exclue (aucune pastille, aucune recherche)', async () => {
  const a = { id: 9, statutVisionnage: 'Arrêté', verifStatut: 'probleme' };
  assert.strictEqual(Verification.group(a), 'arrete');
  assert.strictEqual(Verification.decide(a, { statut: 'probleme', details: {} }), null);
});

(async () => {
  // verifyAnime ne doit faire AUCUN appel pour une fiche « Arrêté »
  let calls = 0;
  const fake = { search: async () => { calls++; return { items: [] }; } };
  const r = await Verification.verifyAnime(fake, { id: 9, titre: 'X', statutVisionnage: 'Arrêté' });
  test('verifyAnime ignore « Arrêté » sans appeler les sources', () => { assert.strictEqual(r.exclu, 'Arrêté'); assert.strictEqual(calls, 0); });
  const r2 = await Verification.verifyAnime(fake, { id: 10, titre: 'Introuvable', statutVisionnage: 'Terminé' });
  test('Introuvable sur les deux sources → probleme', () => assert.strictEqual(r2.statut, 'probleme'));

  // Chaîne complète avec une fausse source (franchise suivie par les liens)
  const db = {
    100: { mal_id: 100, title: 'Hero Saga', type: 'TV', episodes: 24, status: 'Finished Airing', aired: { prop: { from: { year: 2019 } } }, relations: [{ relation: 'Sequel', entry: [{ type: 'anime', mal_id: 101 }] }] },
    101: { mal_id: 101, title: 'Hero Saga Season 2', type: 'TV', episodes: 12, status: 'Finished Airing', aired: { prop: { from: { year: 2021 } } }, relations: [{ relation: 'Prequel', entry: [{ type: 'anime', mal_id: 100 }] }, { relation: 'Sequel', entry: [{ type: 'anime', mal_id: 102 }] }] },
    102: { mal_id: 102, title: 'Hero Saga Season 2 Part 2', type: 'TV', episodes: 12, status: 'Finished Airing', aired: { prop: { from: { year: 2022 } } }, relations: [{ relation: 'Prequel', entry: [{ type: 'anime', mal_id: 101 }] }] }
  };
  ctx.fetch = async url => {
    const m = String(url).match(/\/anime\/(\d+)\/full/);
    const q = String(url).match(/\/anime\?q=/);
    const body = m ? { data: db[m[1]] } : q ? { data: [db[100]] } : null;
    return { ok: true, status: 200, json: async () => body, headers: { get: () => null } };
  };
  const r3 = await Verification.verifyAnime(AnimeAPI, { id: 1, titre: 'Hero Saga', episodes: 48, saisons: 2, annee: 2019, genres: [], themes: [], statutVisionnage: 'Terminé', statutDiffusion: 'Terminé' });
  test('Chaîne complète (fausse source) : Hero Saga → À confirmer, 2 saisons, 48 ép.', () => {
    assert.strictEqual(r3.statut, 'a_confirmer', JSON.stringify(r3.details.ecarts));
    assert.strictEqual(r3.details.saisons, 2); assert.strictEqual(r3.details.nb_fiches, 3); assert.strictEqual(r3.details.episodes, 48);
    assert.ok(r3.details.fiches.find(x => x.titre.endsWith('Part 2')).partie);
  });
  console.log(`\n${ok} test(s) réussi(s)${process.exitCode ? ', des échecs' : ''}.`);
})();
