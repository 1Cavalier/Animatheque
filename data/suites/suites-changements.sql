-- Détection des suites : seul statut_diffusion change (fiche inchangée entre-temps, jamais « Arrêté »)
update public.animes set statut_diffusion = 'Terminé' where id = 136 and statut_diffusion = 'Suite à venir' and statut_visionnage <> 'Arrêté';
update public.animes set statut_diffusion = 'Terminé' where id = 211 and statut_diffusion = 'En Cours' and statut_visionnage <> 'Arrêté';
update public.animes set statut_diffusion = 'Suite à venir' where id = 441 and statut_diffusion = 'Terminé' and statut_visionnage <> 'Arrêté';
-- Saison déjà sortie mais pas dans la fiche : visionnage « Terminé » → « En Visionnage »
update public.animes set statut_visionnage = 'En Visionnage' where id = 59 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 68 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 77 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 128 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 142 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 153 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 204 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 233 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 235 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 247 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 261 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 294 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 315 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 341 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 363 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 393 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 404 and statut_visionnage = 'Terminé';
update public.animes set statut_visionnage = 'En Visionnage' where id = 415 and statut_visionnage = 'Terminé';
