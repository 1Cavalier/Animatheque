'use strict';

/* ============================================================
   AJOUTER / MODIFIER UN ANIME (recherche MyAnimeList via Jikan,
   AniList en secours, ou saisie manuelle)
   Doc Jikan : https://docs.api.jikan.moe/
   ============================================================ */
let pendingAnime = null;
let editingId = null;            // null = ajout ; sinon id de la fiche modifiée
let promotingWatchlistId = null; // id de l'entrée "À voir" en train de passer dans la collection
let duplicateAcknowledged = false;
let saving = false;
let prefillToken = 0;            // annule un pré-remplissage devenu inutile
// Identifiant MyAnimeList de la fiche (non visible dans le formulaire).
let pendingMalId = null;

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
  // Le titre et la jaquette choisis pour « À voir » sont gardés tels quels.
  delete autoFilled['form-titre'];
  if(w.coverImage) delete autoFilled['form-cover-url'];
  $('form-note').focus();
  prefillFromMal(w);
}

function closeAddModal(){
  closeModal('add-overlay');
  editingId = null;
  promotingWatchlistId = null;
  prefillToken++;
}

/* ---------- MyAnimeList (Jikan, AniList en secours : voir anime-sources.js) ---------- */
const SOURCE_LABEL = { jikan: 'MyAnimeList', anilist: 'AniList' };

