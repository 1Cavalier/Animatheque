/* ============================================================
   CONFIGURATION SUPABASE
   ------------------------------------------------------------
   Colle ici les 2 valeurs de ton projet Supabase :
   Supabase → ton projet → Project Settings → API (ou "Connect").

   - supabaseUrl : l'URL du projet, ex. https://abcdefgh.supabase.co
   - supabaseKey : la clé PUBLIQUE ("publishable" sb_publishable_…
                   ou l'ancienne "anon"). Elle est faite pour être
                   visible dans le navigateur : c'est la base (règles
                   RLS) qui protège l'écriture, pas le secret de la clé.

   ⚠️ Ne mets JAMAIS ici la clé "secret" / "service_role" :
   elle contourne toutes les protections.

   Tant que ces champs sont vides, le site tourne en "mode local"
   (lecture seule) à partir des fichiers du dossier data/.
   ============================================================ */
window.APP_CONFIG = {
  supabaseUrl: 'https://aavmnatytronkymvmpvd.supabase.co',
  supabaseKey: 'sb_publishable_A8YeWbFyaqQROmgR_uu-pA_SHgJJ7_g'
};
