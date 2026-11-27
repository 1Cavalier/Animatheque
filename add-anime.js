'use strict';

/* ============================================================
   AJOUTER / MODIFIER UN ANIME (recherche MyAnimeList via l'API
   publique Jikan, ou saisie manuelle)
   Doc Jikan : https://docs.api.jikan.moe/
   ============================================================ */
let pendingAnime = null;
let editingId = null;            // null = ajout ; sinon id de la fiche modifiée
let promotingWatchlistId = null; // id de l'entrée "À voir" en train de passer dans la collection
let duplicateAcknowledged = false;
let saving = false;
let prefillToken = 0;            // annule un pré-remplissage devenu inutile

/* ---------- Doublons ---------- */
function findInCollection(...titles){
  const keys = titles.filter(Boolean).map(titleKey).filter(Boolean);
  if(!keys.length) return null;
  return animes.find(a => a.id !== editingId &&
    (keys.includes(titleKey(a.titre)) || (a.titreOriginal && keys.includes(titleKey(a.titreOriginal))))) || null;
}

function findInWatchlist(...titles){
  const keys = titles.filter(Boolean).map(titleKey).filter(Boolean);
  if(!keys.length) return null;
  return watchlist.find(w => keys.includes(titleKey(w.titre))) || null;
}

/* ---------- Ouverture des différentes variantes du formulaire ---------- */
function openAddModal(){
  if(!isAdmin) return;
  editingId = null;
  promotingWatchlistId = null;
  openModal('add-overlay');
  show($('add-step-search'), true);
  show($('add-step-form'), false);
  $('mal-search-input').value = '';
  $('mal-results').replaceChildren();
  $('mal-search-input').focus();
}

function openFormModal({ title, sub, confirmLabel, backLabel, data, canDelete = false }){
  openModal('add-overlay');
  show($('add-step-search'), false);
  show($('add-step-form'), true);
  $('form-error').classList.add('is-hidden');
  $('prefill-status').classList.add('is-hidden');
  duplicateAcknowledged = false;
  prefillToken++;
  fillForm(data);
  $('add-step-title').textContent = title;
  $('add-step-sub').textContent = sub;
  $('confirm-btn-label').textContent = confirmLabel;
  $('back-link-label').textContent = backLabel;
  $('form-delete-btn').classList.toggle('is-hidden', !canDelete);
}

// "Tout modifier…" depuis le verso d'une carte.
function openEditModal(id){
  if(!isAdmin) return;
  const a = animes.find(x => x.id === id);
  if(!a) return;
  editingId = id;
  promotingWatchlistId = null;
  pendingAnime = null;
  openFormModal({
    title: 'Modifier la fiche',
    sub: `Mets à jour les informations de « ${a.titre} ».`,
    confirmLabel: 'Enregistrer',
    backLabel: '← Annuler',
    data: a,
    canDelete: true
  });
}

// Bouton "J'ai vu" de la liste "À voir" : le formulaire est pré-rempli
// avec ce qu'on sait, puis complété automatiquement depuis MyAnimeList.
function openPromoteModal(watchlistId){
  if(!isAdmin) return;
  const w = watchlist.find(x => x.id === watchlistId);
  if(!w) return;
  editingId = null;
  promotingWatchlistId = watchlistId;
  pendingAnime = null;
  openFormModal({
    title: 'Ajouter à ma collection',
    sub: `Mets ta note pour « ${w.titre} ». Il passera de « À voir » à ta collection.`,
    confirmLabel: 'Ajouter à ma collection',
    backLabel: '← Annuler',
    data: { titre: w.titre, coverImage: w.coverImage, statutVisionnage: 'Terminé' }
  });
  $('form-note').focus();
  prefillFromMal(w);
}

function closeAddModal(){
  closeModal('add-overlay');
  editingId = null;
  promotingWatchlistId = null;
  prefillToken++;
}

/* ---------- MyAnimeList (Jikan) ---------- */
function mapMalStatus(status){
  if(status === 'Finished Airing') return 'Terminé';
  if(status === 'Currently Airing') return 'En Cours';
  return 'Inconnu';
}

