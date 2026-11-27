/* Applique le thème mémorisé (ou celui du système) avant l'affichage. */
(function(){
  var theme = null;
  try{ theme = JSON.parse(localStorage.getItem('animatheque.prefs') || '{}').theme || null; }catch(e){}
  if(!theme) theme = (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches) ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', theme);
})();
