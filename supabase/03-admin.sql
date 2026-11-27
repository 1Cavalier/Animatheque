-- ============================================================
-- MON ANIMATHÈQUE — droits d'administration
--
-- Normalement inutile : le compte 1cavaliersq@gmail.com devient
-- admin automatiquement à sa création (voir 01-schema.sql).
-- À utiliser seulement pour ajouter un AUTRE compte admin :
-- remplace l'e-mail ci-dessous, puis Run.
-- ============================================================
insert into public.admins (user_id)
select id from auth.users where lower(email) = lower('AUTRE-EMAIL@exemple.com')
on conflict do nothing;

-- Vérification : liste des admins
select u.email from public.admins a join auth.users u on u.id = a.user_id;