async function fetchMALWithRetry(url, attempt = 1){
  const res = await fetch(url);
  if(!res.ok){
    // 429 = trop de requêtes, 5xx = souci côté Jikan : on retente une fois après une pause
    if((res.status === 429 || res.status >= 500) && attempt < 2){
      await new Promise(resolve => setTimeout(resolve, 1500));
      return fetchMALWithRetry(url, attempt + 1);
    }
    throw new Error(`Réponse HTTP ${res.status}`);
  }
  return res;
}

async function searchJikan(q, limit = 8){
  const url = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=${limit}`;
  const json = await (await fetchMALWithRetry(url)).json();
  return json.data || [];
}

function malToAnime(item){
  const coverUrl = item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '';
  const titrePrincipal = item.title_english || item.title || '';
  // On ne garde le titre original que s'il apporte une info différente.
  const titreOriginal = (item.title && item.title !== titrePrincipal) ? item.title : null;
  return {
    titre: titrePrincipal,
    titreOriginal,
    studios: (item.studios || []).map(s => s.name),
    episodes: item.episodes || 0,
    annee: item.aired?.prop?.from?.year || item.year || null,
    genres: (item.genres || []).map(g => g.name),
    themes: (item.themes || []).map(t => t.name),
    statutDiffusion: mapMalStatus(item.status),
    coverImage: safeUrl(coverUrl)
  };
}

// Chemin de l'image MAL (ex. "/images/anime/1322/158711") : sert à
// retrouver exactement la bonne fiche quand on a déjà sa jaquette.
function malImageKey(url){
  const m = String(url || '').match(/\/images\/anime\/\d+\/\d+/);
  return m ? m[0] : null;
}

function prefillStatus(text, ok = false){
  const el = $('prefill-status');
  el.textContent = text;
  el.className = 'prefill-status' + (ok ? ' ok' : '');
}

async function prefillFromMal(w){
  const token = ++prefillToken;
  prefillStatus('Recherche des infos sur MyAnimeList…');
  try{
    const list = await searchJikan(w.titre, 10);
    if(token !== prefillToken) return;
    const imgKey = malImageKey(w.coverImage);
    const wanted = titleKey(w.titre);
    const match =
      (imgKey && list.find(i => malImageKey(i.images?.jpg?.large_image_url || i.images?.jpg?.image_url) === imgKey)) ||
      list.find(i => [i.title_english, i.title].some(t => titleKey(t) === wanted)) ||
      null;
    if(!match){
      prefillStatus('Pas de correspondance sûre sur MyAnimeList : complète les infos à la main si besoin.');
      return;
    }
    const m = malToAnime(match);
    // On ne remplit que les champs encore vides (ne jamais écraser une saisie).
    const setIfEmpty = (id, value) => { if(!$(id).value.trim() && value !== null && value !== undefined && value !== '') $(id).value = value; };
    setIfEmpty('form-titre-original', m.titreOriginal && titleKey(m.titreOriginal) !== titleKey($('form-titre').value) ? m.titreOriginal : '');
    setIfEmpty('form-cover-url', m.coverImage);
    setIfEmpty('form-studios', m.studios.join(', '));
    setIfEmpty('form-episodes', m.episodes || '');
    setIfEmpty('form-annee', m.annee);
    setIfEmpty('form-genres', m.genres.join(', '));
    setIfEmpty('form-themes', m.themes.join(', '));
    $('form-statut').value = m.statutDiffusion;
    updateMalPreview();
    prefillStatus('✓ Infos récupérées depuis MyAnimeList — vérifie-les en bas.', true);
  } catch(err){
    if(token === prefillToken) prefillStatus(`MyAnimeList ne répond pas (${err.message}) : complète les infos à la main si besoin.`);
  }
}

function statusMessage(container, text, isError = false){
  const p = document.createElement('p');
  p.className = 'mal-status' + (isError ? ' error' : '');
  p.textContent = text;
  container.replaceChildren(p);
}

// Recherche partagée par les deux fenêtres (collection et "À voir").
async function runMalSearch({ inputId, resultsId, onPick, showEpisodes }){
  const q = $(inputId).value.trim();
  const resultsEl = $(resultsId);
  if(!q){
    statusMessage(resultsEl, 'Tape un titre à chercher.');
    return;
  }
  statusMessage(resultsEl, 'Recherche en cours…');

  try{
    const list = await searchJikan(q);
    if(list.length === 0){
      statusMessage(resultsEl, 'Aucun résultat pour cette recherche.');
      return;
    }

    resultsEl.replaceChildren(...list.map(item => {
      const row = document.createElement('div');
      row.className = 'mal-result';
      const img = safeUrl(item.images?.jpg?.small_image_url);
      const title = item.title_english || item.title || 'Titre inconnu';
      const year = item.aired?.prop?.from?.year || item.year || '?';
      const eps = (item.episodes === null || item.episodes === undefined) ? '?' : item.episodes;
      const meta = showEpisodes ? `${year} · ${eps} ép. · ${item.type || ''}` : `${year} · ${item.type || ''}`;
      const inCol = findInCollection(item.title_english, item.title);
      const inWatch = !inCol && findInWatchlist(item.title_english, item.title);
      const flag = inCol ? 'Déjà dans ta collection' : (inWatch ? 'Déjà dans « À voir »' : '');
      row.innerHTML = `
        ${img ? `<img src="${escapeHtml(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="mal-result-noimg"></span>'}
        <div class="mal-result-info">
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(meta)}</span>
          ${flag ? `<span class="mal-result-flag">${escapeHtml(flag)}</span>` : ''}
        </div>
      `;
      row.addEventListener('click', () => onPick(item, title));
      return row;
    }));
  } catch(err){
    const p = document.createElement('p');
    p.className = 'mal-status error';
    p.textContent = `Impossible de contacter MyAnimeList (${err.message}). Le service gratuit est parfois surchargé.`;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-ghost btn-sm mal-retry-btn';
    retry.textContent = 'Réessayer';
    retry.addEventListener('click', () => runMalSearch({ inputId, resultsId, onPick, showEpisodes }));
    resultsEl.replaceChildren(p, retry);
  }
}