// Fiche du formulaire à partir d'une seule fiche (affichage immédiat).
function entryToAnime(e){
  const titreOriginal = (e.titleRomaji && titleKey(e.titleRomaji) !== titleKey(e.title)) ? e.titleRomaji : null;
  return {
    titre: e.title,
    titreOriginal,
    studios: e.studios,
    episodes: e.episodes || 0,
    annee: e.year,
    genres: e.genres,
    themes: e.themes,
    coverImage: safeUrl(e.cover)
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

/*
  Valeurs écrites automatiquement dans le formulaire. Un champ n'est
  remplacé par l'analyse de la franchise que s'il est vide ou contient
  encore la valeur automatique : une saisie à la main n'est jamais écrasée.
*/
let autoFilled = {};
const listValue = v => Array.isArray(v) ? v.join(', ') : (v ?? '');

function autoSet(id, value, { force = false } = {}){
  const el = $(id);
  const v = String(listValue(value));
  if(v === '' && !force) return;
  const current = el.value.trim();
  if(current === '' || current === autoFilled[id] || force){
    el.value = v;
    autoFilled[id] = v;
  }
}

function resetAutoFill(data = {}){
  autoFilled = {
    'form-titre': data.titre || '',
    'form-titre-original': data.titreOriginal || '',
    'form-cover-url': data.coverImage || '',
    'form-studios': listValue(data.studios),
    'form-episodes': String(data.episodes || ''),
    'form-saisons': String(data.saisons ?? 1),
    'form-annee': String(data.annee ?? ''),
    'form-genres': listValue(data.genres),
    'form-themes': listValue(data.themes),
    'form-film': String(data.film ?? '')
  };
  saisonsHint(null);
}

function saisonsHint(summary, sourceName, force = false){
  const el = $('saisons-hint');
  if(!summary || (!force && summary.seasons.length < 2 && !summary.films && !summary.episodesIncomplete && !summary.truncated)){
    el.replaceChildren();
    el.classList.add('is-hidden');
    return;
  }
  const head = document.createElement('strong');
  const n = summary.seasons.length;
  head.textContent = n > 1
    ? `Trouvé sur ${sourceName} : ${summary.saisons} saison${summary.saisons > 1 ? 's' : ''} (${n} fiches)`
    : `Trouvé sur ${sourceName}`;
  const list = document.createElement('ul');
  const parts = new Set(summary.parts);
  for(const e of [...summary.seasons, ...summary.movies]){
    const li = document.createElement('li');
    const eps = e.type === 'Movie' ? 'film' : (e.episodes === null ? '? ép. (en cours)' : `${e.episodes} ép.`);
    li.textContent = `${parts.has(e) ? '↳ ' : ''}${e.year || '?'} · ${e.rawType || e.type} · ${eps} — ${e.title}${parts.has(e) ? ' (même saison que la précédente)' : ''}`;
    list.append(li);
  }
  const notes = [];
  if(summary.parts.length) notes.push('Les « Part X » / « 2nd Cour » sont rattachées à la saison précédente : leurs épisodes s\'additionnent, le nombre de saisons ne change pas.');
  if(summary.episodesIncomplete) notes.push('Une saison est en cours : son nombre d\'épisodes n\'est pas encore connu.');
  if(summary.truncated) notes.push('Franchise très longue : seules les 25 premières fiches ont été lues.');
  const p = document.createElement('p');
  p.textContent = notes.join(' ');
  el.replaceChildren(head, list, ...(notes.length ? [p] : []));
  el.classList.remove('is-hidden');
}

// Suit les suites/préquelles, puis complète le formulaire : genres et
// thèmes de toutes les saisons, épisodes additionnés, saisons et films comptés.
async function enrichFromFranchise(entry){
  const token = prefillToken;
  const sourceName = SOURCE_LABEL[entry.source];
  prefillStatus(`Analyse des saisons sur ${sourceName}…`);
  try{
    // On s'arrête quand le titre principal change (Fate/Zero ≠ Fate/stay
    // night, Dragon Ball ≠ Dragon Ball Z) : les autres séries sont listées à part.
    const full = await AnimeAPI.franchise(entry);
    const f = full.core || full;
    if(token !== prefillToken) return;
    const base = f.base;
    const baseOriginal = base.titleRomaji && titleKey(base.titleRomaji) !== titleKey(base.title) ? base.titleRomaji : '';
    autoSet('form-titre', base.title);
    autoSet('form-titre-original', baseOriginal);
    autoSet('form-cover-url', safeUrl(base.cover));
    autoSet('form-studios', f.studios);
    autoSet('form-episodes', f.episodes || '');
    autoSet('form-saisons', f.saisons);
    autoSet('form-film', f.films || '');
    autoSet('form-annee', f.year);
    autoSet('form-genres', f.genres);
    autoSet('form-themes', f.themes);
    pendingMalId = base.malId || null;
    updateMalPreview();
    saisonsHint(f, sourceName);
    const n = f.seasons.length;
    prefillStatus(n > 1
      ? `✓ Infos récupérées sur ${sourceName} (${f.saisons} saison${f.saisons > 1 ? 's' : ''}, ${f.episodes} ép.) — vérifie-les en bas.`
      : `✓ Infos récupérées sur ${sourceName} — vérifie-les en bas.`, true);
  } catch(err){
    if(token === prefillToken) prefillStatus(`Analyse des saisons impossible (${err.message}) : les infos de la fiche choisie sont gardées, vérifie les saisons à la main.`);
  }
  await prefillDiffusion(entry.malId || null, token);
}

// Statut de diffusion : une seule règle, celle de suites.js (MyAnimeList).
function diffusionHint(text){
  $('diffusion-hint').textContent = text;
  show($('diffusion-hint'), !!text);
}
async function prefillDiffusion(malId, token, { proposerVisionnage = false } = {}){
  if(token !== prefillToken) return;
  if($('form-visionnage').value === 'Arrêté'){ diffusionHint(''); return; }
  if(!malId){ diffusionHint('Pas de fiche MyAnimeList : choisis le statut de diffusion à la main.'); return; }
  diffusionHint('Recherche des suites sur MyAnimeList…');
  try{
    const anime = {
      id: editingId, malId,
      titre: $('form-titre').value.trim(),
      titreOriginal: $('form-titre-original').value.trim() || null,
      annee: Number($('form-annee').value) || null,
      saisons: Number($('form-saisons').value) || 1,
      episodes: Number($('form-episodes').value) || 0,
      film: Number($('form-film').value) || 0,
      statutVisionnage: $('form-visionnage').value
    };
    const r = await Suites.detecter(anime, { collection: animes, api: AnimeAPI });
    if(token !== prefillToken) return;
    if(r.statut) $('form-statut').value = r.statut;
    const lignes = [r.statut === 'Suite à venir' ? `Suite annoncée : ${r.a_venir.map(s => `« ${s.titre} »`).join(', ')}.`
      : r.statut ? '' : `Statut de diffusion à choisir à la main : ${r.raison}`];
    // Bouton « Rechercher les saisons et suites » : saison sortie mais pas dans la fiche → « En cours »
    if(proposerVisionnage && r.visionnage === 'En Visionnage'){
      $('form-visionnage').value = 'En Visionnage';
      lignes.push(`Pas encore vu : ${r.non_vues.map(t => `« ${t} »`).join(', ')} → visionnage passé en « En cours » (à enregistrer).`);
    } else if(proposerVisionnage && r.visionnage_doute) lignes.push(`Visionnage : ${r.visionnage_doute}`);
    if(r.source === 'AniList') lignes.push('(MyAnimeList ne répond pas : données d\'AniList.)');
    diffusionHint(lignes.filter(Boolean).join(' '));
  } catch(err){
    if(token === prefillToken) diffusionHint(`MyAnimeList ne répond pas (${err.message}) : choisis le statut de diffusion à la main.`);
  }
}

/*
  Bouton « Rechercher les saisons et suites » (ajout ou modification) :
  relit la fiche sur MyAnimeList (AniList en secours), liste saisons,
  films et suites, met à jour le statut de diffusion et, si une saison
  est sortie mais pas dans ta fiche, passe le visionnage en « En cours ».
  Les nombres (saisons, épisodes, films) ne changent que si tu cliques
  « Utiliser ces nombres ». Rien n'est enregistré avant « Enregistrer ».
*/
function seasonsStatus(text){
  const p = document.createElement('p');
  p.textContent = text;
  $('saisons-hint').replaceChildren(p);
  $('saisons-hint').classList.remove('is-hidden');
}
async function refreshSeasons(){
  const token = ++prefillToken;
  const btn = $('form-seasons-btn');
  btn.disabled = true;
  seasonsStatus('Recherche des saisons et suites…');
  try{
    let entry = null;
    if(pendingMalId) entry = await AnimeAPI.getMal(pendingMalId);
    else {
      const voulus = new Set([$('form-titre').value, $('form-titre-original').value].map(titleKey).filter(Boolean));
      const { items } = await AnimeAPI.search($('form-titre-original').value.trim() || $('form-titre').value.trim(), 10);
      const annee = Number($('form-annee').value) || null;
      const exacts = items.filter(i => [i.title, i.titleEnglish, i.titleRomaji, ...(i.altTitles || [])].some(t => voulus.has(titleKey(t))));
      const proches = annee ? exacts.filter(i => i.year && Math.abs(i.year - annee) <= 1) : exacts;
      entry = proches.length === 1 ? proches[0] : null;
    }
    if(token !== prefillToken) return;
    if(!entry){ seasonsStatus('Pas de correspondance sûre sur MyAnimeList : choisis l\'anime avec « ← Retour à la recherche ».'); return; }
    const sourceName = SOURCE_LABEL[entry.source] || 'MyAnimeList';
    const full = await AnimeAPI.franchise(entry);
    const f = full.core || full;
    if(token !== prefillToken) return;
    pendingMalId = entry.malId || pendingMalId;
    saisonsHint(f, sourceName, true);
    const apply = document.createElement('div');
    apply.className = 'apply-row';
    const txt = document.createElement('span');
    txt.textContent = `${sourceName} : ${f.saisons} saison${f.saisons > 1 ? 's' : ''}, ${f.episodes}${f.episodesIncomplete ? '+' : ''} ép., ${f.films} film${f.films > 1 ? 's' : ''} — ta fiche : ${$('form-saisons').value || 1} saison(s), ${$('form-episodes').value || 0} ép., ${$('form-film').value || 0} film(s).`;
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'link-btn';
    use.textContent = 'Utiliser ces nombres';
    use.addEventListener('click', () => {
      autoSet('form-saisons', f.saisons, { force: true });
      autoSet('form-episodes', f.episodes || '', { force: true });
      // Films : jamais diminués (tes films récapitulatifs restent comptés).
      if(f.films > (Number($('form-film').value) || 0)) autoSet('form-film', f.films, { force: true });
    });
    apply.append(txt, use);
    $('saisons-hint').append(apply);
    await prefillDiffusion(pendingMalId, token, { proposerVisionnage: true });
  } catch(err){
    if(token === prefillToken) seasonsStatus(`MyAnimeList et AniList ne répondent pas (${err.message}) : réessaie plus tard.`);
  } finally {
    btn.disabled = false;
  }
}

async function prefillFromMal(w){
  const token = ++prefillToken;
  prefillStatus('Recherche des infos sur MyAnimeList…');
  try{
    const { items: list, source } = await AnimeAPI.search(w.titre, 10);
    if(token !== prefillToken) return;
    const imgKey = malImageKey(w.coverImage);
    const wanted = titleKey(w.titre);
    const match =
      (imgKey && list.find(i => malImageKey(i.cover) === imgKey)) ||
      list.find(i => [i.titleEnglish, i.titleRomaji].some(t => titleKey(t) === wanted)) ||
      null;
    if(!match){
      prefillStatus(`Pas de correspondance sûre sur ${SOURCE_LABEL[source]} : complète les infos à la main si besoin.`);
      return;
    }
    const m = entryToAnime(match);
    autoSet('form-titre-original', m.titreOriginal && titleKey(m.titreOriginal) !== titleKey($('form-titre').value) ? m.titreOriginal : '');
    autoSet('form-cover-url', m.coverImage);
    autoSet('form-studios', m.studios);
    autoSet('form-episodes', m.episodes || '');
    autoSet('form-annee', m.annee);
    autoSet('form-genres', m.genres);
    autoSet('form-themes', m.themes);
    updateMalPreview();
    await enrichFromFranchise(match);
  } catch(err){
    if(token === prefillToken) prefillStatus(`MyAnimeList et AniList ne répondent pas (${err.message}) : complète les infos à la main si besoin.`);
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
    const { items: list, source, fallbackReason } = await AnimeAPI.search(q);
    if(list.length === 0){
      statusMessage(resultsEl, 'Aucun résultat pour cette recherche. Tu peux saisir la fiche à la main.');
      return;
    }

    const rows = list.map(item => {
      const row = document.createElement('div');
      row.className = 'mal-result';
      const img = safeUrl(item.smallCover);
      const title = item.title || 'Titre inconnu';
      const eps = item.episodes === null ? '?' : item.episodes;
      const meta = showEpisodes ? `${item.year || '?'} · ${eps} ép. · ${item.rawType}` : `${item.year || '?'} · ${item.rawType}`;
      const inCol = findInCollection(item.titleEnglish, item.titleRomaji);
      const inWatch = !inCol && findInWatchlist(item.titleEnglish, item.titleRomaji);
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
    });
    if(source === 'anilist'){
      const note = document.createElement('p');
      note.className = 'mal-status';
      note.textContent = `MyAnimeList ne répond pas (${fallbackReason}) : résultats d'AniList à la place.`;
      rows.unshift(note);
    }
    resultsEl.replaceChildren(...rows);
  } catch(err){
    const p = document.createElement('p');
    p.className = 'mal-status error';
    p.textContent = `Impossible de contacter MyAnimeList ni AniList (${err.message}). Réessaie dans quelques minutes, ou saisis la fiche à la main.`;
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
  pendingAnime = entryToAnime(item);
  showAddForm();
  enrichFromFranchise(item);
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
  pendingMalId = p.malId ?? null;
  diffusionHint('');
  resetAutoFill(p);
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
    coverImage,
    malId: pendingMalId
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
      const cover = safeUrl(item.cover);
      const statut = item.status === 'upcoming' ? 'À venir'
        : (item.status === 'airing' ? 'En cours' : 'À voir');
      if(await addToWatchlist(title, cover, statut, [item.titleRomaji])) closeModal('watchlist-overlay');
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
$('form-seasons-btn').addEventListener('click', refreshSeasons);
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
