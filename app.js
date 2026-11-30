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

// Affiche / masque via la classe is-hidden (le CSS fait le reste).
function show(el, visible){
  el.classList.toggle('is-hidden', !visible);
}

// Minuscules + sans accents : « Déesse » est trouvé en tapant « deesse ».
function norm(value){
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

// Pour comparer deux titres (détection des doublons) : on ne garde que
// les lettres et les chiffres.
function titleKey(value){
  return norm(value).replace(/[^a-z0-9]+/g, '');
}

function slug(value){
  return norm(value).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

let bannerTimer = null;
function showBanner(message, kind = 'info', autoHideMs = 0){
  const el = $('app-banner');
  el.textContent = message;
  el.className = `toast toast--${kind}`;
  clearTimeout(bannerTimer);
  if(autoHideMs) bannerTimer = setTimeout(hideBanner, autoHideMs);
}
function hideBanner(){
  $('app-banner').className = 'toast is-hidden';
}

const sortFr = (a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' });

/* ============================================================
   PRÉFÉRENCES MÉMORISÉES (format, tri, thème, onglet…)
   ============================================================ */
const PREFS_KEY = 'animatheque.prefs';
const prefs = (() => {
  try{ return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; }
  catch(err){ return {}; }
})();
function savePref(key, value){
  prefs[key] = value;
  try{ localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch(err){ /* navigation privée */ }
}

const VIEWS = ['grand', 'compact', 'petit', 'liste'];
let view = VIEWS.includes(prefs.view) ? prefs.view : 'compact';
let favOnly = false;
let visionnageFilter = 'tous';
let watchFilter = 'tous';
const flipped = new Set(); // id des cartes retournées (survit aux rafraîchissements)
const selected = new Set(); // id des fiches « À confirmer » cochées pour la validation en lot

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
  show($(`${key}-range-fields`), mode === 'plage');
  show($(`${key}-exact-fields`), mode === 'exact');
  if(apply) applyFilters();
}

function resetAdvanced(){
  $('filter-langue').value = 'tous';
  $('filter-statut').value = 'tous';
  $('filter-verif').value = 'tous';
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
  const previouslyChecked = new Set(
    Array.from(document.querySelectorAll('#genre-chips input:checked')).map(cb => cb.value)
  );

  const counts = new Map();
  animes.forEach(a => a.genres.forEach(g => counts.set(g, (counts.get(g) || 0) + 1)));

  $('genre-chips').replaceChildren(...Array.from(counts.keys()).sort(sortFr).map(g => {
    const label = document.createElement('label');
    label.className = 'genre-chip';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = g;
    input.checked = previouslyChecked.has(g);
    label.classList.toggle('checked', input.checked);
    const count = document.createElement('span');
    count.className = 'genre-count';
    count.textContent = counts.get(g);
    label.append(input, g, count);
    return label;
  }));
}

function rebuildAuxLists(){
  fillDatalist('studio-list', [...new Set(animes.flatMap(a => a.studios))]);
  fillDatalist('theme-list', [...new Set(animes.flatMap(a => a.themes))]);
  buildGenreChips();
}

/* ============================================================
   RENDU : carte, ligne de liste, panneau d'infos
   Cartes et lignes sont construites UNE fois puis gardées en cache :
   filtrer ou trier ne fait que réordonner des éléments existants.
   Quand une fiche change, l'objet `a` est remplacé dans `animes`,
   ce qui invalide automatiquement son cache.
   ============================================================ */
const grid = $('grid');
const countEl = $('count');
const cardCache = new Map(); // id -> { anime, el }
const rowCache = new Map();

const e = escapeHtml;
const VISIONNAGE_LABEL = { 'Terminé': 'Terminé', 'En Visionnage': 'En cours', 'Arrêté': 'Arrêté' };
const DIFFUSION_LABEL = { 'Terminé': 'Terminé', 'En Cours': 'En cours', 'Suite à venir': 'Suite à venir', 'Abandonné': 'Abandonné', 'Inconnu': 'Inconnu' };
const GROUPS = Verification.GROUPS;
const isWorkGroup = g => Verification.WORK_GROUPS.includes(g);
const dateFr = iso => iso ? new Date(iso).toLocaleDateString('fr-FR') : '';

// Pastille de vérification (mode admin) : seulement pour les 3 groupes de
// travail. Une fiche validée ou « Arrêté » n'a pas de pastille.
function verifBadge(a){
  const g = Verification.group(a);
  if(!isWorkGroup(g)) return '';
  const tip = GROUPS[g].label + (a.verifDetails?.ecarts?.length ? ' — ' + a.verifDetails.ecarts.join(' ') : '');
  return `<span class="verif-badge verif-${g} admin-only" title="${e(tip)}" aria-label="${e(GROUPS[g].label)}">${GROUPS[g].icon}</span>`;
}

// Case à cocher pour la validation en lot (fiches « À confirmer »).
function selectBtn(a){
  // Cochable dans les trois groupes de travail (Problème, À vérifier, À confirmer).
  if(!isWorkGroup(Verification.group(a))) return '';
  return `<button type="button" class="sel-btn admin-only" aria-pressed="${selected.has(a.id)}" title="Cocher pour « Valider la sélection »" aria-label="Sélectionner"></button>`;
}

function suiteTag(a){
  // « Arrêté » : plus de suivi des suites. « Suite à venir » le dit déjà.
  if(!a.suiteAnnoncee || Verification.isExcluded(a) || a.statutDiffusion === 'Suite à venir') return '';
  return '<span class="tag st-suite" title="Une suite est annoncée mais pas encore sortie">Suite annoncée</span>';
}

// Bloc "Vérification" du verso (admin) : ce qui a été comparé, les écarts,
// et le bouton « Valider » / « Pris en compte / Clore ».
function verifBlockHtml(a){
  const g = Verification.group(a);
  const d = a.verifDetails;
  if(g === 'arrete' || (g === 'non_verifie' && !d)) return '';
  const nbFiches = d?.nb_fiches ?? d?.saisons;
  const src = d?.source
    ? `${e(d.source)}${d.titre_source ? ` : « ${e(d.titre_source)} »` : ''} — ${d.nb_fiches !== undefined ? `${e(d.saisons)} saison${d.saisons > 1 ? 's' : ''} (${e(nbFiches)} fiche${nbFiches > 1 ? 's' : ''})` : `${e(nbFiches)} fiche${nbFiches > 1 ? 's' : ''}`}, ${e(d.episodes)} ép.${d.films ? `, ${e(d.films)} film${d.films > 1 ? 's' : ''}` : ''}`
    : (d ? 'Non trouvé sur MyAnimeList ni AniList' : '');
  let items = [], action = '', head;
  if(g === 'valide'){
    const c = a.verifCloture;
    head = `<b>Validé${c?.date ? ` le ${e(dateFr(c.date))}` : ''}</b>`;
    if(c?.ecarts?.length) items = c.ecarts.map(x => `<li class="verif-modif">${e(x)}</li>`);
  } else {
    head = isWorkGroup(g) ? `<span class="verif-badge verif-${g}">${GROUPS[g].icon}</span><b>${e(GROUPS[g].label)}</b>` : '<b>Non vérifié</b>';
    items = [...(d?.ecarts || []).map(x => `<li>${e(x)}</li>`),
      ...(d?.notes || []).map(x => `<li class="verif-note">${e(x)}</li>`),
      ...(d?.hors_franchise || []).map(x => `<li class="verif-modif">Non compté : ${e(x)}</li>`),
      ...(d?.modifs || []).map(x => `<li class="verif-modif">${e(x)}</li>`)];
    if(isWorkGroup(g)) action = `<button type="button" class="link-btn qe-full" title="Ouvrir le formulaire pour corriger, puis « Enregistrer et valider »">Corriger…</button>`
      + `<button type="button" class="btn btn-sm verif-validate verif-validate--${g}">${g === 'a_confirmer' ? '✓ Valider' : 'Pris en compte / Clore'}</button>`;
  }
  return `
    <div class="verif-block admin-only verif-${g}">
      <div class="verif-head">${head} <span>${e(src)}</span></div>
      ${items.length ? `<ul>${g === 'valide' ? '<li class="verif-modif verif-label">Écarts constatés à la clôture :</li>' : ''}${items.join('')}</ul>` : ''}
      ${action ? `<div class="verif-actions">${action}</div>` : ''}
    </div>`;
}

function coverImgHtml(url, extraClass = ''){
  const safe = safeUrl(url);
  if(!safe) return '';
  // referrerpolicy : certains sites (Nautiljon…) bloquent les images
  // affichées depuis un autre site quand ils voient d'où vient la demande.
  return `<img class="cover-img ${extraClass}" src="${e(safe)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
}

function langTags(a){
  return a.langues.map(l => l === 'vf'
    ? '<span class="tag lang-vf">VF</span>'
    : '<span class="tag">VOSTFR</span>').join('');
}

function statusTag(value, labels){
  return `<span class="tag st-${slug(value)}">${e(labels[value] || value)}</span>`;
}

function frontMeta(a){
  const parts = [];
  if(a.annee) parts.push(a.annee);
  if(a.episodes) parts.push(`${a.episodes} ép.`);
  if(a.film) parts.push(`${a.film} film${a.film > 1 ? 's' : ''}`);
  const dot = a.statutVisionnage !== 'Terminé'
    ? `<span class="status-dot st-${slug(a.statutVisionnage)}" title="${e(VISIONNAGE_LABEL[a.statutVisionnage])}"></span>` : '';
  return dot + e(parts.join(' · '));
}

function heartBtn(a){
  return `<button type="button" class="heart-btn ${a.favori ? 'active' : ''}" aria-pressed="${a.favori}" aria-label="Coup de cœur" title="Coup de cœur">${a.favori ? '♥' : '♡'}</button>`;
}

// Contenu "lecture" du panneau (verso des cartes + fenêtre de détail).
function panelViewHtml(a){
  const facts = [`<span class="fact fact-id" title="Ordre de visionnage">#${e(a.id)}</span>`];
  if(a.annee) facts.push(`<span class="fact"><b>${e(a.annee)}</b></span>`);
  facts.push(`<span class="fact"><b>${e(a.episodes)}</b> ép.</span>`);
  facts.push(`<span class="fact"><b>${e(a.saisons)}</b> saison${a.saisons > 1 ? 's' : ''}</span>`);
  if(a.film) facts.push(`<span class="fact"><b>${e(a.film)}</b> film${a.film > 1 ? 's' : ''}</span>`);

  return `
    <div class="panel-head">
      <h3>${e(a.titre)}</h3>
      ${a.titreOriginal ? `<p class="orig">${e(a.titreOriginal)}</p>` : ''}
      ${a.studios.length ? `<p class="studio">${e(a.studios.join(', '))}</p>` : ''}
    </div>
    <div class="facts">${facts.join('')}</div>
    <dl class="kv">
      ${a.genres.length ? `<dt>Genres</dt><dd class="wrap">${e(a.genres.join(', '))}</dd>` : ''}
      <dt>Diffusion</dt><dd>${statusTag(a.statutDiffusion, DIFFUSION_LABEL)}${suiteTag(a)}</dd>
      <dt>Visionnage</dt><dd>${statusTag(a.statutVisionnage, VISIONNAGE_LABEL)}</dd>
      <dt>Langue</dt><dd>${langTags(a)}</dd>
      ${a.themes.length ? `<dt class="themes-row">Thèmes</dt><dd class="themes-row wrap">${e(a.themes.join(', '))}</dd>` : ''}
    </dl>
    ${verifBlockHtml(a)}
    <div class="panel-foot">
      <div class="score">${e(a.note)}<small>/10</small></div>
      ${a.favori ? '<span class="score-heart" title="Coup de cœur">♥</span>' : ''}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm qe-open admin-only">Modifier</button>
    </div>`;
}

// Contenu "modification rapide" du panneau.
function panelEditHtml(a, d){
  const vis = ['Terminé', 'En Visionnage', 'Arrêté'].map(v =>
    `<button type="button" class="toggle" data-vis="${e(v)}" aria-pressed="${d.vis === v}">${e(VISIONNAGE_LABEL[v])}</button>`
  ).join('');
  return `
    <div class="quick-edit">
      <p class="qe-title">${e(a.titre)}</p>
      <div class="qe-row">
        <span class="qe-label">Ma note</span>
        <div class="stepper">
          <button type="button" data-step="-1" aria-label="Baisser la note">−</button>
          <output>${e(d.note)}<small>/10</small></output>
          <button type="button" data-step="1" aria-label="Monter la note">+</button>
        </div>
      </div>
      <div class="qe-row">
        <span class="qe-label">Visionnage</span>
        <div class="toggle-row">${vis}</div>
      </div>
      <div class="qe-row">
        <span class="qe-label">Options</span>
        <div class="toggle-row">
          <button type="button" class="toggle toggle-heart" data-flag="favori" aria-pressed="${d.favori}">♥ Coup de cœur</button>
          <button type="button" class="toggle" data-flag="vf" aria-pressed="${d.vf}">VF</button>
        </div>
      </div>
      <div class="qe-actions">
        <button type="button" class="btn btn-ghost btn-sm qe-cancel">Annuler</button>
        <button type="button" class="btn btn-primary btn-sm qe-save">Enregistrer</button>
      </div>
      <div class="qe-links">
        <button type="button" class="link-btn qe-full">Tout modifier…</button>
        <button type="button" class="link-btn link-btn--danger qe-delete">Supprimer</button>
      </div>
    </div>`;
}

function renderPanel(panel, a){
  if(panel.dataset.editing === '1'){
    const d = {
      note: Number(panel.dataset.note),
      vis: panel.dataset.vis,
      favori: panel.dataset.favori === 'true',
      vf: panel.dataset.vf === 'true'
    };
    panel.innerHTML = panelEditHtml(a, d);
  } else {
    panel.innerHTML = panelViewHtml(a);
  }
}

function buildCard(a){
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.id = a.id;
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', a.titre);

  const safeCover = safeUrl(a.coverImage);
  card.innerHTML = `
    <div class="card-inner">
      <div class="face front">
        ${coverImgHtml(a.coverImage)}
        <div class="front-top">
          <span class="front-badges">${selectBtn(a)}<span class="pill"><span class="star">★</span>${e(a.note)}</span>${verifBadge(a)}</span>
          ${heartBtn(a)}
        </div>
        <div class="front-info">
          <h3>${e(a.titre)}</h3>
          <div class="front-meta">${frontMeta(a)}</div>
        </div>
      </div>
      <div class="face back">
        ${safeCover ? `<img class="back-cover" src="${e(safeCover)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : ''}
        <div class="back-scroll"><div class="panel" data-id="${e(a.id)}"></div></div>
      </div>
    </div>
  `;
  renderPanel(card.querySelector('.panel'), a);
  return card;
}

function buildRow(a){
  const row = document.createElement('div');
  row.className = 'list-row';
  row.dataset.id = a.id;
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.innerHTML = `
    <div class="list-thumb">${coverImgHtml(a.coverImage)}</div>
    <div class="list-title">
      <strong>${e(a.titre)}</strong>
      <span>${e(a.titreOriginal || a.genres.join(', '))}</span>
    </div>
    <div class="list-cell col-studio">${e(a.studios.join(', '))}</div>
    <div class="list-cell num col-year">${e(a.annee ?? '—')}</div>
    <div class="list-cell num col-eps">${e(a.episodes)} ép.</div>
    <div class="list-cell col-status">${statusTag(a.statutVisionnage, VISIONNAGE_LABEL)}</div>
    <div class="list-score">${selectBtn(a)}${verifBadge(a)}${e(a.note)}<small>/10</small></div>
    ${heartBtn(a)}
  `;
  return row;
}

function getCached(cache, builder, a){
  const cached = cache.get(a.id);
  if(cached && cached.anime === a) return cached.el;
  const el = builder(a);
  cache.set(a.id, { anime: a, el });
  return el;
}

// Une carte déjà placée (ex. anime à plusieurs studios en tri par studio)
// est clonée : les clics marchent quand même grâce à la délégation.
function placeItem(frag, a, used){
  let el = view === 'liste' ? getCached(rowCache, buildRow, a) : getCached(cardCache, buildCard, a);
  if(used.has(el)) el = el.cloneNode(true);
  used.add(el);
  if(el.classList.contains('card')) el.classList.toggle('is-flipped', flipped.has(a.id));
  el.classList.toggle('is-selected', selected.has(a.id));
  const sel = el.querySelector('.sel-btn');
  if(sel) sel.setAttribute('aria-pressed', String(selected.has(a.id)));
  frag.appendChild(el);
}

function makeDivider(text, count){
  const divider = document.createElement('div');
  divider.className = 'group-divider';
  divider.innerHTML = '<span class="label"></span><span class="line"></span>';
  const label = divider.querySelector('.label');
  label.textContent = text;
  const small = document.createElement('small');
  small.textContent = count;
  label.appendChild(small);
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

const haystacks = new WeakMap();
function haystack(a){
  let h = haystacks.get(a);
  if(!h){
    h = norm([a.titre, a.titreOriginal || '', ...a.studios, ...a.genres, ...a.themes].join(' | '));
    haystacks.set(a, h);
  }
  return h;
}

function countAdvancedFilters(){
  let n = 0;
  if($('filter-langue').value !== 'tous') n++;
  if($('filter-statut').value !== 'tous') n++;
  if($('filter-verif').value !== 'tous') n++;
  if($('studio-search').value.trim()) n++;
  if($('theme-search').value.trim()) n++;
  n += NUMERIC_KEYS.filter(k => numericFilter(k)).length;
  if(document.querySelector('#genre-chips input:checked')) n++;
  return n;
}

function applyFilters(){
  const words = norm($('search').value.trim()).split(/\s+/).filter(Boolean);
  const langue = $('filter-langue').value;
  const statut = $('filter-statut').value;
  const verif = $('filter-verif').value;
  const sort = $('sort').value;
  const studioQuery = norm($('studio-search').value.trim());
  const themeQuery = norm($('theme-search').value.trim());
  const checkedGenres = Array.from(document.querySelectorAll('#genre-chips input:checked')).map(cb => cb.value);
  const numeric = NUMERIC_KEYS.map(k => [k, numericFilter(k)]).filter(([, f]) => f);

  let list = animes.filter(a => {
    if(favOnly && !a.favori) return false;
    if(visionnageFilter !== 'tous' && a.statutVisionnage !== visionnageFilter) return false;
    if(langue !== 'tous' && !a.langues.includes(langue)) return false;
    if(statut === 'suite'){ if(!a.suiteAnnoncee || Verification.isExcluded(a)) return false; }
    else if(statut !== 'tous' && a.statutDiffusion !== statut) return false;
    if(verif === 'travail'){ if(!isWorkGroup(Verification.group(a))) return false; }
    else if(verif !== 'tous' && Verification.group(a) !== verif) return false;
    if(studioQuery && !a.studios.some(s => norm(s).includes(studioQuery))) return false;
    if(themeQuery && !a.themes.some(t => norm(t).includes(themeQuery))) return false;
    if(checkedGenres.length && !a.genres.some(g => checkedGenres.includes(g))) return false;
    // chaque mot tapé doit apparaître quelque part (titre, studio, genre…)
    if(words.length && !words.every(w => haystack(a).includes(w))) return false;
    return numeric.every(([k, f]) => f(a[k]));
  });

  const frag = document.createDocumentFragment();
  const used = new Set();

  if(list.length === 0){
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = animes.length ? 'Aucun anime ne correspond à cette recherche.' : 'La collection est vide.';
    frag.appendChild(empty);
  } else if(sort === 'note-desc' || sort === 'note-asc'){
    const desc = sort === 'note-desc';
    list.sort((a, b) => (desc ? b.note - a.note : a.note - b.note) || a.id - b.id);
    renderGrouped(frag, used, list, a => a.note, v => `${v} / 10`);
  } else if(sort === 'annee-desc' || sort === 'annee-asc'){
    const desc = sort === 'annee-desc';
    const withYear = list.filter(a => a.annee !== null && a.annee !== undefined);
    const withoutYear = list.filter(a => a.annee === null || a.annee === undefined);
    withYear.sort((a, b) => (desc ? b.annee - a.annee : a.annee - b.annee) || a.id - b.id);
    renderGrouped(frag, used, [...withYear, ...withoutYear], a => a.annee ?? null, v => v === null ? 'Année inconnue' : `${v}`);
  } else if(sort === 'studio'){
    renderGroupedByStudio(frag, used, list);
  } else if(sort === 'verif' && isAdmin){
    // Problème, puis À vérifier, puis À confirmer (puis le reste).
    const order = a => GROUPS[Verification.group(a)].order;
    list.sort((a, b) => order(a) - order(b) || a.id - b.id);
    renderGrouped(frag, used, list, a => Verification.group(a), g => GROUPS[g].label);
  } else {
    if(sort === 'titre') list.sort((a, b) => sortFr(a.titre, b.titre));
    else if(sort === 'id-desc') list.sort((a, b) => b.id - a.id);
    else list.sort((a, b) => a.id - b.id);
    list.forEach(a => placeItem(frag, a, used));
  }

  grid.dataset.view = view;
  grid.replaceChildren(frag);
  countEl.textContent = list.length;
  $('count-label').textContent = list.length === animes.length
    ? 'anime dans la collection'
    : `anime affiché${list.length > 1 ? 's' : ''} sur ${animes.length}`;

  updateSelectBar(list);
  syncVerifBar();

  const nAdv = countAdvancedFilters();
  $('filters-count').textContent = nAdv;
  $('filters-count').classList.toggle('is-hidden', nAdv === 0);
}

function renderGroups(frag, used, groups){
  groups.forEach(g => {
    frag.appendChild(makeDivider(g.label, g.items.length));
    g.items.forEach(a => placeItem(frag, a, used));
  });
}

// Une section par studio. Un anime avec plusieurs studios apparaît dans
// chacune des sections correspondantes, triées par note décroissante.
function renderGroupedByStudio(frag, used, list){
  const byStudio = new Map();
  list.forEach(a => (a.studios.length ? a.studios : ['Studio inconnu']).forEach(s => {
    if(!byStudio.has(s)) byStudio.set(s, []);
    byStudio.get(s).push(a);
  }));
  renderGroups(frag, used, Array.from(byStudio.keys()).sort(sortFr).map(studio => ({
    label: studio,
    items: byStudio.get(studio).slice().sort((a, b) => b.note - a.note)
  })));
}

function renderGrouped(frag, used, list, groupKeyFn, labelFn){
  const groups = [];
  list.forEach(a => {
    const k = groupKeyFn(a);
    const last = groups[groups.length - 1];
    if(last && last.key === k) last.items.push(a);
    else groups.push({ key: k, label: labelFn(k), items: [a] });
  });
  renderGroups(frag, used, groups);
}

/* ============================================================
   INTERACTIONS SUR LES CARTES (délégation d'événements : un seul
   écouteur pour toute la page)
   ============================================================ */
function animeById(id){ return animes.find(x => x.id === id); }

function setFlipped(id, on){
  if(on) flipped.add(id); else flipped.delete(id);
  grid.querySelectorAll(`.card[data-id="${id}"]`).forEach(c => c.classList.toggle('is-flipped', on));
}

// Clic "principal" sur une carte ou une ligne : retourne la carte (grand
// et compact) ou ouvre la fenêtre de détail (petit format et liste).
function activateItem(el){
  const id = Number(el.dataset.id);
  if(el.classList.contains('card') && (view === 'grand' || view === 'compact')){
    const panel = el.querySelector('.panel');
    if(flipped.has(id) && panel && panel.dataset.editing === '1') return;
    setFlipped(id, !flipped.has(id));
  } else {
    openDetail(id);
  }
}

document.addEventListener('click', (ev) => {
  const t = ev.target;

  // Case de sélection (validation en lot)
  const sel = t.closest('.sel-btn');
  if(sel){
    const host = sel.closest('[data-id]');
    if(host){ ev.stopPropagation(); toggleSelected(Number(host.dataset.id)); }
    return;
  }

  // Cœur sur le recto ou la ligne de liste
  const heart = t.closest('.heart-btn');
  if(heart){
    const host = heart.closest('[data-id]');
    if(host){ ev.stopPropagation(); toggleFavori(Number(host.dataset.id)); }
    return;
  }

  // Actions du panneau (verso / détail)
  const panel = t.closest('.panel');
  if(panel && handlePanelClick(panel, t)) return;

  // Clic sur la carte elle-même
  const item = t.closest('#grid .card, #grid .list-row');
  if(item && !t.closest('.quick-edit')) activateItem(item);
});

grid.addEventListener('keydown', (ev) => {
  if(ev.key !== 'Enter' && ev.key !== ' ') return;
  const item = ev.target.closest('.card, .list-row');
  if(!item || ev.target !== item) return;
  ev.preventDefault();
  activateItem(item);
});

/* ---------- Modification rapide depuis le verso ---------- */
function panelsFor(id){
  return document.querySelectorAll(`.panel[data-id="${id}"]`);
}

function openQuickEdit(panel, a){
  if(!isAdmin) return;
  Object.assign(panel.dataset, {
    editing: '1',
    note: a.note,
    vis: a.statutVisionnage,
    favori: String(a.favori),
    vf: String(a.langues.includes('vf'))
  });
  renderPanel(panel, a);
}

function closeQuickEdit(panel, a){
  panel.dataset.editing = '0';
  renderPanel(panel, a);
}

// Renvoie true si le clic a été traité (et ne doit donc pas retourner la carte).
function handlePanelClick(panel, t){
  const id = Number(panel.dataset.id);
  const a = animeById(id);
  if(!a) return false;
  const btn = t.closest('button');
  if(!btn) return panel.dataset.editing === '1';

  if(btn.classList.contains('verif-validate')){ validateAnimes([id]); return true; }
  if(btn.classList.contains('qe-open')){ openQuickEdit(panel, a); return true; }
  if(btn.classList.contains('qe-cancel')){ closeQuickEdit(panel, a); return true; }
  if(btn.classList.contains('qe-save')){ saveQuickEdit(panel, a); return true; }
  if(btn.classList.contains('qe-full')){ closeQuickEdit(panel, a); closeModal('detail-overlay'); openEditModal(id); return true; }
  if(btn.classList.contains('qe-delete')){ deleteAnime(id); return true; }
  if(btn.dataset.step){
    panel.dataset.note = Math.min(10, Math.max(0, Number(panel.dataset.note) + Number(btn.dataset.step)));
    panel.querySelector('.stepper output').innerHTML = `${e(panel.dataset.note)}<small>/10</small>`;
    return true;
  }
  if(btn.dataset.vis){
    panel.dataset.vis = btn.dataset.vis;
    panel.querySelectorAll('[data-vis]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    return true;
  }
  if(btn.dataset.flag){
    const key = btn.dataset.flag;
    const next = panel.dataset[key] !== 'true';
    panel.dataset[key] = String(next);
    btn.setAttribute('aria-pressed', String(next));
    return true;
  }
  return true;
}

async function saveQuickEdit(panel, a){
  if(!isAdmin) return;
  const vf = panel.dataset.vf === 'true';
  const changes = {
    note: Number(panel.dataset.note),
    statutVisionnage: panel.dataset.vis,
    favori: panel.dataset.favori === 'true',
    langues: vf ? ['vf', 'vostfr'] : ['vostfr']
  };
  const saveBtn = panel.querySelector('.qe-save');
  if(saveBtn) saveBtn.disabled = true;
  try{
    const updated = await DB.patchAnime(a.id, changes);
    replaceAnime(updated);
    panelsFor(a.id).forEach(p => { p.dataset.editing = '0'; });
    refreshAll();
    refreshDetail(a.id);
    showBanner(`« ${a.titre} » mis à jour.`, 'success', 2500);
  } catch(err){
    if(saveBtn) saveBtn.disabled = false;
    reportError('Enregistrement impossible', err);
  }
}

// Image morte ou bloquée : on la retire, le fond de secours reste visible.
// `error` ne remonte pas, d'où la capture (true).
document.addEventListener('error', (ev) => {
  if(ev.target.tagName === 'IMG' && ev.target.closest('.card, .list-row, .watch-card, .detail')) ev.target.remove();
}, true);

/* ============================================================
   FENÊTRE DE DÉTAIL (petit format et liste)
   ============================================================ */
let detailId = null;

function openDetail(id){
  const a = animeById(id);
  if(!a) return;
  detailId = id;
  const body = $('detail-body');
  body.innerHTML = `
    <div class="detail">
      <div class="detail-cover">${coverImgHtml(a.coverImage)}</div>
      <div class="panel" data-id="${e(a.id)}"></div>
    </div>`;
  renderPanel(body.querySelector('.panel'), a);
  openModal('detail-overlay');
}

function refreshDetail(id){
  if(detailId === id && $('detail-overlay').classList.contains('open')){
    const a = animeById(id);
    if(a) openDetail(id); else closeModal('detail-overlay');
  }
}

/* ============================================================
   MISE À JOUR DES DONNÉES (en ligne, via Supabase)
   ============================================================ */
function replaceAnime(updated){
  const i = animes.findIndex(a => a.id === updated.id);
  if(i === -1) animes.push(updated);
  else animes[i] = updated;
}

// Après chaque changement de données : listes, cartes, compteurs, stats.
function refreshAll(){
  rebuildAuxLists();
  applyFilters();
  updateCounts();
  renderFooterStats();
}

// Compteur par groupe (mode admin) : « 12 problèmes · 48 à vérifier · 210 à confirmer ».
// Un clic sur un groupe applique le filtre correspondant.
function updateVerifCounts(){
  const n = { tous: animes.length };
  animes.forEach(a => {
    const g = Verification.group(a);
    n[g] = (n[g] || 0) + 1;
    if(isWorkGroup(g)) n.travail = (n.travail || 0) + 1;
  });
  document.querySelectorAll('#verif-seg .seg').forEach(seg => {
    let c = seg.querySelector('.seg-count');
    if(!c){ c = document.createElement('span'); c.className = 'seg-count'; seg.appendChild(c); }
    c.textContent = n[seg.dataset.value] || 0;
  });
  $('suite-count').textContent = animes.filter(a => a.suiteAnnoncee && !Verification.isExcluded(a)).length;
}

// La barre « Vérification » et le menu des filtres avancés restent synchronisés.
function syncVerifBar(){
  const v = $('filter-verif').value;
  document.querySelectorAll('#verif-seg .seg').forEach(s => s.classList.toggle('active', s.dataset.value === v));
  $('suite-toggle').setAttribute('aria-pressed', String($('filter-statut').value === 'suite'));
}

function updateCounts(){
  updateVerifCounts();
  $('tab-count-collection').textContent = animes.length;
  $('tab-count-watchlist').textContent = watchlist.length;
  const byVis = { tous: animes.length };
  animes.forEach(a => { byVis[a.statutVisionnage] = (byVis[a.statutVisionnage] || 0) + 1; });
  document.querySelectorAll('#visionnage-seg .seg').forEach(seg => {
    let c = seg.querySelector('.seg-count');
    if(!c){ c = document.createElement('span'); c.className = 'seg-count'; seg.appendChild(c); }
    c.textContent = byVis[seg.dataset.value] || 0;
  });
}

function reportError(action, err){
  console.error(action, err);
  showBanner(`${action} : ${err.message}`, 'error', 8000);
}

async function toggleFavori(id){
  if(!isAdmin) return;
  const a = animeById(id);
  if(!a) return;
  // Affichage immédiat, puis annulation si la base refuse.
  const previous = a;
  replaceAnime({ ...a, favori: !a.favori });
  refreshAll();
  try{
    replaceAnime(await DB.setFavori(id, !previous.favori));
    refreshAll();
    refreshDetail(id);
  } catch(err){
    replaceAnime(previous);
    refreshAll();
    reportError('Impossible de modifier le coup de cœur', err);
  }
}

async function deleteAnime(id){
  if(!isAdmin) return false;
  const a = animeById(id);
  if(!a) return false;
  if(!confirm(`Supprimer « ${a.titre} » de ta collection ?\n\nCette action est définitive.`)) return false;
  try{
    await DB.deleteAnime(id);
    animes = animes.filter(x => x.id !== id);
    cardCache.delete(id);
    rowCache.delete(id);
    flipped.delete(id);
    closeModal('detail-overlay');
    refreshAll();
    showBanner(`« ${a.titre} » a été supprimé.`, 'success', 4000);
    return true;
  } catch(err){
    reportError('Suppression impossible', err);
    return false;
  }
}

/* ============================================================
   VALIDATION : « Valider », « Pris en compte / Clore », validation en lot
   Les trois font la même chose : la fiche passe en « Validé », avec la
   date et les écarts constatés à ce moment-là (colonne verif_cloture).
   ============================================================ */
async function validateAnimes(ids){
  if(!isAdmin || !ids.length) return;
  const todo = ids.map(animeById).filter(a => a && isWorkGroup(Verification.group(a)));
  let done = 0;
  const errors = [];
  // Par paquets de 8 pour ne pas surcharger la base.
  for(let i = 0; i < todo.length; i += 8){
    await Promise.all(todo.slice(i, i + 8).map(async a => {
      try{
        replaceAnime(await DB.patchAnime(a.id, Verification.closePatch(a)));
        selected.delete(a.id);
        done++;
      } catch(err){ errors.push(err); }
    }));
  }
  refreshAll();
  todo.forEach(a => refreshDetail(a.id));
  if(errors.length) reportError(`${done} fiche${done > 1 ? 's' : ''} validée${done > 1 ? 's' : ''}, ${errors.length} en échec`, errors[0]);
  else showBanner(done === 1 ? `« ${todo[0].titre} » validé.` : `${done} fiches validées.`, 'success', 3000);
}

function toggleSelected(id){
  if(selected.has(id)) selected.delete(id); else selected.add(id);
  document.querySelectorAll(`#grid [data-id="${id}"]`).forEach(el => {
    el.classList.toggle('is-selected', selected.has(id));
    const b = el.querySelector('.sel-btn');
    if(b) b.setAttribute('aria-pressed', String(selected.has(id)));
  });
  updateSelectBar();
}

// Barre « Valider la sélection » : visible dès qu'une fiche est cochée,
// ou quand le filtre « À confirmer » est actif.
let lastVisible = [];
function updateSelectBar(visible = lastVisible){
  lastVisible = visible;
  // Une fiche validée (ou passée « Arrêté ») sort de la sélection.
  [...selected].forEach(id => { const a = animeById(id); if(!a || !isWorkGroup(Verification.group(a))) selected.delete(id); });
  const n = selected.size;
  $('select-count').textContent = `${n} sélectionnée${n > 1 ? 's' : ''}`;
  $('select-validate-btn').disabled = n === 0;
  const f = $('filter-verif').value;
  show($('select-bar'), isAdmin && (n > 0 || f === 'travail' || isWorkGroup(f)));
}

function selectAllVisible(){
  lastVisible.filter(a => Verification.group(a) === 'a_confirmer').forEach(a => selected.add(a.id));
  applyFilters();
}

/* ============================================================
   SAUVEGARDE (export JSON de toute la base)
   ============================================================ */
function exportData(){
  const payload = { exportedAt: new Date().toISOString(), animes, watchlist };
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
   SÉCURITÉ SUR LES IDENTIFIANTS (mode local uniquement)
   ============================================================ */
function normalizeIds(list){
  const seen = new Set();
  let nextFreeId = list.reduce((max, a) => (typeof a.id === 'number' && a.id > max) ? a.id : max, 0) + 1;
  list.forEach(a => {
    if(typeof a.id !== 'number' || seen.has(a.id)){
      console.warn(`Fiche "${a.titre}" : id manquant ou en double, nouvel id ${nextFreeId}.`);
      a.id = nextFreeId++;
    }
    seen.add(a.id);
  });
}

/* ============================================================
   LISTE "À VOIR"
   ============================================================ */
const watchlistGrid = $('watchlist-grid');
const WATCH_STATUTS = ['À voir', 'En cours', 'À venir'];
const WATCH_LABEL = { 'À voir': 'À voir', 'En cours': 'En diffusion', 'À venir': 'À venir' };

function renderWatchlist(){
  watchlistGrid.dataset.view = view === 'liste' ? 'compact' : view;
  const filtered = watchFilter === 'tous' ? watchlist : watchlist.filter(w => (w.statut || 'À voir') === watchFilter);
  $('watch-count').textContent = filtered.length;
  updateCounts();

  document.querySelectorAll('#watch-seg .seg').forEach(seg => {
    let c = seg.querySelector('.seg-count');
    if(!c){ c = document.createElement('span'); c.className = 'seg-count'; seg.appendChild(c); }
    c.textContent = seg.dataset.value === 'tous' ? watchlist.length : watchlist.filter(w => w.statut === seg.dataset.value).length;
  });

  if(filtered.length === 0){
    const p = document.createElement('div');
    p.className = 'empty';
    p.textContent = watchlist.length === 0
      ? 'Rien pour l\'instant — ajoute un anime que tu comptes regarder.'
      : 'Aucun anime avec ce statut.';
    watchlistGrid.replaceChildren(p);
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach(w => {
    const statut = w.statut || 'À voir';
    const card = document.createElement('div');
    card.className = 'watch-card';
    card.dataset.wid = w.id;
    card.innerHTML = `
      <div class="watch-cover">
        ${coverImgHtml(w.coverImage)}
        <div class="front-top">
          <button type="button" class="pill watch-status ws-${slug(statut)}" title="${isAdmin ? 'Cliquer pour changer le statut' : ''}">${e(WATCH_LABEL[statut] || statut)}</button>
          <button type="button" class="watch-delete admin-only" title="Retirer de la liste" aria-label="Retirer de la liste">✕</button>
        </div>
        <h3>${e(w.titre)}</h3>
      </div>
      <button type="button" class="watch-seen admin-only">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>J'ai vu
      </button>
    `;
    frag.appendChild(card);
  });
  watchlistGrid.replaceChildren(frag);
}

watchlistGrid.addEventListener('click', (ev) => {
  const card = ev.target.closest('.watch-card');
  if(!card) return;
  const id = Number(card.dataset.wid);
  if(ev.target.closest('.watch-delete')) deleteFromWatchlist(id);
  else if(ev.target.closest('.watch-seen')) openPromoteModal(id);
  else if(ev.target.closest('.watch-status')) cycleWatchStatus(id);
});

async function cycleWatchStatus(id){
  if(!isAdmin) return;
  const w = watchlist.find(x => x.id === id);
  if(!w) return;
  const next = WATCH_STATUTS[(WATCH_STATUTS.indexOf(w.statut) + 1) % WATCH_STATUTS.length];
  const previous = { ...w };
  w.statut = next;
  renderWatchlist();
  try{
    const updated = await DB.updateWatch(id, { statut: next });
    Object.assign(w, updated);
    renderWatchlist();
  } catch(err){
    Object.assign(w, previous);
    renderWatchlist();
    reportError('Impossible de changer le statut', err);
  }
}

async function deleteFromWatchlist(id){
  if(!isAdmin) return;
  const w = watchlist.find(x => x.id === id);
  if(!w) return;
  if(!confirm(`Retirer « ${w.titre} » de la liste « À voir » ?`)) return;
  try{
    await DB.deleteWatch(id);
    watchlist = watchlist.filter(x => x.id !== id);
    renderWatchlist();
    showBanner(`« ${w.titre} » retiré de « À voir ».`, 'success', 3000);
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
  // Tri « Vérification » : réservé au mode admin.
  document.querySelectorAll('#sort .admin-option').forEach(o => { o.disabled = !isAdmin; o.hidden = !isAdmin; });
  if(isAdmin && prefs.sort === 'verif') $('sort').value = 'verif';
  if(!isAdmin && $('sort').value === 'verif') $('sort').value = 'id';
  if(!isAdmin) selected.clear();
  applyFilters();
  const btn = $('auth-btn');
  btn.textContent = user ? 'Se déconnecter' : 'Connexion';
  btn.title = user ? `Connecté : ${user.email}` : '';
  if(user && !isAdmin){
    showBanner('Ce compte est connecté mais n\'a pas les droits de modification.', 'error', 10000);
  }
  // Les panneaux en cours de modification n'ont plus de sens si on se déconnecte.
  if(!isAdmin) document.querySelectorAll('.panel[data-editing="1"]').forEach(p => {
    const a = animeById(Number(p.dataset.id));
    if(a) closeQuickEdit(p, a);
  });
  renderWatchlist();
}

function openModal(id){ $(id).classList.add('open'); document.body.style.overflow = 'hidden'; }
function closeModal(id){
  $(id).classList.remove('open');
  if(!document.querySelector('.modal-overlay.open')) document.body.style.overflow = '';
}

$('auth-btn').addEventListener('click', async () => {
  const user = await DB.getUser();
  if(user){
    await DB.signOut();
    await applyAuthState(null);
    showBanner('Tu es déconnecté.', 'info', 3000);
  } else {
    $('login-error').classList.add('is-hidden');
    openModal('login-overlay');
    $('login-email').focus();
  }
});

$('login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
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
    errorEl.classList.remove('is-hidden');
  } finally {
    submit.disabled = false;
  }
});

// Fermeture des modales : bouton ✕, clic sur le fond, touche Échap.
function closeAny(id){
  if(id === 'add-overlay') closeAddModal();
  else closeModal(id);
}
document.querySelectorAll('[data-close]').forEach(btn => {
  btn.addEventListener('click', () => closeAny(btn.dataset.close));
});
document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('mousedown', (ev) => {
    if(ev.target === overlay) overlay.dataset.downOnBackdrop = '1';
  });
  overlay.addEventListener('click', (ev) => {
    // On ne ferme que si le clic a commencé ET fini sur le fond
    // (évite de fermer en sélectionnant du texte dans un champ).
    if(ev.target === overlay && overlay.dataset.downOnBackdrop === '1') closeAny(overlay.id);
    overlay.dataset.downOnBackdrop = '';
  });
});
document.addEventListener('keydown', (ev) => {
  if(ev.key === 'Escape'){
    const open = document.querySelectorAll('.modal-overlay.open');
    if(open.length){ open.forEach(o => closeAny(o.id)); return; }
    // Échap sur une carte retournée : on la remet à l'endroit.
    const card = document.activeElement && document.activeElement.closest && document.activeElement.closest('.card');
    if(card) setFlipped(Number(card.dataset.id), false);
    return;
  }
  // « / » pour aller dans la recherche
  if(ev.key === '/' && !ev.target.closest('input, textarea, select, [contenteditable]')){
    ev.preventDefault();
    $('search').focus();
  }
});

