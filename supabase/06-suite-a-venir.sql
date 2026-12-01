-- ============================================================
-- MON ANIMATHÈQUE — statut de diffusion « Suite à venir » (01/12/2026)
-- Remplace l'étiquette « Suite annoncée » (colonne suite_annoncee).
-- (à exécuter après 05-retrait-verification.sql ; sans danger sur une base neuve)
-- ============================================================

-- Les fiches « Suite annoncée » passent en « Suite à venir », sauf :
--   - les fiches « Arrêté » (jamais touchées) ;
--   - les fiches « En Cours » ou « Abandonné » (la diffusion n'est pas
--     terminée / statut choisi à la main : dans le doute, rien ne change).
do $$
begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'animes' and column_name = 'suite_annoncee') then
    update public.animes set statut_diffusion = 'Suite à venir'
      where suite_annoncee and statut_diffusion in ('Terminé', 'Inconnu')
        and statut_visionnage <> 'Arrêté';
  end if;
end $$;

-- « À voir » → collection : la fonction ne cite plus suite_annoncee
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
    note, favori, cover_image, mal_id
  )
  select
    x.titre, x.titre_original, coalesce(x.studios, '{}'), coalesce(x.episodes, 0),
    coalesce(x.saisons, 1), x.annee, x.film, coalesce(x.genres, '{}'),
    coalesce(x.langues, '{vostfr}'), coalesce(x.themes, '{}'),
    coalesce(x.statut_diffusion, 'Terminé'), coalesce(x.statut_visionnage, 'Terminé'),
    x.note, coalesce(x.favori, false), x.cover_image, x.mal_id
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

-- Le champ « suite annoncée » et sa synchronisation ne servent plus
drop trigger if exists animes_sync_suite on public.animes;
drop function if exists public.animes_sync_suite();
alter table public.animes drop column if exists suite_annoncee;
