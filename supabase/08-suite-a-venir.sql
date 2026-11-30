-- ============================================================
-- MON ANIMATHÈQUE — nuit du 01/12/2026
-- Sauvegarde, puis « Suite à venir » remplace le doublon
-- « Terminé + Suite annoncée » (à exécuter après 06-groupes-verification.sql)
-- ============================================================

-- Copie de sécurité avant toute écriture de la nuit (schéma privé, non exposé)
create table if not exists private.animes_backup_20261201 as table public.animes;

-- « Suite à venir » : tout ce qui est sorti est terminé (ou statut inconnu)
-- ET une suite est annoncée. Les fiches « Arrêté » ne sont pas touchées.
update public.animes set statut_diffusion = 'Suite à venir'
  where suite_annoncee and statut_diffusion in ('Terminé', 'Inconnu')
    and statut_visionnage <> 'Arrêté';

-- Le champ « suite annoncée » reste synchronisé (rien ne casse côté site) :
-- « Suite à venir » implique toujours suite_annoncee = true.
update public.animes set suite_annoncee = true
  where statut_diffusion = 'Suite à venir' and not suite_annoncee;

create or replace function public.animes_sync_suite()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.statut_diffusion = 'Suite à venir' then
    new.suite_annoncee := true;
  end if;
  return new;
end;
$$;
revoke all on function public.animes_sync_suite() from public, anon, authenticated;
drop trigger if exists animes_sync_suite on public.animes;
create trigger animes_sync_suite
  before insert or update on public.animes
  for each row execute function public.animes_sync_suite();
