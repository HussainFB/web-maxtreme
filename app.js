import {
  AniEmbedUrls,
  fetchAnimeDetails,
  fetchAnimeFeed,
  isSingleEpAnime,
  resolveAnimeEpisode,
  searchAnimeCatalog,
} from './anilist.js';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_CARD = 'https://image.tmdb.org/t/p/w500';
const IMG_POSTER = 'https://image.tmdb.org/t/p/w780';
const IMG_HERO = 'https://image.tmdb.org/t/p/w1280';

const STORAGE = {
  apiKey: 'maxtreme_tmdb_key',
  watchlist: 'maxtreme_watchlist',
  history: 'maxtreme_history',
  downloads: 'maxtreme_downloads',
  animeLangPrefs: 'maxtreme_anime_lang_prefs',
};

const BINGE_QUERY = 'welcome=1&color=ef4444&download=0&servers=80,87,95,84,88,94,86,93,82,91,85,81,96,92';

const BingeApiUrls = {
  movie: (tmdbId) => `https://bingeapi.st/embed/movie/${tmdbId}?${BINGE_QUERY}`,
  tv: (tmdbId, season, episode) => `https://bingeapi.st/embed/tv/${tmdbId}/${season}/${episode}?${BINGE_QUERY}`,
};

const state = {
  apiKey: localStorage.getItem(STORAGE.apiKey) || '',
  tab: 'home',
  watchlist: readJson(STORAGE.watchlist, []),
  history: readJson(STORAGE.history, []),
  downloads: readJson(STORAGE.downloads, []),
  animeLangPrefs: readJson(STORAGE.animeLangPrefs, {}),
  trending: [],
  popularMovies: [],
  popularTv: [],
  topRatedMovies: [],
  topRatedTv: [],
  movieGenres: [],
  tvGenres: [],
  movies: { items: [], page: 1, totalPages: 1, filter: 'popular', genreId: null, query: '', loading: false },
  tv: { items: [], page: 1, totalPages: 1, filter: 'popular', genreId: null, query: '', loading: false },
  anime: { items: [], page: 1, hasNextPage: false, filter: 'trending', query: '', loading: false, error: '' },
  search: { items: [], page: 1, totalPages: 1, query: '', loading: false },
  library: { subtab: 'watchlist', mediaFilter: 'all', sortBy: 'recent', query: '' },
  activeDetails: null,
  activeAnimeDetails: null,
  activeAnimeLang: 'sub',
  activeAnimeResumeT: 0,
  activeSeason: 1,
  activeEpisodes: [],
  activePlayback: null,
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function resolveImgUrl(path, tmdbBase) {
  if (!path) return '';
  if (path.startsWith('https://') || path.startsWith('http://')) return path;
  return `${tmdbBase}${path}`;
}

function formatSeconds(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function isAnimeLike(raw) {
  const genres = raw.genre_ids || (raw.genres ? raw.genres.map((g) => g.id) : []);
  return raw.original_language === 'ja' && genres.includes(16);
}

function normalizeItem(raw, forcedType) {
  const mediaType = forcedType || raw.media_type;
  if (mediaType !== 'movie' && mediaType !== 'tv') return null;
  if (isAnimeLike(raw)) return null;
  return {
    id: raw.id,
    mediaType,
    title: raw.title || raw.name || 'Untitled',
    overview: raw.overview || '',
    posterPath: raw.poster_path || '',
    backdropPath: raw.backdrop_path || '',
    rating: Number(raw.vote_average || 0),
    releaseYear: (raw.release_date || raw.first_air_date || '').slice(0, 4),
    genreIds: raw.genre_ids || (raw.genres ? raw.genres.map((g) => g.id) : []),
  };
}

async function tmdbGet(path, params = {}) {
  if (!state.apiKey) {
    throw new Error('MISSING_KEY');
  }
  const url = new URL(`${TMDB_BASE}${path}`);
  url.searchParams.set('api_key', state.apiKey);
  url.searchParams.set('language', 'en-US');
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString());
  if (!res.ok) {
    throw new Error(`TMDB error (${res.status})`);
  }
  return res.json();
}

function stableKey(item) {
  if (item.mediaType === 'anime') {
    return `anime_${item.anilistId || item.id}`;
  }
  return `${item.mediaType}_${item.id}`;
}

function inWatchlist(item) {
  const k = stableKey(item);
  return state.watchlist.some((x) => stableKey(x) === k);
}

function downloadBookmarkKey(item, episode = 1, lang = 'sub') {
  const id = item.mediaType === 'anime' ? (item.anilistId || item.id) : item.id;
  return `${item.mediaType}_${id}_e${episode}_${lang}`;
}

function isDownloadBookmarked(item, episode = 1, lang = 'sub') {
  const k = downloadBookmarkKey(item, episode, lang);
  return state.downloads.some((d) => d.bookmarkKey === k);
}

function getAnimeLang(anilistId) {
  return state.animeLangPrefs[String(anilistId)] === 'dub' ? 'dub' : 'sub';
}

function setAnimeLang(anilistId, lang) {
  const safe = lang === 'dub' ? 'dub' : 'sub';
  state.animeLangPrefs[String(anilistId)] = safe;
  saveJson(STORAGE.animeLangPrefs, state.animeLangPrefs);
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${tab}`);
  });
  if (tab === 'movies' && state.movies.items.length === 0 && state.apiKey) loadCatalog('movie', 1);
  if (tab === 'tv' && state.tv.items.length === 0 && state.apiKey) loadCatalog('tv', 1);
  if (tab === 'anime' && state.anime.items.length === 0 && !state.anime.loading) loadAnimeCatalog(1);
  if (tab === 'library') renderLibrary();
  if (tab === 'settings') renderSettings();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function posterCardHtml(item, opts = {}) {
  const src = resolveImgUrl(item.posterPath, IMG_CARD);
  const img = src
    ? `<img loading="lazy" src="${esc(src)}" alt="${esc(item.title)}" />`
    : `<div class="poster-fallback">${esc(item.title)}</div>`;
  const ratingBadge = item.rating > 0 ? `<span class="poster-rating">★ ${item.rating.toFixed(1)}</span>` : '';
  const typeLabel = item.mediaType === 'anime'
    ? esc((item.mediaFormat || 'ANIME').toUpperCase())
    : '';
  const typeBadge = typeLabel ? `<span class="poster-type-badge">${typeLabel}</span>` : '';
  const removeBtn = opts.removable
    ? `<button class="card-remove-btn" data-remove-wl="${stableKey(item)}" title="Remove from Watchlist" aria-label="Remove ${esc(item.title)}">✕</button>`
    : '';
  const metaText = item.mediaType === 'anime'
    ? `${esc(item.mediaFormat || 'Anime')}${item.releaseYear ? ` • ${esc(item.releaseYear)}` : ''}`
    : `${item.mediaType === 'tv' ? 'TV' : 'Movie'}${item.releaseYear ? ` • ${esc(item.releaseYear)}` : ''}`;
  return `
    <article class="poster-card" data-open-type="${item.mediaType}" data-open-id="${item.id}" data-item-json="${esc(JSON.stringify(item))}">
      <div class="poster-frame">
        ${img}
        ${ratingBadge}
        ${typeBadge}
        ${removeBtn}
      </div>
      <div class="poster-title">${esc(item.title)}</div>
      <div class="poster-meta">${metaText}</div>
    </article>
  `;
}

function routeItemToDetails(item) {
  if (item.mediaType === 'anime') {
    openAnimeDetails(item);
  } else {
    openDetails(item);
  }
}

function attachCardHandlers(root) {
  root.querySelectorAll('[data-remove-wl]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = btn.dataset.removeWl;
      state.watchlist = state.watchlist.filter((x) => stableKey(x) !== key);
      saveJson(STORAGE.watchlist, state.watchlist);
      renderLibrary();
      renderHome();
    });
  });

  root.querySelectorAll('[data-item-json]').forEach((card) => {
    card.addEventListener('click', () => {
      const item = JSON.parse(card.dataset.itemJson);
      routeItemToDetails(item);
    });
  });
}

async function loadHomeFeed() {
  if (!state.apiKey) {
    renderHome();
    return;
  }
  const view = document.getElementById('view-home');
  view.innerHTML = `<div class="empty-state"><p style="color:var(--text-secondary)">Loading live TMDB Movies &amp; TV...</p></div>`;
  try {
    const [trend, popM, popT, topM, topT, mGen, tGen] = await Promise.all([
      tmdbGet('/trending/all/week'),
      tmdbGet('/movie/popular'),
      tmdbGet('/tv/popular'),
      tmdbGet('/movie/top_rated'),
      tmdbGet('/tv/top_rated'),
      tmdbGet('/genre/movie/list'),
      tmdbGet('/genre/tv/list'),
    ]);
    state.trending = (trend.results || []).map((r) => normalizeItem(r)).filter(Boolean);
    state.popularMovies = (popM.results || []).map((r) => normalizeItem(r, 'movie')).filter(Boolean);
    state.popularTv = (popT.results || []).map((r) => normalizeItem(r, 'tv')).filter(Boolean);
    state.topRatedMovies = (topM.results || []).map((r) => normalizeItem(r, 'movie')).filter(Boolean);
    state.topRatedTv = (topT.results || []).map((r) => normalizeItem(r, 'tv')).filter(Boolean);
    state.movieGenres = (mGen.genres || []).filter((g) => g.id !== 16);
    state.tvGenres = (tGen.genres || []).filter((g) => g.id !== 16);

    if (state.movies.items.length === 0) {
      state.movies.items = state.popularMovies;
      state.movies.totalPages = Math.min(popM.total_pages || 1, 500);
    }
    if (state.tv.items.length === 0) {
      state.tv.items = state.popularTv;
      state.tv.totalPages = Math.min(popT.total_pages || 1, 500);
    }
    renderHome();
  } catch (err) {
    view.innerHTML = `<div class="empty-state"><h3>Couldn't reach TMDB</h3><p style="color:var(--text-secondary)">${esc(err.message)}</p><button class="pill-btn primary" id="retry-home">Retry</button></div>`;
    view.querySelector('#retry-home')?.addEventListener('click', loadHomeFeed);
  }
}