/* ============================================================
   NAVIGATION : onglets, formats, thème, hasard
   ============================================================ */
function scrollToTop(){ window.scrollTo({ top: 0, behavior: 'smooth' }); }

let currentTab = prefs.tab === 'watchlist' ? 'watchlist' : 'collection';
function setTab(tab){
  currentTab = tab;
  savePref('tab', tab);
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  $('view-collection').classList.toggle('is-hidden', tab !== 'collection');
  $('view-watchlist').classList.toggle('is-hidden', tab !== 'watchlist');
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  if(t.dataset.tab !== currentTab){ setTab(t.dataset.tab); window.scrollTo({ top: 0 }); }
}));

function setView(v){
  view = v;
  savePref('view', v);
  document.querySelectorAll('#view-switch .seg').forEach(s => s.classList.toggle('active', s.dataset.view === v));
  applyFilters();
  renderWatchlist();
}
$('view-switch').addEventListener('click', (ev) => {
  const s = ev.target.closest('.seg');
  if(s && s.dataset.view !== view) setView(s.dataset.view);
});

function setTheme(theme){
  document.documentElement.setAttribute('data-theme', theme);
  savePref('theme', theme);
}
$('theme-toggle').addEventListener('click', () => {
  setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
});

function bindSegmented(id, onChange){
  $(id).addEventListener('click', (ev) => {
    const s = ev.target.closest('.seg');
    if(!s) return;
    $(id).querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x === s));
    onChange(s.dataset.value);
  });
}
bindSegmented('visionnage-seg', v => { visionnageFilter = v; applyFilters(); });
bindSegmented('watch-seg', v => { watchFilter = v; renderWatchlist(); });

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
  setTimeout(() => el.classList.remove('random-highlight'), 2400);
}

