-- ============================================================
-- MON ANIMATHÈQUE — groupes de vérification, clôture des alertes,
-- statut « Suite à venir », fiches « Arrêté » hors vérification
-- (à exécuter après 05-verification.sql ; remplace aussi promote_watch de 04-promote.sql)
-- ============================================================

-- Copie de sécurité avant modification (schéma privé, non exposé)
create table if not exists private.animes_backup_20261130_groupes as table public.animes;

-- ---------- 1. Groupes de vérification ----------
-- probleme / a_verifier / a_confirmer : donnés par la vérification automatique
-- valide : UNIQUEMENT quand je valide moi-même (bouton « Valider » / « Clore »)
alter table public.animes drop constraint if exists animes_verif_statut_check;
update public.animes set verif_statut = case verif_statut
    when 'valide' then 'a_confirmer'      -- « valide » de l'automate ≠ validé par moi
    when 'incoherent' then 'probleme'
    else verif_statut end
  where verif_statut in ('valide', 'incoherent');
-- Introuvable sur MyAnimeList ET AniList → problème
update public.animes set verif_statut = 'probleme'
  where verif_statut = 'a_verifier' and verif_details is not null and verif_details->>'source' is null;
alter table public.animes add constraint animes_verif_statut_check
  check (verif_statut is null or verif_statut in ('a_confirmer','a_verifier','probleme','valide'));

-- ---------- 2. Trace de clôture / validation ----------
-- { date, groupe (avant clôture), ecarts (constatés à ce moment), empreinte (données de la source) }
alter table public.animes add column if not exists verif_cloture jsonb;

-- ---------- 3. Statut de diffusion « Suite à venir » ----------
alter table public.animes drop constraint if exists animes_statut_diffusion_check;
alter table public.animes add constraint animes_statut_diffusion_check
  check (statut_diffusion in ('Terminé','En Cours','Suite à venir','Abandonné','Inconnu'));
update public.animes set statut_diffusion = 'Suite à venir'
  where statut_diffusion = 'Inconnu' and suite_annoncee;

-- ---------- 4. « Arrêté » : plus aucune vérification ----------
update public.animes set verif_statut = null where statut_visionnage = 'Arrêté' and verif_statut is not null;

-- Garde-fou côté base : une fiche « Arrêté » n'a jamais d'alerte, quel
-- que soit le chemin d'écriture (site, Action, SQL).
create or replace function public.animes_arrete_sans_verif()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.statut_visionnage = 'Arrêté' then
    new.verif_statut := null;
  end if;
  return new;
end;
$$;
revoke all on function public.animes_arrete_sans_verif() from public, anon, authenticated;
drop trigger if exists animes_arrete_sans_verif on public.animes;
create trigger animes_arrete_sans_verif
  before insert or update on public.animes
  for each row execute function public.animes_arrete_sans_verif();

-- ---------- 5. « À voir » → collection : nouvelle colonne prise en compte ----------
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
    mal_id, verif_statut, verif_details, verif_at, suite_annoncee, verif_cloture
  )
  select
    x.titre, x.titre_original, coalesce(x.studios, '{}'), coalesce(x.episodes, 0),
    coalesce(x.saisons, 1), x.annee, x.film, coalesce(x.genres, '{}'),
    coalesce(x.langues, '{vostfr}'), coalesce(x.themes, '{}'),
    coalesce(x.statut_diffusion, 'Terminé'), coalesce(x.statut_visionnage, 'Terminé'),
    x.note, coalesce(x.favori, false), x.cover_image,
    x.mal_id, x.verif_statut, x.verif_details, x.verif_at, coalesce(x.suite_annoncee, false), x.verif_cloture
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
