'use strict';

let animes = [];
let watchlist = [];
let isAdmin = false;

/* ============================================================
   OUTILS
   ============================================================ */

// Toute donnée insérée dans du HTML passe par ici : un titre contenant
// < > " ' & ne peut plus casser la page ni exécuter du code.
function escapeHtml(value){
  return String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// N'accepte que des liens http(s) : bloque "javascript:", "data:", etc.
function safeUrl(url){
  if(!url) return null;
  try{
    const u = new URL(String(url).trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
  } catch(err){
    return null;
  }
}

function debounce(fn, ms){
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function $(id){ return document.getElementById(id); }

function show(el, visible, display = 'block'){
  el.style.display = visible ? display : 'none';
}

let bannerTimer = null;
function showBanner(message, kind = 'info', autoHideMs = 0){
  const el = $('app-banner');
  el.textContent = message;
  el.className = `app-banner app-banner--${kind}`;
  clearTimeout(bannerTimer);
  if(autoHideMs) bannerTimer = setTimeout(hideBanner, autoHideMs);
}
function hideBanner(){
  $('app-banner').className = 'app-banner is-hidden';
}

const sortFr = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' });

/* ============================================================
   MODES DE FILTRE NUMÉRIQUE : Plage ou Exact
   ============================================================ */
const NUMERIC_KEYS = ['episodes', 'saisons', 'film', 'note', 'annee'];
const modes = { episodes: 'plage', saisons: 'plage', film: 'plage', note: 'plage', annee: 'plage' };

function setMode(key, mode, apply = true){
  modes[key] = mode;
  document.querySelectorAll(`.mode-switch[data-key="${key}"] .mode-btn`).forEach(b => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  show($(`${key}-range-fields`), mode === 'plage', 'flex');
  show($(`${key}-exact-fields`), mode === 'exact');
  if(apply) applyFilters();
}

function resetAdvanced(){
  $('filter-langue').value = 'tous';
  $('filter-statut').value = 'tous';
  $('filter-visionnage').value = 'tous';
  $('studio-search').value = '';
  $('theme-search').value = '';

  NUMERIC_KEYS.forEach(key => {
    $(`${key}-min`).value = '';
    $(`${key}-max`).value = '';
    $(`${key}-exact`).value = '';
    setMode(key, 'plage', false);
  });

  document.querySelectorAll('#genre-chips input[type="checkbox"]').forEach(cb => {
    cb.checked = false;
    cb.closest('.genre-chip').classList.remove('checked');
  });

  applyFilters();
}

/* ============================================================
   LISTES GÉNÉRÉES AUTOMATIQUEMENT DEPUIS LES FICHES
   ============================================================ */
function fillDatalist(id, values){
  const dl = $(id);
  dl.replaceChildren(...values.sort(sortFr).map(v => {
    const opt = document.createElement('option');
    opt.value = v;
    return opt;
  }));
}

function buildGenreChips(){
  // On garde les genres cochés quand la liste est reconstruite
  // (ex. après un ajout), au lieu de tout décocher.
  const previouslyChecked = new Set(
    Array.from(document.querySelectorAll('#genre-chips input:checked')).map(cb => cb.value)
  );

  const counts = new Map();
  animes.forEach(a => a.genres.forEach(g => counts.set(g, (counts.get(g) || 0) + 1)));

  const container = $('genre-chips');
  container.replaceChildren(...Array.from(counts.keys()).sort(sortFr).map(g => {
    const label = document.createElement('label');
    label.className = 'genre-chip';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = g;
    input.checked = previouslyChecked.has(g);
    label.classList.toggle('checked', input.checked);
    const count = document.createElement('span');
    count.className = 'genre-count';
    count.textContent = `(${counts.get(g)})`;
    label.append(input, ` ${g} `, count);
    return label;
  }));
}

function rebuildAuxLists(){
  fillDatalist('studio-list', [...new Set(animes.flatMap(a => a.studios))]);
  fillDatalist('theme-list', [...new Set(animes.flatMap(a => a.themes))]);
  buildGenreChips();
}

/* ============================================================
   CARTES
   Chaque carte est construite UNE seule fois puis gardée en cache :
   filtrer ou trier ne fait que réordonner/masquer des cartes
   existantes. Quand une fiche change, l'objet `a` est remplacé
   dans `animes`, ce qui invalide automatiquement sa carte.
   ============================================================ */
const grid = $('grid');
const countEl = $('count');
const cardCache = new Map(); // id -> { anime, el }

let favOnly = false;
let compactMode = false;

function langTag(l){
  if(l === 'vf') return '<span class="tag lang-vf">VF</span>';
  return '<span class="tag lang-vostfr">VOSTFR</span>';
}

function statusClass(value){
  return 'status-' + String(value || '').toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-');
}

function coverImgHtml(url, extraClass = ''){
  const safe = safeUrl(url);
  if(!safe) return '';
  // referrerpolicy : certains sites (Nautiljon…) bloquent les images
  // affichées depuis un autre site quand ils voient d'où vient la demande.
  return `<img class="cover-img ${extraClass}" src="${escapeHtml(safe)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
}

function buildCard(a){
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.id = a.id;

  const filmValue = (a.film === null || a.film === undefined) ? '—' : a.film;
  const e = escapeHtml;

  card.innerHTML = `
    <div class="card-inner">
      <div class="face front">
        <div class="face-inner">
          ${coverImgHtml(a.coverImage)}
          <div class="order-badge">#${e(a.id)}</div>
          <button type="button" class="heart-btn ${a.favori ? 'active' : ''}" aria-label="Favori">${a.favori ? '♥' : '♡'}</button>
          <div class="front-title">
            <h2>${e(a.titre)}</h2>
            ${a.titreOriginal ? `<p class="front-title-original">${e(a.titreOriginal)}</p>` : ''}
          </div>
        </div>
      </div>
      <div class="face back">
        <div class="face-inner">
          <span class="back-heart ${a.favori ? 'active' : ''}">${a.favori ? '♥' : '♡'}</span>
          <h2>${e(a.titre)}</h2>
          ${a.titreOriginal ? `<p class="back-title-original">${e(a.titreOriginal)}</p>` : ''}
          <p class="studio">${e(a.studios.join(', '))}</p>
          <div class="rows">
            <div class="row"><span class="label">Épisodes</span><span class="value">${e(a.episodes)}</span></div>
            <div class="row"><span class="label">Année</span><span class="value">${e(a.annee ?? '—')}</span></div>
            <div class="row"><span class="label">Saisons</span><span class="value">${e(a.saisons)}</span></div>
            <div class="row"><span class="label">Film</span><span class="value">${e(filmValue)}</span></div>
            <div class="row"><span class="label">Genre</span><span class="value">${e(a.genres.join(', '))}</span></div>
            <div class="row"><span class="label">Langue</span><span class="value badges">${a.langues.map(langTag).join('')}</span></div>
            <div class="row"><span class="label">Statut</span><span class="value status-tag ${statusClass(a.statutDiffusion)}">${e(a.statutDiffusion)}</span></div>
            <div class="row"><span class="label">Vu</span><span class="value status-tag ${statusClass(a.statutVisionnage)}">${e(a.statutVisionnage)}</span></div>
            <div class="row"><span class="label">Thème</span><span class="value">${e(a.themes.join(', '))}</span></div>
          </div>
          <div class="back-actions admin-only">
            <button type="button" class="edit-btn">✏️ Modifier</button>
            <button type="button" class="delete-btn">🗑️ Supprimer</button>
          </div>
          <div class="note-bar">
            <div class="n">${e(a.note)}<span> / 10</span></div>
            <div class="back-hint">Double-clic pour revenir</div>
          </div>
        </div>
      </div>
    </div>
  `;
  return card;
}

function getCard(a){
  const cached = cardCache.get(a.id);
  if(cached && cached.anime === a) return cached.el;
  const el = buildCard(a);
  cardCache.set(a.id, { anime: a, el });
  return el;
}

// Une carte déjà placée dans la page (ex. anime à plusieurs studios en
// tri par studio) est clonée : les clics fonctionnent quand même grâce
// à la délégation d'événements plus bas.
function placeCard(frag, a, used){
  let el = getCard(a);
  if(used.has(el)) el = el.cloneNode(true);
  used.add(el);
  el.classList.toggle('compact', compactMode);
  frag.appendChild(el);
}

function makeDivider(text){
  const divider = document.createElement('div');
  divider.className = 'group-divider';
  divider.innerHTML = '<span class="line"></span><span class="label"></span><span class="line"></span>';
  divider.querySelector('.label').textContent = text;
  return divider;
}

/* ============================================================
   FILTRES + TRI
   ============================================================ */
function numericFilter(key){
  const mode = modes[key];
  const minVal = $(`${key}-min`).value;
  const maxVal = $(`${key}-max`).value;
  const exactVal = $(`${key}-exact`).value;
  const noFilterSet = (mode === 'exact') ? (exactVal === '') : (minVal === '' && maxVal === '');
  if(noFilterSet) return null;

  return value => {
    // pas de film = 0 film, pas une valeur qui exclut automatiquement le filtre
    const v = (value === null || value === undefined) ? 0 : value;
    if(mode === 'exact') return v === Number(exactVal);
    if(minVal !== '' && v < Number(minVal)) return false;
    if(maxVal !== '' && v > Number(maxVal)) return false;
    return true;
  };
}

function applyFilters(){
  const q = $('search').value.trim().toLowerCase();
  const langue = $('filter-langue').value;
  const statut = $('filter-statut').value;
  const visionnage = $('filter-visionnage').value;
  const sort = $('sort').value;
  const studioQuery = $('studio-search').value.trim().toLowerCase();
  const themeQuery = $('theme-search').value.trim().toLowerCase();
  const checkedGenres = Array.from(document.querySelectorAll('#genre-chips input:checked')).map(cb => cb.value);
  const numeric = NUMERIC_KEYS.map(k => [k, numericFilter(k)]).filter(([, f]) => f);

  let list = animes.filter(a => {
    if(favOnly && !a.favori) return false;
    if(langue !== 'tous' && !a.langues.includes(langue)) return false;
    if(statut !== 'tous' && a.statutDiffusion !== statut) return false;
    if(visionnage !== 'tous' && a.statutVisionnage !== visionnage) return false;
    if(studioQuery && !a.studios.some(s => s.toLowerCase().includes(studioQuery))) return false;
    if(themeQuery && !a.themes.some(t => t.toLowerCase().includes(themeQuery))) return false;
    if(checkedGenres.length && !a.genres.some(g => checkedGenres.includes(g))) return false;
    if(q && ![a.titre, a.titreOriginal || '', ...a.studios, ...a.genres, ...a.themes].some(f => f.toLowerCase().includes(q))) return false;
    return numeric.every(([k, f]) => f(a[k]));
  });

  const frag = document.createDocumentFragment();
  const used = new Set();

  if(list.length === 0){
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'Aucun anime ne correspond à cette recherche.';
    frag.appendChild(empty);
  } else if(sort === 'note-desc' || sort === 'note-asc'){
    const desc = sort === 'note-desc';
    list.sort((a, b) => desc ? b.note - a.note : a.note - b.note);
    renderGrouped(frag, used, list, a => a.note, v => `${v} / 10`);
  } else if(sort === 'annee-desc' || sort === 'annee-asc'){
    const desc = sort === 'annee-desc';
    const withYear = list.filter(a => a.annee !== null && a.annee !== undefined);
    const withoutYear = list.filter(a => a.annee === null || a.annee === undefined);
    withYear.sort((a, b) => desc ? b.annee - a.annee : a.annee - b.annee);
    renderGrouped(frag, used, [...withYear, ...withoutYear], a => a.annee ?? null, v => v === null ? 'Année inconnue' : `${v}`);
  } else if(sort === 'studio'){
    renderGroupedByStudio(frag, used, list);
  } else {
    if(sort === 'titre') list.sort((a, b) => sortFr(a.titre, b.titre));
    else list.sort((a, b) => a.id - b.id);
    list.forEach(a => placeCard(frag, a, used));
  }

  grid.replaceChildren(frag);
  countEl.textContent = list.length;
}

// Une section par studio. Un anime avec plusieurs studios apparaît dans
// chacune des sections correspondantes — chaque section est triée par
// note décroissante.
function renderGroupedByStudio(frag, used, list){
  const byStudio = new Map();
  list.forEach(a => a.studios.forEach(s => {
    if(!byStudio.has(s)) byStudio.set(s, []);
    byStudio.get(s).push(a);
  }));

  Array.from(byStudio.keys()).sort(sortFr).forEach(studio => {
    frag.appendChild(makeDivider(studio));
    byStudio.get(studio).slice().sort((a, b) => b.note - a.note).forEach(a => placeCard(frag, a, used));
  });
}

function renderGrouped(frag, used, list, groupKeyFn, labelFn){
  let currentGroup;
  let first = true;
  list.forEach(a => {
    const groupValue = groupKeyFn(a);
    if(first || groupValue !== currentGroup){
      currentGroup = groupValue;
      first = false;
      frag.appendChild(makeDivider(labelFn(groupValue)));
    }
    placeCard(frag, a, used);
  });
}

/* ============================================================
   ACTIONS SUR LES CARTES (délégation d'événements : un seul
   écouteur pour toute la grille, au lieu de 4 par carte)
   ============================================================ */
function animeIdFromEvent(e){
  const card = e.target.closest('.card');
  return card ? Number(card.dataset.id) : null;
}

grid.addEventListener('dblclick', (e) => {
  const card = e.target.closest('.card');
  if(card) card.classList.toggle('is-flipped');
});

grid.addEventListener('click', (e) => {
  const id = animeIdFromEvent(e);
  if(id === null) return;
  if(e.target.closest('.heart-btn')){
    e.stopPropagation();
    toggleFavori(id);
  } else if(e.target.closest('.edit-btn')){
    e.stopPropagation();
    openEditModal(id);
  } else if(e.target.closest('.delete-btn')){
    e.stopPropagation();
    deleteAnime(id);
  }
});

// Image morte ou bloquée : on la retire, le dégradé de secours
// (fond de la carte) reste visible. `error` ne remonte pas, d'où le `true`.
function removeBrokenImages(container){
  container.addEventListener('error', (e) => {
    if(e.target.tagName === 'IMG') e.target.remove();
  }, true);
}
removeBrokenImages(grid);

/* ============================================================
   MISE À JOUR DES DONNÉES (en ligne, via Supabase)
   ============================================================ */
function replaceAnime(updated){
  const i = animes.findIndex(a => a.id === updated.id);
  if(i === -1) animes.push(updated);
  else animes[i] = updated;
}

// Après chaque changement de données : listes, cartes et stats.
function refreshAll(){
  rebuildAuxLists();
  applyFilters();
  renderFooterStats();
}

function reportError(action, err){
  console.error(action, err);
  showBanner(`${action} : ${err.message}`, 'error', 8000);
}

async function toggleFavori(id){
  if(!isAdmin) return;
  const a = animes.find(x => x.id === id);
  if(!a) return;
  // Affichage immédiat, puis annulation si la base refuse.
  const previous = a;
  replaceAnime({ ...a, favori: !a.favori });
  refreshAll();
  try{
    replaceAnime(await DB.setFavori(id, !previous.favori));
    refreshAll();
  } catch(err){
    replaceAnime(previous);
    refreshAll();
    reportError('Impossible de modifier le favori', err);
  }
}

async function deleteAnime(id){
  if(!isAdmin) return;
  const a = animes.find(x => x.id === id);
  if(!a) return;
  if(!confirm(`Supprimer « ${a.titre} » de ta collection ?\n\nCette action est définitive.`)) return;
  try{
    await DB.deleteAnime(id);
    animes = animes.filter(x => x.id !== id);
    cardCache.delete(id);
    refreshAll();
    showBanner(`« ${a.titre} » a été supprimé.`, 'success', 4000);
  } catch(err){
    reportError('Suppression impossible', err);
  }
}

/* ============================================================
   SAUVEGARDE (export JSON de toute la base)
   Les changements sont enregistrés en ligne automatiquement ; ce
   bouton sert juste à garder une copie de secours chez toi.
   ============================================================ */
function exportData(){
  const payload = {
    exportedAt: new Date().toISOString(),
    animes,
    watchlist
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `animatheque-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/* ============================================================
   SÉCURITÉ SUR LES IDENTIFIANTS (mode local uniquement : en ligne,
   c'est la base qui garantit des id uniques)
   ============================================================ */
function normalizeIds(list){
  const seen = new Set();
  let nextFreeId = list.reduce((max, a) => (typeof a.id === 'number' && a.id > max) ? a.id : max, 0) + 1;
  list.forEach(a => {
    if(typeof a.id !== 'number' || seen.has(a.id)){
      console.warn(`Fiche "${a.titre}" : id manquant ou en double, un nouvel id (${nextFreeId}) lui a été attribué.`);
      a.id = nextFreeId++;
    }
    seen.add(a.id);
  });
}

/* ============================================================
   LISTE "À VOIR"
   ============================================================ */
const watchlistGrid = $('watchlist-grid');
removeBrokenImages(watchlistGrid);

function renderWatchlist(){
  const statutFilter = $('watchlist-filter-statut').value;
  const filtered = statutFilter === 'tous' ? watchlist : watchlist.filter(w => (w.statut || 'À voir') === statutFilter);

  if(filtered.length === 0){
    const p = document.createElement('p');
    p.className = 'watchlist-empty';
    p.textContent = watchlist.length === 0
      ? 'Rien pour l\'instant — ajoute un anime que tu comptes regarder.'
      : 'Aucun anime avec ce statut.';
    watchlistGrid.replaceChildren(p);
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach(w => {
    const card = document.createElement('div');
    card.className = 'watchlist-card';
    card.dataset.id = w.id;
    card.innerHTML = `
      <div class="watchlist-cover">
        ${coverImgHtml(w.coverImage)}
        <button type="button" class="watchlist-delete admin-only" title="Retirer de la liste">✕</button>
        <div class="watchlist-title"><h3>${escapeHtml(w.titre)}</h3></div>
      </div>
      <div class="watchlist-footer">
        <span class="watchlist-status">${escapeHtml(w.statut || 'À voir')}</span>
        <button type="button" class="watchlist-promote admin-only">▶ Compléter et ajouter</button>
      </div>
    `;
    frag.appendChild(card);
  });
  watchlistGrid.replaceChildren(frag);
}

watchlistGrid.addEventListener('click', (e) => {
  const card = e.target.closest('.watchlist-card');
  if(!card) return;
  const id = Number(card.dataset.id);
  if(e.target.closest('.watchlist-delete')) deleteFromWatchlist(id);
  else if(e.target.closest('.watchlist-promote')) openPromoteModal(id);
});

async function deleteFromWatchlist(id){
  if(!isAdmin) return;
  const w = watchlist.find(x => x.id === id);
  if(!w) return;
  if(!confirm(`Retirer « ${w.titre} » de la liste "à voir" ?`)) return;
  try{
    await DB.deleteWatch(id);
    watchlist = watchlist.filter(x => x.id !== id);
    renderWatchlist();
  } catch(err){
    reportError('Impossible de retirer cet anime', err);
  }
}

/* ============================================================
   CONNEXION (propriétaire uniquement)
   ============================================================ */
async function applyAuthState(user){
  isAdmin = await DB.isAdmin(user);
  document.body.classList.toggle('is-admin', isAdmin);
  const btn = $('auth-btn');
  btn.textContent = user ? '🚪 Se déconnecter' : '🔑 Connexion';
  btn.title = user ? `Connecté : ${user.email}` : '';
  if(user && !isAdmin){
    showBanner('Ce compte est connecté mais n\'a pas les droits de modification (il n\'est pas dans la table « admins »).', 'error', 10000);
  }
}

function openModal(id){ $(id).classList.add('open'); }
function closeModal(id){ $(id).classList.remove('open'); }

$('auth-btn').addEventListener('click', async () => {
  const user = await DB.getUser();
  if(user){
    await DB.signOut();
    await applyAuthState(null);
    showBanner('Tu es déconnecté.', 'info', 3000);
  } else {
    $('login-error').style.display = 'none';
    openModal('login-overlay');
    $('login-email').focus();
  }
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const submit = $('login-submit');
  const errorEl = $('login-error');
  submit.disabled = true;
  try{
    const user = await DB.signIn($('login-email').value.trim(), $('login-password').value);
    $('login-password').value = '';
    await applyAuthState(user);
    closeModal('login-overlay');
    if(isAdmin) showBanner('Connecté — tu peux modifier ta collection.', 'success', 3000);
  } catch(err){
    errorEl.textContent = err.message;
    errorEl.style.display = 'block';
  } finally {
    submit.disabled = false;
  }
});

// Fermeture des modales : bouton ✕, clic sur le fond, touche Échap.
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => {
    if(btn.dataset.close === 'add-overlay') closeAddModal();
    else closeModal(btn.dataset.close);
  });
});
document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', (e) => {
    if(e.target !== overlay) return;
    if(overlay.id === 'add-overlay') closeAddModal();
    else closeModal(overlay.id);
  });
});
document.addEventListener('keydown', (e) => {
  if(e.key !== 'Escape') return;
  document.querySelectorAll('.modal-overlay.open').forEach(o => {
    if(o.id === 'add-overlay') closeAddModal();
    else closeModal(o.id);
  });
});

