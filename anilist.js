const ANILIST_ENDPOINT = 'https://graphql.anilist.co';
const CACHE_PREFIX = 'maxtreme_anilist_cache_';
const FEED_TTL_MS = 10 * 60 * 1000;
const SEARCH_TTL_MS = 5 * 60 * 1000;
const DETAILS_TTL_MS = 30 * 60 * 1000;
const MAX_RETRIES = 3;

const memoryCache = new Map();

const SINGLE_EP_FORMATS = new Set(['MOVIE', 'OVA', 'SPECIAL']);

const MEDIA_CARD_FIELDS = `
  id
  title { romaji english native }
  description(asHtml: false)
  coverImage { extraLarge large }
  bannerImage
  averageScore
  popularity
  format
  episodes
  seasonYear
  startDate { year }
`;

const QUERY_CATALOG_SORT = `
  query ($page: Int, $perPage: Int, $sort: [MediaSort]) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { currentPage hasNextPage }
      media(type: ANIME, sort: $sort, isAdult: false) {
        ${MEDIA_CARD_FIELDS}
      }
    }
  }
`;

const QUERY_SEASONAL = `
  query ($page: Int, $perPage: Int, $season: MediaSeason, $seasonYear: Int) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { currentPage hasNextPage }
      media(type: ANIME, season: $season, seasonYear: $seasonYear, sort: POPULARITY_DESC, isAdult: false) {
        ${MEDIA_CARD_FIELDS}
      }
    }
  }
`;

const QUERY_SEARCH = `
  query ($page: Int, $perPage: Int, $search: String) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { currentPage hasNextPage }
      media(type: ANIME, search: $search, sort: SEARCH_MATCH, isAdult: false) {
        ${MEDIA_CARD_FIELDS}
      }
    }
  }
`;

const QUERY_DETAILS = `
  query ($id: Int) {
    Media(id: $id, type: ANIME) {
      ${MEDIA_CARD_FIELDS}
      duration
      status
      season
      genres
      studios(isMain: true) { nodes { name } }
      nextAiringEpisode { episode airingAt }
      recommendations(sort: RATING_DESC, perPage: 12) {
        nodes {
          mediaRecommendation {
            ${MEDIA_CARD_FIELDS}
          }
        }
      }
    }
  }
`;

export function isSingleEpAnime(format, totalEpisodes) {
  const upper = String(format || '').toUpperCase();
  if (upper === 'MOVIE') return true;
  if (SINGLE_EP_FORMATS.has(upper) && (!totalEpisodes || totalEpisodes <= 1)) return true;
  return false;
}

export function resolveAnimeEpisode(requestedEpisode, format) {
  const upper = String(format || '').toUpperCase();
  if (upper === 'MOVIE') return 1;
  const n = Math.floor(Number(requestedEpisode) || 1);
  return n >= 1 ? n : 1;
}

export const AniEmbedUrls = {
  build({ anilistId, episode = 1, format = 'TV', lang = 'sub' }) {
    const id = Number(anilistId);
    if (!Number.isFinite(id) || id <= 0) {
      throw new Error('Invalid AniList ID');
    }
    const safeEp = resolveAnimeEpisode(episode, format);
    return lang === 'dub'
      ? `https://aniembed.se/e/${id}/${safeEp}?lang=dub`
      : `https://aniembed.se/e/${id}/${safeEp}`;
  },
};

function stripHtml(raw) {
  return String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .trim();
}

function currentSeasonAndYear() {
  const d = new Date();
  const m = d.getMonth();
  const year = d.getFullYear();
  const season = m <= 2 ? 'WINTER' : m <= 5 ? 'SPRING' : m <= 8 ? 'SUMMER' : 'FALL';
  return { season, year };
}

function readCache(key) {
  const now = Date.now();
  const mem = memoryCache.get(key);
  if (mem && mem.expiresAt > now) return mem.data;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.expiresAt > now) {
      memoryCache.set(key, parsed);
      return parsed.data;
    }
    localStorage.removeItem(CACHE_PREFIX + key);
  } catch {
    return null;
  }
  return null;
}

function writeCache(key, data, ttlMs) {
  const entry = { data, expiresAt: Date.now() + ttlMs };
  memoryCache.set(key, entry);
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(entry));
  } catch {
    // Ignore quota errors
  }
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function executeGraphQl(cacheKey, query, variables, ttlMs) {
  const cached = readCache(cacheKey);
  if (cached) return cached;

  let attempt = 0;
  let backoffMs = 900;
  while (true) {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });

    if (res.status === 429 && attempt < MAX_RETRIES) {
      const retryHeader = Number(res.headers.get('Retry-After'));
      const waitMs = Number.isFinite(retryHeader) && retryHeader > 0
        ? Math.min(Math.max(retryHeader * 1000, 500), 10000)
        : backoffMs;
      attempt += 1;
      backoffMs *= 2;
      await sleep(waitMs);
      continue;
    }

    if (!res.ok) {
      throw new Error(`AniList error (${res.status})`);
    }

    const json = await res.json();
    if (json.errors && !json.data) {
      throw new Error(json.errors[0]?.message || 'AniList GraphQL error');
    }

    writeCache(cacheKey, json.data, ttlMs);
    return json.data;
  }
}

