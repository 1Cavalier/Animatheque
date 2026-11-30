-- ============================================================
-- MON ANIMATHÈQUE — valider en une fois toutes les fiches « À confirmer »
-- (aucun écart trouvé par la vérification). Même trace que le bouton
-- « Valider » du site : date, groupe d'avant, écarts, empreinte de la source.
-- L'empreinte est calculée comme Verification.fingerprint() (verification.js).
-- ============================================================
update public.animes a set
  verif_statut = 'valide',
  verif_cloture = jsonb_build_object(
    'date', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'groupe', 'a_confirmer',
    'ecarts', coalesce(a.verif_details->'ecarts', '[]'::jsonb),
    'empreinte', case when a.verif_details->>'source' is null then null else concat_ws('|',
      coalesce(a.verif_details->>'nb_fiches', a.verif_details->>'saisons', ''),
      coalesce(a.verif_details->>'episodes', ''),
      coalesce(a.verif_details->>'films', ''),
      coalesce((select string_agg(t, ';' order by t collate "C")
                from jsonb_array_elements_text(coalesce(a.verif_details->'a_venir', '[]'::jsonb)) t), '')) end,
    'auto', true)
where a.verif_statut = 'a_confirmer' and a.statut_visionnage <> 'Arrêté';
