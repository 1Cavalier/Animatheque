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

test('Écart de saisons dû seulement à une « Part 2 » comptée en base → pas d\'alerte (note)', () => {
  const f = AnimeAPI.summarize([E('Hero Saga', 2019, 24), E('Hero Saga Season 2', 2021, 12), E('Hero Saga Season 2 Part 2', 2022, 12)]);
  const v = AnimeAPI.assess({ episodes: 48, saisons: 3, annee: 2019 }, f);
  assert.strictEqual(v.statut, 'a_confirmer'); assert.strictEqual(v.ecarts.length, 0); assert.match(v.notes[0], /Part X/);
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
  assert.strictEqual(f.statutDiffusion, 'Suite à venir');
  assert.strictEqual(Verification.nextDiffusion('Inconnu', f), 'Suite à venir');
  assert.strictEqual(Verification.nextDiffusion('Suite à venir', f), 'Suite à venir');
  assert.strictEqual(Verification.nextDiffusion('Terminé', f), 'Suite à venir');
  assert.strictEqual(Verification.nextDiffusion('Abandonné', f), null);
  // un OVA annoncé n'est pas une suite
  const g = AnimeAPI.summarize([E('Z', 2020, 12), E('Z OVA', 2027, null, { type: 'OVA', status: 'upcoming' })]);
  assert.strictEqual(g.suiteAnnoncee, false); assert.strictEqual(g.statutDiffusion, 'Terminé');
  // diffusion en cours + suite annoncée → reste « En Cours »
  const h = AnimeAPI.summarize([E('Z', 2020, 12, { status: 'airing' }), E('Z 2', 2027, null, { status: 'upcoming' })]);
  assert.strictEqual(h.statutDiffusion, 'En Cours');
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
  // ---------- Fiches séparées dans la collection ----------
  const rel = (relation, ...ids) => ({ relation, entry: ids.map(mal_id => ({ type: 'anime', mal_id })) });
  const J = (mal_id, title, type, episodes, year, relations, extra = {}) =>
    ({ mal_id, title, title_english: extra.en || null, titles: (extra.alt || []).map(t => ({ title: t })), type, episodes, status: extra.status || 'Finished Airing', aired: { prop: { from: { year } } }, relations, images: { jpg: {} } });
  const mal = {
    20:    J(20, 'Naruto', 'TV', 220, 2002, [rel('Sequel', 1735)]),
    1735:  J(1735, 'Naruto: Shippuuden', 'TV', 500, 2007, [rel('Prequel', 20), rel('Sequel', 34566)], { en: 'Naruto Shippuden' }),
    34566: J(34566, 'Boruto: Naruto Next Generations', 'TV', 293, 2017, [rel('Prequel', 1735), rel('Sequel', 99001)]),
    99001: J(99001, 'Boruto: Two Blue Vortex', 'TV', null, 2027, [rel('Prequel', 34566)], { status: 'Not yet aired' }),
    11757: J(11757, 'Sword Art Online', 'TV', 25, 2012, [rel('Sequel', 21881)]),
    21881: J(21881, 'Sword Art Online II', 'TV', 24, 2014, [rel('Prequel', 11757), rel('Sequel', 42916)]),
    42916: J(42916, 'Sword Art Online the Movie: Progressive - Aria of a Starless Night', 'Movie', 1, 2021, [rel('Prequel', 21881), rel('Sequel', 42917)], { alt: ['Sword Art Online Progressive Movie: Hoshi Naki Yoru no Aria'] }),
    42917: J(42917, 'Sword Art Online the Movie: Progressive - Scherzo of Deep Night', 'Movie', 1, 2022, [rel('Prequel', 42916)], { alt: ['Sword Art Online Progressive Movie: Kuraki Yuuyami no Scherzo'] }),
    356:   J(356, 'Fate/stay night', 'TV', 24, 2006, [rel('Sequel', 10087)]),
    10087: J(10087, 'Fate/Zero', 'TV', 13, 2011, [rel('Prequel', 356), rel('Sequel', 11741)]),
    11741: J(11741, 'Fate/Zero 2nd Season', 'TV', 12, 2012, [rel('Prequel', 10087)])
  };
  const searchIndex = { naruto: [20, 1735, 34566], boruto: [34566, 99001, 1735], 'sword art online': [11757, 21881, 42916], 'sword art online: progressive': [42916, 42917, 11757], 'fate/zero': [10087, 11741, 356] };
  ctx.fetch = async url => {
    const u = String(url);
    const m = u.match(/\/anime\/(\d+)\/full/);
    const q = u.match(/\/anime\?q=([^&]+)/);
    const body = m ? { data: mal[m[1]] } : { data: (searchIndex[decodeURIComponent(q[1]).toLowerCase()] || []).map(i => mal[i]) };
    return { ok: true, status: 200, json: async () => body, headers: { get: () => null } };
  };
  const col = [
    { id: 3, titre: 'Sword Art Online', episodes: 49, saisons: 2, film: 0, annee: 2012 },
    { id: 4, titre: 'Sword Art Online: Progressive', episodes: 2, saisons: 1, film: 0, annee: 2021 },
    { id: 12, titre: 'Naruto', episodes: 720, saisons: 2, film: 0, annee: 2002 },
    { id: 13, titre: 'Boruto', episodes: 293, saisons: 1, film: 0, annee: 2017 },
    { id: 23, titre: 'Fate/Zero', episodes: 25, saisons: 2, film: 0, annee: 2011 }
  ].map(a => ({ genres: [], themes: [], statutVisionnage: 'Terminé', statutDiffusion: 'Terminé', ...a }));
  const idx = Verification.makeOwnerIndex(col);
  const run = a => Verification.verifyAnime(AnimeAPI, a, { isOther: idx(a), isMine: idx.mineFor(a) });
  const [sao, prog, naruto, boruto, fate] = await Promise.all(col.map(run));
  test('Naruto (Naruto + Shippuden = 720 ép.) s\'arrête avant Boruto, fiche séparée', () => {
    assert.strictEqual(naruto.details.episodes, 720, JSON.stringify(naruto.details));
    assert.strictEqual(naruto.statut, 'a_confirmer', JSON.stringify(naruto.details.ecarts));
    assert.strictEqual(naruto.suite_annoncee, false, 'la suite de Boruto ne compte pas pour Naruto');
    assert.ok(naruto.details.hors_franchise.some(t => t.includes('« Boruto » (#13)')));
  });
  test('Boruto : bonne fiche trouvée (pas Shippuden), suite annoncée détectée', () => {
    assert.strictEqual(boruto.details.titre_source, 'Boruto: Naruto Next Generations');
    assert.strictEqual(boruto.details.episodes, 293);
    assert.strictEqual(boruto.suite_annoncee, true);
    assert.strictEqual(boruto.statut, 'a_confirmer', JSON.stringify(boruto.details.ecarts));
  });
  test('SAO ne compte pas les films Progressive (fiche séparée)', () => {
    assert.strictEqual(sao.details.films, 0, JSON.stringify(sao.details));
    assert.strictEqual(sao.statut, 'a_confirmer', JSON.stringify(sao.details.ecarts));
  });
  test('SAO Progressive : 2 films comptés comme 2 épisodes → pas d\'écart', () => {
    assert.strictEqual(prog.details.films, 2, JSON.stringify(prog.details));
    assert.strictEqual(prog.statut, 'a_confirmer', JSON.stringify(prog.details.ecarts));
  });
  test('Fate/Zero (2011) n\'inclut pas Fate/stay night (2006)', () => {
    assert.strictEqual(fate.details.episodes, 25, JSON.stringify(fate.details));
    assert.strictEqual(fate.details.saisons, 2);
    assert.strictEqual(fate.statut, 'a_confirmer', JSON.stringify(fate.details.ecarts));
  });

  // ---------- Nuit du 01/12 : périmètres, corrections, « Suite à venir » ----------
  Object.assign(mal, {
    1:  J(1, 'Kage Saga', 'TV', 12, 2016, [rel('Sequel', 2)]),
    2:  J(2, 'Kage Saga 2nd Season', 'TV', 12, 2018, [rel('Prequel', 1), rel('Sequel', 3)]),
    3:  J(3, 'Kage Saga 3rd Season', 'TV', null, 2027, [rel('Prequel', 2)], { status: 'Not yet aired' }),
    11: J(11, 'Mono Show', 'TV', 24, 2015, []),
    21: J(21, 'Sword Art Online: Alicization', 'TV', 24, 2018, [rel('Prequel', 21881), rel('Sequel', 22)]),
    22: J(22, 'Sword Art Online: Alicization - War of Underworld', 'TV', 12, 2019, [rel('Prequel', 21), rel('Sequel', 23)]),
    23: J(23, 'Sword Art Online: Alicization - War of Underworld Part 2', 'TV', 11, 2020, [rel('Prequel', 22)]),
    31: J(31, 'Fate/stay night: Unlimited Blade Works', 'TV', 12, 2014, [rel('Prequel', 11741), rel('Sequel', 32)]),
    32: J(32, 'Fate/stay night: Unlimited Blade Works 2nd Season', 'TV', 13, 2015, [rel('Prequel', 31)])
  });
  AnimeAPI.clearCache();
  mal[21881].relations = [rel('Prequel', 11757), rel('Sequel', 42916, 21)];
  mal[11741].relations = [rel('Prequel', 10087), rel('Sequel', 31)];
  Object.assign(searchIndex, { 'kage saga': [1, 2, 3], 'mono show': [11], 'naruto shippuden': [1735, 20, 34566] });
  const mk = list => list.map(a => ({ genres: [], themes: [], studios: ['X'], statutVisionnage: 'Terminé', statutDiffusion: 'Terminé', ...a }));

  // Naruto et Naruto Shippuden en deux fiches : chacune ne compte que sa série.
  {
    const c = mk([{ id: 12, titre: 'Naruto', episodes: 220, saisons: 1, film: 0, annee: 2002 },
                  { id: 14, titre: 'Naruto Shippuden', episodes: 500, saisons: 1, film: 0, annee: 2007 },
                  { id: 13, titre: 'Boruto', episodes: 293, saisons: 1, film: 0, annee: 2017 }]);
    const ix = Verification.makeOwnerIndex(c);
    const [n, sh] = await Promise.all(c.slice(0, 2).map(a => Verification.verifyAnime(AnimeAPI, a, { isOther: ix(a), isMine: ix.mineFor(a) })));
    test('Naruto / Shippuden en fiches séparées : 220 et 500 ép., aucun écart', () => {
      assert.strictEqual(n.details.episodes, 220, JSON.stringify(n.details)); assert.strictEqual(n.statut, 'a_confirmer', JSON.stringify(n.details.ecarts));
      assert.strictEqual(sh.details.episodes, 500, JSON.stringify(sh.details)); assert.strictEqual(sh.statut, 'a_confirmer', JSON.stringify(sh.details.ecarts));
      assert.deepStrictEqual(Object.keys(n.change), []);
    });
  }
  // Naruto seul (220 ép.) sans fiche Shippuden : ambigu → À vérifier, rien d'écrasé, explication.
  {
    const c = mk([{ id: 12, titre: 'Naruto', episodes: 220, saisons: 1, film: 0, annee: 2002 }]);
    const ix = Verification.makeOwnerIndex(c);
    const n = await Verification.verifyAnime(AnimeAPI, c[0], { isOther: ix(c[0]), isMine: ix.mineFor(c[0]) });
    test('Naruto 220 ép. sans fiche Shippuden : À vérifier « = Naruto seul ? », rien corrigé', () => {
      assert.strictEqual(n.statut, 'a_verifier', JSON.stringify(n.details.ecarts));
      assert.ok(n.details.ecarts.some(x => /220 en base = « Naruto » seul \?/.test(x)), JSON.stringify(n.details.ecarts));
      assert.strictEqual(n.change.episodes, undefined); assert.strictEqual(n.change.saisons, undefined);
    });
  }
  // SAO : SAO + SAO II + Alicization (+ War of Underworld + WoU Part 2) = 3 saisons, 96 ép.
  {
    const c = mk([{ id: 3, titre: 'Sword Art Online', episodes: 96, saisons: 4, film: 1, annee: 2012 },
                  { id: 4, titre: 'Sword Art Online: Progressive', episodes: 2, saisons: 1, film: 0, annee: 2021 }]);
    const ix = Verification.makeOwnerIndex(c);
    const r = await Verification.verifyAnime(AnimeAPI, c[0], { isOther: ix(c[0]), isMine: ix.mineFor(c[0]) });
    test('SAO + Alicization + War of Underworld (Part 2) : 3 saisons, 96 ép., 4 en base = écart expliqué', () => {
      assert.strictEqual(r.details.episodes, 96, JSON.stringify(r.details)); assert.strictEqual(r.details.saisons, 3);
      assert.ok(AnimeAPI.isContinuation({ title: 'Sword Art Online: Alicization' }, { title: 'Sword Art Online: Alicization - War of Underworld' }));
      assert.ok(!AnimeAPI.isContinuation({ title: 'Kimetsu no Yaiba' }, { title: 'Kimetsu no Yaiba: Yuukaku-hen' }));
      // « - War of Underworld » compté comme saison en base : écart expliqué, pas corrigé
      // (seule une « Part 2 » écrite en toutes lettres corrige) ; WoU Part 2 l'est.
      assert.strictEqual(r.change.saisons, undefined); assert.strictEqual(r.change.episodes, undefined);
      assert.ok(r.details.notes.some(x => /Part X/.test(x)), JSON.stringify(r.details.notes));
      assert.strictEqual(r.statut, 'a_confirmer', JSON.stringify(r.details.ecarts));
    });
  }
  // Fate : Fate/Zero et UBW ne s'additionnent jamais (le titre change), même sans fiche UBW.
  {
    const c = mk([{ id: 23, titre: 'Fate/Zero', episodes: 25, saisons: 2, film: 0, annee: 2011 }]);
    const ix = Verification.makeOwnerIndex(c);
    const r = await Verification.verifyAnime(AnimeAPI, c[0], { isOther: ix(c[0]), isMine: ix.mineFor(c[0]) });
    test('Fate/Zero seul : UBW (autre titre) non compté', () => {
      assert.strictEqual(r.details.episodes, 25, JSON.stringify(r.details)); assert.strictEqual(r.statut, 'a_confirmer', JSON.stringify(r.details.ecarts));
      assert.ok(r.details.hors_franchise.some(t => t.includes('Unlimited Blade Works')));
    });
    test('Même série / autre série d\'après le titre principal', () => {
      const t = (a, b) => AnimeAPI.sameSeries({ title: a }, { title: b });
      assert.ok(t('Naruto', 'Naruto: Shippuuden')); assert.ok(t('Re:Zero kara Hajimeru Isekai Seikatsu', 'Re:Zero kara Hajimeru Isekai Seikatsu 2nd Season'));
      assert.ok(t('Shingeki no Kyojin', 'Shingeki no Kyojin Season 3 Part 2')); assert.ok(t('Sword Art Online', 'Sword Art Online II'));
      assert.ok(t('Haikyuu!!', 'Haikyuu!! Second Season')); assert.ok(t('Bleach', 'Bleach: Sennen Kessen-hen'));
      assert.ok(t('Kimi to Boku no Saigo no Senjou, Arui wa Sekai ga Hajimaru Seisen', 'Kimi to Boku no Saigo no Senjou, Arui wa Sekai ga Hajimaru Seisen Season III'));
      assert.ok(t('Gate', 'GATE 2: Jieitai Kano Umi nite, Kaku Tatakaeri'));
      assert.ok(!t('Fate/Zero', 'Fate/stay night: Unlimited Blade Works')); assert.ok(!t('Dragon Ball', 'Dragon Ball Z'));
      assert.ok(!t('Naruto', 'Boruto: Naruto Next Generations')); assert.ok(!t('Bakemonogatari', 'Nisemonogatari'));
    });
  }
  // Suite annoncée : « Terminé » → « Suite à venir », suite_annoncee synchronisé.
  {
    const c = mk([{ id: 50, titre: 'Kage Saga', episodes: 24, saisons: 2, film: 0, annee: 2016 }]);
    const r = await Verification.verifyAnime(AnimeAPI, c[0]);
    test('Suite annoncée : Terminé → « Suite à venir », suite_annoncee = true', () => {
      assert.strictEqual(r.suite_annoncee, true); assert.strictEqual(r.change.statut_diffusion, 'Suite à venir');
      assert.strictEqual(r.statut, 'a_confirmer', JSON.stringify(r.details.ecarts));
    });
  }
  // Corrections sûres : petit écart corrigé ; gros écart non corrigé sans jaquette identique.
  {
    const [small, big] = await Promise.all(mk([{ id: 60, titre: 'Mono Show', episodes: 23, saisons: 1, film: 0, annee: 2015 },
                                              { id: 61, titre: 'Mono Show', episodes: 12, saisons: 1, film: 0, annee: 2015 }]).map(a => Verification.verifyAnime(AnimeAPI, a)));
    test('Petit écart d\'épisodes (23 → 24) corrigé, fiche « À confirmer »', () => {
      assert.strictEqual(small.change.episodes, 24); assert.strictEqual(small.statut, 'a_confirmer', JSON.stringify(small.details.ecarts));
      assert.ok(small.details.modifs.some(x => x.startsWith('Épisodes')));
    });
    test('Gros écart (12 vs 24) sans jaquette identique : pas corrigé, « Problème »', () => {
      assert.strictEqual(big.change.episodes, undefined); assert.strictEqual(big.statut, 'probleme');
    });
  }
  {
    const a = { id: 70, titre: 'Mono Show', episodes: 23, saisons: 1, film: 0, annee: 2015, genres: [], themes: [], studios: ['X'], statutVisionnage: 'Terminé', statutDiffusion: 'Terminé' };
    const r1 = Verification.protectManual(await Verification.verifyAnime(AnimeAPI, a), a, { ...a, episodes: 22 });
    const r2 = Verification.protectManual(await Verification.verifyAnime(AnimeAPI, a), a, { ...a });
    test('Champ corrigé à la main (22 → 23 depuis l\'import) : pas écrasé, « À vérifier » avec explication', () => {
      assert.strictEqual(r1.change.episodes, undefined); assert.strictEqual(r1.statut, 'a_verifier');
      assert.ok(r1.details.ecarts.some(x => /corrigé à la main/.test(x)), JSON.stringify(r1.details.ecarts));
      assert.ok(!r1.details.modifs.some(x => x.startsWith('Épisodes')));
      assert.strictEqual(r2.change.episodes, 24, 'valeur d\'origine → correction permise');
    });
  }
  {
    const f = AnimeAPI.summarize([E('Hero Saga', 2019, 24), E('Hero Saga Season 2', 2021, 12), E('Hero Saga Season 2 Part 2', 2022, 12)]);
    const g = AnimeAPI.summarize([E('Gate', 2015, 12), E('Gate 2', 2016, 12, { romaji: 'Gate Part 2' })]);
    test('Saisons strictes : « Part 2 » dans le titre affiché seulement', () => {
      assert.strictEqual(f.saisonsStrictes, 2); assert.strictEqual(g.saisons, 1); assert.strictEqual(g.saisonsStrictes, 2);
    });
  }
  test('Fiche validée : pas rouverte pour une simple différence de suites sorties, rouverte pour une nouvelle saison', () => {
    assert.ok(!Verification.sourceChanged('3|48|0|A', '3|48|0|A'));
    assert.ok(Verification.sourceChanged('3|48|0|', '4|60|0|'));
    assert.ok(Verification.sourceChanged('3|48|0|', '3|48|0|Z Season 3'));
  });

  console.log(`\n${ok} test(s) réussi(s)${process.exitCode ? ', des échecs' : ''}.`);
})();