export function normalizeAnime(media) {
  if (!media || !media.id) return null;
  const titleObj = media.title || {};
  const title = titleObj.english || titleObj.romaji || titleObj.native || 'Untitled Anime';
  const cover = media.coverImage || {};
  const posterUrl = cover.extraLarge || cover.large || '';
  const backdropUrl = media.bannerImage || posterUrl;
  const avgScore = Number(media.averageScore || 0);
  const year = media.seasonYear || media.startDate?.year || '';
  const format = String(media.format || 'TV').toUpperCase();
  const episodes = media.episodes && media.episodes > 0 ? Number(media.episodes) : null;

  return {
    id: Number(media.id),
    anilistId: Number(media.id),
    mediaType: 'anime',
    mediaFormat: format,
    totalEpisodes: episodes,
    title,
    overview: stripHtml(media.description),
    posterPath: posterUrl,
    backdropPath: backdropUrl,
    rating: avgScore > 0 ? avgScore / 10 : 0,
    releaseYear: year ? String(year) : '',
    genreIds: [],
  };
}

export async function fetchAnimeFeed(filter = 'trending', page = 1, perPage = 24) {
  let data;
  if (filter === 'seasonal') {
    const { season, year } = currentSeasonAndYear();
    data = await executeGraphQl(
      `seasonal_${season}_${year}_p${page}_n${perPage}`,
      QUERY_SEASONAL,
      { page, perPage, season, seasonYear: year },
      FEED_TTL_MS
    );
  } else if (filter === 'popular') {
    data = await executeGraphQl(
      `popular_p${page}_n${perPage}`,
      QUERY_CATALOG_SORT,
      { page, perPage, sort: ['POPULARITY_DESC'] },
      FEED_TTL_MS
    );
  } else {
    data = await executeGraphQl(
      `trending_p${page}_n${perPage}`,
      QUERY_CATALOG_SORT,
      { page, perPage, sort: ['TRENDING_DESC'] },
      FEED_TTL_MS
    );
  }
  const pageObj = data?.Page || {};
  return {
    items: (pageObj.media || []).map(normalizeAnime).filter(Boolean),
    currentPage: pageObj.pageInfo?.currentPage || page,
    hasNextPage: Boolean(pageObj.pageInfo?.hasNextPage),
  };
}

export async function searchAnimeCatalog(queryText, page = 1, perPage = 24) {
  const trimmed = String(queryText || '').trim();
  if (!trimmed) return { items: [], currentPage: 1, hasNextPage: false };
  const data = await executeGraphQl(
    `search_${trimmed.toLowerCase()}_p${page}_n${perPage}`,
    QUERY_SEARCH,
    { page, perPage, search: trimmed },
    SEARCH_TTL_MS
  );
  const pageObj = data?.Page || {};
  return {
    items: (pageObj.media || []).map(normalizeAnime).filter(Boolean),
    currentPage: pageObj.pageInfo?.currentPage || page,
    hasNextPage: Boolean(pageObj.pageInfo?.hasNextPage),
  };
}

export async function fetchAnimeDetails(anilistId) {
  const id = Number(anilistId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Invalid AniList ID');
  const data = await executeGraphQl(
    `details_${id}`,
    QUERY_DETAILS,
    { id },
    DETAILS_TTL_MS
  );
  const media = data?.Media;
  if (!media) throw new Error('Anime details not found');
  const item = normalizeAnime(media);
  const nextAirEp = media.nextAiringEpisode?.episode || null;
  const playableEpisodes = item.mediaFormat === 'MOVIE'
    ? 1
    : (item.totalEpisodes && item.totalEpisodes > 0)
      ? item.totalEpisodes
      : (nextAirEp && nextAirEp > 1)
        ? nextAirEp - 1
        : 1;
  const seasonLabel = media.season && media.seasonYear
    ? `${media.season[0]}${media.season.slice(1).toLowerCase()} ${media.seasonYear}`
    : (item.releaseYear || '');

  return {
    item,
    format: item.mediaFormat,
    totalEpisodes: item.totalEpisodes,
    playableEpisodes,
    duration: media.duration || null,
    status: media.status ? media.status.replaceAll('_', ' ') : '',
    seasonLabel,
    genres: media.genres || [],
    studios: (media.studios?.nodes || []).map((n) => n.name).filter(Boolean),
    recommendations: (media.recommendations?.nodes || [])
      .map((n) => normalizeAnime(n?.mediaRecommendation))
      .filter(Boolean),
  };
}