function renderHome() {
  const view = document.getElementById('view-home');
  if (!state.apiKey) {
    view.innerHTML = `
      <div class="empty-state">
        <div class="panel" style="max-width:460px;width:100%;text-align:center;">
          <h3>Connect TMDB Catalog</h3>
          <p>Maxtreme streams live TMDB v3 Movies &amp; TV Shows. Paste your TMDB v3 API key below to browse Movies &amp; TV, or switch to the <strong>Anime</strong> tab anytime (no API key required).</p>
          <input id="home-tmdb-key" class="text-input" placeholder="Paste TMDB v3 API Key" style="margin-bottom:12px" />
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button id="home-save-key" class="pill-btn primary" style="flex:1">Load Live Catalog</button>
            <button id="home-open-anime" class="pill-btn secondary" style="flex:1">Browse Anime</button>
          </div>
        </div>
      </div>`;
    view.querySelector('#home-save-key')?.addEventListener('click', () => {
      const k = view.querySelector('#home-tmdb-key').value.trim();
      if (k.length < 16) return;
      state.apiKey = k;
      localStorage.setItem(STORAGE.apiKey, k);
      loadHomeFeed();
    });
    view.querySelector('#home-open-anime')?.addEventListener('click', () => switchTab('anime'));
    return;
  }

  const hero = state.trending.find((x) => x.backdropPath) || state.popularMovies[0] || state.popularTv[0];
  if (!hero) return;

  const continueList = state.history.filter((h) => !h.completed);
  const rows = [
    continueList.length ? { title: 'Continue Watching', items: continueList } : null,
    state.trending.length ? { title: 'Trending Now', items: state.trending } : null,
    state.popularMovies.length ? { title: 'Popular Movies', items: state.popularMovies } : null,
    state.popularTv.length ? { title: 'Popular TV Shows', items: state.popularTv } : null,
    state.topRatedMovies.length ? { title: 'Top Rated Movies', items: state.topRatedMovies } : null,
    state.topRatedTv.length ? { title: 'Top Rated TV Series', items: state.topRatedTv } : null,
  ].filter(Boolean);

  view.innerHTML = `
    <section class="hero" style="background-image:url('${hero.backdropPath ? esc(resolveImgUrl(hero.backdropPath, IMG_HERO)) : ''}')">
      <div class="hero-body">
        <div class="hero-badges">
          <span class="badge crimson">${hero.mediaType === 'tv' ? 'TV SERIES' : 'MOVIE'}</span>
          ${hero.releaseYear ? `<span class="badge">${esc(hero.releaseYear)}</span>` : ''}
          ${hero.rating > 0 ? `<span class="badge">★ ${hero.rating.toFixed(1)}</span>` : ''}
        </div>
        <h1 class="hero-title">${esc(hero.title)}</h1>
        <p class="hero-overview">${esc(hero.overview)}</p>
        <div class="hero-actions">
          <button id="hero-watch-now" class="pill-btn primary">Watch Now</button>
          <button id="hero-watchlist" class="pill-btn secondary">${inWatchlist(hero) ? '✓ Saved' : '+ Watchlist'}</button>
        </div>
      </div>
    </section>
    ${rows
      .map(
        (r) => `
      <section class="section">
        <div class="section-header"><h2>${esc(r.title)}</h2></div>
        <div class="carousel">${r.items.map((item) => posterCardHtml(item)).join('')}</div>
      </section>`
      )
      .join('')}
  `;

  view.querySelector('#hero-watch-now')?.addEventListener('click', () => routeItemToDetails(hero));
  view.querySelector('#hero-watchlist')?.addEventListener('click', () => {
    toggleWatchlist(hero);
    renderHome();
  });
  attachCardHandlers(view);
}