/* ============================================================
   NAVIGATION RAPIDE + ANIME AU HASARD
   ============================================================ */
function scrollToTop(){ window.scrollTo({ top: 0, behavior: 'smooth' }); }

const backToTopBtn = $('back-to-top-btn');
let scrollTicking = false;
window.addEventListener('scroll', () => {
  if(scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(() => {
    backToTopBtn.classList.toggle('visible', window.scrollY > 600);
    scrollTicking = false;
  });
}, { passive: true });

function highlightElement(el){
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('random-highlight');
  setTimeout(() => el.classList.remove('random-highlight'), 2200);
}

function pickRandom(selector){
  const items = document.querySelectorAll(selector);
  if(items.length) highlightElement(items[Math.floor(Math.random() * items.length)]);
}

/* ============================================================
   STATISTIQUES DU FOOTER
   Calculées sur toute la collection : on ne les refait que quand
   les données changent (pas à chaque frappe dans la recherche).
   ============================================================ */
function minutesToHHMM(totalMinutes){
  const minutes = Math.floor(totalMinutes % 60);
  const totalHours = Math.floor(totalMinutes / 60);
  return `${totalHours}h${String(minutes).padStart(2, '0')}`;
}

function renderFooterStats(){
  const totalEpisodes = animes.reduce((sum, a) => sum + (a.episodes || 0), 0);
  const totalFilms = animes.reduce((sum, a) => sum + (a.film || 0), 0);
  const totalSaisons = animes.reduce((sum, a) => sum + (a.saisons || 0), 0);

  $('stat-episodes').textContent = totalEpisodes;
  $('stat-films').textContent = totalFilms;
  $('stat-saisons').textContent = totalSaisons;
  $('stat-vf').textContent = animes.filter(a => a.langues.includes('vf')).length;
  $('stat-favoris').textContent = animes.filter(a => a.favori).length;

  const FILM_MINUTES = 90;
  const totalFilmMinutes = totalFilms * FILM_MINUTES;
  $('stats-time-body').innerHTML = [23, 24, 25].map(minPerEp => {
    const episodesMinutes = totalEpisodes * minPerEp;
    return `<tr>
      <td>${minPerEp} min</td>
      <td>${minutesToHHMM(episodesMinutes)}</td>
      <td>${minutesToHHMM(totalFilmMinutes)}</td>
      <td>${minutesToHHMM(episodesMinutes + totalFilmMinutes)}</td>
    </tr>`;
  }).join('');

  renderNoteDistribution();
  renderRankings();
}

// Les notes sont des entiers 0–10 (garanti par le formulaire et la base) ;
// on arrondit quand même par sécurité pour ne jamais casser les stats.
const noteOf = a => Math.min(10, Math.max(0, Math.round(Number(a.note) || 0)));

function renderNoteDistribution(){
  const counts = {};
  for(let n = 1; n <= 10; n++) counts[n] = 0;
  animes.forEach(a => { const n = noteOf(a); if(n >= 1) counts[n]++; });
  const maxCount = Math.max(1, ...Object.values(counts));

  const chart = $('stats-bar-chart');
  chart.replaceChildren();
  for(let n = 1; n <= 10; n++){
    const col = document.createElement('div');
    col.className = 'bar-chart-col';
    col.innerHTML = `
      <span class="bar-chart-count">${counts[n]}</span>
      <div class="bar-chart-bar"></div>
      <span class="bar-chart-label">${n}</span>
    `;
    col.querySelector('.bar-chart-bar').style.height = `${Math.round((counts[n] / maxCount) * 100)}%`;
    chart.appendChild(col);
  }

  const rows = [];
  for(let n = 10; n >= 1; n--) rows.push(`<tr><td>${n} / 10</td><td>${counts[n]}</td></tr>`);
  $('stats-note-body').innerHTML = rows.join('');
}

function groupBy(field){
  const map = new Map();
  animes.forEach(a => a[field].forEach(k => {
    if(!map.has(k)) map.set(k, []);
    map.get(k).push(a);
  }));
  return Array.from(map, ([name, list]) => {
    const distribution = new Array(11).fill(0); // index 0 = note 10, index 10 = note 0
    list.forEach(a => distribution[10 - noteOf(a)]++);
    return {
      name,
      count: list.length,
      avgNote: list.reduce((sum, a) => sum + noteOf(a), 0) / list.length,
      distribution
    };
  });
}

function renderRankings(){
  const studios = groupBy('studios');
  renderRankList('rank-studio-count', [...studios].sort((a, b) => b.count - a.count), s => `${s.count} anime`);
  renderRankList('rank-studio-avg', [...studios].sort((a, b) => b.avgNote - a.avgNote),
    s => `${s.avgNote.toFixed(2)} <span class="rank-sub">(${s.count})</span>`);
  // 10/10 d'abord, égalité départagée par le nombre de 9/10, puis 8/10, etc.
  const byTop = [...studios].sort((a, b) => {
    for(let i = 0; i < 11; i++){
      if(b.distribution[i] !== a.distribution[i]) return b.distribution[i] - a.distribution[i];
    }
    return 0;
  });
  renderRankList('rank-studio-top', byTop, s => {
    const topNote = s.distribution.findIndex(c => c > 0);
    return topNote === -1 ? '—' : `${s.distribution[topNote]}× ${10 - topNote}/10`;
  });

  const genres = groupBy('genres');
  renderRankList('rank-genre-count', [...genres].sort((a, b) => b.count - a.count), g => `${g.count} anime`);
  renderRankList('rank-genre-avg', [...genres].sort((a, b) => b.avgNote - a.avgNote),
    g => `${g.avgNote.toFixed(2)} <span class="rank-sub">(${g.count})</span>`);
}

// valueFn ne renvoie que des nombres + balises fixes ; le nom (studio /
// genre), lui, vient des données et est échappé.
function renderRankList(containerId, sorted, valueFn){
  $(containerId).innerHTML = sorted.map((s, i) => `
    <li>
      <span class="rank-name"><span class="rank-index">${i + 1}.</span>${escapeHtml(s.name)}</span>
      <span class="rank-value">${valueFn(s)}</span>
    </li>
  `).join('');
}

/* ============================================================
   BRANCHEMENT DES CONTRÔLES
   ============================================================ */
const applyFiltersDebounced = debounce(applyFilters, 150);

['search', 'studio-search', 'theme-search'].forEach(id => $(id).addEventListener('input', applyFiltersDebounced));
['sort', 'filter-langue', 'filter-statut', 'filter-visionnage'].forEach(id => $(id).addEventListener('change', applyFilters));
NUMERIC_KEYS.forEach(key => ['min', 'max', 'exact'].forEach(suffix => {
  $(`${key}-${suffix}`).addEventListener('input', applyFiltersDebounced);
}));

document.querySelectorAll('.mode-switch').forEach(sw => {
  sw.addEventListener('click', (e) => {
    const btn = e.target.closest('.mode-btn');
    if(btn) setMode(sw.dataset.key, btn.dataset.mode);
  });
});

$('genre-chips').addEventListener('change', (e) => {
  if(e.target.matches('input[type="checkbox"]')){
    e.target.closest('.genre-chip').classList.toggle('checked', e.target.checked);
    applyFilters();
  }
});

$('fav-toggle').addEventListener('click', () => {
  favOnly = !favOnly;
  $('fav-toggle').classList.toggle('active', favOnly);
  applyFilters();
});

$('compact-toggle-btn').addEventListener('click', () => {
  compactMode = !compactMode;
  $('compact-toggle-btn').classList.toggle('active', compactMode);
  grid.querySelectorAll('.card').forEach(c => c.classList.toggle('compact', compactMode));
});

$('reset-btn').addEventListener('click', resetAdvanced);
$('random-anime-btn').addEventListener('click', () => pickRandom('#grid .card'));
$('random-watchlist-btn').addEventListener('click', () => pickRandom('#watchlist-grid .watchlist-card'));
$('export-btn').addEventListener('click', exportData);
$('jump-watchlist-btn').addEventListener('click', () => $('watchlist-section').scrollIntoView({ behavior: 'smooth', block: 'start' }));
$('jump-top-btn').addEventListener('click', scrollToTop);
backToTopBtn.addEventListener('click', scrollToTop);
$('watchlist-filter-statut').addEventListener('change', renderWatchlist);

/* ============================================================
   CHARGEMENT
   ============================================================ */
async function init(){
  if(DB.configured && !DB.libLoaded){
    showBanner('La librairie Supabase (vendor/supabase.js) n\'a pas pu être chargée : affichage des données locales.', 'error');
  } else if(DB.mode === 'local'){
    showBanner('Mode local (lecture seule) : la base en ligne n\'est pas encore configurée dans config.js.', 'info', 8000);
  }

  try{
    [animes, watchlist] = await Promise.all([DB.loadAnimes(), DB.loadWatchlist()]);
  } catch(err){
    console.error(err);
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = `Impossible de charger la collection (${err.message}). Réessaie dans un instant.`;
    grid.replaceChildren(empty);
    countEl.textContent = 0;
    return;
  }

  // Règle : une VF implique toujours l'existence d'une VOSTFR.
  animes.forEach(a => {
    if(a.langues.includes('vf') && !a.langues.includes('vostfr')) a.langues.push('vostfr');
  });

  if(DB.mode === 'local'){
    normalizeIds(animes);
    normalizeIds(watchlist);
  }

  refreshAll();
  renderWatchlist();

  if(DB.mode === 'supabase'){
    $('auth-btn').classList.remove('is-hidden');
    await applyAuthState(await DB.getUser());
    // Session expirée ou déconnexion depuis un autre onglet.
    DB.onAuthChange(user => { applyAuthState(user); });
  }
}

init();
