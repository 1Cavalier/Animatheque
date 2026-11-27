'use strict';

/* ============================================================
   AJOUTER / MODIFIER UN ANIME (recherche MyAnimeList via l'API
   publique Jikan, ou saisie manuelle)
   Doc Jikan : https://docs.api.jikan.moe/
   ============================================================ */
let pendingAnime = null;
let editingId = null;            // null = ajout ; sinon id de la fiche modifiée
let promotingWatchlistId = null; // id de l'entrée "à voir" en train d'être complétée
let saving = false;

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

function openFormModal({ title, sub, confirmLabel, backLabel, data }){
  openModal('add-overlay');
  show($('add-step-search'), false);
  show($('add-step-form'), true);
  $('form-error').style.display = 'none';
  fillForm(data);
  $('add-step-title').textContent = title;
  $('add-step-sub').textContent = sub;
  $('confirm-btn-label').textContent = confirmLabel;
  $('back-link-label').textContent = backLabel;
}

// Bouton "✏️ Modifier" au dos de la carte.
function openEditModal(id){
  if(!isAdmin) return;
  const a = animes.find(x => x.id === id);
  if(!a) return;
  editingId = id;
  promotingWatchlistId = null;
  pendingAnime = null;
  openFormModal({
    title: 'Modifier cette fiche',
    sub: `Mets à jour les informations de « ${a.titre} ».`,
    confirmLabel: 'Enregistrer les modifications',
    backLabel: '← Annuler',
    data: a
  });
}

// Bouton "▶ Compléter et ajouter" de la liste "à voir".
function openPromoteModal(watchlistId){
  if(!isAdmin) return;
  const w = watchlist.find(x => x.id === watchlistId);
  if(!w) return;
  editingId = null;
  promotingWatchlistId = watchlistId;
  pendingAnime = null;
  openFormModal({
    title: 'Compléter cette fiche',
    sub: `Ajoute les infos qui manquent pour « ${w.titre} », puis valide pour l'ajouter à ta collection.`,
    confirmLabel: 'Ajouter à ma collection',
    backLabel: '← Annuler',
    data: { titre: w.titre, coverImage: w.coverImage }
  });
}

function closeAddModal(){
  closeModal('add-overlay');
  editingId = null;
  promotingWatchlistId = null;
}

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

function statusMessage(container, text, isError = false){
  const p = document.createElement('p');
  p.className = 'mal-status' + (isError ? ' error' : '');
  p.textContent = text;
  container.replaceChildren(p);
}