async function loadCatalog(mediaType, page = 1) {
  const bucket = mediaType === 'movie' ? state.movies : state.tv;
  if (!state.apiKey || bucket.loading) return;
  bucket.loading = true;
  renderCatalog(mediaType);
  try {
    let data;
    if (bucket.query.trim()) {
      data = await tmdbGet(`/search/${mediaType}`, { query: bucket.query.trim(), page });
    } else if (bucket.genreId) {
      data = await tmdbGet(`/discover/${mediaType}`, {
        with_genres: bucket.genreId,
        sort_by: 'popularity.desc',
        page,
      });
    } else {
      const endpointMap = {
        movie: { popular: '/movie/popular', top_rated: '/movie/top_rated', now_playing: '/movie/now_playing' },
        tv: { popular: '/tv/popular', top_rated: '/tv/top_rated', on_the_air: '/tv/on_the_air' },
      };
      data = await tmdbGet(endpointMap[mediaType][bucket.filter], { page });
    }
    const normalized = (data.results || []).map((r) => normalizeItem(r, mediaType)).filter(Boolean);
    bucket.page = page;
    bucket.totalPages = Math.min(data.total_pages || 1, 500);
    if (page === 1) {
      bucket.items = normalized;
    } else {
      const seen = new Set(bucket.items.map(stableKey));
      for (const it of normalized) {
        if (!seen.has(stableKey(it))) {
          seen.add(stableKey(it));
          bucket.items.push(it);
        }
      }
    }
  } finally {
    bucket.loading = false;
    renderCatalog(mediaType);
  }
}

function renderCatalog(mediaType) {
  const isMovie = mediaType === 'movie';
  const view = document.getElementById(isMovie ? 'view-movies' : 'view-tv');
  const bucket = isMovie ? state.movies : state.tv;
  const genres = isMovie ? state.movieGenres : state.tvGenres;
  const filters = isMovie
    ? [
        ['popular', 'Popular'],
        ['top_rated', 'Top Rated'],
        ['now_playing', 'Now Playing'],
      ]
    : [
        ['popular', 'Popular'],
        ['top_rated', 'Top Rated'],
        ['on_the_air', 'On The Air'],
      ];

  view.innerHTML = `
    <div class="page-header">
      <h1>${isMovie ? 'Movies' : 'TV Shows'}</h1>
      <input class="search-input" id="cat-search-${mediaType}" type="search" value="${esc(bucket.query)}" placeholder="Search all TMDB ${isMovie ? 'movies' : 'TV series'}..." />
      <div class="chip-row">
        ${filters
          .map(
            ([val, label]) =>
              `<button class="chip ${!bucket.genreId && bucket.filter === val ? 'active' : ''}" data-filter="${val}">${label}</button>`
          )
          .join('')}
      </div>
      ${genres.length
        ? `<div class="chip-row">
            <button class="chip ${bucket.genreId === null ? 'active' : ''}" data-genre="">All Genres</button>
            ${genres
              .map(
                (g) =>
                  `<button class="chip ${bucket.genreId === g.id ? 'active' : ''}" data-genre="${g.id}">${esc(g.name)}</button>`
              )
              .join('')}
          </div>`
        : ''}
    </div>
    ${!state.apiKey
      ? `<div class="empty-state"><p style="color:var(--text-secondary)">Add your TMDB v3 API key in Profile Settings to browse the full library.</p></div>`
      : `
        <div class="poster-grid">${bucket.items.map((it) => posterCardHtml(it)).join('')}</div>
        <div class="load-more-wrap">
          ${bucket.loading
            ? `<span style="color:var(--text-secondary)">Loading page ${bucket.page + (bucket.items.length ? 1 : 0)}...</span>`
            : bucket.page < bucket.totalPages
              ? `<button class="pill-btn secondary" id="btn-more-${mediaType}">Load More (${bucket.items.length} loaded • Page ${bucket.page}/${bucket.totalPages})</button>`
              : ''}
        </div>
      `}
  `;

  let debounce;
  view.querySelector(`#cat-search-${mediaType}`)?.addEventListener('input', (e) => {
    bucket.query = e.target.value;
    clearTimeout(debounce);
    debounce = setTimeout(() => loadCatalog(mediaType, 1), 320);
  });

  view.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bucket.filter = btn.dataset.filter;
      bucket.genreId = null;
      loadCatalog(mediaType, 1);
    });
  });

  view.querySelectorAll('[data-genre]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bucket.genreId = btn.dataset.genre ? Number(btn.dataset.genre) : null;
      loadCatalog(mediaType, 1);
    });
  });

  view.querySelector(`#btn-more-${mediaType}`)?.addEventListener('click', () => {
    loadCatalog(mediaType, bucket.page + 1);
  });

  attachCardHandlers(view);
}

// --- Dedicated AniList Anime Section (No API Key Required) ---
async function loadAnimeCatalog(page = 1) {
  if (state.anime.loading) return;
  state.anime.loading = true;
  state.anime.error = '';
  renderAnime();
  try {
    const q = state.anime.query.trim();
    const res = q
      ? await searchAnimeCatalog(q, page, 24)
      : await fetchAnimeFeed(state.anime.filter, page, 24);
    state.anime.page = res.currentPage;
    state.anime.hasNextPage = res.hasNextPage;
    if (page === 1) {
      state.anime.items = res.items;
    } else {
      const seen = new Set(state.anime.items.map(stableKey));
      for (const it of res.items) {
        if (!seen.has(stableKey(it))) {
          seen.add(stableKey(it));
          state.anime.items.push(it);
        }
      }
    }
  } catch (err) {
    state.anime.error = err?.message || 'Failed to reach AniList GraphQL.';
  } finally {
    state.anime.loading = false;
    renderAnime();
  }
}

let animeSearchTimer;
function renderAnime() {
  const view = document.getElementById('view-anime');
  const filters = [
    ['trending', 'Trending'],
    ['seasonal', 'This Season'],
    ['popular', 'Popular'],
  ];

  let bodyHtml = '';
  if (state.anime.loading && state.anime.items.length === 0) {
    bodyHtml = `<div class="empty-state"><p style="color:var(--text-secondary)">Loading AniList anime catalog...</p></div>`;
  } else if (state.anime.error && state.anime.items.length === 0) {
    bodyHtml = `
      <div class="empty-state">
        <h3>Couldn't reach AniList</h3>
        <p style="color:var(--text-secondary)">${esc(state.anime.error)}</p>
        <button class="pill-btn primary" id="anime-retry">Retry</button>
      </div>`;
  } else if (state.anime.items.length === 0) {
    bodyHtml = `<div class="empty-state"><p style="color:var(--text-secondary)">${state.anime.query.trim() ? `No anime matched "${esc(state.anime.query)}"` : 'No anime loaded yet.'}</p></div>`;
  } else {
    bodyHtml = `
      <div class="poster-grid">${state.anime.items.map((it) => posterCardHtml(it)).join('')}</div>
      <div class="load-more-wrap">
        ${state.anime.loading
          ? `<span style="color:var(--text-secondary)">Loading more anime...</span>`
          : state.anime.hasNextPage
            ? `<button class="pill-btn secondary" id="btn-more-anime">Load More Anime</button>`
            : ''}
      </div>`;
  }

  view.innerHTML = `
    <div class="page-header">
      <div class="anime-title-row">
        <span class="anime-badge-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M2.5 5.2C6.2 6.4 17.8 6.4 21.5 5.2L22 7.3C18 8.5 6 8.5 2 7.3ZM4.2 10.5H19.8V12.4H4.2ZM6.4 7.4H8.6V20.5H6.4ZM15.4 7.4H17.6V20.5H15.4ZM11.1 7.5H12.9V10.7H11.1Z"/></svg>
        </span>
        <div>
          <h1>Anime</h1>
          <div style="font-size:12px;color:var(--text-secondary)">AniList GraphQL • Sub &amp; Dub • Separate from TMDB</div>
        </div>
      </div>
      <input class="search-input" id="anime-search-input" type="search" value="${esc(state.anime.query)}" placeholder="Search AniList anime (e.g. Jujutsu Kaisen, Frieren)..." />
      <div class="chip-row">
        ${filters
          .map(
            ([val, label]) =>
              `<button class="chip ${!state.anime.query.trim() && state.anime.filter === val ? 'active' : ''}" data-anime-filter="${val}">${label}</button>`
          )
          .join('')}
      </div>
    </div>
    ${bodyHtml}
  `;

  view.querySelector('#anime-search-input')?.addEventListener('input', (e) => {
    state.anime.query = e.target.value;
    clearTimeout(animeSearchTimer);
    animeSearchTimer = setTimeout(() => {
      state.anime.items = [];
      loadAnimeCatalog(1);
    }, 360);
  });

  view.querySelectorAll('[data-anime-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.anime.filter = btn.dataset.animeFilter;
      state.anime.query = '';
      state.anime.items = [];
      loadAnimeCatalog(1);
    });
  });

  view.querySelector('#anime-retry')?.addEventListener('click', () => loadAnimeCatalog(1));
  view.querySelector('#btn-more-anime')?.addEventListener('click', () => loadAnimeCatalog(state.anime.page + 1));
  attachCardHandlers(view);
}