function searchMAL(){
  runMalSearch({ inputId: 'mal-search-input', resultsId: 'mal-results', onPick: selectMALResult, showEpisodes: true });
}

function selectMALResult(item){
  pendingAnime = malToAnime(item);
  showAddForm();
}

function startManualEntry(){
  pendingAnime = null;
  showAddForm();
}

function updateMalPreview(){
  const titre = $('form-titre').value.trim() || 'Sans titre';
  const cover = safeUrl($('form-cover-url').value);
  const previewEl = $('mal-preview');
  const title = document.createElement('div');
  title.className = 'mal-preview-title';
  title.textContent = titre;
  if(cover){
    const img = document.createElement('img');
    img.src = cover;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove());
    previewEl.replaceChildren(img, title);
  } else {
    previewEl.replaceChildren(title);
  }
}

// Remplit le formulaire à partir d'un objet (MAL, fiche existante, ou rien).
function fillForm(p = {}){
  $('form-titre').value = p.titre || '';
  $('form-titre-original').value = p.titreOriginal || '';
  $('form-cover-url').value = p.coverImage || '';
  $('form-studios').value = (p.studios || []).join(', ');
  $('form-episodes').value = p.episodes || '';
  $('form-saisons').value = p.saisons ?? 1;
  $('form-annee').value = p.annee ?? '';
  $('form-genres').value = (p.genres || []).join(', ');
  $('form-themes').value = (p.themes || []).join(', ');
  $('form-statut').value = p.statutDiffusion || 'Terminé';
  $('form-vf').checked = (p.langues || []).includes('vf');
  $('form-vostfr').checked = p.langues ? p.langues.includes('vostfr') : true;
  $('form-film').value = p.film ?? '';
  $('form-visionnage').value = p.statutVisionnage || 'Terminé';
  $('form-note').value = p.note ?? '';
  $('form-favori').checked = !!p.favori;
  updateMalPreview();
}

function showAddForm(){
  openFormModal({
    title: 'Vérifie les infos',
    sub: 'Mets ta note, puis corrige ce qui ne va pas.',
    confirmLabel: 'Ajouter à ma collection',
    backLabel: '← Retour à la recherche',
    data: pendingAnime || {}
  });
  $('form-note').focus();
}

