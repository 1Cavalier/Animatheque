#!/usr/bin/env node
/* ============================================================
   Génère supabase/02-donnees.sql à partir des fichiers data/*.js
   Usage (depuis le dossier du site) :  node tools/make-seed.js
   ============================================================ */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sandbox = { window: {} };
vm.createContext(sandbox);
for(const f of ['animes-part1', 'animes-part2', 'animes-part3', 'animes-part4', 'animes-part5', 'watchlist']){
  vm.runInContext(fs.readFileSync(path.join(root, 'data', `${f}.js`), 'utf8'), sandbox);
}
const animes = sandbox.window.ANIMES_PARTS.flat();
const watchlist = sandbox.window.WATCHLIST_DATA || [];

const str = v => (v === null || v === undefined || v === '') ? 'null' : `'${String(v).replace(/'/g, "''")}'`;
const int = v => (v === null || v === undefined || v === '') ? 'null' : String(parseInt(v, 10));
const arr = v => (!v || v.length === 0) ? `'{}'::text[]` : `array[${v.map(str).join(', ')}]::text[]`;
const bool = v => v ? 'true' : 'false';

const langues = a => {
  const l = [...(a.langues || [])];
  if(l.includes('vf') && !l.includes('vostfr')) l.push('vostfr');
  return l.length ? l : ['vostfr'];
};

let sql = `-- ============================================================
-- MON ANIMATHÈQUE — import des données existantes (à exécuter UNE fois,
-- après 01-schema.sql). Généré par tools/make-seed.js
-- ${animes.length} anime + ${watchlist.length} entrées "à voir"
-- ============================================================
begin;

insert into public.animes
  (id, titre, titre_original, studios, episodes, saisons, annee, film, genres, langues, themes,
   statut_diffusion, statut_visionnage, note, favori, cover_image)
values
`;

sql += animes.map(a => `  (${[
  int(a.id), str(a.titre), str(a.titreOriginal), arr(a.studios), int(a.episodes ?? 0), int(a.saisons ?? 1),
  int(a.annee), int(a.film), arr(a.genres), arr(langues(a)), arr(a.themes),
  str(a.statutDiffusion), str(a.statutVisionnage), int(a.note), bool(a.favori), str(a.coverImage)
].join(', ')})`).join(',\n') + '\non conflict (id) do nothing;\n\n';

sql += `insert into public.watchlist (id, titre, cover_image, statut)
values
`;
sql += watchlist.map(w => `  (${[int(w.id), str(w.titre), str(w.coverImage), str(w.statut || 'À voir')].join(', ')})`).join(',\n')
  + '\non conflict (id) do nothing;\n\n';

sql += `-- Les prochains ajouts reprendront après le plus grand id existant
select setval(pg_get_serial_sequence('public.animes', 'id'), coalesce((select max(id) from public.animes), 1));
select setval(pg_get_serial_sequence('public.watchlist', 'id'), coalesce((select max(id) from public.watchlist), 1));

commit;
`;

const out = path.join(root, 'supabase', '02-donnees.sql');
fs.writeFileSync(out, sql);
console.log(`OK : ${out} (${animes.length} anime, ${watchlist.length} "à voir", ${(sql.length / 1024).toFixed(0)} Ko)`);