// --- Library Sync (Watchlist, Continue Watching / History, Local Downloads Gallery) ---
function toggleWatchlist(item) {
  const k = stableKey(item);
  if (state.watchlist.some((x) => stableKey(x) === k)) {
    state.watchlist = state.watchlist.filter((x) => stableKey(x) !== k);
  } else {
    state.watchlist.unshift({ ...item, addedAt: Date.now() });
  }
  saveJson(STORAGE.watchlist, state.watchlist);
}

function toggleDownloadBookmark(item, episode = 1, lang = 'sub') {
  const bookmarkKey = downloadBookmarkKey(item, episode, lang);
  if (state.downloads.some((d) => d.bookmarkKey === bookmarkKey)) {
    state.downloads = state.downloads.filter((d) => d.bookmarkKey !== bookmarkKey);
  } else {
    const fmt = (item.mediaFormat || 'TV').toUpperCase();
    const epLabel = fmt === 'MOVIE' ? 'Movie' : `Ep ${episode}`;
    state.downloads.unshift({
      ...item,
      bookmarkKey,
      anilistId: item.mediaType === 'anime' ? (item.anilistId || item.id) : null,
      mediaFormat: fmt,
      episode,
      lang,
      subtitle: item.mediaType === 'anime' ? `${fmt} • ${epLabel} • ${lang.toUpperCase()}` : 'Saved Bookmark',
      addedAt: Date.now(),
    });
  }
  saveJson(STORAGE.downloads, state.downloads);
}

function recordHistory(item, opts = {}) {
  const {
    seasonNumber = null,
    episodeNumber = null,
    episodeTitle = '',
    lang = 'sub',
    t = 0,
    completed = false,
  } = opts;
  const k = stableKey(item);
  const existing = state.history.find((x) => stableKey(x) === k);
  const safeT = completed ? 0 : Math.max(0, Math.floor(Number(t) || 0));
  const next = {
    ...item,
    anilistId: item.mediaType === 'anime' ? (item.anilistId || item.id) : undefined,
    mediaFormat: item.mediaFormat || existing?.mediaFormat || undefined,
    seasonNumber: seasonNumber ?? existing?.seasonNumber ?? null,
    episodeNumber: episodeNumber ?? existing?.episodeNumber ?? null,
    episodeTitle: episodeTitle || existing?.episodeTitle || '',
    episode: item.mediaType === 'anime' ? (episodeNumber ?? existing?.episode ?? 1) : undefined,
    lang: item.mediaType === 'anime' ? (lang === 'dub' ? 'dub' : 'sub') : undefined,
    t: safeT,
    progress: completed ? 1 : Math.min(0.95, Math.max(0.14, safeT > 0 ? safeT / 1440 : (existing?.progress || 0.14))),
    completed,
    lastWatchedAt: Date.now(),
  };
  state.history = [next, ...state.history.filter((x) => stableKey(x) !== k)];
  saveJson(STORAGE.history, state.history);
}