function pickRandom(selector){
  const items = document.querySelectorAll(selector);
  if(!items.length) return;
  const el = items[Math.floor(Math.random() * items.length)];
  highlightElement(el);
  if(el.matches('#grid .list-row, #grid[data-view="petit"] .card')) setTimeout(() => openDetail(Number(el.dataset.id)), 450);
}

/* ============================================================
   STATISTIQUES DU BAS DE PAGE (inchangées)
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
const applyFiltersDebounced = debounce(applyFilters, 120);

['search', 'studio-search', 'theme-search'].forEach(id => $(id).addEventListener('input', applyFiltersDebounced));
['filter-langue', 'filter-statut', 'filter-verif'].forEach(id => $(id).addEventListener('change', applyFilters));
$('sort').addEventListener('change', () => { savePref('sort', $('sort').value); applyFilters(); });
NUMERIC_KEYS.forEach(key => ['min', 'max', 'exact'].forEach(suffix => {
  $(`${key}-${suffix}`).addEventListener('input', applyFiltersDebounced);
}));

document.querySelectorAll('.mode-switch').forEach(sw => {
  sw.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.mode-btn');
    if(btn) setMode(sw.dataset.key, btn.dataset.mode);
  });
});

$('genre-chips').addEventListener('change', (ev) => {
  if(ev.target.matches('input[type="checkbox"]')){
    ev.target.closest('.genre-chip').classList.toggle('checked', ev.target.checked);
    applyFilters();
  }
});

$('fav-toggle').addEventListener('click', () => {
  favOnly = !favOnly;
  $('fav-toggle').setAttribute('aria-pressed', String(favOnly));
  applyFilters();
});

$('filters-btn').addEventListener('click', () => {
  const panel = $('filters-panel');
  const open = panel.classList.contains('is-hidden');
  panel.classList.toggle('is-hidden', !open);
  $('filters-btn').setAttribute('aria-expanded', String(open));
});

$('reset-btn').addEventListener('click', resetAdvanced);
$('verif-seg').addEventListener('click', (ev) => {
  const b = ev.target.closest('.seg');
  if(!b) return;
  $('filter-verif').value = b.dataset.value;
  applyFilters();
});
$('suite-toggle').addEventListener('click', () => {
  $('filter-statut').value = $('filter-statut').value === 'suite' ? 'tous' : 'suite';
  applyFilters();
});
$('select-all-btn').addEventListener('click', selectAllVisible);
$('select-none-btn').addEventListener('click', () => { selected.clear(); applyFilters(); });
$('select-validate-btn').addEventListener('click', () => validateAnimes([...selected]));
$('random-anime-btn').addEventListener('click', () => pickRandom('#grid .card, #grid .list-row'));
$('random-watchlist-btn').addEventListener('click', () => pickRandom('#watchlist-grid .watch-card'));
$('export-btn').addEventListener('click', exportData);
$('brand-link').addEventListener('click', (ev) => { ev.preventDefault(); scrollToTop(); });
backToTopBtn.addEventListener('click', scrollToTop);

/* ============================================================
   CHARGEMENT
   ============================================================ */
async function init(){
  // Préférences mémorisées
  if(prefs.sort && $('sort').querySelector(`option[value="${CSS.escape(prefs.sort)}"]`)) $('sort').value = prefs.sort;
  document.querySelectorAll('#view-switch .seg').forEach(s => s.classList.toggle('active', s.dataset.view === view));
  grid.dataset.view = view;
  setTab(currentTab);

  if(DB.configured && !DB.libLoaded){
    showBanner('La librairie Supabase n\'a pas pu être chargée : affichage des données locales.', 'error');
  } else if(DB.mode === 'local'){
    showBanner('Mode local (lecture seule) : la base en ligne n\'est pas configurée dans config.js.', 'info', 6000);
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
