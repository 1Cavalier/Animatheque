-- ============================================================
-- MON ANIMATHÈQUE — retrait du vérificateur (01/12/2026)
-- (à exécuter après 04-promote.sql ; sans danger sur une base neuve)
--
-- Garde : mal_id (identifiant MyAnimeList, sert à retrouver l'anime
-- pour la détection des suites) et le statut de diffusion « Suite à venir ».
-- Retire : colonnes verif_*, déclencheur « Arrêté sans vérification ».
-- ============================================================

-- Copie de sécurité avant toute écriture (schéma privé, non exposé).
-- (animes_backup_20261201 existait déjà : copie plus ancienne, gardée telle quelle)
create table if not exists private.animes_backup_20261201_suites as table public.animes;
revoke all on private.animes_backup_20261201_suites from public, anon, authenticated;

-- Identifiant MyAnimeList (déjà présent sur la base en ligne)
alter table public.animes
  add column if not exists mal_id integer check (mal_id is null or mal_id > 0),
  add column if not exists suite_annoncee boolean not null default false;

-- Statut de diffusion « Suite à venir »
alter table public.animes drop constraint if exists animes_statut_diffusion_check;
alter table public.animes add constraint animes_statut_diffusion_check
  check (statut_diffusion in ('Terminé','En Cours','Suite à venir','Abandonné','Inconnu'));

-- « À voir » → collection : d'abord la fonction, qui ne doit plus citer les colonnes retirées
create or replace function public.promote_watch(p_watch_id bigint, p_anime jsonb)
returns public.animes
language plpgsql
security invoker
set search_path = ''
as $$
declare
  r public.animes;
begin
  insert into public.animes (
    titre, titre_original, studios, episodes, saisons, annee, film,
    genres, langues, themes, statut_diffusion, statut_visionnage,
    note, favori, cover_image, mal_id, suite_annoncee
  )
  select
    x.titre, x.titre_original, coalesce(x.studios, '{}'), coalesce(x.episodes, 0),
    coalesce(x.saisons, 1), x.annee, x.film, coalesce(x.genres, '{}'),
    coalesce(x.langues, '{vostfr}'), coalesce(x.themes, '{}'),
    coalesce(x.statut_diffusion, 'Terminé'), coalesce(x.statut_visionnage, 'Terminé'),
    x.note, coalesce(x.favori, false), x.cover_image, x.mal_id, coalesce(x.suite_annoncee, false)
  from jsonb_populate_record(null::public.animes, p_anime) as x
  returning * into r;

  if p_watch_id is not null then
    delete from public.watchlist where id = p_watch_id;
    if not found then
      raise exception 'Entrée « À voir » introuvable (ou droits insuffisants)';
    end if;
  end if;

  return r;
end;
$$;
revoke all on function public.promote_watch(bigint, jsonb) from public, anon;
grant execute on function public.promote_watch(bigint, jsonb) to authenticated;

-- Déclencheur qui ne servait qu'à la vérification
drop trigger if exists animes_arrete_sans_verif on public.animes;
drop function if exists public.animes_arrete_sans_verif();

-- Colonnes de vérification
alter table public.animes drop constraint if exists animes_verif_statut_check;
alter table public.animes
  drop column if exists verif_statut,
  drop column if exists verif_details,
  drop column if exists verif_at,
  drop column if exists verif_cloture;