function renderLibrary() {
  const view = document.getElementById('view-library');
  const { subtab, mediaFilter, sortBy, query } = state.library;

  const filterAndSort = (arr) => {
    const q = query.trim().toLowerCase();
    const out = arr.filter((x) => {
      const typeOk = mediaFilter === 'all' || x.mediaType === mediaFilter;
      const queryOk = !q ||
        (x.title || '').toLowerCase().includes(q) ||
        (x.episodeTitle || '').toLowerCase().includes(q) ||
        (x.subtitle || '').toLowerCase().includes(q);
      return typeOk && queryOk;
    });
    if (sortBy === 'title') out.sort((a, b) => a.title.localeCompare(b.title));
    else if (sortBy === 'rating') out.sort((a, b) => (b.rating || 0) - (a.rating || 0));
    else out.sort((a, b) => (b.lastWatchedAt || b.addedAt || 0) - (a.lastWatchedAt || a.addedAt || 0));
    return out;
  };

  let bodyHtml = '';
  if (subtab === 'watchlist') {
    const list = filterAndSort(state.watchlist);
    bodyHtml = list.length
      ? `<div class="poster-grid">${list.map((it) => posterCardHtml(it, { removable: true })).join('')}</div>`
      : `<div class="empty-state"><h3>Your watchlist is empty</h3><p style="color:var(--text-secondary)">Save Movies, TV Shows, or Anime from any Details page.</p></div>`;
  } else if (subtab === 'downloads') {
    const list = filterAndSort(state.downloads);
    bodyHtml = list.length
      ? `<div class="library-list">
          ${list
            .map((d) => {
              const thumb = resolveImgUrl(d.posterPath, IMG_CARD);
              return `
                <article class="list-card" data-item-json="${esc(JSON.stringify(d))}">
                  <div class="list-thumb">${thumb ? `<img src="${esc(thumb)}" alt="${esc(d.title)}" />` : ''}</div>
                  <div class="list-body">
                    <div class="list-title">${esc(d.title)}</div>
                    <div class="list-sub">${esc(d.subtitle || 'Local Offline Bookmark')}</div>
                    <span class="badge" style="margin-top:6px;display:inline-block;color:var(--success)">Offline Metadata Bookmark</span>
                  </div>
                  <button class="pill-btn secondary small" data-remove-dl="${esc(d.bookmarkKey)}">Remove</button>
                </article>`;
            })
            .join('')}
        </div>`
      : `<div class="empty-state"><h3>No download bookmarks yet</h3><p style="color:var(--text-secondary)">No local offline bookmarks saved yet.</p></div>`;
  } else {
    const list = filterAndSort(state.history);
    bodyHtml = list.length
      ? `<div class="library-list">
          ${list
            .map((h) => {
              const thumb = resolveImgUrl(h.posterPath, IMG_CARD);
              let meta;
              if (h.mediaType === 'anime') {
                const epLabel = h.mediaFormat === 'MOVIE' ? 'Movie' : `Ep ${h.episode || h.episodeNumber || 1}`;
                const tLabel = !h.completed && (h.t || 0) > 0 ? ` • ${formatSeconds(h.t)}` : '';
                meta = `ANIME • ${epLabel} • ${(h.lang || 'sub').toUpperCase()}${tLabel}${h.completed ? ' • Completed' : ''}`;
              } else if (h.mediaType === 'tv' && h.seasonNumber) {
                meta = `S${h.seasonNumber} · E${h.episodeNumber}${h.episodeTitle ? ` • ${esc(h.episodeTitle)}` : ''}`;
              } else {
                meta = h.completed ? 'Completed' : `In progress • ${esc(h.releaseYear || '')}`;
              }
              return `
                <article class="list-card" data-item-json="${esc(JSON.stringify(h))}">
                  <div class="list-thumb">${thumb ? `<img src="${esc(thumb)}" alt="${esc(h.title)}" />` : ''}</div>
                  <div class="list-body">
                    <div class="list-title">${esc(h.title)}</div>
                    <div class="list-sub">${meta}</div>
                    <div class="progress-track"><div class="progress-fill ${h.completed ? 'done' : ''}" style="width:${Math.round((h.progress || 0.14) * 100)}%"></div></div>
                  </div>
                  <button class="pill-btn secondary small" data-remove-hist="${stableKey(h)}">Remove</button>
                </article>`;
            })
            .join('')}
        </div>`
      : `<div class="empty-state"><h3>No watch history yet</h3><p style="color:var(--text-secondary)">Watched Movies, TV Shows, and Anime appear here with resume bars.</p></div>`;
  }

  view.innerHTML = `
    <div class="page-header">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <h1>Library</h1>
        ${subtab === 'history' && state.history.length
          ? `<button id="btn-clear-history" class="pill-btn danger small">Clear History</button>`
          : ''}
      </div>
      <div class="segmented">
        <button class="${subtab === 'watchlist' ? 'active' : ''}" data-subtab="watchlist">Watchlist (${state.watchlist.length})</button>
        <button class="${subtab === 'history' ? 'active' : ''}" data-subtab="history">History (${state.history.length})</button>
        <button class="${subtab === 'downloads' ? 'active' : ''}" data-subtab="downloads">Downloads (${state.downloads.length})</button>
      </div>
      <input class="search-input" id="library-search" type="search" value="${esc(query)}" placeholder="Search saved items..." />
      <div class="chip-row">
        <button class="chip ${mediaFilter === 'all' ? 'active' : ''}" data-mfilter="all">All</button>
        <button class="chip ${mediaFilter === 'movie' ? 'active' : ''}" data-mfilter="movie">Movies</button>
        <button class="chip ${mediaFilter === 'tv' ? 'active' : ''}" data-mfilter="tv">TV</button>
        <button class="chip ${mediaFilter === 'anime' ? 'active' : ''}" data-mfilter="anime">Anime</button>
        <button class="chip ${sortBy === 'recent' ? 'active' : ''}" data-sort="recent">Recent</button>
        <button class="chip ${sortBy === 'title' ? 'active' : ''}" data-sort="title">Title</button>
        <button class="chip ${sortBy === 'rating' ? 'active' : ''}" data-sort="rating">Rating</button>
      </div>
    </div>
    ${bodyHtml}
  `;

  view.querySelectorAll('[data-subtab]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.library.subtab = btn.dataset.subtab;
      renderLibrary();
    })
  );
  view.querySelectorAll('[data-mfilter]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.library.mediaFilter = btn.dataset.mfilter;
      renderLibrary();
    })
  );
  view.querySelectorAll('[data-sort]').forEach((btn) =>
    btn.addEventListener('click', () => {
      state.library.sortBy = btn.dataset.sort;
      renderLibrary();
    })
  );
  view.querySelector('#library-search')?.addEventListener('input', (e) => {
    state.library.query = e.target.value;
    renderLibrary();
  });
  view.querySelector('#btn-clear-history')?.addEventListener('click', () => {
    state.history = [];
    saveJson(STORAGE.history, state.history);
    renderLibrary();
  });
  view.querySelectorAll('[data-remove-hist]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.history = state.history.filter((x) => stableKey(x) !== btn.dataset.removeHist);
      saveJson(STORAGE.history, state.history);
      renderLibrary();
    })
  );
  view.querySelectorAll('[data-remove-dl]').forEach((btn) =>
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.downloads = state.downloads.filter((x) => x.bookmarkKey !== btn.dataset.removeDl);
      saveJson(STORAGE.downloads, state.downloads);
      renderLibrary();
    })
  );
  attachCardHandlers(view);
}

function renderSettings() {
  const view = document.getElementById('view-settings');
  view.innerHTML = `
    <div class="page-header"><h1>Profile &amp; Settings</h1></div>
    <div class="panel">
      <h3>TMDB v3 API Key (Movies &amp; TV)</h3>
      <p>Stored locally in your browser. Required for Movies &amp; TV only — the Anime section uses AniList GraphQL with no API key required.</p>
      <input id="settings-tmdb-key" class="text-input" type="password" value="${esc(state.apiKey)}" placeholder="Enter TMDB v3 API Key" style="margin-bottom:12px" />
      <button id="settings-save-key" class="pill-btn primary">Save &amp; Reload Catalog</button>
    </div>
    <div class="panel">
      <h3>Local Data</h3>
      <p>Watchlist, Watch History (including anime resume timestamps), and Sub/Dub preferences are stored in localStorage.</p>
      <button id="settings-clear-history" class="pill-btn danger">Clear Watch History</button>
    </div>
  `;

  view.querySelector('#settings-save-key')?.addEventListener('click', () => {
    const k = view.querySelector('#settings-tmdb-key').value.trim();
    state.apiKey = k;
    localStorage.setItem(STORAGE.apiKey, k);
    state.movies.items = [];
    state.tv.items = [];
    loadHomeFeed();
    switchTab('home');
  });

  view.querySelector('#settings-clear-history')?.addEventListener('click', () => {
    state.history = [];
    saveJson(STORAGE.history, state.history);
    alert('Watch history cleared.');
  });
}

// --- TMDB Movie / TV Details (Intact) ---
async function openDetails(preview) {
  const overlay = document.getElementById('overlay-details');
  const host = document.getElementById('details-content');
  overlay.classList.remove('hidden');
  host.innerHTML = `<button class="icon-pill-btn details-back" id="close-details" aria-label="Close">✕</button><div class="empty-state"><p style="color:var(--text-secondary)">Loading details...</p></div>`;
  host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));

  try {
    const data = await tmdbGet(`/${preview.mediaType}/${preview.id}`, {
      append_to_response: 'credits,recommendations',
    });
    const item = normalizeItem(data, preview.mediaType) || preview;
    const seasons = (data.seasons || []).filter((s) => s.season_number > 0);
    const recs = ((data.recommendations && data.recommendations.results) || [])
      .map((r) => normalizeItem(r, preview.mediaType))
      .filter(Boolean)
      .slice(0, 12);
    state.activeDetails = { item, seasons, recs, runtime: data.runtime || null, genres: (data.genres || []).map((g) => g.name) };

    if (item.mediaType === 'tv' && seasons.length > 0) {
      const saved = state.history.find((h) => stableKey(h) === stableKey(item));
      const initialSeason = saved && seasons.some((s) => s.season_number === saved.seasonNumber)
        ? saved.seasonNumber
        : seasons[0].season_number;
      state.activeSeason = initialSeason;
      const epData = await tmdbGet(`/tv/${item.id}/season/${initialSeason}`);
      state.activeEpisodes = epData.episodes || [];
    } else {
      state.activeEpisodes = [];
    }
    renderDetails();
  } catch (err) {
    host.innerHTML = `<button class="icon-pill-btn details-back" id="close-details">✕</button><div class="empty-state"><h3>Failed to load details</h3><p style="color:var(--text-secondary)">${esc(err.message)}</p></div>`;
    host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));
  }
}

