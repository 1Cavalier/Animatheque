-- ============================================================
-- MON ANIMATHÈQUE — vérification automatique et suites annoncées
-- (à exécuter après 04-promote.sql, puis ré-exécuter 04-promote.sql)
-- ============================================================

-- Copie de sécurité avant toute écriture automatique (schéma privé)
create table if not exists private.animes_backup_20261130 as table public.animes;

alter table public.animes
  add column if not exists mal_id integer check (mal_id is null or mal_id > 0),
  -- valide / a_verifier / incoherent (null = jamais vérifié)
  add column if not exists verif_statut text check (verif_statut is null or verif_statut in ('valide','a_verifier','incoherent')),
  -- ce qui a été trouvé sur MyAnimeList / AniList et les écarts relevés
  add column if not exists verif_details jsonb,
  add column if not exists verif_at timestamptz,
  -- une suite est annoncée mais pas encore sortie
  add column if not exists suite_annoncee boolean not null default false;
