#!/usr/bin/env node
'use strict';
/* ============================================================
   Transforme un rapport de vérification en SQL à exécuter dans
   Supabase (SQL Editor), quand l'Action n'a pas écrit en base.
     node tools/results-to-sql.js results.json [ancien-rapport.json] > maj.sql
   CHUNK=40 : une requête par paquet de 40 fiches (séparées par « -- @@part »)
   Avec un ancien rapport, seules les fiches qui ont changé sont écrites.
   Le statut de diffusion n'est mis à jour que si la fiche a encore la
   valeur lue au moment de la vérification (pas d'écrasement).
   ============================================================ */
const fs = require('fs');

const [file, previousFile] = process.argv.slice(2);
if(!file){ console.error('usage : node tools/results-to-sql.js results.json [ancien.json]'); process.exit(1); }
const parseFile = f => {
  const txt = fs.readFileSync(f, 'utf8');
  // Accepte un results.json, ou un journal d'Action (lignes « @@R {...} »).
  if(txt.trimStart().startsWith('[')) return JSON.parse(txt);
  return txt.split('\n').filter(l => l.includes('@@R ')).map(l => JSON.parse(l.slice(l.indexOf('@@R ') + 4)));
};
const results = parseFile(file);
// Anciens noms de groupes (rapports d'avant le 30/11 au soir).
const OLD = { valide: 'a_confirmer', incoherent: 'probleme' };
const previous = new Map((previousFile ? parseFile(previousFile) : []).map(r => [r.id, { ...r, verif_statut: OLD[r.verif_statut] || r.verif_statut }]));

// Détails compacts : la liste des fiches n'est gardée que si elle contient
// des « Part X » rattachées (utile pour comprendre le nombre de saisons).
function compact(d){
  const out = { ...d };
  if(!(d.fiches || []).some(f => f.partie)) delete out.fiches;
  for(const k of ['notes', 'modifs', 'hors_franchise', 'a_venir', 'ecarts']) if(Array.isArray(out[k]) && !out[k].length) delete out[k];
  return out;
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const rows = [];
for(const r of results){
  if(r.error || r.exclu) continue;
  const p = previous.get(r.id);
  const d = compact(r.details);
  const changed = !p || p.verif_statut !== r.statut || !same(p.verif_details?.ecarts || [], r.details.ecarts || [])
    || !same(p.suite_annoncee, r.suite_annoncee) || Object.keys(r.change || {}).length
    || (r.details.notes || []).length || (r.details.hors_franchise || []).length || (p.verif_details?.hors_franchise || []).length;
  if(!changed) continue;
  // Fiche validée par toi : seul le statut de diffusion suit la source.
  const c = r.statut === 'valide' ? (r.change?.statut_diffusion ? { statut_diffusion: r.change.statut_diffusion } : {}) : (r.change || {});
  // Valeurs lues au moment de la vérification : une correction n'est
  // écrite que si la fiche a toujours cette valeur (pas d'écrasement).
  const o = {};
  for(const [col, x] of Object.entries(r.corrections || {})) if(col in c) o[col] = x.avant;
  rows.push({ id: r.id, s: r.statut, d, m: r.mal_id, sa: r.suite_annoncee, c, o });
}

// FORMAT=json : seulement les lignes (à lire depuis la base, voir supabase/09).
if(process.env.FORMAT === 'json'){ console.log(JSON.stringify(rows)); process.exit(0); }
const q = s => "'" + String(s).replace(/'/g, "''") + "'";
const chunk = Number(process.env.CHUNK) || rows.length || 1;
console.log(`-- ${rows.length} fiche(s) à mettre à jour sur ${results.length}`);
for(let i = 0; i < rows.length; i += chunk){
  if(i) console.log('-- @@part');
  console.log(`update public.animes a set
  verif_statut = x.s, verif_details = x.d, verif_at = now(), mal_id = coalesce(x.m, a.mal_id), suite_annoncee = x.sa,
  genres = coalesce((select array_agg(v) from jsonb_array_elements_text(x.c->'genres') v), a.genres),
  themes = coalesce((select array_agg(v) from jsonb_array_elements_text(x.c->'themes') v), a.themes),
  statut_diffusion = coalesce(x.c->>'statut_diffusion', a.statut_diffusion),
  episodes = case when x.c ? 'episodes' and a.episodes is not distinct from (x.o->>'episodes')::int then (x.c->>'episodes')::int else a.episodes end,
  saisons  = case when x.c ? 'saisons'  and a.saisons  is not distinct from (x.o->>'saisons')::int  then (x.c->>'saisons')::int  else a.saisons end,
  film     = case when x.c ? 'film'     and a.film     is not distinct from (x.o->>'film')::int     then (x.c->>'film')::int     else a.film end,
  annee    = case when x.c ? 'annee'    and a.annee    is not distinct from (x.o->>'annee')::int    then (x.c->>'annee')::int    else a.annee end,
  studios  = case when x.c ? 'studios' and cardinality(a.studios) = 0 then (select array_agg(v) from jsonb_array_elements_text(x.c->'studios') v) else a.studios end
from jsonb_to_recordset(${q(JSON.stringify(rows.slice(i, i + chunk)))}::jsonb) as x(id bigint, s text, d jsonb, m int, sa boolean, c jsonb, o jsonb)
where a.id = x.id and a.statut_visionnage <> 'Arrêté';`);
}