function renderDetails() {
  const overlay = document.getElementById('overlay-details');
  const host = document.getElementById('details-content');
  const { item, seasons, recs, runtime, genres } = state.activeDetails;

  host.innerHTML = `
    <button class="icon-pill-btn details-back" id="close-details" aria-label="Back">←</button>
    <div class="details-hero" style="background-image:url('${item.backdropPath ? esc(resolveImgUrl(item.backdropPath, IMG_HERO)) : ''}')">
      <div class="details-inner">
        <div class="details-poster">${item.posterPath ? `<img src="${esc(resolveImgUrl(item.posterPath, IMG_POSTER))}" alt="${esc(item.title)}" />` : `<div class="poster-fallback">${esc(item.title)}</div>`}</div>
        <div class="details-meta">
          <div class="hero-badges">
            <span class="badge crimson">${item.mediaType === 'tv' ? 'TV SERIES' : 'MOVIE'}</span>
            ${item.releaseYear ? `<span class="badge">${esc(item.releaseYear)}</span>` : ''}
            ${item.rating > 0 ? `<span class="badge">★ ${item.rating.toFixed(1)}</span>` : ''}
            ${runtime ? `<span class="badge">${runtime} min</span>` : ''}
            ${seasons.length ? `<span class="badge">${seasons.length} Seasons</span>` : ''}
          </div>
          <h1 class="details-title">${esc(item.title)}</h1>
          <div class="hero-actions">
            <button class="pill-btn primary" id="details-play">▶ Play</button>
            <button class="pill-btn secondary" id="details-watchlist">${inWatchlist(item) ? '✓ Saved' : '+ Watchlist'}</button>
          </div>
        </div>
      </div>
    </div>
    <div class="details-body">
      ${genres.length ? `<div class="chip-row">${genres.map((g) => `<span class="badge">${esc(g)}</span>`).join('')}</div>` : ''}
      <p class="details-overview">${esc(item.overview || 'No synopsis available.')}</p>
      ${item.mediaType === 'tv' && seasons.length
        ? `
          <div class="season-row">
            <h2>Episodes</h2>
            <select id="season-picker" class="season-select">
              ${seasons.map((s) => `<option value="${s.season_number}" ${s.season_number === state.activeSeason ? 'selected' : ''}>${esc(s.name || `Season ${s.season_number}`)}</option>`).join('')}
            </select>
          </div>
          <div id="episodes-list">
            ${state.activeEpisodes
              .map(
                (ep) => `
                  <article class="episode-card" data-ep-num="${ep.episode_number}" data-ep-name="${esc(ep.name || '')}">
                    <div class="episode-still">${ep.still_path ? `<img loading="lazy" src="${IMG_CARD}${esc(ep.still_path)}" alt="${esc(ep.name)}" />` : ''}</div>
                    <div class="list-body">
                      <div class="list-title">E${ep.episode_number} • ${esc(ep.name || `Episode ${ep.episode_number}`)}</div>
                      <div class="list-sub">${ep.runtime ? `${ep.runtime} min` : 'Episode'}</div>
                      <p style="font-size:12px;color:var(--text-secondary);margin-top:5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${esc(ep.overview || '')}</p>
                    </div>
                  </article>`
              )
              .join('')}
          </div>
        `
        : ''}
      ${recs.length
        ? `<h2 style="margin:24px 0 12px">More Like This</h2><div class="carousel" style="padding:0">${recs.map((r) => posterCardHtml(r)).join('')}</div>`
        : ''}
    </div>
  `;

  host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));
  host.querySelector('#details-play')?.addEventListener('click', () => {
    if (item.mediaType === 'tv') {
      const ep = state.activeEpisodes[0] || { episode_number: 1, name: 'Episode 1' };
      openPlayer(item, { seasonNumber: state.activeSeason, episodeNumber: ep.episode_number, episodeTitle: ep.name || '' });
    } else {
      openPlayer(item);
    }
  });
  host.querySelector('#details-watchlist')?.addEventListener('click', () => {
    toggleWatchlist(item);
    renderDetails();
  });
  host.querySelector('#season-picker')?.addEventListener('change', async (e) => {
    const seasonNumber = Number(e.target.value);
    state.activeSeason = seasonNumber;
    const epData = await tmdbGet(`/tv/${item.id}/season/${seasonNumber}`);
    state.activeEpisodes = epData.episodes || [];
    renderDetails();
  });
  host.querySelectorAll('[data-ep-num]').forEach((card) => {
    card.addEventListener('click', () => {
      openPlayer(item, { seasonNumber: state.activeSeason, episodeNumber: Number(card.dataset.epNum), episodeTitle: card.dataset.epName || '' });
    });
  });
  attachCardHandlers(host);
}

// --- Dedicated AniList Anime Details Overlay ---
async function openAnimeDetails(preview) {
  const overlay = document.getElementById('overlay-details');
  const host = document.getElementById('details-content');
  const anilistId = preview.anilistId || preview.id;
  overlay.classList.remove('hidden');
  host.innerHTML = `<button class="icon-pill-btn details-back" id="close-details" aria-label="Close">✕</button><div class="empty-state"><p style="color:var(--text-secondary)">Loading AniList details...</p></div>`;
  host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));

  try {
    const details = await fetchAnimeDetails(anilistId);
    const savedHist = state.history.find((h) => stableKey(h) === stableKey(details.item));
    state.activeAnimeDetails = details;
    state.activeAnimeLang = getAnimeLang(anilistId);
    state.activeAnimeResumeT = Math.max(0, Math.floor(Number(savedHist?.t || 0)));
    renderAnimeDetails();
  } catch (err) {
    host.innerHTML = `<button class="icon-pill-btn details-back" id="close-details">✕</button><div class="empty-state"><h3>Failed to load anime details</h3><p style="color:var(--text-secondary)">${esc(err.message)}</p></div>`;
    host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));
  }
}