function backToSearch(){
  if(editingId !== null || promotingWatchlistId !== null){
    closeAddModal();
    return;
  }
  show($('add-step-search'), true);
  show($('add-step-form'), false);
}

function splitList(value){
  return [...new Set(value.split(',').map(s => s.trim()).filter(Boolean))];
}

// Lit un champ nombre : entier positif, ou `fallback` si vide/invalide.
function readInt(id, fallback){
  const raw = $(id).value.trim();
  if(raw === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

function formError(message){
  const errorEl = $('form-error');
  errorEl.textContent = message;
  errorEl.classList.remove('is-hidden');
}

async function confirmAddAnime(){
  if(!isAdmin || saving) return;
  $('form-error').classList.add('is-hidden');

  const titre = $('form-titre').value.trim();
  const titreOriginal = $('form-titre-original').value.trim() || null;
  const vf = $('form-vf').checked;
  const vostfr = $('form-vostfr').checked;
  const note = readInt('form-note', null);
  const episodes = readInt('form-episodes', 0);
  const saisons = readInt('form-saisons', 1);
  const annee = readInt('form-annee', null);
  const film = readInt('form-film', null);
  const coverRaw = $('form-cover-url').value.trim();
  const coverImage = coverRaw ? safeUrl(coverRaw) : null;

  if(!titre) return formError('Le titre est obligatoire.');
  if(!vf && !vostfr) return formError('Coche au moins VF ou VOSTFR.');
  if(note === null || Number.isNaN(note) || note > 10) return formError('Indique ta note : un nombre entier entre 0 et 10.');
  if([episodes, saisons, film].some(Number.isNaN)) return formError('Épisodes, saisons et films doivent être des nombres entiers positifs.');
  if(Number.isNaN(annee) || (annee !== null && (annee < 1900 || annee > 2100))) return formError('L\'année doit être comprise entre 1900 et 2100.');
  if(coverRaw && !coverImage) return formError('L\'URL de l\'image doit commencer par https://');

  // Doublon : on prévient une fois, un deuxième clic confirme.
  const dup = findInCollection(titre, titreOriginal);
  if(dup && !duplicateAcknowledged){
    duplicateAcknowledged = true;
    return formError(`« ${dup.titre} » est déjà dans ta collection (#${dup.id}). Clique encore une fois pour l'ajouter quand même.`);
  }

  const langues = [];
  if(vf) langues.push('vf');
  if(vostfr || vf) langues.push('vostfr'); // une VF implique une VOSTFR

  const formData = {
    titre,
    titreOriginal,
    studios: splitList($('form-studios').value),
    episodes,
    saisons: saisons || 1,
    annee,
    film: film || null,
    genres: splitList($('form-genres').value),
    langues,
    themes: splitList($('form-themes').value),
    statutDiffusion: $('form-statut').value,
    statutVisionnage: $('form-visionnage').value,
    note,
    favori: $('form-favori').checked,
    coverImage
  };

  // Si l'anime était dans "À voir" (bouton "J'ai vu", ou ajouté depuis la
  // recherche alors qu'il y était déjà), il en sort automatiquement.
  let watchId = promotingWatchlistId;
  if(watchId === null && editingId === null){
    const w = findInWatchlist(titre, titreOriginal);
    if(w) watchId = w.id;
  }

  saving = true;
  const btn = $('confirm-add-btn');
  btn.disabled = true;
  try{
    if(editingId !== null){
      const id = editingId;
      replaceAnime(await DB.updateAnime(id, formData));
      refreshDetail(id);
      showBanner(`« ${titre} » a été mis à jour.`, 'success', 3000);
    } else {
      replaceAnime(await DB.addToCollection(formData, watchId));
      if(watchId !== null){
        watchlist = watchlist.filter(w => w.id !== watchId);
        renderWatchlist();
        showBanner(`« ${titre} » est passé de « À voir » à ta collection.`, 'success', 4000);
      } else {
        showBanner(`« ${titre} » a été ajouté à ta collection.`, 'success', 3000);
      }
    }
    refreshAll();
    closeAddModal();
  } catch(err){
    formError(`Enregistrement impossible : ${err.message}`);
  } finally {
    saving = false;
    btn.disabled = false;
  }
}

async function deleteFromForm(){
  if(editingId === null) return;
  if(await deleteAnime(editingId)) closeAddModal();
}

/* ============================================================
   FENÊTRE LÉGÈRE : AJOUTER À LA LISTE "À VOIR"
   ============================================================ */
function openWatchlistModal(){
  if(!isAdmin) return;
  openModal('watchlist-overlay');
  $('watchlist-search-input').value = '';
  $('watchlist-mal-results').replaceChildren();
  $('watchlist-form-titre').value = '';
  $('watchlist-form-cover').value = '';
  $('watchlist-form-statut').value = 'À voir';
  $('watchlist-form-error').classList.add('is-hidden');
  $('watchlist-search-input').focus();
}

function searchMALForWatchlist(){
  runMalSearch({
    inputId: 'watchlist-search-input',
    resultsId: 'watchlist-mal-results',
    showEpisodes: false,
    onPick: async (item, title) => {
      const cover = safeUrl(item.images?.jpg?.large_image_url || item.images?.jpg?.image_url);
      const statut = item.status === 'Finished Airing' ? 'À voir'
        : (item.status === 'Not yet aired' ? 'À venir' : 'En cours');
      if(await addToWatchlist(title, cover, statut, [item.title])) closeModal('watchlist-overlay');
    }
  });
}

function watchlistError(message){
  const errorEl = $('watchlist-form-error');
  errorEl.textContent = message;
  errorEl.classList.remove('is-hidden');
}

async function confirmAddWatchlist(){
  const titre = $('watchlist-form-titre').value.trim();
  const coverRaw = $('watchlist-form-cover').value.trim();
  const cover = coverRaw ? safeUrl(coverRaw) : null;
  if(!titre) return watchlistError('Le titre est obligatoire.');
  if(coverRaw && !cover) return watchlistError('L\'URL de l\'image doit commencer par https://');
  if(await addToWatchlist(titre, cover, $('watchlist-form-statut').value)) closeModal('watchlist-overlay');
}

async function addToWatchlist(titre, coverImage, statut, otherTitles = []){
  if(!isAdmin) return false;
  $('watchlist-form-error').classList.add('is-hidden');
  const inCol = findInCollection(titre, ...otherTitles);
  if(inCol){
    watchlistError(`« ${inCol.titre} » est déjà dans ta collection.`);
    return false;
  }
  const inWatch = findInWatchlist(titre, ...otherTitles);
  if(inWatch){
    watchlistError(`« ${inWatch.titre} » est déjà dans « À voir ».`);
    return false;
  }
  try{
    watchlist.push(await DB.insertWatch({ titre, coverImage, statut: statut || 'À voir' }));
    renderWatchlist();
    showBanner(`« ${titre} » ajouté à « À voir ».`, 'success', 3000);
    return true;
  } catch(err){
    watchlistError(`Enregistrement impossible : ${err.message}`);
    return false;
  }
}

/* ============================================================
   BRANCHEMENT DES BOUTONS
   ============================================================ */
$('add-anime-btn').addEventListener('click', openAddModal);
$('mal-search-btn').addEventListener('click', searchMAL);
$('mal-search-input').addEventListener('keydown', (ev) => { if(ev.key === 'Enter') searchMAL(); });
$('manual-entry-btn').addEventListener('click', startManualEntry);
$('back-link-btn').addEventListener('click', backToSearch);
$('confirm-add-btn').addEventListener('click', confirmAddAnime);
$('form-delete-btn').addEventListener('click', deleteFromForm);
$('form-titre').addEventListener('input', () => { duplicateAcknowledged = false; updateMalPreview(); });
$('form-cover-url').addEventListener('input', debounce(updateMalPreview, 300));

$('add-watchlist-btn').addEventListener('click', openWatchlistModal);
$('watchlist-search-btn').addEventListener('click', searchMALForWatchlist);
$('watchlist-search-input').addEventListener('keydown', (ev) => { if(ev.key === 'Enter') searchMALForWatchlist(); });
$('confirm-watchlist-btn').addEventListener('click', confirmAddWatchlist);
