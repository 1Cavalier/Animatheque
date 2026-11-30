-- ============================================================
-- MON ANIMATHÈQUE — passage "À voir" → collection en UNE opération
-- (à exécuter après 01-schema.sql)
--
-- Ajoute la fiche dans `animes` ET retire l'entrée de `watchlist`
-- dans la même transaction : soit les deux réussissent, soit rien
-- ne change (plus de doublon si la connexion coupe entre les deux).
--
-- security invoker : la fonction s'exécute avec les droits de la
-- personne connectée, donc les règles RLS (admin uniquement)
-- s'appliquent normalement.
-- ============================================================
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
    note, favori, cover_image,
    mal_id, verif_statut, verif_details, verif_at, suite_annoncee
  )
  select
    x.titre, x.titre_original, coalesce(x.studios, '{}'), coalesce(x.episodes, 0),
    coalesce(x.saisons, 1), x.annee, x.film, coalesce(x.genres, '{}'),
    coalesce(x.langues, '{vostfr}'), coalesce(x.themes, '{}'),
    coalesce(x.statut_diffusion, 'Terminé'), coalesce(x.statut_visionnage, 'Terminé'),
    x.note, coalesce(x.favori, false), x.cover_image,
    x.mal_id, x.verif_statut, x.verif_details, x.verif_at, coalesce(x.suite_annoncee, false)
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