function renderAnimeDetails() {
  const overlay = document.getElementById('overlay-details');
  const host = document.getElementById('details-content');
  const details = state.activeAnimeDetails;
  if (!details) return;
  const { item, format, playableEpisodes, duration, status, seasonLabel, genres, studios, recommendations } = details;
  const savedHist = state.history.find((h) => stableKey(h) === stableKey(item));
  const movieLike = isSingleEpAnime(format, details.totalEpisodes);
  const activeEp = movieLike ? 1 : Math.min(Math.max(1, savedHist?.episode || savedHist?.episodeNumber || 1), playableEpisodes);
  const episodes = movieLike ? [1] : Array.from({ length: Math.min(playableEpisodes, 500) }, (_, i) => i + 1);

  host.innerHTML = `
    <button class="icon-pill-btn details-back" id="close-details" aria-label="Back">←</button>
    <div class="details-hero" style="background-image:url('${esc(item.backdropPath || item.posterPath || '')}')">
      <div class="details-inner">
        <div class="details-poster">${item.posterPath ? `<img src="${esc(item.posterPath)}" alt="${esc(item.title)}" />` : `<div class="poster-fallback">${esc(item.title)}</div>`}</div>
        <div class="details-meta">
          <div class="hero-badges">
            <span class="badge crimson">${esc(format)}</span>
            ${seasonLabel ? `<span class="badge">${esc(seasonLabel)}</span>` : ''}
            ${item.rating > 0 ? `<span class="badge">★ ${item.rating.toFixed(1)}</span>` : ''}
            ${duration ? `<span class="badge">${duration} min</span>` : ''}
            ${status ? `<span class="badge">${esc(status)}</span>` : ''}
          </div>
          <h1 class="details-title">${esc(item.title)}</h1>
          <div class="hero-actions">
            <button class="pill-btn primary" id="anime-play-btn">▶ ${movieLike ? 'Play Movie' : `Play Episode ${activeEp}`}${state.activeAnimeResumeT > 0 ? ` (${formatSeconds(state.activeAnimeResumeT)})` : ''}</button>
            <button class="pill-btn secondary" id="anime-watchlist-btn">${inWatchlist(item) ? '✓ Saved' : '+ Watchlist'}</button>
          </div>
        </div>
      </div>
    </div>
    <div class="details-body">
      <div class="anime-controls-row">
        <div class="segmented" style="margin-bottom:0;min-width:220px;">
          <button class="${state.activeAnimeLang === 'sub' ? 'active' : ''}" data-pick-lang="sub">SUB (JP)</button>
          <button class="${state.activeAnimeLang === 'dub' ? 'active' : ''}" data-pick-lang="dub">DUB (EN)</button>
        </div>
        <div class="resume-box">
          <span style="color:var(--text-secondary)">Resume (t sec):</span>
          <input id="anime-resume-input" type="number" min="0" step="10" value="${state.activeAnimeResumeT}" aria-label="Resume timestamp seconds" />
          <button class="chip" id="anime-resume-plus" type="button">+30s</button>
          ${state.activeAnimeResumeT > 0 ? `<button class="chip" id="anime-resume-reset" type="button">Reset</button>` : ''}
        </div>
      </div>
      ${studios.length ? `<div style="font-size:13px;color:var(--crimson);font-weight:700;margin-bottom:8px;">Studio: ${esc(studios.join(', '))}</div>` : ''}
      ${genres.length ? `<div class="chip-row">${genres.map((g) => `<span class="badge">${esc(g)}</span>`).join('')}</div>` : ''}
      <p class="details-overview">${esc(item.overview || 'No synopsis available.')}</p>
      <h2 style="margin:8px 0 12px">${movieLike ? 'Stream Feature' : `Episodes (${episodes.length})`}</h2>
      <div id="anime-episodes-list">
        ${episodes
          .map((ep) => {
            const isCurr = savedHist && (savedHist.episode || savedHist.episodeNumber) === ep && !savedHist.completed;
            return `
              <article class="anime-ep-row ${isCurr ? 'current' : ''}" data-anime-ep="${ep}">
                <span class="anime-ep-num">${ep}</span>
                <div class="list-body">
                  <div class="list-title">${movieLike ? `Full ${esc(format)} (Episode 1)` : `Episode ${ep}`}</div>
                  <div class="list-sub">${state.activeAnimeLang.toUpperCase()}${duration ? ` • ${duration} min` : ''}${isCurr && (savedHist.t || 0) > 0 ? ` • Resume ${formatSeconds(savedHist.t)}` : ''}</div>
                </div>
              </article>`;
          })
          .join('')}
      </div>
      ${recommendations.length
        ? `<h2 style="margin:24px 0 12px">More Anime Like This</h2><div class="carousel" style="padding:0">${recommendations.map((r) => posterCardHtml(r)).join('')}</div>`
        : ''}
    </div>
  `;

  host.querySelector('#close-details')?.addEventListener('click', () => overlay.classList.add('hidden'));
  host.querySelector('#anime-play-btn')?.addEventListener('click', () => {
    openPlayer(item, {
      episodeNumber: activeEp,
      episodeTitle: movieLike ? format : `Episode ${activeEp}`,
      lang: state.activeAnimeLang,
      t: state.activeAnimeResumeT,
      totalAnimeEpisodes: playableEpisodes,
    });
  });
  host.querySelector('#anime-watchlist-btn')?.addEventListener('click', () => {
    toggleWatchlist(item);
    renderAnimeDetails();
  });
  host.querySelectorAll('[data-pick-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeAnimeLang = btn.dataset.pickLang;
      setAnimeLang(item.anilistId || item.id, state.activeAnimeLang);
      renderAnimeDetails();
    });
  });
  host.querySelector('#anime-resume-input')?.addEventListener('change', (e) => {
    state.activeAnimeResumeT = Math.max(0, Math.floor(Number(e.target.value) || 0));
    renderAnimeDetails();
  });
  host.querySelector('#anime-resume-plus')?.addEventListener('click', () => {
    state.activeAnimeResumeT += 30;
    renderAnimeDetails();
  });
  host.querySelector('#anime-resume-reset')?.addEventListener('click', () => {
    state.activeAnimeResumeT = 0;
    renderAnimeDetails();
  });
  host.querySelectorAll('[data-anime-ep]').forEach((row) => {
    row.addEventListener('click', () => {
      const ep = Number(row.dataset.animeEp);
      const startT = ep === activeEp ? state.activeAnimeResumeT : 0;
      openPlayer(item, {
        episodeNumber: ep,
        episodeTitle: movieLike ? format : `Episode ${ep}`,
        lang: state.activeAnimeLang,
        t: startT,
        totalAnimeEpisodes: playableEpisodes,
      });
    });
  });
  attachCardHandlers(host);
}

// --- Sandboxed Embed Player (BingeAPI for Movie/TV, AniEmbed for Anime) ---
// Strictly NO Link Inspector, NO allow-popups, NO allow-top-navigation.
function mountEmbedIframe(embedUrl, titleLabel) {
  const host = document.getElementById('player-frame-host');
  host.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.dataset.embedKey = embedUrl;
  iframe.src = embedUrl;
  iframe.setAttribute('frameborder', '0');
  iframe.setAttribute('scrolling', 'no');
  iframe.scrolling = 'no';
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-presentation');
  iframe.setAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
  iframe.setAttribute('allowfullscreen', '');
  iframe.allowFullscreen = true;
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.aspectRatio = '16 / 9';
  iframe.style.border = '0';
  iframe.referrerPolicy = 'origin';
  iframe.title = titleLabel;
  host.appendChild(iframe);
}