// Recherche partagée par les deux modales (collection et "à voir").
async function runMalSearch({ inputId, resultsId, onPick, showEpisodes }){
  const q = $(inputId).value.trim();
  const resultsEl = $(resultsId);
  if(!q){
    statusMessage(resultsEl, 'Tape un titre à chercher.');
    return;
  }
  statusMessage(resultsEl, 'Recherche en cours…');

  try{
    const url = `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=8`;
    const json = await (await fetchMALWithRetry(url)).json();
    const list = json.data || [];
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
      const meta = showEpisodes ? `${year} · ${eps} ép. · ${item.type || ''}` : `${year}`;
      row.innerHTML = `
        ${img ? `<img src="${escapeHtml(img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="mal-result-noimg"></span>'}
        <div class="mal-result-info">
          <strong>${escapeHtml(title)}</strong>
          <span>${escapeHtml(meta)}</span>
        </div>
      `;
      row.addEventListener('click', () => onPick(item, title));
      return row;
    }));
  } catch(err){
    const p = document.createElement('p');
    p.className = 'mal-status error';
    p.textContent = `Impossible de contacter MyAnimeList (${err.message}). Le service gratuit est parfois surchargé ou limite le nombre de requêtes.`;
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'mal-retry-btn';
    retry.textContent = 'Réessayer';
    retry.addEventListener('click', () => runMalSearch({ inputId, resultsId, onPick, showEpisodes }));
    resultsEl.replaceChildren(p, retry);
  }
}

function searchMAL(){
  runMalSearch({ inputId: 'mal-search-input', resultsId: 'mal-results', onPick: selectMALResult, showEpisodes: true });
}

function selectMALResult(item){
  const coverUrl = item.images?.jpg?.large_image_url || item.images?.jpg?.image_url || '';
  const titrePrincipal = item.title_english || item.title || '';
  // On ne garde le titre original que s'il apporte une info différente.
  const titreOriginal = (item.title && item.title !== titrePrincipal) ? item.title : null;
  pendingAnime = {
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
  $('form-episodes').value = p.episodes ?? '';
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
    sub: 'Corrige ce qui ne va pas, puis complète les champs personnels en bas.',
    confirmLabel: 'Ajouter à ma collection',
    backLabel: '← Retour à la recherche',
    data: pendingAnime || {}
  });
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
  errorEl.style.display = 'block';
}

async function confirmAddAnime(){
  if(!isAdmin || saving) return;
  $('form-error').style.display = 'none';

  const titre = $('form-titre').value.trim();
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
  if(note === null || Number.isNaN(note) || note > 10) return formError('Indique une note entière entre 0 et 10.');
  if([episodes, saisons, film].some(Number.isNaN)) return formError('Épisodes, saisons et films doivent être des nombres entiers positifs.');
  if(Number.isNaN(annee) || (annee !== null && (annee < 1900 || annee > 2100))) return formError('L\'année doit être comprise entre 1900 et 2100.');
  if(coverRaw && !coverImage) return formError('L\'URL de l\'image doit commencer par https://');

  const langues = [];
  if(vf) langues.push('vf');
  if(vostfr || vf) langues.push('vostfr'); // une VF implique une VOSTFR

  const formData = {
    titre,
    titreOriginal: $('form-titre-original').value.trim() || null,
    studios: splitList($('form-studios').value),
    episodes,
    saisons: saisons || 1,
    annee,
    film,
    genres: splitList($('form-genres').value),
    langues,
    themes: splitList($('form-themes').value),
    statutDiffusion: $('form-statut').value,
    statutVisionnage: $('form-visionnage').value,
    note,
    favori: $('form-favori').checked,
    coverImage
  };

  saving = true;
  const btn = $('confirm-add-btn');
  btn.disabled = true;
  try{
    if(editingId !== null){
      replaceAnime(await DB.updateAnime(editingId, formData));
      showBanner(`« ${titre} » a été mis à jour.`, 'success', 3000);
    } else {
      replaceAnime(await DB.insertAnime(formData));
      // Fiche complétée depuis la liste "à voir" : elle en sort.
      if(promotingWatchlistId !== null){
        const wid = promotingWatchlistId;
        try{
          await DB.deleteWatch(wid);
          watchlist = watchlist.filter(w => w.id !== wid);
          renderWatchlist();
        } catch(err){
          reportError('Ajouté à la collection, mais pas retiré de la liste « À voir »', err);
        }
      }
      showBanner(`« ${titre} » a été ajouté à ta collection.`, 'success', 3000);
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

/* ============================================================
   MODALE LÉGÈRE : AJOUTER À LA LISTE "À VOIR"
   ============================================================ */
function openWatchlistModal(){
  if(!isAdmin) return;
  openModal('watchlist-overlay');
  $('watchlist-search-input').value = '';
  $('watchlist-mal-results').replaceChildren();
  $('watchlist-form-titre').value = '';
  $('watchlist-form-cover').value = '';
  $('watchlist-form-statut').value = 'À voir';
  $('watchlist-form-error').style.display = 'none';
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
      if(await addToWatchlist(title, cover, statut)) closeModal('watchlist-overlay');
    }
  });
}

function watchlistError(message){
  const errorEl = $('watchlist-form-error');
  errorEl.textContent = message;
  errorEl.style.display = 'block';
}

async function confirmAddWatchlist(){
  const titre = $('watchlist-form-titre').value.trim();
  const coverRaw = $('watchlist-form-cover').value.trim();
  const cover = coverRaw ? safeUrl(coverRaw) : null;
  if(!titre) return watchlistError('Le titre est obligatoire.');
  if(coverRaw && !cover) return watchlistError('L\'URL de l\'image doit commencer par https://');
  if(await addToWatchlist(titre, cover, $('watchlist-form-statut').value)) closeModal('watchlist-overlay');
}

async function addToWatchlist(titre, coverImage, statut){
  if(!isAdmin) return false;
  try{
    watchlist.push(await DB.insertWatch({ titre, coverImage, statut: statut || 'À voir' }));
    renderWatchlist();
    showBanner(`« ${titre} » ajouté à la liste « À voir ».`, 'success', 3000);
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
$('mal-search-input').addEventListener('keydown', (e) => { if(e.key === 'Enter') searchMAL(); });
$('manual-entry-btn').addEventListener('click', startManualEntry);
$('back-link-btn').addEventListener('click', backToSearch);
$('confirm-add-btn').addEventListener('click', confirmAddAnime);
$('form-titre').addEventListener('input', updateMalPreview);
$('form-cover-url').addEventListener('input', debounce(updateMalPreview, 300));

$('add-watchlist-btn').addEventListener('click', openWatchlistModal);
$('watchlist-search-btn').addEventListener('click', searchMALForWatchlist);
$('watchlist-search-input').addEventListener('keydown', (e) => { if(e.key === 'Enter') searchMALForWatchlist(); });
$('confirm-watchlist-btn').addEventListener('click', confirmAddWatchlist);