function saveAnimeElapsedPosition() {
  const pb = state.activePlayback;
  if (!pb || pb.item.mediaType !== 'anime') return;
  const elapsed = Math.max(0, Math.floor((Date.now() - pb.startedAt) / 1000));
  const nextT = Math.max(0, Math.floor((pb.t || 0) + elapsed));
  if (nextT > (pb.t || 0) + 2) {
    recordHistory(pb.item, {
      episodeNumber: pb.episodeNumber,
      episodeTitle: pb.episodeTitle,
      lang: pb.lang,
      t: nextT,
      completed: false,
    });
  }
}

function openPlayer(item, opts = {}) {
  const {
    seasonNumber = null,
    episodeNumber = 1,
    episodeTitle = '',
    lang = 'sub',
    t = 0,
    totalAnimeEpisodes = 1,
  } = opts;

  let embedUrl;
  let subtitle;
  let playerTitleAttr;
  const safeEp = item.mediaType === 'anime'
    ? resolveAnimeEpisode(episodeNumber, item.mediaFormat)
    : episodeNumber;

  if (item.mediaType === 'anime') {
    const anilistId = item.anilistId || item.id;
    embedUrl = AniEmbedUrls.build({
      anilistId,
      episode: safeEp,
      format: item.mediaFormat || 'TV',
      lang,
    });
    const epLabel = item.mediaFormat === 'MOVIE' ? 'Movie' : `Episode ${safeEp}`;
    subtitle = `${epLabel} • ${lang.toUpperCase()} • AniEmbed`;
    playerTitleAttr = 'Maxtreme AniEmbed Player';
  } else if (item.mediaType === 'tv') {
    embedUrl = BingeApiUrls.tv(item.id, seasonNumber || 1, safeEp || 1);
    subtitle = `Season ${seasonNumber || 1} • Episode ${safeEp || 1}${episodeTitle ? ` — ${episodeTitle}` : ''}`;
    playerTitleAttr = 'Maxtreme BingeAPI Player';
  } else {
    embedUrl = BingeApiUrls.movie(item.id);
    subtitle = 'Movie';
    playerTitleAttr = 'Maxtreme BingeAPI Player';
  }

  state.activePlayback = {
    item,
    seasonNumber,
    episodeNumber: safeEp,
    episodeTitle,
    lang,
    t,
    totalAnimeEpisodes,
    embedUrl,
    startedAt: Date.now(),
  };

  recordHistory(item, {
    seasonNumber,
    episodeNumber: safeEp,
    episodeTitle,
    lang,
    t,
    completed: false,
  });

  document.getElementById('player-title').textContent = item.title;
  document.getElementById('player-subtitle').textContent = subtitle;

  const langBtn = document.getElementById('btn-player-lang');
  if (item.mediaType === 'anime') {
    langBtn.classList.remove('hidden');
    langBtn.textContent = lang.toUpperCase();
  } else {
    langBtn.classList.add('hidden');
  }

  const nextBar = document.getElementById('player-next-bar');
  const nextLabel = document.getElementById('player-next-label');
  if (item.mediaType === 'anime' && item.mediaFormat !== 'MOVIE' && safeEp < totalAnimeEpisodes) {
    nextBar.classList.remove('hidden');
    nextLabel.textContent = `Episode ${safeEp + 1} • ${lang.toUpperCase()}`;
  } else {
    nextBar.classList.add('hidden');
  }

  document.getElementById('overlay-player').classList.remove('hidden');
  mountEmbedIframe(embedUrl, playerTitleAttr);
}

async function runGlobalSearch(page = 1) {
  if (!state.apiKey || !state.search.query.trim()) return;
  state.search.loading = true;
  const data = await tmdbGet('/search/multi', { query: state.search.query.trim(), page });
  const results = (data.results || []).map((r) => normalizeItem(r)).filter(Boolean);
  state.search.page = page;
  state.search.totalPages = Math.min(data.total_pages || 1, 500);
  state.search.items = page === 1 ? results : [...state.search.items, ...results];
  state.search.loading = false;

  const grid = document.getElementById('search-results-grid');
  grid.innerHTML = state.search.items.map((it) => posterCardHtml(it)).join('');
  attachCardHandlers(grid);
  document
    .getElementById('search-load-more-wrap')
    .classList.toggle('hidden', state.search.page >= state.search.totalPages);
}

// Wire Static Chrome Events
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('btn-open-search')?.addEventListener('click', () => {
  document.getElementById('overlay-search').classList.remove('hidden');
  document.getElementById('global-search-input').focus();
});

document.getElementById('btn-close-search')?.addEventListener('click', () => {
  document.getElementById('overlay-search').classList.add('hidden');
});

let searchDebounce;
document.getElementById('global-search-input')?.addEventListener('input', (e) => {
  state.search.query = e.target.value;
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => runGlobalSearch(1), 300);
});

document.getElementById('btn-search-load-more')?.addEventListener('click', () => {
  runGlobalSearch(state.search.page + 1);
});

document.getElementById('btn-close-player')?.addEventListener('click', () => {
  saveAnimeElapsedPosition();
  document.getElementById('player-frame-host').innerHTML = '';
  document.getElementById('overlay-player').classList.add('hidden');
  renderLibrary();
});

document.getElementById('btn-player-lang')?.addEventListener('click', () => {
  const pb = state.activePlayback;
  if (!pb || pb.item.mediaType !== 'anime') return;
  const elapsed = Math.max(0, Math.floor((Date.now() - pb.startedAt) / 1000));
  const nextLang = pb.lang === 'sub' ? 'dub' : 'sub';
  setAnimeLang(pb.item.anilistId || pb.item.id, nextLang);
  openPlayer(pb.item, {
    episodeNumber: pb.episodeNumber,
    episodeTitle: pb.episodeTitle,
    lang: nextLang,
    t: (pb.t || 0) + elapsed,
    totalAnimeEpisodes: pb.totalAnimeEpisodes,
  });
});

document.getElementById('btn-player-next')?.addEventListener('click', () => {
  const pb = state.activePlayback;
  if (!pb || pb.item.mediaType !== 'anime') return;
  const nextEp = pb.episodeNumber + 1;
  openPlayer(pb.item, {
    episodeNumber: nextEp,
    episodeTitle: `Episode ${nextEp}`,
    lang: pb.lang,
    t: 0,
    totalAnimeEpisodes: pb.totalAnimeEpisodes,
  });
});

document.getElementById('btn-player-reload')?.addEventListener('click', () => {
  if (state.activePlayback) {
    mountEmbedIframe(
      state.activePlayback.embedUrl,
      state.activePlayback.item.mediaType === 'anime' ? 'Maxtreme AniEmbed Player' : 'Maxtreme BingeAPI Player'
    );
  }
});

document.getElementById('btn-player-complete')?.addEventListener('click', () => {
  if (!state.activePlayback) return;
  const { item, seasonNumber, episodeNumber, episodeTitle, lang } = state.activePlayback;
  recordHistory(item, { seasonNumber, episodeNumber, episodeTitle, lang, t: 0, completed: true });
  renderLibrary();
  document.getElementById('player-frame-host').innerHTML = '';
  document.getElementById('overlay-player').classList.add('hidden');
});

loadHomeFeed();
renderAnime();
renderLibrary();
renderSettings();
