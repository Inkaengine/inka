// Canonical adapter results in Plone's REST shape — shared by the admin and by
// frontends that read a CMS through an adapter.
export { plonify, documentToPlone } from './plonify.js';
import { plonify } from './plonify.js';

/**
 * @volto-hydra/helpers
 *
 * Pure data helpers extracted from `packages/hydra-js/hydra.src.js`.
 *
 * Importing this module must be safe from any JS runtime — browsers,
 * Node servers (Astro / Nuxt server / Express render endpoints), and
 * SSR build steps. It must NOT depend on `window`, `document`,
 * `postMessage`, the Bridge class, or anything that requires the
 * iframe-admin handshake.
 *
 * The two "almost-pure" helpers — `expandListingBlocks` and
 * `ploneFetchItems` — touch the network (fetch) and may consult
 * `window.__hydraBridge` / cookies *if available*, but they are
 * SSR-safe via `typeof window` guards. They are also re-exported from
 * `@volto-hydra/hydra-js` for back-compat so existing callers keep
 * working unchanged.
 */

import { ADDRESS_SOURCE, sourceValue } from './catalogAddress.js';
import { linkRefs } from './mappingConversions.js';
export { ADDRESS_SOURCE, sourceValue } from './catalogAddress.js';
// A form question's rules, read alike by a frontend's form and the mock's @submit-form.
export { isComplete, ruleMet, rulesHold } from './questionRules.js';
// A block's template membership: read and written only through these (#895).
export * from './templateMembership.js';
import {
  MEMBERSHIP_KEYS,
  assignTemplate,
  clearTemplate,
  instanceOf,
  isFixed,
  isReadOnly,
  slotOf,
  templateIdOf,
  templateOf,
  withTemplate,
} from './templateMembership.js';

////////////////////////////////////////////////////////////////////////////////
// Internal: SSR-safe logging + auth header
////////////////////////////////////////////////////////////////////////////////

// Debug logging - disabled by default, enable via window.HYDRA_DEBUG or
// _hydra_debug URL param. Mirrors the gate used in hydra.src.js so the
// two modules log consistently.
let debugEnabled = false;
try {
  debugEnabled =
    typeof window !== 'undefined' &&
    !!(
      window.HYDRA_DEBUG ||
      (window.location?.search &&
        new URLSearchParams(window.location.search).has('_hydra_debug'))
    );
} catch {
  /* SSR or restricted environment */
}
function log(...args) {
  if (!debugEnabled && !(typeof window !== 'undefined' && window.HYDRA_DEBUG))
    return;
  const runId = typeof window !== 'undefined' && window.__testRunId;
  const prefix = runId != null ? `[HYDRA][RUN-${runId}]` : '[HYDRA]';
  console.log(prefix, ...args);
}

/**
 * SSR-safe minimal token cookie reader — mirrors the cookie-only path
 * of hydra-js's `getTokenFromCookie`. Returns null in any non-browser
 * environment.
 */
function _getTokenFromCookie() {
  if (typeof document === 'undefined') {
    return null;
  }
  const name = 'access_token=';
  const decodedCookie = decodeURIComponent(document.cookie);
  const cookieArray = decodedCookie.split(';');
  for (let i = 0; i < cookieArray.length; i++) {
    let cookie = cookieArray[i].trim();
    if (cookie.indexOf(name) === 0) {
      return cookie.substring(name.length, cookie.length);
    }
  }
  return null;
}

/**
 * SSR-safe minimal access-token reader — mirrors hydra-js's
 * `getAccessToken` but without sessionStorage writes in non-browser
 * environments. Order: URL `access_token` param → sessionStorage →
 * cookie, the stored two inside the admin's iframe only (a public page
 * that found the editor's token fetched signed in and rendered a 500).
 * Returns null on server.
 */
export function getAccessToken() {
  if (typeof window === 'undefined') {
    return null;
  }
  const urlToken = new URL(window.location.href).searchParams.get(
    'access_token',
  );
  if (urlToken) {
    sessionStorage.setItem('hydra_access_token', urlToken);
    return urlToken;
  }
  const inAdminIframe =
    window.name.startsWith('hydra-edit:') ||
    window.name.startsWith('hydra-view:');
  if (!inAdminIframe) {
    return null;
  }
  return sessionStorage.getItem('hydra_access_token') || _getTokenFromCookie();
}

/**
 * SSR-safe auth headers — returns Bearer if a token is reachable, else
 * just `{ Accept: 'application/json' }`. Mirrors hydra-js's
 * `getAuthHeaders` so server-side and client-side fetchers produce
 * matching requests.
 */
function _getAuthHeaders() {
  const token = getAccessToken();
  if (token) {
    return {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
  }
  return {
    Accept: 'application/json',
  };
}

////////////////////////////////////////////////////////////////////////////////
// contentPath
////////////////////////////////////////////////////////////////////////////////

/**
 * Convert an absolute API URL to a frontend-relative path.
 *
 * Content URLs from the Plone REST API (e.g. @id fields in listing items)
 * use the API base URL. Pass your API base URL to convert them to
 * frontend-relative paths. Note: the bridge may not be initialised in
 * non-edit mode, so the API URL must be provided by the frontend itself.
 *
 * @param {string} url - URL to convert (absolute or relative)
 * @param {string} apiUrl - API base URL (e.g. 'https://api.example.com')
 * @returns {string} Relative path if url starts with apiUrl, otherwise url unchanged
 */
export function contentPath(url, apiUrl) {
  if (!url || !apiUrl || typeof url !== 'string') return url || '';
  if (url.startsWith(apiUrl)) {
    const rel = url.slice(apiUrl.length);
    return rel.startsWith('/') ? rel : '/' + rel;
  }
  return url;
}

////////////////////////////////////////////////////////////////////////////////
// combineQueries: the query builder's own step, one criterion per index
////////////////////////////////////////////////////////////////////////////////

/**
 * Several querystring queries as ONE valid query.
 *
 * plone.app.querystring turns a query into a single catalog query keyed by
 * index, so a second criterion on an index REPLACES the first: "type is any of
 * [Document]" then "any of [Image]" returns exactly the Images. Criteria from
 * different places (a listing's own query, a search block's facets, what a
 * site always leaves out) therefore have to be combined, not appended:
 *
 *   any of + any of   → the values both allow ("list contains" counts as
 *     "any of": Plone runs both as the index's own query, any of the values)
 *   none of + none of → every value either leaves out
 *   any of + none of  → the "any of" values less the "none of" ones
 *   the same criterion twice → once
 *   two date bounds on one index, or several paths → kept: Plone merges those
 *     itself (a "from" and a "to" make a range; paths are searched together)
 *
 * An "any of" left with no values means the criteria together match nothing
 * (a facet outside what the listing's own query allows). No query can say so:
 * to the catalog an empty "any of" is no restriction at all. So the answer is
 * `null`, no query, and the caller lists nothing without asking.
 *
 * Anything else on an index that already has a criterion is an error, naming
 * it, rather than one criterion silently replacing another.
 *
 * @param {...Array<{i: string, o: string, v?: unknown}>} queries
 * @returns {Array<{i: string, o: string, v?: unknown}>|null} a new list (the
 *   inputs are not changed), or null when nothing can match
 */
const ANY = 'plone.app.querystring.operation.selection.any';
const NONE = 'plone.app.querystring.operation.selection.none';
const LIST_CONTAINS = 'plone.app.querystring.operation.list.contains';
const DATE_BOUND = /\.date\.(largerThan|lessThan|largerThanRelativeDate|lessThanRelativeDate)$/;

const MATCHES_NOTHING = Symbol('matches nothing');
const same = (a, b) => a.o === b.o && JSON.stringify(a.v) === JSON.stringify(b.v);
const values = (c) => (Array.isArray(c.v) ? c.v : c.v === undefined ? [] : [c.v]);

const asAny = (c) => (c.o === LIST_CONTAINS ? { ...c, o: ANY } : c);

function combineTwo(keptAsSaved, nextAsSaved) {
  const kept = asAny(keptAsSaved);
  const next = asAny(nextAsSaved);
  const { i } = next;
  if (kept.o === NONE && next.o === NONE) {
    return { ...kept, v: [...new Set([...values(kept), ...values(next)])] };
  }
  let any;
  if (kept.o === ANY && next.o === ANY) {
    const allowed = new Set(values(next));
    any = values(kept).filter((x) => allowed.has(x));
  } else if ((kept.o === ANY && next.o === NONE) || (kept.o === NONE && next.o === ANY)) {
    const [a, n] = kept.o === ANY ? [kept, next] : [next, kept];
    const left = new Set(values(n));
    any = values(a).filter((x) => !left.has(x));
  } else {
    throw new Error(
      `combineQueries: index "${i}" has ${kept.o} ${JSON.stringify(kept.v)} and ${next.o} ${JSON.stringify(next.v)}; ` +
        'Plone keeps only one criterion per index, and these cannot be combined',
    );
  }
  if (any.length === 0) return MATCHES_NOTHING;
  return { i, o: ANY, v: any };
}

function combineQueries(...queries) {
  const out = [];
  for (const criterion of queries.flat()) {
    const { i } = criterion;
    const onIndex = out.filter((c) => c.i === i);
    if (onIndex.some((c) => same(c, criterion))) continue;
    if (onIndex.length === 0 || i === 'path') {
      out.push({ ...criterion });
      continue;
    }
    if (DATE_BOUND.test(criterion.o) && onIndex.every((c) => DATE_BOUND.test(c.o))) {
      out.push({ ...criterion });
      continue;
    }
    if (onIndex.length > 1) {
      throw new Error(`combineQueries: index "${i}" already has ${onIndex.length} criteria`);
    }
    const combined = combineTwo(onIndex[0], criterion);
    if (combined === MATCHES_NOTHING) return null;
    out[out.indexOf(onIndex[0])] = combined;
  }
  return out;
}

////////////////////////////////////////////////////////////////////////////////
// How a search block sorts
////////////////////////////////////////////////////////////////////////////////
//
// plone/volto#4000: a keyword is ranked by relevance unless the reader chose a
// sort; with no keyword the listing's own sort applies (relevance has nothing
// to rank). A sort the reader chose is dropped when the keyword starts or ends,
// and kept while one keyword changes to another. A frontend keeps the keyword
// and the chosen sort however it likes (URL, state); these answer the rules.

/**
 * Whether a search box's text is a keyword Plone can search for: it has a
 * letter or a digit. A term without one (a lone `"`, `()`) makes Plone's text
 * index fail, so a frontend drops it, and text of nothing else is no keyword.
 *
 * @param {string|null|undefined} text - The search box's text
 * @returns {boolean}
 */
export function hasSearchKeyword(text) {
  return /[\p{L}\p{N}]/u.test(text || '');
}

/**
 * Whether a sort the reader chose stays when the search text changes: not when
 * a keyword starts or ends. A new keyword is then ranked by relevance, and with
 * the keyword gone the listing's own sort is back.
 *
 * @param {string|null|undefined} beforeText - The search text before
 * @param {string|null|undefined} nextText - The search text now
 * @returns {boolean}
 */
export function keepsChosenSort(beforeText, nextText) {
  return hasSearchKeyword(beforeText) === hasSearchKeyword(nextText);
}

/**
 * The sort criteria for buildQuerystringSearchBody's `extraCriteria`: the sort
 * the reader chose, else relevance (`sort_on: null`) with a keyword, else none
 * (the listing's own sort applies).
 *
 * @param {string|null|undefined} text - The search text
 * @param {string|null|undefined} sortOn - The sort the reader chose, if any
 * @param {string|null|undefined} [sortOrder] - Its order, if chosen
 * @returns {{sort_on?: string|null, sort_order?: string}}
 */
export function searchSort(text, sortOn, sortOrder) {
  if (sortOn) {
    return sortOrder ? { sort_on: sortOn, sort_order: sortOrder } : { sort_on: sortOn };
  }
  return hasSearchKeyword(text) ? { sort_on: null } : {};
}

////////////////////////////////////////////////////////////////////////////////
// buildQuerystringSearchBody
////////////////////////////////////////////////////////////////////////////////

/**
 * Build the request body for @querystring-search endpoint.
 * This is the Plone endpoint that accepts Volto's querystring format.
 *
 * @param {Object} queryConfig - Volto querystring configuration
 * @param {Array} queryConfig.query - Array of query conditions [{i, o, v}, ...]
 * @param {string} [queryConfig.sort_on] - Field to sort on
 * @param {string} [queryConfig.sort_order] - 'ascending' or 'descending'
 * @param {number} [queryConfig.limit] - Maximum number of results (0 = unlimited)
 * @param {Object} [paging] - Paging options
 * @param {number} [paging.b_start=0] - Starting index
 * @param {number} [paging.b_size=10] - Number of items per page
 * @param {Object} [extraCriteria={}] - Additional query criteria (for search blocks)
 * @param {string} [extraCriteria.SearchableText] - Text search term
 * @param {string|null} [extraCriteria.sort_on] - Override sort field. `null` asks
 *   for relevance: the body names no sort, so Plone ranks the SearchableText
 *   matches (it needs a SearchableText; without one this throws).
 * @param {string} [extraCriteria.sort_order] - Override sort order
 * @param {Array<{i: string, o: string, v: *}>} [extraCriteria.criteria] - The
 *   search block's facets, as the criteria the frontend built from them: it
 *   knows each facet's kind, so it picks the operation (e.g. a type facet's
 *   `{ i: 'portal_type', o: '…selection.any', v: ['Document'] }`, a text
 *   facet's `{ i: 'Title', o: '…string.contains', v: 'annual report' }`).
 *   Merged with the listing's own query, one criterion per index. A
 *   `facet.*` key throws: facets come only as criteria.
 * @returns {Object|null} Request body for POST to @querystring-search, or
 *   null when the criteria together can match nothing (a facet value outside
 *   what the listing's own query allows): list nothing, ask nothing.
 */
/**
 * What a VISITOR asked a search block for, named rather than spelled as
 * criteria.
 *
 * A listing's stored criteria are already in the backend's own spelling: they
 * were written by the sidebar out of what the adapter advertised, and they come
 * back untouched. The visitor's input is the other half, and it has no stored
 * form at all — ticking two tags or typing in the search box has to become a
 * query at request time.
 *
 * `buildQuerystringSearchBody` does that by writing Plone operation ids
 * (`string.contains`, `selection.any`, `date.largerThan`), which is right when
 * the frontend is reading Plone and wrong everywhere else: those ids mean
 * nothing to WordPress, and a WordPress search block that sent them would
 * return an unfiltered listing. So for an adapter the input stays NAMED — text,
 * a set of values, a date window, a location — and the adapter turns it into
 * its own operations, the only place that knows which ones exist.
 *
 * These four are the basic kinds a search block collects. A facet an adapter
 * cannot serve never reaches here: the schema offers only indexes whose
 * declared operations support it.
 */
export function searchInputsFrom(queryConfig, extraCriteria = {}, contextPath) {
  const inputs = {};

  if (extraCriteria.SearchableText) inputs.text = extraCriteria.SearchableText;

  const filters = [];
  const ranges = {};
  for (const [key, value] of Object.entries(extraCriteria)) {
    if (!key.startsWith('facet.')) continue;
    const field = key.replace('facet.', '');
    const dateMatch = field.match(/^(.+)\.(after|before)$/);
    if (dateMatch) {
      // A from and a to are two facet keys on ONE index, each carrying its
      // direction, so they are collected back into a single window here.
      const [, index, direction] = dateMatch;
      const v = Array.isArray(value) ? value[0] : value;
      if (v) {
        ranges[index] = ranges[index] ?? { i: index };
        ranges[index][direction === 'after' ? 'from' : 'to'] = v;
      }
    } else {
      filters.push({ i: field, values: Array.isArray(value) ? value : [value] });
    }
  }
  if (filters.length) inputs.filters = filters;
  if (Object.keys(ranges).length) inputs.ranges = Object.values(ranges);

  // A listing with no criteria of its own means "what is in this page",
  // which is a location question the adapter answers in its own terms —
  // Plone a path query, WordPress ?parent=, Drupal the menu. `depth: 1` is
  // the children; a block that sets its own depth asks for the subtree.
  const hasQuery = (queryConfig?.query ?? []).length > 0;
  if (!hasQuery && contextPath) {
    inputs.under = {
      path: contextPath,
      ...(queryConfig?.depth !== undefined ? {} : { depth: 1 }),
    };
  }
  return inputs;
}

export function buildQuerystringSearchBody(
  queryConfig,
  paging = {},
  extraCriteria = {},
) {
  const { b_start = 0, b_size = 10 } = paging;

  // When no queryConfig at all (listing with no querystring configured),
  // default to current folder contents in folder order — matching Plone's
  // behavior for unconfigured listing blocks.
  const hasQuery =
    queryConfig?.query &&
    Array.isArray(queryConfig.query) &&
    queryConfig.query.length > 0;

  let query;
  if (hasQuery) {
    // Clone to avoid mutations
    query = [...queryConfig.query];
  } else {
    // Default: the context's CONTENTS — its direct children (`.::1`), which is
    // what Volto shows for a listing with no criteria. `.` alone is the whole
    // subtree: a converted site's page listed 25 items (every language folder's
    // sub-pages) where the source listed its 7 languages. A listing that sets
    // its own `depth` keeps it (applied below).
    query = [
      {
        i: 'path',
        o: 'plone.app.querystring.operation.string.relativePath',
        v: queryConfig?.depth !== undefined ? '.' : '.::1',
      },
    ];
  }

  // Merge extraCriteria into query.
  //
  // The search box's text. SearchableText is Plone's full-text index, whose
  // criterion is one search term, a string (plone.app.querystring hands it to
  // munge_search_term). A keyword box inside a frontend's filters is joined
  // into it by the frontend.
  const searchText =
    typeof extraCriteria.SearchableText === 'string' && extraCriteria.SearchableText.trim()
      ? extraCriteria.SearchableText
      : '';
  if (searchText) {
    // queryType (plone6): "search" = Advanced (word/phrase) → the ZCTextIndex
    // `string.search` operation; anything else = Standard substring
    // (`string.contains`, the default). Only "search" switches it.
    query.push({
      i: 'SearchableText',
      o:
        extraCriteria.queryType === 'search'
          ? 'plone.app.querystring.operation.string.search'
          : 'plone.app.querystring.operation.string.contains',
      v: searchText,
    });
  }

  // The facets: the criteria the frontend built from them. It knows each
  // facet's kind and is built for its backend, so it chooses the operation (a
  // value facet's selection.any, a text facet's string.contains, a date
  // range's largerThan / lessThan); they are merged with the listing's own
  // query below. Facets used to come as `facet.<field>` keys this parsed, which
  // lost what the frontend knew (a text facet became a list of values).
  for (const key of Object.keys(extraCriteria)) {
    if (key.startsWith('facet.')) {
      throw new Error(
        `buildQuerystringSearchBody: ${key}: facets come as extraCriteria.criteria, ` +
          'the criteria the frontend built from them ({i, o, v}), not as facet.* keys',
      );
    }
  }
  (extraCriteria.criteria ?? []).forEach((c, n) => {
    if (typeof c?.i !== 'string' || typeof c?.o !== 'string') {
      throw new Error(
        `buildQuerystringSearchBody: extraCriteria.criteria[${n}] needs an index (i) and an operation (o), got ${JSON.stringify(c)}`,
      );
    }
    query.push({ ...c });
  });
  // One criterion per index: a facet on an index the listing's own query
  // already restricts is combined with it, not appended, which would make
  // Plone keep only the facet (combineQueries).
  // A facet outside the listing's own criterion matches nothing: the listing's
  // query is the base, and a facet narrows within it.
  query = combineQueries(query);

  // Default sort: folder order for unconfigured listings, effective date
  // (newest first) for configured ones. Descending is the default ONLY for that
  // implicit effective-date sort. A listing that names its own sort_on without a
  // sort_order gets Plone's own default, ascending — forcing descending there
  // reversed every folder-order listing on real Plone.
  //
  // Relevance is no sort at all: Plone ranks a SearchableText search only when
  // the request names no sort_on. `sort_on: null` asks for it, as a choice —
  // unlike a missing sort_on, which takes the listing's own sort.
  const relevance = extraCriteria.sort_on === null;
  if (relevance && !searchText) {
    throw new Error(
      'buildQuerystringSearchBody: relevance (sort_on: null) ranks SearchableText matches, and no SearchableText was given',
    );
  }
  if (query === null) return null;
  const explicitSortOn = extraCriteria.sort_on || queryConfig?.sort_on;
  const defaultSort = hasQuery ? 'effective' : 'getObjPositionInParent';
  const defaultOrder = hasQuery && !explicitSortOn ? 'descending' : 'ascending';

  const body = {
    query,
    ...(relevance
      ? {}
      : {
          sort_on: explicitSortOn || defaultSort,
          sort_order:
            extraCriteria.sort_order || queryConfig?.sort_order || defaultOrder,
        }),
    b_start,
    b_size,
    metadata_fields: '_all',
  };

  // Depth belongs ON the path criterion, encoded in its VALUE as `path::depth`
  // (`.::1`, `/docs::2`); a bare path is a recursive query. A top-level `depth`
  // field on the request body is NOT honoured by @querystring-search — it is
  // accepted and silently ignored, and inside the criterion as an object it
  // errors with "index 'UID': option 'depth' is not valid".
  //
  // This used to set `body.depth` and so did nothing: a listing configured with
  // depth 1 still matched the whole subtree, which put every nested Image into
  // the /components index (`.` → 107 items, `.::1` → 33).
  if (queryConfig?.depth !== undefined) {
    for (const criterion of body.query) {
      if (criterion.i !== 'path') continue;
      if (typeof criterion.v !== 'string' || criterion.v.includes('::')) continue;
      criterion.v = `${criterion.v}::${queryConfig.depth}`;
    }
  }

  // Add limit if specified (0 or undefined means no limit)
  if (queryConfig?.limit && queryConfig.limit > 0) {
    body.limit = queryConfig.limit;
  }

  return body;
}

////////////////////////////////////////////////////////////////////////////////
// calculatePaging
////////////////////////////////////////////////////////////////////////////////

/**
 * Calculate paging information from search results.
 *
 * @param {number} itemsTotal - Total number of items
 * @param {number} bSize - Items per page
 * @param {number} currentPage - Current page index (0-based)
 * @returns {Object} Paging info with pages array, prev, next, last
 */
export function calculatePaging(itemsTotal, bSize, currentPage = 0) {
  if (!bSize || bSize <= 0 || !itemsTotal || itemsTotal <= 0) {
    return {
      pages: [],
      prev: null,
      next: null,
      last: null,
      totalPages: 0,
      currentPage: 0,
      totalItems: 0,
    };
  }

  const totalPages = Math.ceil(itemsTotal / bSize);
  const pages = Array.from({ length: totalPages }, (_, i) => ({
    start: i * bSize,
    page: i + 1,
  }));

  // Get a window of pages around current page (show 5 pages max)
  const windowStart = Math.max(0, currentPage - 2);
  const windowEnd = Math.min(totalPages, currentPage + 3);
  const visiblePages = pages.slice(windowStart, windowEnd);

  return {
    pages: visiblePages,
    prev: currentPage > 0 ? currentPage - 1 : null,
    next: currentPage < totalPages - 1 ? currentPage + 1 : null,
    last: totalPages - 1,
    totalPages,
    currentPage,
    totalItems: itemsTotal,
  };
}

////////////////////////////////////////////////////////////////////////////////
// staticBlocks (+ computePagingUI helper)
////////////////////////////////////////////////////////////////////////////////

/**
 * Expand listing blocks by fetching query results and converting items to blocks.
 * Uses itemType and fieldMapping from each listing block to determine output format.
 * Each listing is replaced by multiple blocks of the specified itemType in the layout.
 * Works with any fetch library (Nuxt $fetch, React Query, SWR, etc.)
 *
 * @param {Object} blocks - Block data keyed by block ID
 * @param {Array} blocksLayout - Ordered array of block IDs (blocks_layout.items)
 * @param {Object} options
 * @param {string} [options.apiUrl] - Base API URL (required if no fetcher provided)
 * @param {string} options.contextPath - Current content path for relative queries
 * @param {number} [options.page=0] - Current page number (0-indexed)
 * @param {number} [options.pageSize=10] - Number of elements per page
 * @param {Function} [options.fetcher] - Custom fetch function(path, body, headers) => Promise<response>
 * @param {Object} [options.extraCriteria={}] - Additional query criteria (for search blocks)
 * @param {string} [options.extraCriteria.SearchableText] - Text search term
 * @param {string} [options.extraCriteria.sort_on] - Override sort field
 * @param {string} [options.extraCriteria.sort_order] - Override sort order ('ascending'|'descending')
 * @param {Array<{i: string, o: string, v: *}>} [options.extraCriteria.criteria] - The search block's
 *   facets, as the criteria the frontend built (buildQuerystringSearchBody)
 * @param {string} options.itemTypeField - The listing field that holds its item type: the
 *   recipe's `typeField` (e.g. 'variation'). The editor stores the type there, picked or
 *   the one the listing's position allows; a listing without one is refused.
 * @param {string} [options.mappingField='fieldMapping'] - The listing field that holds its
 *   mapping: the recipe's `mappingField`.
 * @param {string} [options.defaultsField='itemDefaults'] - The prefix of the listing fields
 *   that hold its item defaults (`<defaultsField>_<field>`): the recipe's `defaultsField`.
 * @returns {Promise<{items: Array, paging: Object}>}
 *   - items: Array of blocks, each with @uid (block ID for data-block-uid) and @type
 *   - paging: { currentPage, totalPages, totalItems, prev, next, pages }
 *
 * @example
 * // A listing as the editor stores it (recipe: typeField 'variation',
 * // mappingField 'fieldMapping', defaultsField 'itemDefaults'):
 * // {
 * //   '@type': 'listing',
 * //   'variation': 'teaser',
 * //   'fieldMapping': {
 * //     title: { field: 'headline', type: 'string' },
 * //     getURL: { field: 'href', type: 'link' },
 * //   },
 * //   'itemDefaults_showImage': true,
 * // }
 * // expandListingBlocks(['l1'], { blocks, fetchItems, itemTypeField: 'variation' })
 * // Query result: { title: 'My Page', '@id': '/my-page', description: '...' }
 * // Output block: { '@type': 'teaser', headline: 'My Page', href: [{ '@id': '/my-page' }], showImage: true }
 */

/**
 * Synchronous helper to pass through static blocks with @uid.
 * Use for non-listing blocks in grids with combined paging.
 *
 * Returns { items, paging } — does NOT mutate the input paging object.
 * Chain `paging.seen` from one call to the next for correct positioning.
 *
 * @param {Array} inputItems - Array of block IDs or objects with @uid
 * @param {Object} options - Configuration options
 * @param {Object} options.blocks - Map of blockId -> block data (for ID lookups)
 * @param {Object} options.paging - Paging input { start, size } (not mutated)
 * @param {number} [options.seen=0] - Number of items already seen (from prior calls)
 * @returns {{ items: Array, paging: Object }} Items on current page + computed paging state
 */
export function staticBlocks(inputItems, options = {}) {
  const { blocks: blocksDict, paging: pagingIn = {} } = options;
  let seen = options.seen || 0;
  const start = pagingIn.start || 0;
  const size = pagingIn.size || 1000;

  // Normalize items: convert IDs to objects if blocksDict provided
  const normalizedItems = (inputItems || [])
    .map((item) => {
      if (typeof item === 'string') {
        const block = blocksDict?.[item];
        if (!block) {
          console.warn(`[HYDRA] staticBlocks: block not found for ID: ${item}`);
          return null;
        }
        return { ...block, '@uid': item };
      }
      return item;
    })
    .filter(Boolean);

  const items = [];

  for (const item of normalizedItems) {
    seen++;
    // Only include items on current page
    if (seen > start && seen - start <= size) {
      items.push(item);
    }
  }

  // Build output paging with computed UI values
  const paging = { start, size, total: seen, seen };
  computePagingUI(paging);

  return { items, paging };
}

/**
 * Internal helper to compute paging UI values.
 */
function computePagingUI(paging) {
  const { start, size, total } = paging;
  if (size && total) {
    paging.currentPage = Math.floor(start / size);
    paging.totalPages = Math.ceil(total / size);
    paging.totalItems = total;

    // Page number window (show ~5 pages centered on current)
    const windowStart = Math.max(0, paging.currentPage - 2);
    const windowEnd = Math.min(paging.totalPages, paging.currentPage + 3);
    paging.pages = [];
    for (let i = windowStart; i < windowEnd; i++) {
      paging.pages.push({ start: i * size, page: i + 1 });
    }

    paging.prev = paging.currentPage > 0 ? paging.currentPage - 1 : null;
    paging.next =
      paging.currentPage < paging.totalPages - 1
        ? paging.currentPage + 1
        : null;
  } else {
    // No results (or no page size): leave a well-formed empty paging object so
    // consumers can rely on `pages`/`totalPages` always being present rather
    // than `undefined` (which would throw on `paging.pages.map`).
    paging.currentPage = 0;
    paging.totalPages = 0;
    paging.totalItems = total || 0;
    paging.pages = [];
    paging.prev = null;
    paging.next = null;
  }
}

////////////////////////////////////////////////////////////////////////////////
// convertFieldValue (+ slateToText, textToSlate helpers)
////////////////////////////////////////////////////////////////////////////////

/**
 * Extract plain text from a Slate JSON value (array of nodes).
 * BR nodes within a paragraph become newlines when separator is '\n'.
 */
function slateToText(nodes, separator = '\n') {
  if (!Array.isArray(nodes)) return String(nodes ?? '');
  return nodes
    .map((node) => {
      if (node.text !== undefined) return node.text;
      if (node.type === 'br') return separator;
      if (node.children) return slateToText(node.children, separator);
      return '';
    })
    .join('');
}

/**
 * Convert a plain text string to Slate JSON value.
 * Always produces a single paragraph node (Slate fields have one block element).
 * Newlines become BR inline nodes within the paragraph.
 */
function textToSlate(text) {
  const str = String(text ?? '');
  if (!str || !str.includes('\n')) {
    return [{ type: 'p', children: [{ text: str }] }];
  }
  const lines = str.split('\n');
  const children = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) children.push({ type: 'br', children: [{ text: '' }] });
    children.push({ text: lines[i] });
  }
  return [{ type: 'p', children }];
}

/**
 * Convert a field value to match a target JSON Schema type.
 * Used by expandListingBlocks when fieldMapping specifies a target type,
 * and by convertBlockType for coercing values between block schemas.
 *
 * Conversions:
 *   array → string:  join with ", " (or extract @id from link arrays)
 *   Slate array → string:  extract text (no line breaks)
 *   object (image) → string:  extract main image URL
 *   string → link:   wrap as [{ '@id': value }]
 *   string → array:  wrap as [value]
 *   string → slate:  wrap as [{type:'p', children:[{text:value}]}]
 *   Slate → textarea:  extract text with line breaks between paragraphs
 *   string → textarea:  pass through
 *   textarea → slate:  split on newlines into paragraph nodes
 *   * → string:      String(value)
 */
/**
 * Package a catalog brain's separate `image_field` + `image_scales` keys into a
 * single self-contained `image` object `{ '@id', image_field, image_scales }`
 * (with `@id` duplicated inside so a downstream scale URL can resolve relative
 * paths), and drop the two separate keys. This is the ONE normalization that lets
 * a mapping read a plain `image` source key and hand a single value to
 * `convertFieldValue`. Shared by the listing fetcher and copy-from-target so both
 * pull images the same way. A brain with no image is returned unchanged.
 */
export function normalizeCatalogImage(item) {
  if (!item || !item.image_scales || !item.image_field) return item;
  const normalized = { ...item };
  normalized.image = {
    '@id': item['@id'],
    image_field: item.image_field,
    image_scales: item.image_scales,
  };
  delete normalized.image_scales;
  delete normalized.image_field;
  return normalized;
}

export function convertFieldValue(value, targetType) {
  if (!targetType) return value; // No type specified = pass through

  switch (targetType) {
    case 'string':
      if (Array.isArray(value)) {
        // Object browser link array: [{@id: '/path', title: '...'}] → extract URL
        if (value.length > 0 && value[0]?.['@id']) return value[0]['@id'];
        // Slate array: extract text without line breaks
        if (value.length > 0 && value[0]?.type && value[0]?.children)
          return slateToText(value, ' ');
        return value.join(', ');
      }
      if (value && typeof value === 'object') {
        // Image object: extract main URL from image_scales
        if (value.image_scales && value.image_field) {
          const field = value.image_field;
          const scaleData = value.image_scales[field];
          if (scaleData?.[0]?.download) {
            return `${value['@id'] || ''}/${scaleData[0].download}`;
          }
        }
        // ONE reference (a single picker, #880): its address, as a list's first.
        if (typeof value['@id'] === 'string') return value['@id'];
        return String(value);
      }
      return String(value);

    case 'textarea':
      // Like 'string' but preserves line breaks from Slate paragraphs
      if (Array.isArray(value)) {
        if (value.length > 0 && value[0]?.['@id']) return value[0]['@id'];
        if (value.length > 0 && value[0]?.type && value[0]?.children)
          return slateToText(value, '\n');
        return value.join(', ');
      }
      if (typeof value === 'string') return value;
      // ONE reference (a single picker, #880): its address.
      if (value && typeof value === 'object' && typeof value['@id'] === 'string') return value['@id'];
      return String(value ?? '');

    case 'slate':
      // Convert to Slate JSON array
      if (Array.isArray(value)) {
        // Already a Slate array — pass through
        if (value.length > 0 && value[0]?.type && value[0]?.children)
          return value;
        // Object browser link array → extract URL and wrap
        if (value.length > 0 && value[0]?.['@id'])
          return textToSlate(value[0]['@id']);
        return textToSlate(value.join(', '));
      }
      if (typeof value === 'string') return textToSlate(value);
      // ONE reference (a single picker, #880): its address.
      if (value && typeof value === 'object' && typeof value['@id'] === 'string') return textToSlate(value['@id']);
      return textToSlate(String(value ?? ''));

    // ONE reference: `{ '@id': url, title?: '...' }`.
    //
    // The multiplicity is in the TYPE now, so this no longer has to guess:
    // `link` for a single picker, `links` for a multi one, derived from the
    // picker's `mode` (widgetToTargetType). It produced a list either way
    // while every link field was assumed to hold one, which is how fields
    // holding one link came to store a list of one.
    case 'link':
    case 'links': {
      const many = targetType === 'links';
      // A link is not an image: its scales describe a picture, not an address.
      const lean = (item) => {
        const { image_field, image_scales, ...linkFields } = item;
        return linkFields;
      };
      if (value === null || value === undefined) return value;
      if (typeof value === 'string') {
        const one = { '@id': value };
        return many ? [one] : one;
      }
      if (Array.isArray(value)) {
        if (value.length === 0) return value; // nothing selected
        if (!value[0]?.['@id']) return value;
        // A list of one is what content written before this holds; a single
        // picker takes the first, since that is all it could ever have.
        return many ? value.map(lean) : lean(value[0]);
      }
      if (value && typeof value === 'object' && value['@id']) {
        return many ? [lean(value)] : lean(value);
      }
      const asRef = { '@id': String(value) };
      return many ? [asRef] : asRef;
    }

    case 'image':
      // ImageWidget format: plain string URL (siblings handled by pack/unpack in convertBlockType)
      if (Array.isArray(value)) {
        // Image link array: [{ '@id': url, ... }] → extract URL string
        if (value.length > 0 && value[0]?.['@id']) return value[0]['@id'];
        // Slate array → extract text as URL
        if (value.length > 0 && value[0]?.type && value[0]?.children)
          return slateToText(value, ' ');
        return value.join(', ');
      }
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object' && value['@id'])
        return value['@id'];
      return value;

    case 'image_link':
      // ONE reference object: `{ '@id': url, image_field?, image_scales? }`.
      //
      // This type is only ever reached for `object_browser` with
      // `mode: 'image'` (widgetToTargetType), which is a single picker — so
      // unlike `link`, whose mode may hold several, the shape follows from the
      // target type alone and needs no field to ask. It produced a list of one
      // while every link field was assumed to hold a list, which is how a
      // mapping onto a video block's `preview_image` stored a selection list
      // for one image.
      if (Array.isArray(value)) {
        if (value.length === 0) return value; // nothing selected
        // Slate array → its text is the URL.
        if (value[0]?.type && value[0]?.children) return { '@id': slateToText(value, ' ') };
        // A list of references: the field holds one, so take the first. Content
        // written before this holds a list of one, which is exactly this case.
        if (value[0]?.['@id']) return value[0];
        return value;
      }
      if (typeof value === 'string') return { '@id': value };
      if (value && typeof value === 'object' && value['@id']) return value;
      return value;

    case 'array':
      if (Array.isArray(value)) return value;
      return [value];

    default:
      return value; // 'object', 'number', 'boolean', 'integer' — pass through
  }
}

////////////////////////////////////////////////////////////////////////////////
// expandListingBlocks
////////////////////////////////////////////////////////////////////////////////

export async function expandListingBlocks(inputItems, options = {}) {
  const {
    blocks: blocksDict, // Optional: lookup dict for when items are IDs
    fetchItems, // { blockType: async (block, { start, size }) => { items, total } }
    paging: pagingIn, // { start, size } — not mutated
    // The listing fields the editor saves into, as the frontend's recipe names
    // them (typeField, mappingField, defaultsField). There is no recipe here.
    itemTypeField,
    mappingField = 'fieldMapping',
    defaultsField = 'itemDefaults',
  } = options;

  if (!itemTypeField) {
    throw new Error(
      'expandListingBlocks requires itemTypeField: the listing field its recipe names as typeField',
    );
  }
  if ('defaultItemType' in options) {
    throw new Error(
      'expandListingBlocks no longer takes defaultItemType: a listing stores its item type when edited',
    );
  }

  if (!fetchItems || typeof fetchItems !== 'object') {
    throw new Error(
      'expandListingBlocks requires a fetchItems map of { blockType: fetcherFn }',
    );
  }

  // Normalize items: convert IDs to objects if blocksDict provided
  // Items can be: objects with @uid, or string IDs (looked up in blocksDict)
  const normalizedItems = (inputItems || [])
    .map((item) => {
      if (typeof item === 'string') {
        // It's a block ID - look up in blocksDict
        const block = blocksDict?.[item];
        if (!block) {
          console.warn(
            `[HYDRA] expandListingBlocks: block not found for ID: ${item}`,
          );
          return null;
        }
        return { ...block, '@uid': item };
      }
      // Already an object with @uid
      return item;
    })
    .filter(Boolean);

  // Convert to blocks/layout format for internal processing
  const blocks = Object.fromEntries(
    normalizedItems.map((item) => [item['@uid'], item]),
  );
  const blocksLayout = normalizedItems.map((item) => item['@uid']);

  // Use input paging values (not mutated) and seen count from prior calls
  const paging = pagingIn || { start: 0, size: 1000 };

  // Find all listing blocks that need expansion (any block whose @type has a fetcher)
  const listingBlockIds = blocksLayout.filter(
    (blockId) => fetchItems[blocks[blockId]?.['@type']],
  );

  // Register listing blocks as readonly on the live bridge (browser-only).
  // Expanded items share these UIDs and shouldn't have editable fields.
  // Server-side: window.__hydraBridge is undefined — skip.
  const bridgeInstance =
    (typeof window !== 'undefined' && window.__hydraBridge) || null;
  if (bridgeInstance) {
    for (const blockId of listingBlockIds) {
      bridgeInstance.setBlockReadonly(blockId, true);
      log('expandListingBlocks: registered readonly block:', blockId);
    }
  } else {
    log(
      'expandListingBlocks: no bridgeInstance, skipping readonly registration for:',
      listingBlockIds,
    );
  }

  // Account for items already counted by prior staticBlocks calls.
  // Caller passes seen count explicitly (no shared mutable state).
  const priorSeen = options.seen || 0;

  // Single-pass: walk blocks in layout order, fetching each listing sequentially.
  // Each fetch returns { items, total }, so we learn the total and get the items
  // in one request. This avoids a separate "get totals" phase.
  let globalPos = priorSeen;
  let batchTotal = 0;
  const listingTotals = {};
  const listingResults = {};
  const windowStart = paging.start;
  const windowEnd = paging.start + paging.size;

  for (const blockId of blocksLayout) {
    if (!listingBlockIds.includes(blockId)) {
      globalPos += 1; // Non-listing blocks contribute 1 item
      batchTotal += 1;
      continue;
    }

    const blockStart = globalPos;

    // Optimistic check: if this listing starts past the page window end,
    // we still need its total for paging UI, so fetch with size: 0.
    // Otherwise, compute the slice we need and fetch items + total together.
    let localStart = 0;
    let localSize = 0;
    if (blockStart < windowEnd) {
      // This listing might overlap the window — compute the slice
      localStart = Math.max(0, windowStart - blockStart);
      // We don't know total yet, so request up to the remaining window size.
      // The backend will clamp to actual available items.
      localSize = windowEnd - Math.max(blockStart, windowStart);
    }

    // A failed fetch fails the listing: drawn as "no results" it would hide a
    // broken API or a bad query from everyone who could fix it.
    const fetcher = fetchItems[blocks[blockId]['@type']];
    const result = await fetcher(blocks[blockId], {
      start: localStart,
      size: localSize,
    });
    const total = result.total || 0;
    listingTotals[blockId] = total;
    batchTotal += total;

    // Now that we know the actual total, check if this listing truly overlaps
    const blockEnd = blockStart + total;
    if (localSize > 0 && blockEnd > windowStart && blockStart < windowEnd) {
      listingResults[blockId] = result.items || [];
    }

    globalPos += total;
  }

  // Build items array — walk layout in order, emitting items that fall in the page window
  const items = [];
  globalPos = priorSeen;

  for (const blockId of blocksLayout) {
    const block = blocks[blockId];

    if (listingBlockIds.includes(blockId)) {
      const total = listingTotals[blockId];
      const blockStart = globalPos;

      if (
        total === 0 &&
        _isEditMode() &&
        blockStart >= paging.start &&
        blockStart < paging.start + paging.size
      ) {
        // No results, while editing: the author still needs something with the
        // listing's uid to click — to select it and fix its query. One `empty`
        // placeholder (which frontends already draw as a clickable box in any
        // container), carrying the listing's uid; the bridge doesn't treat it as
        // an add-block slot because the stored block is still the listing.
        // Published, nothing. Not a result, so paging doesn't count it.
        // Decided by the TOTAL: listingResults can be an empty array (truthy)
        // when static blocks come before the listing in the same window.
        items.push({ '@uid': blockId, '@type': 'empty', readOnly: true });
      } else if (listingResults[blockId]) {
        const itemType = block[itemTypeField];
        if (!itemType) {
          throw new Error(
            `Listing ${blockId} has no item type in "${itemTypeField}": the editor stores one, ` +
              `picked or the one its position allows.`,
          );
        }
        const fieldMapping = block[mappingField];
        if (!fieldMapping || Object.keys(fieldMapping).length === 0) {
          throw new Error(
            `Listing ${blockId} has no ${mappingField}: the editor stores one when its item type is picked, ` +
              `and there is no schema here to make one up from.`,
          );
        }

        // Extract itemDefaults from flat keys (e.g., itemDefaults_overwrite -> overwrite)
        const itemDefaults = {};
        const defaultsPrefix = `${defaultsField}_`;
        for (const [key, value] of Object.entries(block)) {
          if (key.startsWith(defaultsPrefix)) {
            const fieldName = key.slice(defaultsPrefix.length);
            itemDefaults[fieldName] = value;
          }
        }
        log('expandListingBlocks:', {
          blockId,
          itemType,
          fieldMapping: JSON.stringify(fieldMapping),
          itemDefaults: JSON.stringify(itemDefaults),
          itemCount: listingResults[blockId].length,
        });

        // Convert each query result to a block of itemType
        // All expanded items share the same @uid (the listing block's ID)
        // fieldMapping acts as an allowlist: only mapped fields end up on the block.
        // Format: { source: { field: target, type: conversion } }. Every entry
        // carries its conversion: there's no schema here to work one out, so
        // an entry without one is refused (mappingConversions decides them).
        const effectiveMapping = fieldMapping;

        for (const result of listingResults[blockId]) {
          const itemBlock = {
            '@uid': blockId, // Block UID for data-block-uid attribute
            '@type': itemType,
            ...itemDefaults,
            readOnly: true,
          };

          for (const [sourceField, mapping] of Object.entries(
            effectiveMapping,
          )) {
            const targetField = mapping?.field;
            const targetType = mapping?.type;
            if (!targetField || !targetType) {
              throw new Error(
                `Listing ${blockId}: fieldMapping "${sourceField}" is ${JSON.stringify(mapping)}; ` +
                  `each entry is { field, type }, carrying its conversion (there is no schema here to work one out).`,
              );
            }
            // A brain carries null for a field the page never set (an
            // unpublished page's `effective`): no value, like a missing field.
            // Converted, it became the text "null".
            const value = sourceValue(result, sourceField);
            if (value === undefined || value === null) continue;

            itemBlock[targetField] = convertFieldValue(
              value,
              targetType,
            );
          }

          items.push(itemBlock);
        }
      }

      globalPos += total;
    } else if (block) {
      // Non-listing block: include if it falls in the page window
      if (globalPos >= paging.start && globalPos < paging.start + paging.size) {
        items.push({ ...block, '@uid': blockId });
      }
      globalPos += 1;
    }
  }

  // Build output paging with computed UI values (input is not mutated)
  const seen = priorSeen + batchTotal;
  const outPaging = {
    start: paging.start,
    size: paging.size,
    total: seen,
    seen,
  };
  computePagingUI(outPaging);

  return { items, paging: outPaging };
}

////////////////////////////////////////////////////////////////////////////////
// ploneFetchItems (+ hierarchicalSortByPosition helper)
////////////////////////////////////////////////////////////////////////////////

// A page can ask the SAME question many times: a doc page showing eleven filter
// arrangements over one query, a layout repeating a list. Each caller is its own
// block with its own ids, so nothing upstream can tell they match — only the
// request can, and here it is built.
//
// Identical requests IN FLIGHT AT THE SAME MOMENT share one response. In flight
// only: the next render asks again, so an edited query, a new page or fresh
// content is never served from a stale entry.
//
// The key includes the Authorization header, not just the body. Today the token
// is read from the browser's session (getAccessToken), so a server process is
// always anonymous and every caller there would get the same rows anyway — this
// is defence for the day that changes: two identical queries carrying different
// credentials can legitimately return different rows, and sharing them would
// hand one person another's results. It is not covered by a test, because the
// test environment's storage is inert and the token cannot be driven from one.
const inFlightSearches = new Map();

async function fetchQuerystringSearch(url, headers, payload, signal) {
  // A call that can be cancelled has a request of its own: shared, cancelling
  // it would cancel every other caller's too.
  const key = signal ? null : `${url}\n${headers.Authorization || ''}\n${payload}`;
  const running = key && inFlightSearches.get(key);
  if (running) return running;
  const started = (async () => {
    const res = await fetch(url, { method: 'POST', headers, body: payload, ...(signal ? { signal } : {}) });
    const data = await res.json();
    // An error answer has no `items`, and read as data it is an empty page:
    // a stock Plone 6.2 rejecting an operation it lacks (400 "Invalid query.")
    // showed "No results found" for every search, with nothing logged.
    if (!res.ok) {
      throw new Error(
        `@querystring-search ${url} answered ${res.status}: ${data?.message ?? ''}`,
      );
    }
    return data;
  })();
  if (!key) return started;
  const shared = started.finally(() => {
    inFlightSearches.delete(key);
  });
  inFlightSearches.set(key, shared);
  return shared;
}

/**
 * Create a fetchItems callback for Plone's @querystring-search endpoint.
 *
 * @param {Object} options
 * @param {string} options.apiUrl - Plone site URL (e.g., 'http://localhost:8080/Plone')
 * @param {string} [options.contextPath='/'] - Path for relative queries
 * @param {Object} [options.extraCriteria={}] - Additional query params (SearchableText, criteria, sort_on, sort_order)
 * @param {string} [options.language] - The page's language on a multilingual
 *   site: the search asks for it and for the language-neutral items
 *   (`Language: [language, '']`). A Language criterion of the listing's own,
 *   or a facet's, wins. Folder-contents listings are unaffected. An absolute
 *   location outside the page's navigation root is read as its folder's
 *   translation in this language, when there is one.
 * @param {string} [options.navigationRoot='/'] - The page's navigation root
 *   (on a multilingual site, its language folder): navigation paths
 *   (`string.path`) are read from it, as Plone reads them for the page.
 * @returns {Function} fetchItems(block, { start, size }) => Promise<{ items, total }>
 */
const RELATIVE_PATH = 'plone.app.querystring.operation.string.relativePath';
const ABSOLUTE_PATH = 'plone.app.querystring.operation.string.absolutePath';
const NAVIGATION_PATH = 'plone.app.querystring.operation.string.path';

const UID_NONE = 'plone.app.querystring.operation.selection.none';

/**
 * A path location as `{ path, depth, top }`: the absolute path it names for
 * the page at `contextPath`, Plone's `::depth` (or null), and whether the
 * folder at `path` is a result -- `'include'` when the value ends in `/`,
 * `'exclude'` when it ends in `/*`, `null` (Plone's own rule) otherwise.
 *
 * A Relative value is walked from the page as Plone's `_relativePath` walks
 * it: `..` up (stopping at the site root), `.` stays, a name goes down (Plone
 * stays put on a name the page has no child of; this can't know). A Relative
 * value starting with `/` counts steps of the page's breadcrumb from the top,
 * one `*` each: `/*\/` is the page's 2nd-level section (the site root is the
 * 1st), `/*\/*\/` its 3rd-level one; a page above that level resolves to
 * itself. An Absolute value not starting with `/` is a folder's UID, as the
 * editor stores the folder picked (`uid`, `uid/`, `uid/*`).
 *
 * @param {string} value - the criterion's value
 * @param {string} contextPath - the page the listing is fetched for
 * @param {{ relative: boolean }} options - whether it is a Relative path
 * @returns {{ path: string, depth: number|null, top: 'include'|'exclude'|null }}
 */
export function resolveLocation(value, contextPath, { relative }) {
  if (typeof value !== 'string') throw new Error(`a location is a string, got ${JSON.stringify(value)}`);
  const sep = value.indexOf('::');
  const body = sep === -1 ? value : value.slice(0, sep);
  const depth = sep === -1 ? null : Number.parseInt(value.slice(sep + 2), 10);
  let top = null;
  let base = body;
  if (body.length > 1 && body.endsWith('/')) {
    top = 'include';
    base = body.slice(0, -1);
  } else if (body === '/*' || body.endsWith('/*')) {
    top = 'exclude';
    base = body.slice(0, -2);
  }
  if (top === 'exclude' && depth === 0) {
    throw new Error(`"${value}": nothing is under a folder at depth 0`);
  }
  const page = (contextPath || '/').split('/').filter(Boolean);
  let segs;
  if (relative && body.startsWith('/')) {
    const steps = base.split('/').slice(1);
    if (!steps.every((step) => step === '*')) {
      throw new Error(`a breadcrumb location takes only * steps (/*/, /*/*/…), got "${value}"`);
    }
    segs = page.slice(0, steps.length);
  } else if (relative) {
    segs = [...page];
    for (const step of base.split('/').filter(Boolean)) {
      if (step === '..') segs.pop();
      else if (step !== '.') segs.push(step);
    }
  } else if (!body.startsWith('/')) {
    // A folder by its UID, as the editor's Absolute path stores the one
    // picked: Plone takes a UID there as the folder's path.
    if (base.includes('/')) {
      throw new Error(`a location by UID is the UID and an ending alone ("uid/", "uid/*"), got "${value}"`);
    }
    return { path: base, depth: Number.isNaN(depth) ? null : depth, top };
  } else {
    segs = base.split('/').filter(Boolean);
    if (segs.includes('*')) {
      throw new Error(`an absolute location takes * only as its last step ("/news/*"), got "${value}"`);
    }
  }
  return { path: `/${segs.join('/')}`, depth: Number.isNaN(depth) ? null : depth, top };
}

/**
 * The searches that answer a query's locations, asked from the site root:
 * `query` with every path location absolute and Plone's own rule for the
 * folder (in only at depth 1 is it left out) corrected where the location
 * says otherwise -- left out by its UID (`exclude`; `excludeTop`, the path
 * whose UID to look up), or fetched by itself to go first (`include` at
 * depth 1; `topQuery`).
 */
function locationSearches(query, contextPath) {
  let excludeTop = null;
  let topQuery = null;
  const paths = query.filter((c) => c.i === 'path' && (c.o === RELATIVE_PATH || c.o === ABSOLUTE_PATH));
  const resolved = query.map((c) => {
    if (!paths.includes(c)) return c;
    const { path, depth, top } = resolveLocation(c.v, contextPath, { relative: c.o === RELATIVE_PATH });
    const v = depth === null ? path : `${path}::${depth}`;
    if (top !== null && paths.length > 1) {
      throw new Error(`a query with more than one path can't say whether each folder is in: "${c.v}"`);
    }
    if (top === 'exclude' && depth !== 1 && path !== '/') excludeTop = path;
    if (top === 'include' && depth === 1) topQuery = `${path}::0`;
    return { ...c, o: ABSOLUTE_PATH, v };
  });
  return {
    query: resolved,
    excludeTop,
    topQuery: topQuery && resolved.map((c) => (c.i === 'path' ? { ...c, v: topQuery } : c)),
  };
}

/** A navigation root as a path with no trailing slash; the site root is '/'. */
function rootPath(navigationRoot) {
  return (navigationRoot || '/').replace(/\/+$/, '') || '/';
}

/** A path location's folder, its ending ('', '/' or '/*') and its `::depth`
 * suffix (or ''). A UID location has no folder path: `folder` is null. */
function locationParts(value) {
  const sep = value.indexOf('::');
  const body = sep === -1 ? value : value.slice(0, sep);
  const depth = sep === -1 ? '' : value.slice(sep);
  if (!body.startsWith('/')) return { folder: null, ending: '', depth };
  let ending = '';
  if (body.length > 1 && body.endsWith('/*')) ending = '/*';
  else if (body.length > 1 && body.endsWith('/')) ending = '/';
  return { folder: body.slice(0, body.length - ending.length), ending, depth };
}

function isUnder(path, root) {
  return root !== '/' && (path === root || path.startsWith(`${root}/`));
}

/**
 * Navigation paths (`string.path`) as absolute ones. Plone reads them from the
 * navigation root of the page asked from (`_navigationPath`); asked from the
 * site root, that is the site, so they are read here from the page's own:
 * `/news` under `/vi` is `/vi/news`. A path already under the root, and a UID,
 * are as given.
 *
 * `*` steps count the page's path below its navigation root, as a relative
 * path's count it below the site root: `/*\/` is the section of the page's
 * language (`/vi/tin-tuc` for `/vi/tin-tuc/bai-viet`), where a relative
 * path's `/*\/` is the language folder. A page above the level is its own.
 */
function navigationPaths(query, navigationRoot, contextPath) {
  const root = rootPath(navigationRoot);
  return query.map((c) => {
    if (c.i !== 'path' || c.o !== NAVIGATION_PATH) return c;
    const { folder, ending, depth } = locationParts(c.v);
    if (folder !== null && (folder === '' || folder === '/*' || folder.startsWith('/*/'))) {
      const steps = folder.split('/').slice(1);
      if (!steps.every((step) => step === '*')) {
        throw new Error(`a breadcrumb location takes only * steps (/*/, /*/*/…), got "${c.v}"`);
      }
      // A page outside its navigation root (none given: the site) counts
      // from the site root.
      const page = (contextPath || '/').split('/').filter(Boolean);
      const top = isUnder(`/${page.join('/')}`, root) ? root.split('/').filter(Boolean) : [];
      const segs = [...top, ...page.slice(top.length, top.length + steps.length)];
      return { ...c, o: ABSOLUTE_PATH, v: `/${segs.join('/')}${ending}${depth}` };
    }
    if (folder === null || root === '/' || isUnder(folder, root)) {
      return { ...c, o: ABSOLUTE_PATH };
    }
    const path = folder === '/' ? root : `${root}${folder}`;
    return { ...c, o: ABSOLUTE_PATH, v: `${path}${ending}${depth}` };
  });
}

/**
 * A translated page's blocks are copied from the original, so an absolute
 * location in one names the original's folder (`/en/news`), where the page's
 * language has nothing to find. Each such location outside the page's
 * navigation root is read as that folder's translation in `language`
 * (GET @translations), keeping its ending and depth; with none, or with the
 * folder gone (404), it is as given. The site root and UIDs are as given.
 */
async function translatedLocations(query, { apiUrl, language, navigationRoot, signal }) {
  const root = rootPath(navigationRoot);
  const sitePath = new URL(apiUrl).pathname.replace(/\/+$/, '');
  return Promise.all(
    query.map(async (c) => {
      if (c.i !== 'path' || c.o !== ABSOLUTE_PATH || typeof c.v !== 'string') return c;
      const { folder, ending, depth } = locationParts(c.v);
      if (folder === null || folder === '/' || isUnder(folder, root)) return c;
      const response = await fetch(`${apiUrl}${folder}/++api++/@translations`, {
        headers: _getAuthHeaders(),
        ...(signal ? { signal } : {}),
      });
      if (response.status === 404) return c;
      if (!response.ok) {
        throw new Error(`ploneFetchItems: the translations of ${folder} answered ${response.status}`);
      }
      const { items = [] } = await response.json();
      const translation = items.find((t) => t.language === language);
      if (!translation) return c;
      let path = new URL(translation['@id']).pathname;
      if (sitePath && path.startsWith(`${sitePath}/`)) path = path.slice(sitePath.length);
      return { ...c, v: `${path}${ending}${depth}` };
    }),
  );
}

const FOLDER_CONTENTS_CRITERION = {
  i: 'path',
  o: 'plone.app.querystring.operation.string.relativePath',
  v: '.::1',
};

/** Is this search body exactly "this folder's children, in folder order"? */
function isFolderContentsQuery(body) {
  const [only, ...rest] = body.query;
  return (
    rest.length === 0 &&
    only?.i === FOLDER_CONTENTS_CRITERION.i &&
    only?.o === FOLDER_CONTENTS_CRITERION.o &&
    only?.v === FOLDER_CONTENTS_CRITERION.v &&
    body.sort_on === 'getObjPositionInParent' &&
    body.sort_order === 'ascending' &&
    body.limit === undefined
  );
}

/**
 * A folder's children, `start`..`start + size`, as `{ items, total }`.
 *
 * From `contextContent` (the page's content response, already fetched) when
 * its `items` cover that range and carry every field the listing maps — the
 * content's items are the default summary, and `image` is built from its
 * image fields. Otherwise from the content endpoint, asking for all fields.
 */
async function fetchFolderContents({ apiUrl, contextPath, contextContent, mapped, start, size, signal }) {
  const have = contextContent?.items;
  const total = contextContent?.items_total ?? have?.length;
  const covered = Array.isArray(have) && (start + size <= have.length || have.length === total);
  const carried = (item) => mapped.every((field) => field === 'image' || field in item);
  if (covered && have.every(carried)) {
    return { items: have.slice(start, start + size).map(normalizeCatalogImage), total };
  }
  const params = new URLSearchParams({
    b_start: String(start),
    b_size: String(size),
    metadata_fields: '_all',
  });
  const url = `${apiUrl}${contextPath.replace(/\/$/, '')}/++api++?${params}`;
  const res = await fetch(url, { headers: _getAuthHeaders(), ...(signal ? { signal } : {}) });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(`${url} answered ${res.status}: ${data?.message ?? ''}`);
  }
  return {
    items: (data.items || []).map(normalizeCatalogImage),
    total: data.items_total ?? (data.items || []).length,
  };
}

/**
 * "Is the same as this page": a listing criterion with no value of its own,
 * whose value is the page's (its tags, its type, its author, its language,
 * the page itself for what relates to it, or a site's own field such as a
 * report's title). The admin offers it on Plone's indexes named in
 * THIS_PAGE_FIELDS, and on any index named like a list or text field of the
 * page's type that can be asked "any of"; ploneFetchItems fills in the page's
 * values as Plone's own "any of", and leaves the page out of what it lists.
 * Plone itself is unchanged.
 */
export const THIS_PAGE = 'inka.operation.thisPage';
/**
 * "Any language": a Language criterion with no value of its own, for a listing
 * that lists across languages on a page that would otherwise keep to its own
 * (an "information in other languages" page). ploneFetchItems sends no
 * Language criterion for it, which is how Plone lists every language and the
 * items in none, so a language added later is listed too. `Language=all`
 * isn't special in Plone 6: it finds nothing.
 */
export const ANY_LANGUAGE = 'inka.operation.anyLanguage';
/** Plone's indexes whose page field is named otherwise (plone.restapi's
 * names): index → the page content field holding its value. Any other index
 * reads the page field of its own name. */
export const THIS_PAGE_FIELDS = {
  Subject: 'subjects',
  portal_type: '@type',
  Creator: 'creators',
  Language: 'language',
  // What relates to this page: the pages whose relations name it.
  getRawRelatedItems: 'UID',
};
const SELECTION_ANY = 'plone.app.querystring.operation.selection.any';

/** Whether a site's index reads a field of the page's type it can match: a
 * field of the index's name holding a list or a text value (not a date, a
 * number or yes/no), on an index that can be asked "any of", which is what
 * the fetcher sends. `schema` is the type's JSON schema (`@types/<type>`). */
function isSameAsThisPageField(name, index, schema) {
  const field = schema?.properties?.[name];
  if (!field || !(index.operations || []).includes(SELECTION_ANY)) return false;
  return (
    field.type === 'array' ||
    (field.type === 'string' && !field.widget?.startsWith?.('date'))
  );
}

/** The querystring indexes Plone describes (`@querystring`), with "is the
 * same as this page" offered on those THIS_PAGE_FIELDS names and, given the
 * page's type schema, on a site's index named like a field of it
 * (isSameAsThisPageField): last among their operations, with no value to
 * enter. A new object; the input is left as it is. */
export function withThisPageOperation(indexes, schema) {
  return Object.fromEntries(
    Object.entries(indexes || {}).map(([name, index]) => {
      if (
        !THIS_PAGE_FIELDS[name] &&
        !isSameAsThisPageField(name, index, schema)
      )
        return [name, index];
      const added = { [THIS_PAGE]: { title: 'Is the same as this page', widget: null } };
      // Language also offers every language, for a listing across them.
      if (name === 'Language') added[ANY_LANGUAGE] = { title: 'Any language', widget: null };
      return [
        name,
        {
          ...index,
          operations: [...(index.operations || []), ...Object.keys(added)],
          operators: { ...(index.operators || {}), ...added },
        },
      ];
    }),
  );
}

/** The page's values for each "same as this page" criterion, in place; null
 * when one has none (the listing then matches nothing). */
async function thisPageSearches(query, { apiUrl, contextPath, contextContent, signal }) {
  if (!query.some((c) => c.o === THIS_PAGE)) return query;
  const path = contextPath.replace(/\/$/, '');
  const own = contextContent && new URL(contextContent['@id'], 'http://x').pathname.replace(/\/$/, '').endsWith(path);
  let page = own ? contextContent : null;
  if (!page) {
    const response = await fetch(`${apiUrl}${path}/++api++`, { headers: _getAuthHeaders(), ...(signal ? { signal } : {}) });
    if (!response.ok) throw new Error(`ploneFetchItems: reading ${path} for "same as this page": ${response.status}`);
    page = await response.json();
  }
  const resolved = [];
  for (const c of query) {
    if (c.o !== THIS_PAGE) {
      resolved.push(c);
      continue;
    }
    const field = THIS_PAGE_FIELDS[c.i] ?? c.i;
    // A field the page's type doesn't have (a template's listing on another
    // type): refused, where an empty list would hide the mistake.
    if (!(field in page))
      throw new Error(
        `"same as this page": ${path} has no field ${field} for the index ${c.i}`,
      );
    const raw = page[field];
    const values = (Array.isArray(raw) ? raw : raw == null || raw === '' ? [] : [raw]).map((v) =>
      typeof v === 'object' && v !== null ? v.token ?? v['@id'] : v,
    );
    if (!values.length) return null;
    resolved.push({ i: c.i, o: SELECTION_ANY, v: values });
  }
  if (page.UID) resolved.push({ i: 'UID', o: UID_NONE, v: [page.UID] });
  return resolved;
}

export function ploneFetchItems({
  apiUrl,
  contextPath = '/',
  extraCriteria = {},
  contextContent,
  // The listing field holding its mapping: the recipe's mappingField.
  mappingField = 'fieldMapping',
  // On a multilingual site, the language of the page the listing is on:
  // applied when it is fetched, never saved into the block.
  language,
  // The page's navigation root (on a multilingual site, its language folder),
  // which navigation paths are read from.
  navigationRoot,
} = {}) {
  if (!apiUrl) {
    throw new Error('ploneFetchItems requires apiUrl');
  }

  return async function fetchItems(block, { start, size, signal }) {
    // "Any language" is no Language criterion: taken out before the query is
    // built, so a search facet on Language still combines with the rest.
    const own = block.querystring?.query;
    const anyLanguage = Array.isArray(own) && own.some((c) => c.i === 'Language' && c.o === ANY_LANGUAGE);
    const querystring = anyLanguage
      ? { ...block.querystring, query: own.filter((c) => !(c.i === 'Language' && c.o === ANY_LANGUAGE)) }
      : block.querystring;
    const body = buildQuerystringSearchBody(
      querystring,
      {
        b_start: start,
        b_size: size,
      },
      extraCriteria,
    );
    if (body === null) return { items: [], total: 0 };
    const resolved = await thisPageSearches(body.query, { apiUrl, contextPath, contextContent, signal });
    if (resolved === null) return { items: [], total: 0 };
    body.query = resolved;

    // This folder's children in folder order, and nothing else, is the
    // question plone.restapi answers for every folderish page: its content
    // response's `items` (the folder serializer queries path depth 1,
    // getObjPositionInParent, no other criteria). Answer it from there — the
    // page's own content when it covers the page asked for, else a content GET
    // a CDN can cache, where a @querystring-search POST it cannot.
    if (isFolderContentsQuery(body)) {
      return fetchFolderContents({
        apiUrl,
        contextPath,
        contextContent,
        mapped: Object.keys(block[mappingField] ?? {}),
        start,
        size,
        signal,
      });
    }

    // The page's language and the items in none (shared assets, what stays at
    // the site root, indexed as ''), unless the listing or a facet names a
    // language itself, or the listing is across every language.
    const pageLanguage = anyLanguage ? undefined : language;
    if (pageLanguage && !body.query.some((c) => c.i === 'Language')) {
      body.query = [
        ...body.query,
        { i: 'Language', o: SELECTION_ANY, v: [pageLanguage, ''] },
      ];
    }
    body.query = navigationPaths(body.query, navigationRoot, contextPath);
    if (pageLanguage) {
      body.query = await translatedLocations(body.query, { apiUrl, language: pageLanguage, navigationRoot, signal });
    }

    const headers = _getAuthHeaders();
    headers['Content-Type'] = 'application/json';

    // Asked from the site root: asked from a page, Plone leaves that page out
    // whatever the query says. Its relative locations are resolved for the
    // page first, so they mean the same.
    const url = `${apiUrl}/++api++/@querystring-search`;
    const { query, excludeTop, topQuery } = locationSearches(body.query, contextPath);
    body.query = query;
    if (excludeTop !== null) {
      const folder = await fetchQuerystringSearch(
        url,
        headers,
        JSON.stringify({
          query: [{ i: 'path', o: ABSOLUTE_PATH, v: `${excludeTop}::0` }],
          metadata_fields: ['UID'],
          b_size: 1,
        }),
        signal,
      );
      const uid = folder.items?.[0]?.UID;
      if (uid) body.query = [...body.query, { i: 'UID', o: UID_NONE, v: [uid] }];
    }
    // The folder by itself, with the listing's other criteria, to go first:
    // at depth 1 Plone answers only what is under it.
    let topItems = [];
    if (topQuery) {
      const found = await fetchQuerystringSearch(
        url,
        headers,
        JSON.stringify({ ...body, query: topQuery, b_start: 0, b_size: 1 }),
        signal,
      );
      topItems = found.items || [];
      if (topItems.length) {
        body.b_start = Math.max(0, start - 1);
        body.b_size = start === 0 ? Math.max(0, size - 1) : size;
      }
    }
    const response = await fetchQuerystringSearch(url, headers, JSON.stringify(body), signal);

    const rawItems = [...(start === 0 && size > 0 ? topItems : []), ...(response.items || [])];
    // Normalize: package image_field + image_scales into a self-contained image
    // object (imageProps needs the @id inside as base URL for relative paths).
    let items = rawItems.map(normalizeCatalogImage);

    // `getObjPositionInParent` is the catalog's position-within-parent
    // index. Plone returns items in flat position order; for a query
    // spanning multiple folders that flat order isn't hierarchical —
    // parents and children interleave by position number. When the
    // listing sorts on it, post-sort into parent-before-children order.
    // This is a pure re-ordering: every item Plone returned is kept and
    // nothing is injected. Tree expansion and pruning for the context
    // navigation is the frontend ContextNavigationBlock's job, not this
    // fetcher's — ploneFetchItems returns exactly what Plone returns.
    if (
      block.querystring?.sort_on === 'getObjPositionInParent' &&
      items.length > 1
    ) {
      items = hierarchicalSortByPosition(items);
    }

    return {
      items,
      total: (response.items_total ?? rawItems.length) + topItems.length,
    };
  };
}

/**
 * Read a page through a CMS adapter, in the shape Plone's REST API returns.
 *
 * For a FRONTEND whose CMS is not Plone. A frontend renders from its CMS
 * directly when it is not being edited — the adapter in the admin's proxy frame
 * plays no part — and its renderers were written against Plone's shape. The
 * adapter reads the CMS, plonify turns the canonical answer into that shape, and
 * the renderers do not change.
 *
 * Takes an adapter INSTANCE, so helpers depends on no adapter package: a Plone
 * frontend that fetches Plone itself never loads one. The credential is the
 * frontend's own, given to the adapter it constructs — a published page needs
 * none, a draft does.
 */
export async function adapterGetContent(adapter, path, { expand = [] } = {}) {
  if (!adapter) throw new Error('adapterGetContent requires an adapter');
  const doc = await adapter.dispatch('content.get', {
    path,
    ...(expand.length ? { expand } : {}),
  });
  return plonify('content.get', doc, { path });
}

/**
 * The adapter-backed twin of ploneFetchItems: the same `fetchItems` contract
 * for expandListingBlocks, answered by the adapter's querystringSearch.
 *
 * The intent takes no offset — Plone and WordPress honour `limit`, Drupal
 * returns everything — so a page is asked for up to its end and sliced here.
 *
 * The block's stored criteria go through untouched: they are already in the
 * backend's own spelling, written by the sidebar out of what this adapter
 * advertised. What the VISITOR asked for is passed as named inputs instead of
 * as criteria — see searchInputsFrom — because no frontend can know which
 * operation means "contains" on this CMS, and inventing Plone's name for it was
 * how a WordPress search block came back unfiltered.
 */
export function adapterFetchItems({
  adapter,
  extraCriteria = {},
  contextPath,
} = {}) {
  if (!adapter) throw new Error('adapterFetchItems requires an adapter');

  return async function fetchItems(block, { start, size }) {
    const stored = block.querystring ?? {};
    const inputs = searchInputsFrom(stored, extraCriteria, contextPath);
    const sortOn = extraCriteria.sort_on || stored.sort_on;
    const result = await adapter.dispatch('querystringSearch', {
      query: stored.query ?? [],
      ...inputs,
      // No default sort key: an unsorted listing is the CMS's own order —
      // Plone's folder position, WordPress's menu_order, Drupal's menu weight
      // — and naming Plone's here made every other backend sort by a key it
      // does not have.
      ...(sortOn ? { sortOn } : {}),
      ...(extraCriteria.sort_order || stored.sort_order
        ? { sortOrder: extraCriteria.sort_order || stored.sort_order }
        : {}),
      limit: start + size,
    });
    const plone = plonify('querystringSearch', result, { path: '/' });
    const items = plone.items.slice(start, start + size).map(normalizeCatalogImage);
    return { items, total: plone.items_total };
  };
}

/**
 * Which CMS an example fetcher reads: Plone directly at `apiUrl`, or any CMS
 * through an `adapter` (answers plonified, like adapterFetchItems). Exactly one —
 * given both, there is no telling which site the block would render from.
 */
function _requireOneSource(name, apiUrl, adapter) {
  if (!apiUrl === !adapter) {
    throw new Error(`${name} requires exactly one of apiUrl or adapter`);
  }
}

/** The context page, in Plone's shape, from whichever source the fetcher has. */
async function _readContext({ apiUrl, adapter, contextPath }) {
  if (adapter) return adapterGetContent(adapter, contextPath);
  const res = await fetch(`${apiUrl}${contextPath}/++api++`, {
    headers: _getAuthHeaders(),
  });
  return res.json();
}

/**
 * Fetcher for the Related Items example block: the pages related to the
 * CURRENT page by one of its relation fields (`relationField`, default
 * `relatedItems`), in the block's `direction`:
 *
 * - `outgoing` (the default): the pages this page's field names, in the
 *   field's order: the page's own relation summaries, no catalog query;
 * - `incoming`: the pages whose same field names this page, from plone.restapi's
 *   relation catalog (`@relations?target=<UID>&relation=<field>`), which leaves
 *   out a relation whose page the visitor can't view;
 * - `both`: the outgoing ones, then the incoming ones, each page once.
 *
 * Plone keeps a relation on the page that makes it, so `incoming` is how a
 * page lists those relating to it without anyone relating it back. A
 * `fetchItems` value for `expandListingBlocks`, same contract as
 * `ploneFetchItems`.
 *
 * `apiUrl` reads Plone directly; `adapter` reads any CMS through its adapter.
 * An adapter serves `outgoing` only: the relation catalog is Plone's own
 * endpoint and the adapter contract has no intent that asks "which pages name
 * this one", so an `incoming` or `both` block through an adapter is refused
 * rather than quietly answered with the outgoing half.
 */
export const RELATION_DIRECTIONS = ['outgoing', 'incoming', 'both'];

export function relatedItemsFetcher({ apiUrl, adapter, contextPath = '/' } = {}) {
  _requireOneSource('relatedItemsFetcher', apiUrl, adapter);
  return async function fetchItems(block, { start, size }) {
    const field = block.relationField || 'relatedItems';
    const direction = block.direction || 'outgoing';
    if (!RELATION_DIRECTIONS.includes(direction)) {
      throw new Error(`relatedItemsFetcher: direction "${direction}" is not one of ${RELATION_DIRECTIONS.join(', ')}`);
    }
    if (adapter && direction !== 'outgoing') {
      throw new Error(`relatedItemsFetcher: direction "${direction}" needs Plone's relation catalog; an adapter answers "outgoing" only`);
    }
    const headers = _getAuthHeaders();
    const content = await _readContext({ apiUrl, adapter, contextPath });
    const outgoing = direction === 'incoming' ? [] : Array.isArray(content?.[field]) ? content[field] : [];
    let incoming = [];
    if (direction !== 'outgoing') {
      if (!content?.UID) throw new Error(`relatedItemsFetcher: ${contextPath} has no UID to find the pages relating to it`);
      const query = new URLSearchParams({ target: content.UID, relation: field });
      const rel = await (await fetch(`${apiUrl}/++api++/@relations?${query}`, { headers })).json();
      const found = rel?.relations?.[field];
      if (!found) throw new Error(`relatedItemsFetcher: @relations did not answer for "${field}"`);
      incoming = found.items.map((relation) => relation.source);
    }
    const seen = new Set();
    const all = [...outgoing, ...incoming].filter((item) => {
      if (seen.has(item['@id'])) return false;
      seen.add(item['@id']);
      return true;
    });
    const items = size ? all.slice(start, start + size) : [];
    return { items, total: all.length };
  };
}

// Plone's catalog index → the vocabulary of its unique values (site-wide mode).
// The default when reading Plone directly; any other CMS names its vocabularies
// its own way, so a caller using an adapter passes `vocabularies`. An index with
// no entry falls back to a same-named vocabulary.
const PLONE_SEARCH_SHORTCUT_VOCABULARIES = {
  Subject: 'plone.app.vocabularies.Keywords',
};

/**
 * The address a link field holds, for a page on the site and an outside
 * address alike. Anything that names no reference is refused rather than read
 * a second way.
 *
 * Both shapes are read, because both are stored: ONE reference object where
 * the field's picker selects one thing, a LIST where it selects several
 * (storedLinkShape in mappingConversions.js). This used to insist on the list,
 * written when the list looked like how a reference is encoded -- it is
 * ObjectBrowserWidget's own selection list, and that assumption is what had
 * fields holding one link store a list of one.
 */
function _linkUrl(value, field) {
  const url = linkRefs(value)[0]?.['@id'];
  if (typeof url !== 'string') {
    throw new Error(
      `${field}: a link is stored as {"@id": url}, or a list of them where the field holds several; got ${JSON.stringify(value)}`,
    );
  }
  return url;
}

/**
 * Fetcher for the Search Shortcuts example block. Produces one result per value,
 * each a shortcut LINK into a search: `@id` is set to
 * `${searchUrl}?facet.${index}=${value}` so expandListingBlocks' default
 * @id→href mapping renders it as a link item — no special renderer.
 *
 * A linked `pageField` ⇒ THIS page's values of that field; no `pageField` ⇒ the
 * values the index actually holds, site-wide.
 *
 * `apiUrl` reads Plone directly; `adapter` reads any CMS through its adapter.
 * Where those site-wide values come from differs with the source, because the
 * reason to avoid a vocabulary is Plone's own:
 *
 * - `apiUrl`: the CATALOG (see `_indexValuesFromCatalog`). It used to read the
 *   index's vocabulary, which an anonymous visitor may not be allowed to (#762).
 *   On a multilingual site, the page's `language` limits them to that language's
 *   items and the neutral ones (`Language: [language, '']`), as ploneFetchItems
 *   limits a listing.
 * - `adapter`: the CMS's own vocabulary, through `vocabulary.get`, with
 *   `vocabularies` mapping an index to that CMS's vocabulary name. A taxonomy
 *   another CMS serves to a visitor is where its term list lives, and the
 *   adapter is what knows the name it lives under.
 */
/** How many brains a shortcuts strip scans for an index's values. */
const SHORTCUT_VALUE_SCAN = 500;

/**
 * The values an index actually HOLDS, read from the catalog. The PLONE path.
 *
 * This used to read the index's vocabulary — `@vocabularies/<vocab>` — and for
 * the default index, `Subject`, that is `plone.app.vocabularies.Keywords`, which
 * a real Plone refuses to an anonymous visitor:
 *
 *   GET /++api++/@vocabularies/plone.app.vocabularies.Keywords
 *   401  "You need to be authenticated to access the vocabulary '...'."
 *
 * `_getAuthHeaders()` supplies a token when there is one, so the strip worked in
 * the editor and for a signed-in user, and was EMPTY for the visitor the block
 * exists for — silently, because `data.items` was undefined and `[]` renders as
 * nothing (#762).
 *
 * The catalog answers the same question anonymously, and answers it better: the
 * values of items the caller may actually see, rather than every term in a
 * site-wide keyword vocabulary. A chip is a link into a faceted search, so a
 * value with nothing behind it is a link to an empty page; and a keyword
 * vocabulary includes the keywords of private content, which this cannot leak.
 *
 * Scope: the whole site, which is what "site-wide mode" means and what reading
 * the index's vocabulary used to give.
 *
 * It briefly scoped to `searchUrl`'s path instead, on the theory that a chip
 * should only offer values its destination can return. That is wrong, and an
 * integration test caught it: a search page is where results are SHOWN, not
 * where content lives. `/search` has nothing beneath it, so site-wide mode
 * returned nothing at all.
 */
async function _indexValuesFromCatalog({ apiUrl, index, headers, language }) {
  // The site root, recursively: `absolutePath` with `/` is every object the
  // caller may see (checked against a live Plone 6.2 — 213 of them).
  const criterion = {
    i: 'path',
    o: 'plone.app.querystring.operation.string.absolutePath',
    v: '/',
  };

  // Asked from the SITE ROOT, not from `contextPath`. plone.restapi's
  // @querystring-search leaves out the page it is asked from — "Exclude 'self'
  // content item" (services/querystringsearch/get.py) — and exempts the site
  // root. Asked from the page the block sits on, site-wide mode could not
  // report that page's OWN keywords: an integration test saw `news` once where
  // both blocks should have offered it.
  const url = `${apiUrl}/++api++/@querystring-search`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: language
        ? [criterion, { i: 'Language', o: SELECTION_ANY, v: [language, ''] }]
        : [criterion],
      b_start: 0,
      b_size: SHORTCUT_VALUE_SCAN,
      // The brains carry every catalog column, so `index` is on each one.
      metadata_fields: '_all',
    }),
  });

  // Loudly: the silent `[]` is the whole defect this replaces.
  if (!response.ok) {
    throw new Error(
      `searchShortcutsFetcher: ${url} answered ${response.status} ` +
        `asking for the values of '${index}'`,
    );
  }

  const items = (await response.json())?.items || [];
  // Distinct, in the result set's own order. Not sorted: a token is not its
  // label (`gov-security` may read "Government Security"), so sorting tokens
  // would order the strip by something the reader cannot see. A keyword column
  // is a list; a single-valued index is a scalar; both are accepted.
  const seen = [];
  const known = new Set();
  for (const item of items) {
    const raw = item?.[index];
    if (raw === null || raw === undefined) continue;
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value !== 'string' || value === '') continue;
      if (known.has(value)) continue;
      known.add(value);
      seen.push(value);
    }
  }
  return seen;
}

export function searchShortcutsFetcher({
  apiUrl,
  adapter,
  contextPath = '/',
  language,
  vocabularies = adapter ? {} : PLONE_SEARCH_SHORTCUT_VOCABULARIES,
} = {}) {
  _requireOneSource('searchShortcutsFetcher', apiUrl, adapter);
  return async function fetchItems(block, { start, size }) {
    const index = block.index || 'Subject';
    const searchUrl = _linkUrl(block.searchUrl, 'searchUrl');
    const headers = _getAuthHeaders();

    let values;
    if (block.pageField) {
      const content = await _readContext({ apiUrl, adapter, contextPath });
      const v = content?.[block.pageField];
      values = Array.isArray(v) ? v : v == null ? [] : [v];
    } else {
      if (adapter) {
        const vocab = vocabularies[index] || index;
        const data = await adapter.dispatch('vocabulary.get', { name: vocab });
        values = (data?.items || []).map((t) => t.token);
      } else {
        values = await _indexValuesFromCatalog({ apiUrl, index, headers, language });
      }
    }

    const all = values.map((value) => ({
      '@id': `${searchUrl}?facet.${index}=${encodeURIComponent(value)}`,
      title: value,
    }));
    const items = size ? all.slice(start, start + size) : [];
    return { items, total: all.length };
  };
}

function _decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// Dependency-free RSS parse (no DOMParser → runs in the browser AND node).
// Good enough for the example; each <item> → a raw result whose @id is the link.
function _parseRssEntries(xml) {
  const out = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const tag = (block, name) => {
    const mm = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block);
    if (!mm) return undefined;
    return _decodeXml(
      mm[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, '').trim(),
    );
  };
  let m;
  while ((m = itemRe.exec(xml))) {
    const b = m[1];
    const entry = {
      '@id': tag(b, 'link') || '',
      title: tag(b, 'title') || '',
      description: tag(b, 'description') || '',
    };
    const pub = tag(b, 'pubDate');
    if (pub !== undefined) entry.pubDate = pub;
    out.push(entry);
  }
  return out;
}

/**
 * Fetcher for the RSS Feed example block: client-side `fetch` of `block.feedUrl`
 * → parse entries. Best-effort — a CORS/parse failure degrades to an empty feed
 * (never throws). Each entry's `@id` is its link, so expandListingBlocks renders
 * it as a link item (no special renderer). `block.count` caps the feed length.
 */
export function rssFetcher() {
  return async function fetchItems(block, { start, size }) {
    const feedUrl = _linkUrl(block.feedUrl, 'feedUrl');
    let entries = [];
    try {
      const res = await fetch(feedUrl);
      entries = _parseRssEntries(await res.text());
    } catch (err) {
      // fetch rejects with a TypeError when the feed can't be reached (CORS,
      // network): that degrades to an empty feed; anything else is a bug.
      if (!(err instanceof TypeError)) throw err;
      return { items: [], total: 0 };
    }
    if (block.count != null) entries = entries.slice(0, block.count);
    const items = size ? entries.slice(start, start + size) : [];
    return { items, total: entries.length };
  };
}

/**
 * Re-order a flat result set into parent-before-children order,
 * position-sorted within each parent. Each item must have `@id` (used to
 * derive its path + parent path); `getObjPositionInParent` orders
 * siblings (missing values sort last).
 *
 * Pure post-sort: every item is kept and nothing is added. An item whose
 * parent path is not in the set is a top-level root. Each subtree is
 * walked depth-first.
 */
function hierarchicalSortByPosition(items) {
  const pathOf = (item) => {
    try {
      return new URL(item['@id']).pathname;
    } catch {
      return item['@id'];
    }
  };
  const parentOf = (path) => path.replace(/\/[^/]+\/?$/, '') || '/';
  const positionOf = (item) =>
    typeof item.getObjPositionInParent === 'number'
      ? item.getObjPositionInParent
      : Infinity;

  const itemPaths = new Set(items.map(pathOf));
  const childrenByParent = new Map();
  const roots = [];

  for (const item of items) {
    const parent = parentOf(pathOf(item));
    if (itemPaths.has(parent)) {
      const bucket = childrenByParent.get(parent) || [];
      bucket.push(item);
      childrenByParent.set(parent, bucket);
    } else {
      // Parent not in the result set — a top-level root for ordering.
      // Never dropped: a pure post-sort keeps every item Plone returned.
      roots.push(item);
    }
  }

  for (const bucket of childrenByParent.values()) {
    bucket.sort((a, b) => positionOf(a) - positionOf(b));
  }
  roots.sort((a, b) => positionOf(a) - positionOf(b));

  const out = [];
  const visit = (item) => {
    out.push(item);
    const kids = childrenByParent.get(pathOf(item)) || [];
    for (const k of kids) visit(k);
  };
  for (const r of roots) visit(r);
  return out;
}

////////////////////////////////////////////////////////////////////////////////
// Field type utilities
////////////////////////////////////////////////////////////////////////////////

/**
 * Convert a schema field definition to a "type:widget" string.
 * Mirrors the format used by extractBlockFieldTypes in View.jsx.
 * @param {Object} field - Schema field definition with optional type and widget
 * @returns {string} Field type string like "string", "array:slate", "string:textarea", ":object_browser"
 */
export function getFieldTypeString(field) {
  const type = field.type;
  const widget = field.widget;
  if (type && widget) return `${type}:${widget}`;
  // A field with a widget and no declared `type` is a STRING — which is exactly
  // what the no-widget path below has always assumed. Emitting `:widget` made a
  // widget quietly mean "no type at all", and the predicates key off the type
  // half: `isPlainStringFieldType` wants `string` or `string:…`, so such a field
  // stopped being inline-editable.
  //
  // Which is not hypothetical. `copy-from-target` swaps a mapped destination
  // field's widget to `copyFromTargetField`, so a card's `title` — declared as
  // just `{ title: 'Headline' }`, as most schemas declare an obvious string —
  // went from `string` to `:copyFromTargetField` the moment the block gained the
  // ability to fill itself from a link. Typing into a card title silently
  // stopped working, and a front-page demo video filmed someone doing it to a
  // card that stayed empty.
  //
  // Widgets that imply a different EDITOR are unaffected: the predicates match
  // on `:slate` / `:textarea` anywhere in the string, so `string:textarea` still
  // reads as a textarea.
  if (widget) return `string:${widget}`;
  if (type) return type;
  return 'string';
}

/**
 * Check if a field type indicates a Slate field.
 * Handles both old format ('slate') and new format ('array:slate'). A `richtext`
 * widget is HTML, not slate, so it is deliberately NOT matched here.
 * @param {string} fieldType - Field type string
 * @returns {boolean}
 */
export function isSlateFieldType(fieldType) {
  if (!fieldType) return false;
  // A `richtext` widget stores HTML ({data, content-type, encoding}), NOT slate,
  // so it is NOT inline-editable in the bridge — do not treat `:richtext` as a
  // slate field.
  return fieldType === 'slate' || fieldType.includes(':slate');
}

/**
 * Check if a field type indicates a textarea field.
 * @param {string} fieldType - Field type string
 * @returns {boolean}
 */
export function isTextareaFieldType(fieldType) {
  return fieldType?.includes(':textarea') || false;
}

/**
 * Check if a field type indicates a plain string field (single-line text).
 * @param {string} fieldType - Field type string
 * @returns {boolean}
 */
export function isPlainStringFieldType(fieldType) {
  if (!fieldType) return false;
  if (isSlateFieldType(fieldType) || isTextareaFieldType(fieldType)) {
    return false;
  }
  return fieldType === 'string' || fieldType.startsWith('string:');
}

/**
 * Check if a field type is text-editable (string, textarea, or slate).
 * @param {string} fieldType - Field type string
 * @returns {boolean}
 */
export function isTextEditableFieldType(fieldType) {
  if (!fieldType) return false;
  return (
    isSlateFieldType(fieldType) ||
    isTextareaFieldType(fieldType) ||
    isPlainStringFieldType(fieldType)
  );
}

////////////////////////////////////////////////////////////////////////////////
// deepEqual + formDataContentEqual + findChangedUnit
////////////////////////////////////////////////////////////////////////////////

/**
 * Key-order-independent deep equality check for JSON-like objects.
 * JSON.stringify comparison fails when the same data has different key ordering
 * (e.g., Plone API returns {type, children} but Slate produces {children, type}).
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    // As JSON has it, a key with the value undefined is not there.
    const present = (o) => Object.keys(o).filter((k) => o[k] !== undefined);
    const keysA = present(a);
    if (keysA.length !== present(b).length) return false;
    return keysA.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

/**
 * Compare two formData objects for content equality, ignoring _editSequence.
 * Used to detect if form content has actually changed vs just metadata.
 * @param {Object} formDataA - First formData object
 * @param {Object} formDataB - Second formData object
 * @returns {boolean} True if content is equal (ignoring _editSequence)
 */
export function formDataContentEqual(formDataA, formDataB) {
  if (!formDataA || !formDataB) return formDataA === formDataB;
  const { _editSequence: seqA, ...contentA } = formDataA;
  const { _editSequence: seqB, ...contentB } = formDataB;
  return deepEqual(contentA, contentB);
}

/**
 * Find the SHALLOWEST changed unit between two formData snapshots.
 *
 * Returns one of:
 *   - null                                — forms are deep-equal, no edit happened.
 *   - { unit: 'page' }                    — render the whole content area.
 *   - { unit: 'block', blockId: 'X' }     — render only block X.
 *
 * Used by server-rendered frontends (Astro / PHP / Django / Rails — anything
 * without client-side reactivity). The bridge invokes this internally when
 * `renderEndpoint` is configured on initBridge; the result tells the bridge
 * what to POST to the server-render endpoint.
 *
 * Algorithm (recursive, walks DOWN from the page):
 *
 *   1. If items array at this level differs (add/remove/reorder) → THIS
 *      level is the unit. Re-render this container, its children come along.
 *   2. Otherwise find children whose data differs (deep compare):
 *        - 0 differ → no change here, return null
 *        - 1 differ AND child is a container → recurse into it. If
 *          recursion finds a deeper unit, return that; otherwise return
 *          the child itself.
 *        - 1 differ, leaf → return that child.
 *        - 2+ differ → return THIS level (multiple children changed,
 *          shallowest common parent is here).
 *
 * Spans more than one nesting level (e.g. block moved from col-1 to col-2
 * — both containers' items change) → walks up to PAGE.
 *
 * Reactive frontends (Vue/React/Svelte/Solid) don't need this — their
 * framework reconciliation provides per-block updates implicitly. Pure
 * server-rendered frontends do: a naive full-page innerHTML swap on every
 * keystroke would destroy contenteditable cursors, image loads, scroll
 * state. Diffing to the smallest changed unit makes outerHTML swaps
 * targeted enough that the unchanged DOM keeps its state.
 */
export function findChangedUnit(prevForm, newForm) {
  if (deepEqual(prevForm, newForm)) return null;
  // Compare ids across EVERY region of blocks_layout (items, footer, …), not
  // just `items`: a change in a non-items region would otherwise fall through to
  // a full-page swap, destroying the contenteditable cursor mid-edit in that
  // region — the exact thing this targeted-diff exists to avoid.
  const prevIds = allRegionIds(prevForm?.blocks_layout);
  const newIds = allRegionIds(newForm?.blocks_layout);
  if (!deepEqual(prevIds, newIds)) return { unit: 'page' };
  const prevBlocks = prevForm?.blocks || {};
  const newBlocks = newForm?.blocks || {};
  const changed = [];
  for (const id of newIds) {
    if (!deepEqual(prevBlocks[id], newBlocks[id])) changed.push(id);
  }
  // No top-level block data changed but forms differ → page-level scalar
  // (title, description, etc.) changed. Re-render page.
  if (changed.length === 0) return { unit: 'page' };
  if (changed.length > 1) return { unit: 'page' };
  const blockId = changed[0];
  const inner = _findChangedInBlock(prevBlocks[blockId], newBlocks[blockId]);
  if (inner?.unit === 'this') return { unit: 'block', blockId };
  if (inner?.unit === 'block') return inner;
  return { unit: 'block', blockId };
}

/**
 * Container fields on a block worth recursing into. Mirrors the
 * blockPathMap conventions: `blocks_layout` for slate/image/etc lists,
 * `columns` for column items in a columns block — both reference ids
 * in the same sibling `blocks` dict.
 */
function _getContainerFields(block) {
  if (!block || typeof block !== 'object') return [];
  const fields = [];
  // Every blocks field is a sub-key of the shared blocks_layout dict (the
  // default `items`, plus named fields like `columns`, `listing`, `footer`).
  // Each sub-key is an ordered id list into the same sibling `blocks` dict.
  if (block.blocks_layout && block.blocks) {
    for (const ids of Object.values(block.blocks_layout)) {
      if (Array.isArray(ids)) {
        fields.push({ items: ids, blocks: block.blocks });
      }
    }
  }
  return fields;
}

function _findChangedInBlock(prevBlock, newBlock) {
  const newFields = _getContainerFields(newBlock);
  const prevFields = _getContainerFields(prevBlock);
  if (newFields.length !== prevFields.length) return { unit: 'this' };
  for (let f = 0; f < newFields.length; f++) {
    const cur = newFields[f];
    const old = prevFields[f];
    if (!deepEqual(cur.items, old.items)) return { unit: 'this' };
    const changed = [];
    for (const childId of cur.items) {
      if (!deepEqual(cur.blocks[childId], old.blocks[childId]))
        changed.push(childId);
    }
    if (changed.length === 0) continue;
    if (changed.length > 1) return { unit: 'this' };
    const childId = changed[0];
    const inner = _findChangedInBlock(old.blocks[childId], cur.blocks[childId]);
    if (inner?.unit === 'this') return { unit: 'block', blockId: childId };
    if (inner?.unit === 'block') return inner;
    return { unit: 'block', blockId: childId };
  }
  return null;
}

/**
 * Decide whether the only differences between two block objects are
 * `.text` string changes inside slate `value[]` arrays. Used by
 * `_installRenderEndpoint` (in hydra.src.js) to decide whether a render
 * is necessary on a server-only frontend like Astro — if the change is
 * text-only AND the iframe DOM already has the new text (because the
 * user typed it directly into the contenteditable), we can skip the
 * POST + outerHTML swap, preserving cursor / focus / IME state.
 *
 * Returns `true` when:
 *   - block @type and all non-slate fields are deepEqual
 *   - any slate fields (value, description, etc. — heuristic: array of
 *     {type, children} or {text} nodes) differ only in `.text` strings
 *     with the SAME node tree structure (same number of nodes at each
 *     level, same types, same marks, same attrs other than text/nodeId)
 *
 * Returns `false` for anything structural (new/removed/reordered nodes,
 * changed marks like bold, link href changes, image url, slot id, etc.).
 * False on those forces a render so the bridge's existing cursor
 * save/restore + blockedBlockId protections kick in for transforms.
 *
 * Ignores `nodeId` on every node — the bridge stamps these and they can
 * legitimately differ between renders without being a "real" change.
 */
export function isTextOnlyBlockChange(prevBlock, newBlock) {
  if (!prevBlock || !newBlock) return false;
  // Block-level non-slate fields must match exactly. We strip slate-shaped
  // arrays out so we can compare them separately with the text-only rule.
  const stripSlateFields = (block) => {
    const out = {};
    const slateFieldNames = [];
    for (const [k, v] of Object.entries(block)) {
      if (_looksLikeSlateValue(v)) {
        slateFieldNames.push(k);
      } else {
        out[k] = v;
      }
    }
    return { stripped: out, slateFieldNames };
  };
  const pa = stripSlateFields(prevBlock);
  const pb = stripSlateFields(newBlock);
  if (!deepEqual(pa.stripped, pb.stripped)) return false;
  if (!deepEqual(pa.slateFieldNames.sort(), pb.slateFieldNames.sort()))
    return false;
  for (const field of pa.slateFieldNames) {
    if (!_slateValuesDifferOnlyInText(prevBlock[field], newBlock[field]))
      return false;
  }
  return true;
}

function _looksLikeSlateValue(v) {
  if (!Array.isArray(v) || v.length === 0) return false;
  return v.every(
    (n) =>
      n &&
      typeof n === 'object' &&
      (typeof n.text === 'string' || Array.isArray(n.children)),
  );
}

function _slateValuesDifferOnlyInText(prev, next) {
  if (!Array.isArray(prev) || !Array.isArray(next)) return false;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (!_slateNodeDiffersOnlyInText(prev[i], next[i])) return false;
  }
  return true;
}

/**
 * Walk a formData tree and find the block with the given uid anywhere
 * in the nested blocks dicts (columns -> col-N.blocks -> slate, etc.).
 * Returns the block data object or null. Pure walk — no use of
 * blockPathMap, no Bridge dependency.
 */
export function findBlockInForm(form, blockId) {
  if (!form || !blockId) return null;
  const blocks = form.blocks;
  if (!blocks) return null;
  if (blocks[blockId]) return blocks[blockId];
  for (const child of Object.values(blocks)) {
    if (child && typeof child === 'object') {
      const inside = findBlockInForm(child, blockId);
      if (inside) return inside;
    }
  }
  return null;
}

/**
 * Concatenate all text leaves of a slate-style node array, in document
 * order. Used by the renderEndpoint's text-only-skip heuristic to
 * compare with the iframe DOM's textContent.
 */
export function slateNodesText(nodes) {
  if (!Array.isArray(nodes)) return '';
  let out = '';
  for (const n of nodes) {
    if (!n) continue;
    if (typeof n.text === 'string') out += n.text;
    else if (Array.isArray(n.children)) out += slateNodesText(n.children);
  }
  return out;
}

/**
 * True when a slate value holds nothing an author wrote.
 *
 * Every slate field has a top node — the editor defaults one to a single empty
 * paragraph — so "nothing written" is that paragraph, not an absent value, and
 * a one-node array always passes a plain truthiness check. A renderer hiding an
 * optional slate field asks this instead: `!isEmptySlate(block.summary) && …`.
 *
 * Empty means: absent (content saved before the default), `[]`, or one `p`
 * whose children are all text leaves with no text. Anything else is content —
 * a heading, an image, an inline element, or the zero-width space reveal
 * renders precisely so the field shows.
 */
export function isEmptySlate(value) {
  if (value === undefined || value === null) return true;
  if (!Array.isArray(value)) {
    throw new TypeError(`isEmptySlate expects a slate value (an array), got ${typeof value}`);
  }
  if (value.length === 0) return true;
  if (value.length > 1) return false;
  const [node] = value;
  return (
    node?.type === 'p' &&
    Array.isArray(node.children) &&
    node.children.every((c) => typeof c.text === 'string' && c.text === '')
  );
}

function _slateNodeDiffersOnlyInText(p, n) {
  if (!p || !n) return p === n;
  const pIsText = typeof p.text === 'string';
  const nIsText = typeof n.text === 'string';
  if (pIsText !== nIsText) return false;
  if (pIsText) {
    // Both text leaves. `text` strings may differ; marks (bold, italic, ...)
    // must match. nodeId is bridge-stamped, ignore.
    const { text: _pt, nodeId: _pn, ...prest } = p;
    const { text: _nt, nodeId: _nn, ...nrest } = n;
    return deepEqual(prest, nrest);
  }
  // Both element nodes. Type, attrs, data must match (ignoring nodeId).
  // Then recurse into children.
  const { children: pc, nodeId: _pn, ...prest } = p;
  const { children: nc, nodeId: _nn, ...nrest } = n;
  if (!deepEqual(prest, nrest)) return false;
  return _slateValuesDifferOnlyInText(pc || [], nc || []);
}

/**
 * Convert a Plone image value to a full URL suitable for `<img src>`.
 *
 * Handles every shape the Plone REST API hands back:
 *   - string paths (relative or absolute)
 *   - objects with an `@id`
 *   - catalog brains with `image_scales` + `image_field`
 *   - arrays of the above (first element wins)
 *
 * Relative paths are prefixed with `apiUrl`. For paths that don't already
 * point at a scale URL (no `@@images` / `@@download`), the canonical
 * `@@images/image` suffix is appended.
 *
 * Was previously duplicated in each example's `utils.js`. Centralised
 * here because every frontend needs the same URL resolution; per-example
 * copies always drifted from each other.
 *
 * `apiUrl` is the base origin (e.g. `'http://localhost:8888'`) — pass it
 * explicitly so this works in SSR / Node where `window` is undefined.
 */
export function getImageUrl(value, apiUrl = '') {
  if (!value) return '';
  // A list (the object-browser / `image_link` shape): its first element is
  // read like any other value, a catalog brain's scales included.
  if (Array.isArray(value)) return getImageUrl(value[0], apiUrl);

  // Catalog brain with image_scales
  if (value.image_scales && value.image_field) {
    const field = value.image_field;
    const scales = value.image_scales[field];
    if (scales?.[0]?.download) {
      // A `preview_image_link` relation (e.g. a case-study teaser pointing at a
      // shared /logos/<client> image) serializes its scales on the LINKED image,
      // not this item. plone.volto stamps each scale entry with `base_path` = the
      // linked image's path; use it as the base (Volto's Image.jsx does the same:
      // `image.base_path || item['@id']`). Otherwise the URL resolves against the
      // referencing item and 404s / serves the wrong image.
      const baseUrl = scales[0].base_path || value['@id'] || '';
      const prefix = baseUrl.startsWith('http') ? '' : apiUrl;
      return `${prefix}${baseUrl}/${scales[0].download}`;
    }
  }

  // No image data (catalog brain without image_scales) — return empty
  if (value.image_scales === null || value.image_field === '') return '';

  // Extract URL from various formats
  let url = value?.['@id'] || value;
  if (typeof url !== 'string') return '';

  // Add @@images/image for content paths without a scale URL
  if (
    url.startsWith('/') &&
    !url.includes('@@images') &&
    !url.includes('@@download')
  ) {
    url = `${url}/@@images/image`;
  }

  // Prepend API origin for relative paths
  if (url.startsWith('/')) {
    url = `${apiUrl}${url}`;
  }

  return url;
}

////////////////////////////////////////////////////////////////////////////////
// Plone template family
//
// Templates are Plone documents whose `blocks` describe a layout (with
// `fixed: true` blocks for chrome) or a snippet (no fixed blocks). At
// render time we merge templates into a page's `blocks_layout` so the
// frontend renders the composed result. All of this is pure data —
// no DOM, no postMessage, no Bridge state — so it lives here in helpers
// to be shared by hydra-js (admin), Nuxt/Astro/Vue SSR frontends and the
// admin's `mergeTemplatesIntoPage`.
//
// Container-aware predicates / Bridge methods (e.g. canContain) stay in
// containerOps.js; only the templateEditMode-aware addability helpers and
// canContainAll were pulled in because they're called from both SSR
// (helpers) and bridge code paths.
////////////////////////////////////////////////////////////////////////////////

/**
 * Marker field name used internally to flag template blocks during
 * legacy migrations. Kept exported because external callers may still
 * key off it; current code uses the flat `templateId` / `slotId` fields.
 */
export const TEMPLATE_MARKER = '_template';

/**
 * SSR-safe edit-mode detector. Mirrors hydra-js's `isEditMode` but
 * returns false on the server so template expansion works the same way
 * in Node (Astro/Nuxt server render) as it does in the browser.
 */
function _isEditMode() {
  if (typeof window === 'undefined') {
    return false;
  }
  const url = new URL(window.location.href);
  const editParam = url.searchParams.get('_edit');
  return window.name.startsWith('hydra-edit:') || editParam === 'true';
}

/**
 * Simple UUID generator for block IDs.
 * @returns {string} UUID v4 format string
 */
function uuidFromRand(rand) {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
    const r = (rand() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function generateUUID() {
  return uuidFromRand(Math.random);
}

/**
 * Deterministic UUID derived from a seed string: the same seed always yields the
 * same id, and different seeds different ids. Used where an id must come out the
 * same each time it is minted: a template instance id from a stable data key (so a
 * server render and the client hydration agree), and a template block's uid in an
 * instance (mintChildBlockId). The seed is hashed to 128 bits (cyrb128: four
 * 32-bit lanes), which fill the UUID, so it is as unique as a random one; pure and
 * synchronous, for every renderer (no Math.random, no crypto).
 * @param {string} seed
 * @returns {string} UUID v4 format string
 */
export function deterministicUUID(seed) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  const hex = [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// A block's template machinery: never content an author wrote.
const SYSTEM_FIELDS = new Set([
  '@type',
  '@uid',
  ...MEMBERSHIP_KEYS,
  'fieldPlaceholders',
  'fieldMappings',
  'blocks',
  'blocks_layout',
  // The slot hints, all three: a slot name is machinery, not placeholder text
  // an author would recognise in an empty field.
  'nextSlotId',
  'prevSlotId',
  'childSlotIds',
]);

/**
 * Extract content field values from a block to use as fieldPlaceholders.
 * Skips system/template fields. Only includes fields with actual content.
 * @param {Object} block - The block data
 * @returns {Object} Map of fieldName -> value for non-empty content fields
 */
function extractFieldPlaceholders(block) {
  const placeholders = {};
  for (const [key, value] of Object.entries(block)) {
    if (SYSTEM_FIELDS.has(key)) continue;
    if (typeof value === 'string' && value.trim()) {
      placeholders[key] = value;
    } else if (Array.isArray(value) && value.length > 0 && value[0]?.children) {
      // Slate value — check if there's text content
      const text = value
        .map((n) => (n.children || []).map((c) => c.text || '').join(''))
        .join('')
        .trim();
      if (text) placeholders[key] = value;
    }
  }
  return placeholders;
}

/**
 * Check if a template is a layout (has fixed blocks at edges).
 * Layout = first or last block has fixed: true (Volto standard property).
 *
 * @param {Object} templateData - Template document with blocks and blocks_layout
 * @returns {boolean}
 */
export function isLayoutTemplate(templateData) {
  const { blocks, blocks_layout } = templateData;
  const layout = blocks_layout?.items || [];
  if (layout.length === 0) return false;

  const firstBlock = blocks?.[layout[0]];
  const lastBlock = blocks?.[layout[layout.length - 1]];

  // If first or last block has fixed: true (Volto standard), it's a layout
  const firstIsFixed = isFixed(firstBlock);
  const lastIsFixed = isFixed(lastBlock);

  return firstIsFixed || lastIsFixed;
}

/**
 * Find slot regions in a template.
 * Slot blocks (fixed: false) with same slotId form a region.
 *
 * @param {Object} templateData - Template document
 * @returns {Object} { slotId: { blockIds: [], allowedBlocks: [] } }
 */
export function findSlotRegions(templateData) {
  const { blocks, blocks_layout } = templateData;
  const layout = blocks_layout?.items || [];
  const regions = {};

  for (const blockId of layout) {
    const block = blocks?.[blockId];
    // Slot blocks have fixed: false (or undefined) and a slotId
    if (isFixed(block)) continue; // Skip fixed blocks

    const slotId = slotOf(block);
    if (slotId) {
      if (!regions[slotId]) {
        regions[slotId] = {
          blockIds: [],
          allowedBlocks: null,
        };
      }
      regions[slotId].blockIds.push(blockId);
    }
  }
  return regions;
}

/**
 * Check if a template is allowed in a given container context.
 *
 * @param {Object} templateData - Template document
 * @param {string} containerType - Block @type of container (e.g., "page", "columns")
 * @param {string} fieldName - Container field name (e.g., "blocks")
 * @returns {boolean}
 */
export function isTemplateAllowedIn(templateData, containerType, fieldName) {
  const { allowed_container_types, allowed_field_names } = templateData;

  // If no restrictions, allow everywhere
  if (!allowed_container_types?.length && !allowed_field_names?.length) {
    return true;
  }

  // Check restrictions
  const typeOk =
    !allowed_container_types?.length ||
    allowed_container_types.includes(containerType);
  const fieldOk =
    !allowed_field_names?.length || allowed_field_names.includes(fieldName);

  return typeOk && fieldOk;
}

/**
 * Filter templates for "Apply Layout" UI.
 * Returns templates that are layouts and allowed in the given context.
 *
 * @param {Array} templates - Array of template documents
 * @param {string} containerType - Block @type of container
 * @param {string} fieldName - Container field name
 * @returns {Array} Filtered templates
 */
export function getLayoutTemplates(templates, containerType, fieldName) {
  return templates.filter(
    (t) =>
      isLayoutTemplate(t) && isTemplateAllowedIn(t, containerType, fieldName),
  );
}

/**
 * Filter templates for block chooser (snippets).
 * Returns templates that are NOT layouts and allowed in the given context.
 *
 * @param {Array} templates - Array of template documents
 * @param {string} containerType - Block @type of container
 * @param {string} fieldName - Container field name
 * @returns {Array} Filtered templates
 */
export function getSnippetTemplates(templates, containerType, fieldName) {
  return templates.filter(
    (t) =>
      !isLayoutTemplate(t) && isTemplateAllowedIn(t, containerType, fieldName),
  );
}

/**
 * Clone template blocks with fresh UUIDs.
 * Recursively filters nested blocks to only include those with template markers.
 *
 * @param {Object} blocks - Template blocks object
 * @param {Array} layout - Template blocks_layout.items array
 * @param {Function} uuidGenerator - Function to generate UUIDs (default: generateUUID)
 * @param {Object} [idFieldMap] - { blockType: { field: idField } } for the lists in
 *   these blocks (buildIdFieldMap); a list it doesn't name throws
 * @returns {Object} { blocks, layout, idMap } where idMap tracks old->new IDs
 */
export function cloneBlocksWithNewIds(
  blocks,
  layout,
  uuidGenerator = generateUUID,
  idFieldMap = null,
) {
  const idMap = {}; // oldId -> newId
  const newBlocks = {};
  const newLayout = [];

  for (const oldId of layout) {
    const newId = uuidGenerator();
    idMap[oldId] = newId;

    // Deep clone the block, filtering nested blocks without template markers
    const block = blocks[oldId];
    if (block) {
      newBlocks[newId] = cloneBlockFilteringNested(block, uuidGenerator, idFieldMap);
    }

    newLayout.push(newId);
  }

  return { blocks: newBlocks, layout: newLayout, idMap };
}

/**
 * Clone a block, recursively filtering nested blocks without template markers.
 * Only nested blocks with `slotId` or `templateId` are included. Storage-agnostic: iterates
 * EVERY child field via getChildFields (blocks_layout regions AND object_list arrays) and reads/
 * writes through the funnel — the same region-aware pattern as leaveRegionsWaiting. Handling only
 * blocks_layout left a nested object_list (a slider's `slides`) with its template-internal blocks
 * and original ids on insert.
 *
 * @param {Object} block - Block to clone
 * @param {Function} uuidGenerator - Function to generate UUIDs
 * @returns {Object} Cloned block with filtered nested blocks
 */
export function cloneBlockFilteringNested(block, uuidGenerator, idFieldMap = null) {
  // Start with a shallow clone
  const cloned = { ...block };

  // Snippet insertion copies a TEMPLATE's blocks: its children are known by
  // templateId. A list's items get new ids under the list's own key, which only
  // the caller's idFieldMap names — a list it doesn't name throws.
  const fields = getChildFields(cloned, idFieldMap, { templateChildren: true });
  if (fields.length === 0) return cloned;

  // blocks_layout regions share cloned.blocks — reset it once so template-internal blocks don't
  // linger; object_list fields are independent arrays, rewritten in place per field.
  clearRegions(cloned, fields);

  for (const field of fields) {
    const kept = [];
    // Read from the ORIGINAL block (cloned.blocks may already be reset above).
    for (const { block: nestedBlock } of getChildBlockEntries(block, field)) {
      // Only include nested blocks that have template markers
      if (slotOf(nestedBlock) || templateIdOf(nestedBlock)) {
        kept.push({
          id: uuidGenerator(),
          // Recursively filter this nested block's children too
          block: cloneBlockFilteringNested(nestedBlock, uuidGenerator, idFieldMap),
        });
      }
    }
    setChildBlockEntries(cloned, field, kept);
  }

  return cloned;
}

/**
 * Copy a page's blocks for a translation: every block in a region, at every
 * depth, under a new id; an object list's items keep theirs.
 *
 * Volto's own copy walks blocks_layout and renames what it finds there. That
 * leaves a container's children with the ids they had, so one uid names a block
 * on two pages at once — and everything that addresses a block by uid
 * (selection, inline editing, the bridge) has no way to tell which page is
 * meant. Children are reached here through the SAME container API the editor
 * uses everywhere else, so regions and object_list children are both covered,
 * however deep they nest.
 *
 * Each copy records `@canonical`: the id of the block it came from. That is the
 * only link back to the original, and what lets a translator be shown which
 * blocks still hold the source language.
 *
 * @param {Object} blocks - The original page's blocks
 * @param {Array} layout - The original page's blocks_layout items
 * @param {Function} uuidGenerator - Function to generate UUIDs
 * @returns {{blocks: Object, layout: Array}} The copy
 */
export function cloneBlocksForTranslation(
  blocks,
  layout,
  uuidGenerator = generateUUID,
  idFieldMap = null,
  fingerprintOf = null,
) {
  const newBlocks = {};
  const newLayout = [];

  for (const oldId of layout || []) {
    const block = blocks?.[oldId];
    if (!block) continue;
    const newId = uuidGenerator();
    newLayout.push(newId);
    newBlocks[newId] = cloneBlockForTranslation(
      block,
      oldId,
      uuidGenerator,
      idFieldMap,
      fingerprintOf,
    );
  }

  return { blocks: newBlocks, layout: newLayout };
}

/**
 * One block and everything under it, copied: its regions' blocks under new ids.
 *
 * Each copy records what it was made FROM: `@canonical`, the id of the source
 * block, and a fingerprint of that block's translatable content. The
 * fingerprint is what later says the source has CHANGED — `@canonical` alone
 * pairs them, and comparing the words only finds a copy nobody has touched.
 * Without a `fingerprintOf` the copy records no fingerprint and the page
 * reports those blocks as unknown rather than pretending to know.
 */
function cloneBlockForTranslation(
  block,
  oldId,
  uuidGenerator,
  idFieldMap,
  fingerprintOf = null,
) {
  const cloned = { ...block, '@canonical': oldId };
  if (fingerprintOf) {
    const fingerprint = fingerprintOf(block, oldId, getBlockType(block));
    // A person translates what Inka's Translate copies.
    if (fingerprint) cloned['@translation'] = { fingerprint, by: 'manual' };
  }

  const fields = getChildFields(cloned, idFieldMap, { allObjectLists: true });
  if (fields.length === 0) return cloned;

  // Regions share one `blocks` map, so it is rebuilt once; object_list fields
  // are independent arrays, rewritten per field.
  clearRegions(cloned, fields);

  for (const field of fields) {
    const copies = [];
    // Read from the ORIGINAL: `cloned.blocks` may already have been reset.
    for (const { id, block: child } of getChildBlockEntries(block, field)) {
      copies.push({
        // An object list's items keep their ids: other fields name them (a form's rules, the
        // keys its answers are filed under), and on another page the same id names another item.
        id: field.isObjectList ? id : uuidGenerator(),
        block: cloneBlockForTranslation(
          child,
          id,
          uuidGenerator,
          idFieldMap,
          fingerprintOf,
        ),
      });
    }
    setChildBlockEntries(cloned, field, copies);
  }

  return cloned;
}

/**
 * The same block, in the other language.
 *
 * A translation's blocks are copies, and each records `@canonical`: the id of
 * the block it came from. That is the whole pairing — and it reads both ways,
 * because either the page you are looking at is the copy, or the one beside it
 * is. Volto writes this and never reads it; here it is what lets a selection,
 * or a scroll, mean the same thing on both sides.
 *
 * A block added after the copy has no counterpart, and gets null: worth saying
 * plainly, because it tells the translator the block is new.
 *
 * @param {Object} blocks - the page the block is on (any depth)
 * @param {string} blockId - the block in question
 * @param {Object} otherBlocks - the page beside it
 * @param {Object} [idFieldMap] - which fields hold children, per block type
 * @returns {string|null}
 */
export function counterpartBlockId(blocks, blockId, otherBlocks, idFieldMap = null) {
  const here = findBlockAnywhere(blocks, blockId, idFieldMap);
  if (!here) return null;

  // This page is the copy: it says where it came from.
  const canonical = here['@canonical'];
  if (canonical && findBlockAnywhere(otherBlocks, canonical, idFieldMap)) {
    return canonical;
  }

  // Or the page beside it is the copy, and one of its blocks came from this.
  let found = null;
  walkBlocks(otherBlocks, idFieldMap, (id, block) => {
    if (!found && block?.['@canonical'] === blockId) found = id;
  });
  return found;
}

const DECLARED_REGIONS = { allObjectLists: true };

/**
 * A block by id, wherever it is nested. `regions` is getChildFields' options: which
 * arrays count as regions (the merge also counts a template's own, by templateId).
 */
function findBlockAnywhere(blocks, blockId, idFieldMap, regions = DECLARED_REGIONS) {
  let found = null;
  walkBlocks(blocks, idFieldMap, (id, block) => {
    if (!found && id === blockId) found = block;
  }, regions);
  return found;
}

/**
 * A template's block by id, at any depth — for the merge, which has no schema. A
 * blocks_layout child is found by its id; a list's item only by `listIdField`, the
 * key the caller named for the list being looked up (null for a blocks_layout one).
 * Lists are walked through, by their blocks, whatever they are keyed by.
 */
function findTemplateBlock(blocks, blockId, listIdField) {
  let found = null;
  const visit = (block) => {
    for (const field of getChildFields(block, null, { templateChildren: true })) {
      if (field.isObjectList) {
        for (const child of getChildBlocks(block, field)) {
          if (found) return;
          if (listIdField && child?.[listIdField] === blockId) found = child;
          else visit(child);
        }
      } else {
        for (const { id, block: child } of getChildBlockEntries(block, field)) {
          if (found) return;
          if (id === blockId) found = child;
          else visit(child);
        }
      }
    }
  };
  for (const [id, block] of Object.entries(blocks || {})) {
    if (found) break;
    if (id === blockId) found = block;
    else visit(block);
  }
  return found;
}

/** Every block of a page, at every depth, through the container API. */
function walkBlocks(blocks, idFieldMap, visit, regions = DECLARED_REGIONS) {
  for (const [id, block] of Object.entries(blocks || {})) {
    visit(id, block);
    for (const field of getChildFields(block, idFieldMap, regions)) {
      const nested = {};
      for (const entry of getChildBlockEntries(block, field)) {
        nested[entry.id] = entry.block;
      }
      walkBlocks(nested, idFieldMap, visit, regions);
    }
  }
}

/**
 * The same blocks, every one of them read-only — at every depth.
 *
 * Not a new kind of frame: read-only is already a property of a BLOCK, which
 * hydra.js honours by collecting no editable fields for it and the sidebar by
 * showing its settings as text. A page that may be read but not changed — a
 * compared language, an old version — is that property applied to all of it.
 *
 * @param {Object} blocks
 * @param {Object} [idFieldMap] - which fields hold children, per block type
 * @returns {Object} a copy; the original is untouched
 */
export function withAllBlocksReadOnly(blocks, idFieldMap = null) {
  const out = {};
  for (const [id, block] of Object.entries(blocks || {})) {
    out[id] = markBlockReadOnly(block, idFieldMap);
  }
  return out;
}

function markBlockReadOnly(block, idFieldMap) {
  const marked = { ...block, readOnly: true };
  for (const field of getChildFields(marked, idFieldMap, { allObjectLists: true })) {
    const children = [];
    for (const { id, block: child } of getChildBlockEntries(block, field)) {
      children.push({ id, block: markBlockReadOnly(child, idFieldMap) });
    }
    setChildBlockEntries(marked, field, children);
  }
  return marked;
}

// The widgets a person writes sentences in. Only these, or none: a widget otherwise holds a
// link, a token, a date, a colour, a size or something a frontend invented. Translating one
// breaks rendering rather than the sentence — `variation: "summary"` becoming
// "Zusammenfassung" stops the block resolving — and a change to one is no reason to re-read a
// translation.
const PROSE_WIDGETS = new Set(['text', 'textarea', 'slate']);

/**
 * The fields of a block a translator would rewrite.
 *
 * The schema is the only thing that can say: a string field is prose, a link,
 * an icon name or a variation id, and the value alone cannot tell you which.
 * `isTextEditableFieldType` already answers "can this be typed into" for inline
 * editing; translatable is that, minus what is shared between languages
 * (`multilingual_options.language_independent`, the same flag a content type's
 * fields use: mark a plain string that holds a token with it) and minus fields whose widget
 * isn't for writing.
 *
 * @param {Object} schema - the BLOCK TYPE's schema
 * @returns {string[]} field ids, in schema order
 */
export function translatableFieldIds(schema) {
  const properties = schema?.properties;
  if (!properties) return [];
  return Object.entries(properties)
    .filter(([, wrapper]) => {
      if (!wrapper) return false;
      if (wrapper.multilingual_options?.language_independent) return false;
      // A field wrapped by another widget (copy-from-target keeps a teaser's
      // title and description under `baseWidget`) is still the field it wraps.
      const def = wrapper.baseWidget || wrapper;
      if (def.widget && !PROSE_WIDGETS.has(def.widget)) return false;
      // A field with a fixed set of values holds a token, not a sentence.
      if (def.choices || def.vocabulary) return false;
      return isTextEditableFieldType(getFieldTypeString(def));
    })
    .map(([id]) => id);
}

/** Text as it MEANS, not as a round trip happens to have left it. */
function normalizeText(value) {
  return value.replace(/\r\n?/g, '\n').trim();
}

/**
 * A value in one canonical form, so the same content always hashes the same.
 * Object keys are sorted (insertion order survives neither a form nor JSON);
 * array order is content and is kept.
 */
function canonicalize(value) {
  if (typeof value === 'string') return normalizeText(value);
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value ?? null;
}

/** FNV-1a, twice, for a short stable hash. Change detection, not security. */
function hashString(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/**
 * A fingerprint of the SOURCE content a translation was written from.
 *
 * Stored on the translated block beside `@canonical`, it answers the question
 * nothing else could: the source has changed since this was translated, so
 * revisit it. `untranslatedBlockIds` only finds a copy nobody has touched, and
 * says nothing once German has been typed.
 *
 * It is a hash of the block's search text (`searchableText`): the words of
 * the fields a translator rewrites, as Inka writes them from the block's schema
 * on save. So it is NARROW (a link target or a variation is not in the text)
 * and SHALLOW (a container's children carry their own text and fingerprints,
 * so a child's edit does not mark its parent stale). And a backend with no
 * schemas computes the same value from the same stored text: a machine
 * translator records it on the blocks it writes.
 *
 * @param {Object} block - the SOURCE block, with its search text
 * @returns {string|null} hashString of its search text; null when it has none,
 *   which means nothing to translate, so it can never go stale
 */
export function sourceFingerprint(block) {
  const text = block?.searchableText;
  if (!text) return null;
  return hashString(text);
}

/**
 * The same schema, with the named fields shown but not editable.
 *
 * `readOnly` is already the word for this: a BLOCK carries it (see
 * isBlockReadonly, withAllBlocksReadOnly) and the sidebar answers by rendering
 * its values as text rather than a disabled form. This is the same flag one
 * level down, on a field — the translation inherits the canonical's tags, so
 * asking for them again would offer two homes for one value.
 *
 * Not `mode: 'readonly'`, though Volto's Field reads `mode` for `hidden`:
 * `mode` is already overloaded per widget (object_browser reads it as
 * link/image/multiple), so a read-only object_browser field could not have said
 * both.
 *
 * @param {Object} schema - a Volto schema (fieldsets / properties / required)
 * @param {string[]} fieldIds - the fields to show read-only
 * @returns {Object} a copy; the original is untouched
 */
export function withFieldsReadOnly(schema, fieldIds) {
  if (!schema || !fieldIds?.length) return schema;
  const properties = { ...schema.properties };
  for (const id of fieldIds) {
    // A field the schema doesn't have is not ours to invent.
    if (!properties[id]) continue;
    properties[id] = { ...properties[id], readOnly: true };
  }
  return { ...schema, properties };
}

/**
 * Which of a page's fields are inherited from the language it was translated
 * from, rather than owned by the page itself.
 *
 * A language-independent field is ONE value shared by a translation group, so
 * it needs one home: the page in the site's default language. Its translations
 * show the value and send the editor there. Volto marks these fields only while
 * a translation is being created — its `babel-view` class is set in Add.jsx and
 * nowhere else — and leaves them editable on every translation afterwards,
 * which is as many homes as there are languages.
 *
 * A page in another language that is nobody's translation inherits nothing: it
 * owns its own value.
 *
 * @param {Object} schema - the content type's schema
 * @param {Object} content - the page (language, @components.translations)
 * @param {string} defaultLanguage - the site's default language
 * @returns {string[]} field ids, empty when this page owns everything
 */
export function inheritedLanguageFields(schema, content, defaultLanguage) {
  if (!schema?.properties || !content || !defaultLanguage) return [];

  const language =
    typeof content.language === 'object'
      ? content.language?.token
      : content.language;
  if (!language || language === defaultLanguage) return [];

  // No translations expander means a single-language site, and an empty one
  // means a page that stands alone — neither inherits from anything.
  const translations = content['@components']?.translations?.items;
  if (!translations?.length) return [];

  return Object.entries(schema.properties)
    .filter(([, def]) => def?.multilingual_options?.language_independent)
    .map(([id]) => id);
}

// How loud each status is. A container holding both an error and an
// untranslated copy shows the error: one stops a save, the other is work still
// to do.
//
// Untranslated outranks stale because of what a READER gets: an untranslated
// block shows them the wrong language outright, while a stale one shows their
// own language a revision behind.
const NESTED_STATUS_SEVERITY = {
  error: 4,
  warning: 3,
  untranslated: 2,
  stale: 1,
};

/**
 * What the blocks INSIDE this one need, if anything.
 *
 * A container's blind in the sidebar is collapsed, so whatever is wrong three
 * levels down is invisible until the editor goes looking. Given a status per
 * block id — a refused save, a copy still in the language it came from — this
 * answers "does anything in here need attention?" over every descendant,
 * through the same container API the editor addresses blocks with.
 *
 * Deliberately NOT about the block itself: a blind speaks for what it hides.
 *
 * @param {Object} block - the container to look inside
 * @param {Object} options.statuses - { [blockId]: 'error' | 'warning' | 'untranslated' }
 * @param {Object} [options.idFieldMap] - which fields hold children, per type
 * @returns {{status: string, count: number}|null}
 */
export function nestedStatus(block, { statuses = {}, idFieldMap = null } = {}) {
  let worst = null;
  let count = 0;

  const walk = (node) => {
    for (const field of getChildFields(node, idFieldMap, { allObjectLists: true })) {
      for (const { id, block: child } of getChildBlockEntries(node, field)) {
        const status = statuses[id];
        if (status) {
          count += 1;
          if (
            !worst ||
            (NESTED_STATUS_SEVERITY[status] || 0) >
              (NESTED_STATUS_SEVERITY[worst] || 0)
          ) {
            worst = status;
          }
        }
        walk(child);
      }
    }
  };
  walk(block);

  return worst ? { status: worst, count } : null;
}

/**
 * Which blocks of a translation still read as the page they were copied from.
 *
 * A copy carries `@canonical`, the id of the block it came from. Comparing the
 * two — everything but the identity keys — says whether anyone has touched it
 * since. That is as close to "not translated yet" as the data allows, and it
 * needs no new field: a translator who retypes the same words in the same
 * language is, after all, not wrong to be told nothing has changed.
 *
 * @param {Object} blocks - the translation's blocks (any depth)
 * @param {Object} sourceBlocks - the original's blocks (any depth)
 * @param {Object} [idFieldMap] - which fields hold children, per type
 * @returns {Array<string>} ids, outermost first
 */
export function untranslatedBlockIds(blocks, sourceBlocks, idFieldMap = null) {
  const sourceById = {};
  const indexSource = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      sourceById[id] = block;
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) {
          nested[entry.id] = entry.block;
        }
        indexSource(nested);
      }
    }
  };
  indexSource(sourceBlocks);

  const untranslated = [];
  const visit = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      const canonical = block?.['@canonical'];
      const source = canonical ? sourceById[canonical] : null;
      if (source && sameBlockContent(block, source, idFieldMap)) {
        untranslated.push(id);
      }
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) {
          nested[entry.id] = entry.block;
        }
        visit(nested);
      }
    }
  };
  visit(blocks);

  return untranslated;
}

/**
 * A translated block a person wrote (`@translation.by` is "manual"), which a
 * machine translator never writes over, and which an editor can hand back.
 *
 * @param {Object} block
 * @returns {boolean}
 */
export function canHandBack(block) {
  return !!block?.['@canonical'] && block?.['@translation']?.by === 'manual';
}

/**
 * The block handed back to machine translation: the machine's, with no
 * fingerprint, so the machine translator sees it as changed and translates it
 * afresh. Until it does, the editor's markers report it as unknown.
 *
 * @param {Object} block - a block canHandBack accepts
 * @returns {Object} a copy
 */
export function handedBack(block) {
  return { ...block, '@translation': { by: 'machine' } };
}

/**
 * The same blocks, with the fingerprint moved forward for the ones the
 * translator has just brought up to date.
 *
 * A stale marker that cannot be cleared is worse than no marker: translators
 * learn to ignore it, and the ones that matter go unseen with it. So doing the
 * work clears it — saving a block whose WORDS changed records the source it has
 * now caught up with.
 *
 * The words, not the block: restyling one or swapping its image is no evidence
 * anyone read the English that changed, and clearing the marker on that would
 * lose the drift these fingerprints exist to catch. `fingerprintOf` is the same
 * function used on the source — applied here to the translation, it answers
 * "did anyone write in this block".
 *
 * Re-stamping every block with a `@canonical` instead would be cheaper and
 * wrong: saving a page for any reason would silently clear staleness on blocks
 * nobody looked at.
 *
 * @param {Object} blocks - the blocks about to be saved
 * @param {Object} initialBlocks - the same page as it was loaded
 * @param {Object} sourceBlocks - the blocks of the language it is translated from
 * @param {Object} options
 * @param {Function} options.fingerprintOf - (block, id, type) => string|null
 * @param {Object} [options.idFieldMap] - which fields hold children, per type
 * @returns {Object} a copy; the originals are untouched
 */
export function restampTranslatedBlocks(blocks, initialBlocks, sourceBlocks, options = {}) {
  const { fingerprintOf, idFieldMap = null } = options;
  if (!fingerprintOf) return blocks;

  const sourceById = {};
  const indexSource = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      sourceById[id] = block;
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) nested[entry.id] = entry.block;
        indexSource(nested);
      }
    }
  };
  indexSource(sourceBlocks);

  const initialById = {};
  const indexInitial = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      initialById[id] = block;
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) nested[entry.id] = entry.block;
        indexInitial(nested);
      }
    }
  };
  indexInitial(initialBlocks);

  const safely = (block, id, type) => {
    try {
      return fingerprintOf(block, id, type);
    } catch {
      // A type with no schema: we cannot tell which fields are words, so we
      // cannot tell whether anyone wrote any. Leave the block as it is.
      return undefined;
    }
  };

  const restampBlock = (block, id) => {
    let out = block;
    const canonical = block?.['@canonical'];
    const source = canonical ? sourceById[canonical] : null;
    if (source) {
      const before = safely(initialById[id], id, getBlockType(block));
      const after = safely(block, id, getBlockType(block));
      const wordsChanged =
        before !== undefined && after !== undefined && before !== after;
      if (wordsChanged) {
        const caughtUpWith = safely(source, canonical, getBlockType(source));
        if (caughtUpWith) {
          // The words are a person's now, whoever wrote them before.
          out = { ...block, '@translation': { ...block['@translation'], fingerprint: caughtUpWith, by: 'manual' } };
        }
      }
    }

    for (const field of getChildFields(out, idFieldMap, { allObjectLists: true })) {
      const children = [];
      for (const entry of getChildBlockEntries(block, field)) {
        children.push({ id: entry.id, block: restampBlock(entry.block, entry.id) });
      }
      if (children.length) {
        if (out === block) out = { ...block };
        setChildBlockEntries(out, field, children);
      }
    }
    return out;
  };

  const result = {};
  for (const [id, block] of Object.entries(blocks || {})) {
    result[id] = restampBlock(block, id);
  }
  return result;
}

/**
 * What a translator needs to know about a translated page, without reading it
 * end to end or diffing anything.
 *
 *   untranslated — copied and never touched (`sameBlockContent`, as before)
 *   stale        — translated, but the SOURCE has changed since
 *   missing      — the source has a block this page never received
 *
 * `@canonical` gives the pairing; the fingerprint recorded when the translation
 * was written gives the change. Severity belongs to the caller — `nestedStatus`
 * ranks these and rolls them up through containers for the sidebar blinds.
 *
 * A block whose fingerprint was never recorded is reported as `unknown`, not
 * guessed at: claiming "stale" for every un-fingerprinted block would mark a
 * whole page on the day this ships, and a marker that cries wolf gets ignored.
 * A block type with no schema lands there too — the pass keeps going and names
 * it, because one unknown type must not cost the page every other marker.
 *
 * @param {Object} blocks - the TRANSLATION's blocks
 * @param {Object} sourceBlocks - the blocks it was translated from
 * @param {Object} options
 * @param {Function} [options.fingerprintOf] - (block, id, type) => string;
 *   sourceFingerprint unless given
 * @param {Object} [options.idFieldMap] - which fields hold children, per type
 * @returns {{statuses: Object, missing: string[], unknown: string[]}}
 */
export function translationStatus(blocks, sourceBlocks, options = {}) {
  const { idFieldMap = null } = options;
  const fingerprintOf =
    options.fingerprintOf || ((block) => sourceFingerprint(block));

  const sourceById = {};
  const indexSource = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      sourceById[id] = block;
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) {
          nested[entry.id] = entry.block;
        }
        indexSource(nested);
      }
    }
  };
  indexSource(sourceBlocks);

  const statuses = {};
  const unknown = [];
  const claimed = new Set();

  const visit = (map) => {
    for (const [id, block] of Object.entries(map || {})) {
      const canonical = block?.['@canonical'];
      const source = canonical ? sourceById[canonical] : null;
      if (source) {
        claimed.add(canonical);
        if (sameBlockContent(block, source, idFieldMap)) {
          statuses[id] = 'untranslated';
        } else {
          const recorded = block['@translation']?.fingerprint;
          if (!recorded) {
            // Nothing translatable in it means nothing to record, and nothing
            // to be unknown about.
            let translatable = true;
            try {
              translatable =
                fingerprintOf(source, canonical, getBlockType(source)) !== null;
            } catch {
              translatable = true;
            }
            if (translatable) unknown.push(id);
          } else {
            let current;
            try {
              current = fingerprintOf(source, canonical, getBlockType(source));
            } catch {
              // No schema for this type: cannot tell prose from a token, so
              // cannot tell whether the change matters. Say so and move on.
              unknown.push(id);
              current = undefined;
            }
            if (current !== undefined && current !== null && current !== recorded) {
              statuses[id] = 'stale';
            }
          }
        }
      }
      for (const field of getChildFields(block, idFieldMap, { allObjectLists: true })) {
        const nested = {};
        for (const entry of getChildBlockEntries(block, field)) {
          nested[entry.id] = entry.block;
        }
        visit(nested);
      }
    }
  };
  visit(blocks);

  const missing = Object.keys(sourceById).filter((id) => !claimed.has(id));

  return { statuses, missing, unknown };
}

/**
 * Two blocks, compared on the WORDS in them.
 *
 * Not on the whole object: a block in the editor has been through schema
 * defaults and url resolution, and the original it was copied from has not, so
 * comparing everything reports differences that no translator made. Text is
 * what a translation changes, and what its absence means.
 */
function sameBlockContent(a, b, idFieldMap) {
  return blockText(a, idFieldMap) === blockText(b, idFieldMap);
}

// Strings a block carries that are not words anyone translates: where it
// points, how it looks, which variant it is. Styling in particular is set by
// selecting a block in the sidebar, which would otherwise make simply LOOKING
// at a copy count as translating it.
const NON_TEXT_KEYS = new Set([
  'searchableText',
  'styles',
  'href',
  'url',
  'src',
  'link',
  'preview_image',
  'image',
  'variation',
  'align',
  'size',
]);

/** The words an editor types into this block — not its children's. */
function blockText(block, idFieldMap) {
  const childFields = new Set(
    getChildFields(block, idFieldMap, { allObjectLists: true })
      .filter((f) => !f.regionPath)
      .map((f) => f.region),
  );
  const parts = [];
  for (const [key, value] of Object.entries(block || {})) {
    // Identity and structure, not words.
    if (key.startsWith('@') || key === 'block') continue;
    if (key === 'blocks' || key === 'blocks_layout') continue;
    if (childFields.has(key) || NON_TEXT_KEYS.has(key)) continue;
    if (typeof value === 'string') {
      parts.push(`${key}=${value}`);
    } else if (
      Array.isArray(value) &&
      value.some((node) => node && typeof node === 'object' && 'children' in node)
    ) {
      // A slate value: an array of nodes whose text is what was typed.
      parts.push(`${key}=${slateNodesText(value)}`);
    }
  }
  return parts.sort().join('\u0000');
}

/**
 * Insert snippet blocks at a specific position.
 * - Clones snippet blocks with new IDs
 * - Adds template fields (templateId, templateInstanceId, slotId)
 * - Preserves Volto's fixed/readOnly properties
 * - Inserts at the specified position
 *
 * @param {Object} pageFormData - Existing page data
 * @param {Object} templateData - Snippet template document
 * @param {number} position - Index to insert at
 * @param {Function} uuidGenerator - Function to generate UUIDs (default: generateUUID)
 * @param {Object} [idFieldMap] - the id field of each list in the snippet (buildIdFieldMap)
 * @returns {Object} Updated formData with snippet inserted
 */
export function insertSnippetBlocks(
  pageFormData,
  templateData,
  position,
  uuidGenerator = generateUUID,
  idFieldMap = null,
) {
  const result = {
    blocks: { ...pageFormData.blocks },
    blocks_layout: {
      items: [...(pageFormData.blocks_layout?.items || [])],
    },
  };
  const templateId = templateData['@id'] || templateData.UID;
  const instanceId = uuidGenerator(); // New instance ID for this insertion

  // Clone snippet blocks
  const {
    blocks: clonedBlocks,
    layout: clonedLayout,
    idMap,
  } = cloneBlocksWithNewIds(
    templateData.blocks,
    templateData.blocks_layout?.items || [],
    uuidGenerator,
    idFieldMap,
  );

  // Add template fields
  for (const [newId, block] of Object.entries(clonedBlocks)) {
    const originalId = Object.entries(idMap).find(([_, v]) => v === newId)?.[0];
    const originalBlock = templateData.blocks?.[originalId];

    // Its membership, keeping fixed/readOnly as the template has them
    const own = templateOf(originalBlock) || {};
    assignTemplate(block, {
      id: templateId,
      instance: instanceId,
      slot: slotOf(originalBlock) || originalId,
      ...(own.fixed !== undefined && { fixed: own.fixed }),
      ...(own.readOnly !== undefined && { readOnly: own.readOnly }),
    });

    // Snippet insert is always a user action — store content as fieldPlaceholders
    // for editable blocks so authored text shows as hints
    if (!isReadOnly(block)) {
      const placeholders = extractFieldPlaceholders(originalBlock || block);
      if (Object.keys(placeholders).length > 0) {
        block.fieldPlaceholders = placeholders;
      }
    }

    result.blocks[newId] = block;
  }

  // Insert at position
  result.blocks_layout.items.splice(position, 0, ...clonedLayout);

  return result;
}

/**
 * Get blocks that belong to a specific template.
 *
 * @param {Object} formData - Page form data
 * @param {string} tplId - Template UID to find
 * @returns {Array} Array of block IDs belonging to this template
 */
export function getTemplateBlocks(formData, tplId) {
  const blockIds = [];
  for (const blockId of allRegionIds(formData.blocks_layout)) {
    const block = formData.blocks?.[blockId];
    if (templateIdOf(block) === tplId) {
      blockIds.push(blockId);
    }
  }
  return blockIds;
}

/**
 * Check if a block is a fixed template block (cannot be moved individually).
 * Uses Volto's standard fixed property.
 *
 * @param {Object} block - Block data
 * @returns {boolean}
 */
export function isFixedTemplateBlock(block) {
  // Fixed if it has templateId AND fixed: true (Volto standard)
  return templateIdOf(block) && isFixed(block);
}

/**
 * Check if a block is slot content (can be moved freely).
 * Slot blocks have templateId but fixed: false (or undefined).
 *
 * @param {Object} block - Block data
 * @returns {boolean}
 */
export function isPlaceholderContent(block) {
  // Placeholder if it has templateId but is NOT fixed
  return templateIdOf(block) && !isFixed(block);
}

/**
 * Read the value at an array path (e.g. ['table','rows'] or ['content','headline']).
 * Empty path returns `obj` itself. Missing segment returns undefined.
 */
export function getAtPath(obj, path) {
  return (path || []).reduce((cur, key) => cur?.[key], obj);
}

/**
 * Immutably descend `path` on `obj`, replacing each visited node with a shallow
 * clone (so callers can mutate the returned node / its properties without
 * touching the original references — INITIAL_DATA arrives deep-frozen). Returns
 * the node at `path`. To set a leaf value: `ensureMutablePath(obj,
 * path.slice(0, -1))[path.at(-1)] = value`.
 */
export function ensureMutablePath(obj, path) {
  let cur = obj;
  for (const key of path || []) {
    // Copy each step so the caller can write without touching the original; a
    // list stays a list (a path may run through one: `table.rows.0`).
    cur[key] = Array.isArray(cur[key]) ? [...cur[key]] : { ...(cur[key] || {}) };
    cur = cur[key];
  }
  return cur;
}

/**
 * Resolve a field's schema def by an object-descent `path` (e.g.
 * ['content','headline']). Descends ONLY through `widget:'object'` wrappers — a
 * transparent grouping of fields. A REGION (`object_list` / `blocks_layout`) or
 * a plain value is TERMINAL: you cannot path *through* it, because a region's
 * children are separate blocks addressed by their own UID, not by continuing
 * the field path (and a value has no sub-fields). Note object_list/blocks_layout
 * ALSO carry a `.schema`, so the gate is on the widget, not on `.schema`.
 * Returns the fieldDef at `path`, or undefined if a segment is missing or an
 * intermediate segment is not an object wrapper.
 */
export function getFieldDefByPath(schema, path) {
  let props = schema?.properties;
  let def;
  for (let i = 0; i < (path || []).length; i++) {
    if (!props) return undefined;
    def = props[path[i]];
    if (!def) return undefined;
    if (i < path.length - 1) {
      if (def.widget !== 'object' || !def.schema?.properties) return undefined;
      props = def.schema.properties;
    }
  }
  return def;
}

// ── Central field access ──────────────────────────────────────────────────
// The ONE API every inline-edit path (text / link / media) and the sidebar/
// validation should use to read or write a block field by its `/`-path (the
// object-descent grammar; #245). Never index `block[fieldName]` /
// `schema.properties[fieldName]` directly — a nested field like `content/image`
// would read undefined and write a stray flat key. `/`-scope and `..` (which
// BLOCK) are resolved separately (DOM-relative, hydra-side) before these run.

/** Read a block field value by `/`-path. "content/headline" → block.content.headline. */
export function getFieldValue(block, fieldPath) {
  return getAtPath(block, String(fieldPath).split('/'));
}

/**
 * Return a NEW block with the field at `/`-path set (immutable — input untouched;
 * intermediate object wrappers are cloned). Callers that want in-place mutation
 * (hydra's live formData) reassign / Object.assign the result.
 */
export function setFieldValue(block, fieldPath, value) {
  const parts = String(fieldPath).split('/');
  const result = { ...block };
  ensureMutablePath(result, parts.slice(0, -1))[parts[parts.length - 1]] = value;
  return result;
}

/** Resolve a block field's schema def by `/`-path (descends `widget:'object'` only). */
export function getFieldDef(schema, fieldPath) {
  return getFieldDefByPath(schema, String(fieldPath).split('/'));
}

// Same value as hydra.js / buildBlockPathMap — inlined so this module stays
// free of hydra-js deps.
const PAGE_BLOCK_UID = '_page';

/**
 * The BLOCK-SCOPE half of the path grammar: resolve a `data-edit-*` path's
 * leading `/` / `..` against the block hierarchy, returning `{ blockId,
 * fieldName }` where `fieldName` is the remaining WITHIN-block object-descent
 * path (feed it to getFieldDef / getFieldValue / setFieldValue). Pure — the
 * pathMap is passed in, not read off a bridge.
 *
 *   'field'    → { blockId, 'field' }         this block's field
 *   'a/b'      → { blockId, 'a/b' }           descend the block's objects
 *   '/field'   → { _page, 'field' }           page/root field
 *   '../field' → { parent block, 'field' }    up one BLOCK per `../`
 *   '../a/b'   → { parent block, 'a/b' }       then descend objects
 *
 * `..` only ever crosses a BLOCK boundary (never an object/region level); past
 * the top block it lands on the page.
 *
 * @param {string} fieldPath
 * @param {string} blockId - current block (PAGE_BLOCK_UID for page-level)
 * @param {Object} blockPathMap - blockId → { parentId } (for `../`)
 * @returns {{ blockId: string, fieldName: string }}
 */
export function resolveFieldPath(fieldPath, blockId, blockPathMap) {
  if (fieldPath.startsWith('/')) {
    return { blockId: PAGE_BLOCK_UID, fieldName: fieldPath.slice(1) };
  }
  if (!blockId || blockId === PAGE_BLOCK_UID) {
    return { blockId: PAGE_BLOCK_UID, fieldName: fieldPath };
  }
  let currentBlockId = blockId;
  let remainingPath = fieldPath;
  while (remainingPath.startsWith('../')) {
    const pathInfo = blockPathMap?.[currentBlockId];
    if (!pathInfo?.parentId || pathInfo.parentId === PAGE_BLOCK_UID) {
      return { blockId: PAGE_BLOCK_UID, fieldName: remainingPath.slice(3) };
    }
    currentBlockId = pathInfo.parentId;
    remainingPath = remainingPath.slice(3);
  }
  return { blockId: currentBlockId, fieldName: remainingPath };
}

function missingIdField(region) {
  return (
    `object_list "${region}" has no idField: nothing says which field its items are ` +
    'keyed by, and none is guessed. Pass the list\'s idField (the block\'s code knows it), ' +
    'or read its blocks with getChildBlocks when their ids are not needed.'
  );
}

/**
 * A region's child blocks, in order, without their ids — for a walk that only
 * looks at the blocks. A list read this way needs no idField.
 *
 * @param {Object} parentBlock - the container block
 * @param {Object} descriptor - as getChildBlockEntries
 * @returns {Object[]}
 */
export function getChildBlocks(parentBlock, descriptor = {}) {
  const { isObjectList, regionPath = [], region = 'items' } = descriptor;
  if (isObjectList) return [...(getAtPath(parentBlock, [...regionPath, region]) || [])];
  const container = getAtPath(parentBlock, regionPath);
  const ids = container?.blocks_layout?.[region] || [];
  return ids.map((id) => container?.blocks?.[id]).filter(Boolean);
}

/**
 * The child blocks at a container's region, as ordered {id, block} entries — uniform
 * across BOTH storages. blocks_layout and object_list are just two ways to lay out the
 * same thing (a container's ordered region of child blocks); any caller that needs the
 * actual child blocks (inheriting template membership, re-entering a container, …)
 * should use this and never branch on storage.
 *
 * The caller supplies a descriptor — knowing WHICH fields are containers stays its job
 * (the admin derives it from the schema, the merge data-drivenly), but the read shape
 * is shared here so it isn't duplicated.
 *
 * A descriptor's `regionPath` is the object-key prefix to where the region
 * lives (e.g. ['table'] for a `table` object wrapper, [] for the block root) —
 * the `/`-path grammar's object hops. For object_list the array is at
 * `[...regionPath, region]`; for blocks_layout the shared dict + layout live on
 * the node at `regionPath`. Same prefix, one representation, no `dataPath`.
 *
 * @param {Object} parentBlock - the container block
 * @param {Object} descriptor - { isObjectList, regionPath, region='items', idField } (a list's idField is required)
 * @returns {Array<{id: string, block: Object}>}
 */
export function getChildBlockEntries(parentBlock, descriptor = {}) {
  const {
    isObjectList,
    regionPath = [],
    region = 'items',
    idField,
  } = descriptor;
  if (isObjectList) {
    // object_list: an inline array at [...regionPath, region], keyed by the list's
    // own idField. Nothing guesses one: a list nobody named the key of has no ids
    // to give (read its blocks with getChildBlocks).
    if (!idField) throw new Error(missingIdField(region));
    const arr = getAtPath(parentBlock, [...regionPath, region]);
    return [...(arr || [])].map((block) => ({ id: block[idField], block }));
  }
  // blocks_layout: the region lists ids into a shared blocks dict on the node at
  // regionPath (block root when empty, e.g. a `table` object wrapper otherwise).
  const container = getAtPath(parentBlock, regionPath);
  const ids = container?.blocks_layout?.[region] || [];
  return ids
    .map((id) => ({ id, block: container?.blocks?.[id] }))
    .filter((entry) => entry.block);
}

/**
 * Every child region/field of a container, as descriptors for getChildBlockEntries /
 * setChildBlockEntries — data-driven, no schema. A container's children live either in
 * blocks_layout regions (ids into the shared blocks dict) or in object_list array fields
 * (inline arrays of blocks carrying a templateId). Returns one descriptor per region/
 * field so callers iterate uniformly and never branch on storage.
 *
 * @param {Object} block - the container block
 * @returns {Array<{ region?: string, isObjectList?: boolean, regionPath?: string[] }>}
 */
/**
 * @param {Object} [options]
 * @param {boolean} [options.allObjectLists] include every object_list the
 *   idFieldMap names for this type, not only those a template owns.
 * @param {boolean} [options.templateChildren] MERGE ONLY. Treat an array whose
 *   items carry `templateId` as a region even when no schema declares it.
 */
export function getChildFields(block, idFieldMap = null, options = {}) {
  const fields = [];
  // An object_list field is keyed by its idField (a form's subblocks by `field_id`, a table's
  // rows by `key`, …) — NOT `@id`. The idField is a per-(blockType, field) fact the CALLER
  // resolves once and passes as `idFieldMap` ({ type: { field: idField } }): whatever holds the
  // schema, the admin and the content tools, derives it. A frontend has no map: its block's code
  // names the field when it passes the list to the merge. Read + write both key off the
  // descriptor's idField, so a list keyed by anything but `@id` needs its entry here.
  // A field inside a widget:'object' is named by its /-path (`table/rows`).
  const typeIds = block?.['@type'] ? idFieldMap?.[block['@type']] : null;
  // A widget:'object' is transparent: a region inside one is the block's region,
  // with the object's path as its regionPath. The objects are found from the data,
  // as the blocks_layout regions are: this has no schema.
  const visit = (node, regionPath) => {
    const at = regionPath.length ? { regionPath } : {};
    if (node?.blocks && isBlocksMap(node.blocks)) {
      for (const [region] of blocksLayoutRegions(node.blocks_layout)) {
        fields.push({ region, ...at });
      }
    }
    for (const [key, val] of Object.entries(node || {})) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        // `blocks` holds child blocks, which are their own containers.
        if (key !== 'blocks' && key !== 'blocks_layout') visit(val, [...regionPath, key]);
        continue;
      }
      if (!Array.isArray(val) || val.length === 0) continue;
      // What makes an array field a region is the SCHEMA saying so: the
      // idFieldMap names the field for this block type, and names the key its
      // items are addressed by. That is the only detection a caller should need.
      //
      // `templateChildren` is the merge's exception, and only the merge's. When
      // inserting a template the question is narrower — which items are the
      // TEMPLATE's own — and `templateId` on the items answers it without a
      // schema. It used to be unconditional, so it also decided region-ness for
      // callers that are not merging, which is wrong twice over: a field the
      // schema never declared was walked anyway, and the id for it fell back to
      // `@id` when the real key might be `field_type` or `key` — the API's own
      // note for that case is "mints a bogus id".
      const idField = typeIds?.[[...regionPath, key].join('/')];
      const isTemplateList = !!(options.templateChildren && templateIdOf(val[0]));
      const isDeclaredList = !!(options.allObjectLists && idField);
      if (isTemplateList || isDeclaredList) {
        fields.push({
          isObjectList: true,
          region: key,
          ...at,
          // A list known only by its items' templateId has no idField: the
          // merge has no schema, and only the block's code knows the key.
          ...(idField ? { idField } : {}),
        });
      }
    }
  };
  visit(block, []);
  return fields;
}

/**
 * Empty every blocks_layout region in `fields`, ready to be written again. Regions
 * share their container's `blocks` map, and each container (the block itself, or an
 * object in it) has its own. The original's maps are left alone.
 */
function clearRegions(block, fields) {
  for (const field of fields) {
    if (field.isObjectList) continue;
    const container = ensureMutablePath(block, field.regionPath || []);
    container.blocks = {};
    container.blocks_layout = {};
  }
}

/**
 * Write ordered {id, block} entries back into a container's region/field — the writer
 * paired with getChildBlockEntries, uniform across BOTH storages (the public mutator the
 * merge and the admin can share). For blocks_layout it ADDS the blocks to the shared
 * dict and sets the region's id list (call once per region — regions accumulate in the
 * one dict). For object_list it writes the array at `[...regionPath, region]`,
 * cloning each level (INITIAL_DATA arrives deep-frozen).
 *
 * @param {Object} parentBlock - the container block to mutate
 * @param {Object} descriptor - { isObjectList, regionPath, region='items', idField } (a list's idField is required)
 * @param {Array<{id: string, block: Object}>} entries
 */
export function setChildBlockEntries(parentBlock, descriptor, entries) {
  const {
    isObjectList,
    regionPath = [],
    region = 'items',
    idField,
  } = descriptor;
  if (isObjectList) {
    if (!idField) throw new Error(missingIdField(region));
    const parent = ensureMutablePath(parentBlock, regionPath);
    parent[region] = entries.map((e) => ({
      ...e.block,
      [idField]: e.id,
    }));
    return;
  }
  // blocks_layout: the shared blocks dict + blocks_layout may live under a
  // widget:'object' wrapper (regionPath). Clone each level so the object's own
  // dict is written (never the block root) and sibling object fields survive.
  const container = ensureMutablePath(parentBlock, regionPath);
  container.blocks = { ...container.blocks };
  for (const { id, block } of entries) {
    // Callers that manage the shared blocks dict themselves (e.g. the admin's
    // full-dict setContainerItems, whose blocksObj already reflects adds/deletes)
    // omit `block` — only write into the dict when a block is actually provided.
    if (block !== undefined) {
      container.blocks[id] = block;
    }
  }
  container.blocks_layout = {
    ...(container.blocks_layout || {}),
    [region]: entries.map((e) => e.id),
  };
}

/**
 * Enforce fixed-XOR-inside-slot. A slot is a template region that is neither fixed nor
 * readOnly — a per-page user-fillable area. A propagating/locked block can't live inside a
 * per-page region, so any descendant of a slot can itself only be a slot: recursively strip
 * `fixed`/`readOnly` from every block inside a slot. Call on save so malformed data from
 * paste/programmatic paths (which bypass the sidebar dropdown) is normalized. Returns a new
 * tree only when something changed; a no-op outside template instances.
 *
 * @param {Object} node - a block (or page) with a nested `blocks` map
 * @param {boolean} [insideSlot=false] - whether `node` is already inside a slot
 * @returns {Object} the node, with fixed/readOnly stripped from slot descendants
 */
export function stripFixedInsideSlots(node, insideSlot = false) {
  if (!node?.blocks || typeof node.blocks !== 'object') return node;
  let changed = false;
  const newBlocks = {};
  for (const [id, block] of Object.entries(node.blocks)) {
    let b = block;
    if (insideSlot && (isFixed(b) || isReadOnly(b))) {
      b = withTemplate(b, { fixed: false, readOnly: false });
      changed = true;
    }
    // A block is a slot when it belongs to a template instance and is neither fixed nor
    // readOnly. Its descendants are "inside a slot".
    const isSlot = !!instanceOf(b) && !isFixed(b) && !isReadOnly(b);
    const recursed = stripFixedInsideSlots(b, insideSlot || isSlot);
    if (recursed !== b) {
      b = recursed;
      changed = true;
    }
    newBlocks[id] = b;
  }
  return changed ? { ...node, blocks: newBlocks } : node;
}

/**
 * Template edit mode (v2) is a SET of currently-unlocked template instance ids:
 * multiple templates can be unlocked and edited on one page at once, and
 * unlocking a template does NOT lock the rest of the page. The state is threaded
 * as a string[] (postMessage-friendly); this normalizes null/undefined to [].
 *
 * @param {string[]|null} templateEditMode
 * @returns {string[]}
 */
export function unlockedTemplateIds(templateEditMode) {
  return Array.isArray(templateEditMode) ? templateEditMode : [];
}

/**
 * Check if a block belongs to a template instance that is currently unlocked
 * for editing.
 *
 * @param {Object} blockData - The block data object
 * @param {string[]|null} templateEditMode - The unlocked template instance ids
 * @returns {boolean} True if the block is inside an unlocked template, false otherwise
 */
export function isBlockInEditedTemplate(blockData, templateEditMode) {
  const iid = instanceOf(blockData);
  if (!iid) return false;
  return unlockedTemplateIds(templateEditMode).includes(iid);
}

/**
 * Is an empty required field filled through the admin's block-level STARTER UI
 * (a "pick a target" overlay) rather than an element on the canvas?
 *
 * Today that is a required link (object_browser in link mode, a teaser's
 * `href`). The admin draws the starter UI for these, and the bridge leaves them
 * out when it shows empty required fields on the canvas — one answer, so the
 * two never offer both, or neither.
 */
export function isStarterUiField(fieldDef) {
  return fieldDef?.widget === 'object_browser' && fieldDef?.mode === 'link';
}

/**
 * The top-level template instance a block belongs to, or is: the outermost
 * template instance on its path in the block path map (a template nested inside
 * another belongs to the outer one). Null for a block in no template.
 *
 * @param {Object} blockPathMap - The block path map
 * @param {string} blockId - The block
 * @returns {string|null} The instance's id
 */
export function topTemplateInstanceOf(blockPathMap, blockId) {
  let instanceId = null;
  for (let cur = blockId; cur && blockPathMap?.[cur]; cur = blockPathMap[cur].parentId) {
    const pathInfo = blockPathMap[cur];
    if (pathInfo.isTemplateInstance && !pathInfo.isNestedTemplateInstance) instanceId = cur;
  }
  return instanceId;
}

/**
 * Check if a block should be readonly. Shared by the admin (sidebar/toolbar) and
 * the hydra.js Bridge.
 *
 * v2: a block is readonly by its OWN `readOnly` flag — UNLESS it belongs to a
 * template instance that is currently unlocked (then it's editable). Unlocking a
 * template no longer makes the rest of the page readonly, so page blocks (no
 * `readOnly`) are always editable regardless of which templates are unlocked.
 *
 * @param {Object} blockData - The block data object
 * @param {string[]|null} templateEditMode - The unlocked template instance ids
 * @returns {boolean} True if the block should be readonly
 */
export function isBlockReadonly(blockData, templateEditMode) {
  // A block in an unlocked template is editable, even if flagged readOnly.
  if (isBlockInEditedTemplate(blockData, templateEditMode)) return false;
  // Otherwise the block's own readOnly property (Volto standard).
  return isReadOnly(blockData);
}

/**
 * A block's type, storage-agnostic. blocks_layout blocks carry it in `@type`; a typed
 * object_list item carries it in a `typeField` (e.g. `field_type`) and has NO `@type`
 * (initializeContainerBlock deletes it). This pair is the ONE place that knows both, so
 * callers never hardcode `@type` for a block that could be either — the recurring
 * object_list-vs-blocks_layout asymmetry (dcd3114 = read, the mutate path = write).
 *
 * @param {Object} blockData
 * @param {string|null} [typeField] - the object_list item's type field, from pathInfo.typeField
 * @returns {string|undefined}
 */
export function getBlockType(blockData, typeField = null) {
  return (
    blockData?.['@type'] ?? (typeField ? blockData?.[typeField] : undefined)
  );
}

/**
 * Write a block's type to the right place: `@type` for blocks_layout, or the `typeField`
 * (dropping `@type`) for a typed object_list item. Returns a new object.
 */
export function setBlockType(blockData, type, typeField = null) {
  if (typeField && typeField !== '@type') {
    const next = { ...blockData, [typeField]: type };
    delete next['@type'];
    return next;
  }
  return { ...blockData, '@type': type };
}

/**
 * Drop a block's type entirely. A single-schema object_list item's type is virtual (derived
 * from the parent field schema, e.g. 'slateTable:rows:cells') and never stored, so the
 * temporary @type used for schema resolution must be removed. Returns a new object.
 */
export function clearBlockType(blockData) {
  const { '@type': _drop, ...rest } = blockData;
  return rest;
}

/**
 * Check if a block's position is locked (cannot be moved/dragged).
 * This is the shared utility for both admin (toolbar) and hydra.js Bridge.
 *
 * v2: a block's position is locked by its OWN `fixed` flag — UNLESS it belongs to
 * a template instance that is currently unlocked (then it's freely movable, even
 * if fixed). Page blocks (no `fixed`) always move, regardless of which templates
 * are unlocked. Drop-zone restrictions (where a block may LAND) are handled
 * separately in the drag handler via getBlockAddability.
 *
 * @param {Object} blockData - The block data object
 * @param {string[]|null} templateEditMode - The unlocked template instance ids
 * @returns {boolean} True if the block's position is locked
 */
export function isBlockPositionLocked(blockData, templateEditMode) {
  // A block in an unlocked template can be moved, even if flagged fixed.
  if (isBlockInEditedTemplate(blockData, templateEditMode)) return false;
  // Otherwise the block's own fixed property (Volto standard).
  return isFixed(blockData);
}

/**
 * Get block addability - centralized logic for whether blocks can be added
 * before/after/into a block. Used by DnD, add buttons, and BlockChooser.
 *
 * @param {string} blockId - The block ID to check addability for (target block)
 * @param {Object} blockPathMap - Map of blockId -> pathInfo
 * @param {Object} blockData - The target block data object (can be null for pathMap-only checks)
 * @param {string|null} templateEditMode - The templateInstanceId being edited, or null
 * @param {Object|null} sourceBlockData - For DnD: the source block being moved. Enables template-aware logic.
 * @returns {Object} Addability info:
 *   - canInsertBefore: Can add a sibling before this block
 *   - canInsertAfter: Can add a sibling after this block
 *   - canReplace: Can replace this block (for empty blocks)
 *   - allowedTypes: Array of allowed block types, or null for all types
 *   - maxReached: Whether container is at maxLength
 */
export function getBlockAddability(
  blockId,
  blockPathMap,
  blockData,
  templateEditMode,
  sourceBlockData = null,
) {
  const pathInfo = blockPathMap?.[blockId];

  // Default: can't add anywhere
  const result = {
    canInsertBefore: false,
    canInsertAfter: false,
    canReplace: false,
    allowedTypes: null,
    maxReached: false,
  };

  if (!pathInfo) {
    return result;
  }

  // v2: templateEditMode is a set of unlocked instance ids; "any template unlocked"
  // is a non-empty set.
  const anyTemplateUnlocked = unlockedTemplateIds(templateEditMode).length > 0;

  // Detect 'empty' storage-agnostically (blocks_layout @type OR object_list typeField),
  // otherwise the form's typed field (e.g. the E-mail field) is missed and never gets a '+'.
  const isEmptyBlock = getBlockType(blockData, pathInfo.typeField) === 'empty';

  // A seeded 'empty' placeholder is ALWAYS replaceable in template edit mode — you're
  // building the template, so its type must be pickable (canReplace → the '+' appears). A
  // field seeded inside a template-edit context may not carry the edited template's
  // instanceId yet, so isBlockInEditedTemplate is false and the template-mode gate below
  // would return early with canReplace=false, stranding it. Short-circuit that here (before
  // the maxReached + template-mode gates: replacing an empty mutates in place, it never adds
  // a sibling).
  if (anyTemplateUnlocked && isEmptyBlock) {
    return { ...result, canReplace: true };
  }

  // Get static insert restrictions from pathMap (based on fixed blocks)
  const staticCanInsertBefore = pathInfo.canInsertBefore !== false;
  const staticCanInsertAfter = pathInfo.canInsertAfter !== false;

  // Check if container is at maxLength
  const maxReached =
    pathInfo.maxSiblings != null &&
    pathInfo.siblingCount >= pathInfo.maxSiblings;
  result.maxReached = maxReached;

  // No room after it, but its layout has a default slot: "+" adds at the top
  // of that slot instead (buildBlockPathMap's markDefaultSlotAnchors) — where
  // a fixed heading's content goes. Not while editing the template itself.
  const anchor = anyTemplateUnlocked ? null : pathInfo.defaultSlotAnchor;
  const toDefaultSlot = () => ({
    ...result,
    canInsertAfter: true,
    insertAt: { blockId: anchor, action: 'before' },
  });

  // If max is reached, can't add more blocks
  if (maxReached) {
    return anchor ? toDefaultSlot() : result;
  }

  // Template edit mode handling:
  // - For add button (no sourceBlockData): Only allow if target is in the edited template
  // - For DnD (sourceBlockData provided): Allow if source OR target is in the template
  //   This enables dragging blocks from outside INTO the template
  let targetInTemplate = false;
  if (anyTemplateUnlocked) {
    targetInTemplate = isBlockInEditedTemplate(blockData, templateEditMode);
    const sourceInTemplate = sourceBlockData
      ? isBlockInEditedTemplate(sourceBlockData, templateEditMode)
      : false;

    // For DnD: allow if either source or target is in the template
    // For add button: only allow if target is in the template
    const allowedByTemplateMode = sourceBlockData
      ? sourceInTemplate || targetInTemplate
      : targetInTemplate;

    if (!allowedByTemplateMode) {
      // Neither block is in the template being edited - can't add here
      return result;
    }
  }

  // Apply static restrictions
  // In template edit mode, ignore restrictions for blocks in the template being edited
  // (the restrictions are for normal mode to prevent adding outside slots)
  if (anyTemplateUnlocked && targetInTemplate) {
    result.canInsertBefore = true;
    result.canInsertAfter = true;
  } else {
    result.canInsertBefore = staticCanInsertBefore;
    result.canInsertAfter = staticCanInsertAfter;
    if (!staticCanInsertAfter && anchor) {
      result.canInsertAfter = true;
      result.insertAt = { blockId: anchor, action: 'before' };
    }
  }

  // For empty blocks (isEmptyBlock computed above, storage-agnostic): can replace (unless
  // readonly), but NOT add before/after — empty blocks are replaced via the block chooser.
  if (isEmptyBlock) {
    // In template edit mode, check if block is in the edited template for replace permission
    const blockIsReadonly = isBlockReadonly(blockData, templateEditMode);
    result.canReplace = !blockIsReadonly;
    result.canInsertBefore = false;
    result.canInsertAfter = false;
  }

  // Include allowed types from pathInfo
  result.allowedTypes = pathInfo.allowedSiblingTypes || null;

  return result;
}

/**
 * Can a container accept every block type in `blockTypes` given its current
 * count? Considers the combined count against maxLength. Pulled into
 * helpers (rather than left in containerOps.js) so SSR template-merge code
 * can call it without dragging the iframe-only container ops along.
 *
 * @param {object} config         Container field config
 * @param {string[]} blockTypes   Block types to add (in order)
 * @param {number} currentCount   Current number of children
 * @returns {boolean}
 */
export function canContainAll(config, blockTypes, currentCount) {
  if (blockTypes.length === 0) return true;
  if (config?.readOnly || config?.fixed) return false;
  const { allowedBlocks, maxLength } = config || {};
  if (allowedBlocks != null) {
    for (const type of blockTypes) {
      if (!allowedBlocks.includes(type)) return false;
    }
  }
  if (maxLength != null && currentCount + blockTypes.length > maxLength) {
    return false;
  }
  return true;
}

/** Whether two blocks hold the same template content, whatever they are labelled. */
function isSameTemplateBlock(a, b) {
  return JSON.stringify(withoutTemplateLabels(a)) === JSON.stringify(withoutTemplateLabels(b));
}

/**
 * A block for comparing CONTENT: its labels removed at every depth — `templateId`
 * (the merge relabels a loaded template's blocks with the id it was referenced by,
 * while the document stores its own), `templateInstanceId` (the admin stamps one on
 * a definition's own blocks so they can be unlocked) and `@uid` (added by the
 * merge) — and object keys sorted so the order a block was built in doesn't matter.
 */
function withoutTemplateLabels(value) {
  if (Array.isArray(value)) return value.map(withoutTemplateLabels);
  if (!value || typeof value !== 'object') return value;
  const unlabelled = withTemplate(value, { id: undefined, instance: undefined });
  const out = {};
  for (const key of Object.keys(unlabelled).sort()) {
    if (key === '@uid') continue;
    out[key] = withoutTemplateLabels(unlabelled[key]);
  }
  return out;
}

/**
 * The path of a template DOCUMENT, whichever way it was referenced (a path, a URL, a
 * `resolveuid/…`): its own `@id` when loaded, else the reference itself.
 */
function templateDocPath(template, templateId) {
  return templateIdToPath(template?.['@id'] || templateId);
}

/**
 * Extract the pathname from a template ID, which may be a full URL or a path.
 * Plone's API resolves resolveuid/UID references to full URLs (e.g.
 * "http://plone.example.com/templates/foo"), but allowedLayouts may use
 * relative paths (e.g. "/templates/foo").  This helper normalises both
 * forms to a plain pathname so comparisons work regardless of format.
 *
 * @param {string|null} id - Template ID (URL or path)
 * @returns {string|null} The pathname portion, or the original value
 */
export function templateIdToPath(id) {
  if (!id || typeof id !== 'string') return id;
  // Fast path: already a relative path
  if (!id.startsWith('http://') && !id.startsWith('https://')) return id;
  try {
    return new URL(id).pathname;
  } catch {
    return id;
  }
}

/**
 * Check whether two template IDs refer to the same template, ignoring
 * URL-vs-path differences.  E.g. "http://localhost:8888/tpl/foo" matches
 * "/tpl/foo".
 */
export function templateIdsMatch(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return templateIdToPath(a) === templateIdToPath(b);
}

/**
 * Get unique template IDs (paths) from page data.
 *
 * @param {Object} formData - Page data with blocks
 * @returns {Array<string>} Array of unique template paths
 */
export function getUniqueTemplateIds(formData) {
  const templateIds = new Set();
  for (const blockId of Object.keys(formData.blocks || {})) {
    const block = formData.blocks[blockId];
    if (templateIdOf(block)) {
      templateIds.add(templateIdOf(block));
    }
  }
  return Array.from(templateIds);
}
// Note: callers that need to avoid recursing into the template's own
// definition page (e.g. saveTemplatesRef) filter by `id !== currentPath`
// — that's the load-bearing check. Earlier this function ALSO skipped
// blocks where `templateInstanceId === templateId` as a heuristic for
// "definition-side", but the load/expand path
// (loadTemplates / expandTemplatesSync) never reads stored instanceIds
// from a definition (it generates fresh per-application ids), so the
// only consumer of the heuristic was this very function. Removing it
// also unblocks make-template, where the page-side block can have
// instanceId === templateId for unrelated reasons and was being silently
// excluded from save → the new template never POSTed to the backend.

/**
 * Check if an object looks like a blocks map (string keys -> objects with @type).
 */
function isBlocksMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return Object.values(obj).some((v) => v?.['@type']);
}

/**
 * Whether `tplBlock` is a container whose children need merging. Post-#234 a
 * container's child ordering always lives in its own `blocks_layout` dict, as
 * one or more named regions ({ <region>: [stringId, ...], ... } — e.g. a columns
 * block's `columns` region, a column's default `items` region). Returns true for
 * a container (has a `blocks` map + a `blocks_layout` dict), false otherwise.
 * Callers iterate every region in `tplBlock.blocks_layout`.
 */
function hasNestedBlocksLayout(tplBlock) {
  return !!(
    tplBlock &&
    tplBlock.blocks &&
    isBlocksMap(tplBlock.blocks) &&
    tplBlock.blocks_layout &&
    typeof tplBlock.blocks_layout === 'object' &&
    !Array.isArray(tplBlock.blocks_layout)
  );
}

/**
 * The named regions of a `blocks_layout` dict, as `[region, ids[]]` entries
 * (post-#234: every blocks field is an id-list under one shared dict — `items`,
 * `columns`, `footer`, …). Non-array sub-keys are skipped. The single place that
 * knows the regions shape, so no caller re-implements `.items`-style walking.
 */
function blocksLayoutRegions(blocksLayout) {
  if (
    !blocksLayout ||
    typeof blocksLayout !== 'object' ||
    Array.isArray(blocksLayout)
  ) {
    return [];
  }
  return Object.entries(blocksLayout).filter(([, ids]) => Array.isArray(ids));
}

/**
 * Every child id across all regions of a `blocks_layout` dict, in region order.
 */
function allRegionIds(blocksLayout) {
  return blocksLayoutRegions(blocksLayout).flatMap(([, ids]) => ids);
}

/**
 * The AUTHOR's blocks nested inside a block that is about to be dropped.
 *
 * Switching layouts drops the outgoing layout's furniture, and a layout whose
 * frame is ONE container block (a `contentLayout` holding `main` + a sidebar,
 * say) carries the author's content inside that frame. Dropping the frame on
 * its `readOnly` flag therefore dropped the whole page with it — silently, on a
 * menu choice.
 *
 * So look inside before letting it go. `fixed` marks the template's own
 * furniture, which the incoming layout replaces, and is looked inside in turn;
 * everything else is the author's and is pushed back into `pendingContent`
 * under its own slot, whole, exactly as the flat scan does for content that
 * sits at the top level. Template
 * markers are left ON the harvested blocks — the flat scan leaves them there
 * too, and the apply re-stamps what it re-homes.
 *
 * @param {Object} block - The block being dropped
 * @param {Map} pendingContent - Map of slotId -> [{blockId, block}]
 * @param {Set} visited - Already visited blocks (prevent cycles)
 */
export function collectNestedAuthorContent(block, pendingContent, visited = new Set()) {
  if (!block || typeof block !== 'object') return;
  if (visited.has(block)) return;
  visited.add(block);
  const nested = block.blocks;
  const layouts = block.blocks_layout;
  if (!nested || !layouts) return;
  for (const ids of Object.values(layouts)) {
    if (!Array.isArray(ids)) continue;
    for (const blockId of ids) {
      const child = nested[blockId];
      if (!child) continue;
      if (isFixed(child)) {
        // Furniture. It goes, but it may be a container holding content.
        collectNestedAuthorContent(child, pendingContent, visited);
        continue;
      }
      // The author's block, taken WHOLE: its children go with it. Recursing
      // on collected each child a second time as content of its own, so a
      // grid's cards were drawn twice — in the grid, and alone after it
      // (collectContentFromTree takes content whole for the same reason).
      const slotId = slotOf(child) || 'default';
      if (!pendingContent.has(slotId)) pendingContent.set(slotId, []);
      pendingContent.get(slotId).push({ blockId, block: child });
    }
  }
}

/**
 * Recursively scan for blocks with matching templateInstanceId.
 * Handles arbitrary nesting - looks for blocks maps (values have @type)
 * and corresponding layout arrays.
 *
 * The first rule of docs/frontend-guide/templates.md "How the Merge Works": the
 * target's blocks of this instance, by slot — its fixed blocks (for their ids and
 * edited fields) and its slot content. The section lists the rest.
 *
 * @param {Object} container - Container object to scan
 * @param {string} instanceId - Template instance ID to match
 * @param {Map} pendingContent - Map of slotId -> [{blockId, block}]
 * @param {Array} standaloneBlocks - Blocks without slotId
 * @param {Set} visited - Already visited objects (prevent cycles)
 */
export function collectContentFromTree(
  container,
  instanceId,
  pendingContent,
  standaloneBlocks,
  existingFixedBlockIds,
  visited = new Set(),
  fixedAbove = null,
) {
  if (!container || typeof container !== 'object') return;
  if (visited.has(container)) return;
  visited.add(container);

  // Capture ONE child block by slot/instance, then recurse into it. Shared by the blocks_layout
  // (shared `blocks` dict) and object_list (inline array) branches so both storages capture the
  // same way — filling a region treats them uniformly (fillRegionEntries).
  const processBlock = (blockId, block, regionSlotId) => {
    if (!block) return;
    // A template the page inserted (a snippet, a template-owned form), sitting
    // in one of THIS instance's regions under its own instance: content of
    // that region's slot, kept whole as a nested template reference. Not
    // recursed into — what is inside it is its own template's.
    if (
      regionSlotId &&
      templateIdOf(block) &&
      instanceOf(block) &&
      instanceOf(block) !== instanceId
    ) {
      if (!pendingContent.has(regionSlotId)) pendingContent.set(regionSlotId, []);
      pendingContent.get(regionSlotId).push({ blockId, block });
      return;
    }
    if (instanceOf(block) === instanceId) {
      const slotId = slotOf(block);
      if (slotId && !isFixed(block) && slotOf(fixedAbove) === slotId) throw openInFixedSlot(block, fixedAbove);
      if (slotId) {
        if (isFixed(block)) {
          // Track existing fixed block ID and content for reuse
          addFixedBlock(existingFixedBlockIds, slotId, { blockId, block });
        } else {
          // User content block: the page's, taken WHOLE into its slot
          // (docs/frontend-guide/templates.md "How the Merge Works", step 2) — its
          // children go with it. Recursing on would collect each child that
          // carries the slot a second time, as content of its own, and render it
          // twice: inside the block and again at this level.
          if (!pendingContent.has(slotId)) pendingContent.set(slotId, []);
          pendingContent.get(slotId).push({ blockId, block });
          return;
        }
      }
    } else if (!templateIdOf(block) && !slotOf(block)) {
      // In a region of this instance's own block, a block with no template marks is
      // the page's content of that region's slot, taken whole, as at the page's
      // own level. Elsewhere it is standalone page content: track its position.
      if (regionSlotId) {
        if (!pendingContent.has(regionSlotId)) pendingContent.set(regionSlotId, []);
        pendingContent.get(regionSlotId).push({ blockId, block });
        return;
      }
      standaloneBlocks.push({ blockId, block });
    }
    // Recurse into block for nested containers
    collectContentFromTree(
      block,
      instanceId,
      pendingContent,
      standaloneBlocks,
      existingFixedBlockIds,
      visited,
      instanceOf(block) === instanceId && isFixed(block) ? block : fixedAbove,
    );
  };

  if (Array.isArray(container)) {
    for (const item of container) {
      collectContentFromTree(
        item,
        instanceId,
        pendingContent,
        standaloneBlocks,
        existingFixedBlockIds,
        visited,
        fixedAbove,
      );
    }
    return;
  }

  // Enumerate every child region (blocks_layout regions AND object_list arrays) through the SAME
  // shared funnel the apply path uses (getChildFields + getChildBlockEntries) — one region-aware
  // read, not a bespoke isBlocksMap scan with an all-keys fallback and a divergent object_list
  // heuristic. processBlock captures each child (by slot/instance) and recurses into it.
  // Content is taken by slot. A blocks_layout child's id is its key in the region;
  // a list item's id is in the item itself, read by the list's own call (which
  // names the list's idField) when it is placed — so none is recorded here.
  for (const field of getChildFields(container, null, { templateChildren: true })) {
    const entries = field.isObjectList
      ? getChildBlocks(container, field).map((block) => ({ id: null, block }))
      : getChildBlockEntries(container, field);
    // In a region of this instance's own block, the slot its page content
    // fills: a sibling slot block's, else `default`.
    const regionSlotId =
      instanceOf(container) === instanceId
        ? slotOf(
            entries.find(
              ({ block }) =>
              instanceOf(block) === instanceId && slotOf(block) && !isFixed(block),
          )?.block,
        ) || 'default'
        : null;
    for (const { id, block } of entries) {
      processBlock(id, block, regionSlotId);
    }
  }
}

/**
 * The fields an EDITABLE block carries back from the page.
 *
 * A fixed block that is not readOnly belongs to the page: the author can change
 * ANY field on it, and it is saved into the page as they left it. The merge
 * therefore keeps the page's fields wholesale — it does not pick out the ones it
 * imagines are content. Taking only `value` (which is what it used to do) meant
 * `plaintext` reverted to the template's, so a page rendered the author's words
 * out of `value` while the text Plone indexes into SearchableText said something
 * else; and every other edited field — a colour, an alignment, a link — was
 * silently reverted with it.
 *
 * What the TEMPLATE keeps is identity, ownership and structure:
 *   - templateId / slotId / templateInstanceId: how the next merge finds this
 *     block again. A page cannot rename its own slot.
 *   - fixed / readOnly: the template's declaration of who owns the block. A lock
 *     added to the template later has to take hold on pages already using it.
 *   - blocks / blocks_layout: a container's children are re-derived per region,
 *     by that container's own call (fillWaitingRegion).
 *   - nextSlotId / prevSlotId / childSlotIds / fieldPlaceholders: hints
 *     recomputed on every apply — an absent one is DELETED, so a hint captured
 *     into a template from an older layout cannot outlive it.
 */
const TEMPLATE_OWNED_FIELDS = new Set([
  ...MEMBERSHIP_KEYS,
  'blocks',
  'blocks_layout',
  'nextSlotId',
  'prevSlotId',
  'childSlotIds',
  'fieldPlaceholders',
]);

function editedFieldsOf(block) {
  const out = {};
  for (const [field, value] of Object.entries(block || {})) {
    if (!TEMPLATE_OWNED_FIELDS.has(field)) out[field] = value;
  }
  return out;
}

// The target's fixed blocks, by slot, in document order. Two fixed blocks may share a
// slot name (a slider's slides), so each slot holds a queue: the template's Nth block
// in a slot is the target's Nth.
function addFixedBlock(existingFixedBlockIds, slotId, entry) {
  if (!existingFixedBlockIds.has(slotId)) existingFixedBlockIds.set(slotId, []);
  existingFixedBlockIds.get(slotId).push(entry);
}

function takeFixedBlock(existingFixedBlockIds, slotId) {
  return slotId ? existingFixedBlockIds?.get(slotId)?.shift() : undefined;
}

/**
 * THE single policy for the uid of a template block new to the target: a UUID
 * derived from its instance and the template's block id. A real uid, unique to
 * the instance, and the same each time it is minted: a page that hasn't stored a
 * template block yet gets the same uid for it on every load (an agent reads it in
 * one call and edits it in the next), and a server render and the client
 * hydration agree on it.
 */
function mintChildBlockId(instanceId, tplChildId) {
  return deterministicUUID(`${instanceId}::${tplChildId}`);
}

// The block, and its descendants that `own` picks, marked as `instanceId`'s.
function markInstance(block, own, instanceId) {
  if (!own(block)) return block;
  const out = withTemplate(
    { ...block, ...(block.blocks && { blocks: { ...block.blocks } }) },
    { instance: instanceId },
  );
  for (const field of getChildFields(block, null, { templateChildren: true })) {
    mapChildBlocks(out, block, field, (child) => markInstance(child, own, instanceId));
  }
  return out;
}

/**
 * Whether a document is a template definition that does not name itself: its
 * top-level blocks hold slots, and none of them names a template
 * (docs/frontend-guide/templates.md, "A template is the id it was referenced
 * by"). The editor opens one as itself, the content validator checks it as a
 * template, and a frontend never forces a page layout on it.
 *
 * @param {Object} doc - A content item, with its blocks and blocks_layout
 * @param {Object} [idFieldMap] - { blockType: { field: idField } }, for object_list regions
 * @returns {boolean}
 */
export function isUnlabelledDefinition(doc, idFieldMap = null) {
  const top = getChildFields(doc, idFieldMap, { allObjectLists: true }).flatMap((field) =>
    getChildBlockEntries(doc, field).map(({ block }) => block),
  );
  return top.some((block) => slotOf(block)) && !top.some((block) => templateIdOf(block));
}

// The names of a template's slots, fixed ones included, at every depth.
function templateSlotIds(template) {
  const slots = new Set();
  const visit = (container) => {
    for (const field of getChildFields(container, null, { templateChildren: true })) {
      for (const block of getChildBlocks(container, field)) {
        if (!templateIdOf(block)) continue;
        slots.add(slotOf(block) || 'default');
        visit(block);
      }
    }
  };
  visit(template);
  return slots;
}

/**
 * Fill ONE region of a template: the page's regions and every region inside a block,
 * blocks_layout and object_list alike, go through here. The rules
 * (docs/frontend-guide/templates.md "How the Merge Works") are the same wherever a
 * region sits, and in both directions: a page merged with its template, and a page's
 * instance merged into its template ("Change on all pages").
 *
 * - A fixed block takes the id the target already has for it (the next one in its
 *   slot), else a new one for this instance. An editable one keeps the target's fields.
 * - A slot is filled with the target's content for it, taken whole; a slot the target
 *   has nothing for is the template's blocks for it, each one. One slot is one run,
 *   however many of the source's blocks it holds.
 * - Content whose slot the template doesn't have goes to the slot chosen for it
 *   (ctx.leftoverSlotId), else it is dropped.
 *
 * Each rule is checked in every kind of region and both directions by
 * packages/helpers/mergeTemplates.rules.test.js: a new case is a row there.
 */
function fillRegionEntries(entries, templateState, options) {
  const { instanceId, templateId } = templateState;
  const ctx = templateState.instances?.[instanceId];
  const { firstInsert } = options;
  const out = [];
  const filledSlotOf = (block) => (block && !isFixed(block) ? slotOf(block) || 'default' : null);
  // The slots of this region the target has nothing for: each of the template's
  // blocks for one of them goes in, in order (a hero's three suggested topics).
  const unfilledSlots = new Set();
  // The target has nothing for this slot: the template's slot block, without
  // what it holds (a slot's contents are a page's, never the template's).
  const placeSlotBlock = (tplChildId, child, slotId) => {
    // A template keeps a slot nobody has filled as an `empty` (inka#708): a
    // place the editor offers to add to. A visitor's page has none — only the
    // admin's merge asks for them (keepEmptySlots), so no frontend draws
    // editing furniture for visitors.
    if (child['@type'] === 'empty' && !options.keepEmptySlots) return;
    const { blocks: _slotBlocks, blocks_layout: _slotLayout, ...childDef } = child;
    const nb = withTemplate(childDef, { slot: slotId, instance: instanceId });
    if (firstInsert) {
      const placeholders = extractFieldPlaceholders(child);
      if (Object.keys(placeholders).length > 0) nb.fieldPlaceholders = placeholders;
    }
    out.push({ id: mintChildBlockId(instanceId, tplChildId), block: nb });
  };
  for (let idx = 0; idx < entries.length; idx++) {
    const { id: tplChildId, block: child } = entries[idx];
    if (!child || !templateIdOf(child)) continue; // not the template's: malformed, dropped

    if (isFixed(child)) {
      const editable = !isReadOnly(child) && !!slotOf(child);
      const existingFixed = takeFixedBlock(ctx?.existingFixedBlockIds, slotOf(child));
      const outId = existingFixed
        ? existingFixed.blockId || objectListItemId(existingFixed.block, options.idField)
        : mintChildBlockId(instanceId, tplChildId);
      if (child.blocks && isBlocksMap(child.blocks) && !hasNestedBlocksLayout(child)) {
        throw new Error(
          `expandTemplatesSync: template block "${tplChildId}" has nested ` +
            `\`blocks\` but no \`blocks_layout\` dict listing them by region.`,
        );
      }
      // Hints for the editor's add rules: the slot after this block and before it,
      // up to the next fixed block, so an empty slot can still be joined.
      let nextSlotId;
      for (let i = idx + 1; i < entries.length && !isFixed(entries[i].block); i++) {
        nextSlotId = filledSlotOf(entries[i].block);
        if (nextSlotId) break;
      }
      let prevSlotId;
      for (let i = idx - 1; i >= 0 && !isFixed(entries[i].block); i--) {
        prevSlotId = filledSlotOf(entries[i].block);
        if (prevSlotId) break;
      }
      // And a container's first slot in each of its regions (blockSync reads
      // childSlotIds[field]: the shared 'blocks' dict, or the object_list field).
      let childSlotIds;
      for (const field of getChildFields(child, null, { templateChildren: true })) {
        const key = field.isObjectList ? field.region : 'blocks';
        const first = getChildBlocks(child, field).find((block) => block && !isFixed(block) && slotOf(block));
        if (first) {
          if (!childSlotIds) childSlotIds = {};
          if (!childSlotIds[key]) childSlotIds[key] = slotOf(first);
        }
      }
      const stamped = {
        ...withTemplate(child, { instance: instanceId }),
        ...(editable && existingFixed?.block ? editedFieldsOf(existingFixed.block) : {}),
      };
      // The hints are RECOMPUTED here, never inherited: they name the slots
      // beside this block in the template as it is NOW. Templates are content,
      // so a template can be captured from an already-merged page and its own
      // blocks then carry the hints of that older layout. Spread through, a
      // block keeps claiming a slot that has since moved or gone, and the
      // editor seeds an empty placeholder into a slot that is not there — so an
      // absent hint has to DELETE, not merely skip.
      for (const [hint, value] of [
        ['nextSlotId', nextSlotId],
        ['prevSlotId', prevSlotId],
        ['childSlotIds', childSlotIds],
      ]) {
        if (value) stamped[hint] = value;
        else delete stamped[hint];
      }
      if (firstInsert && editable) {
        const placeholders = extractFieldPlaceholders(child);
        if (Object.keys(placeholders).length > 0) stamped.fieldPlaceholders = placeholders;
      }
      leaveRegionsWaiting(stamped, child, ctx);
      out.push({ id: outId, block: stamped });
      continue;
    }

    const slotId = filledSlotOf(child);
    if (ctx.emittedSlotIds.has(slotId)) {
      // The rest of this slot's run: the target's content is in its place, or,
      // when the target has none, the template's blocks for the slot, each one.
      if (unfilledSlots.has(slotId)) placeSlotBlock(tplChildId, child, slotId);
      continue;
    }
    ctx.emittedSlotIds.add(slotId);
    const leftovers =
      slotId === ctx.leftoverSlotId
        ? ctx.leftovers.splice(0).map((entry) => ({ ...entry, orphaned: true }))
        : [];
    // An `empty` is never content: what a document holds for a slot when that is
    // only its empty slot (inka#708) is nothing, so the slot's own block goes in
    // — and a commit takes the author's block in an empty slot's place.
    const content = [...leftovers, ...(ctx.pendingContent.get(slotId) || [])].filter(
      ({ block }) => block?.['@type'] !== 'empty',
    );
    ctx.pendingContent.delete(slotId);

    if (content.length === 0) {
      unfilledSlots.add(slotId);
      placeSlotBlock(tplChildId, child, slotId);
      continue;
    }

    for (let u = 0; u < content.length; u++) {
      const { blockId: storedId, block, orphaned } = content[u];
      const blockId = storedId || objectListItemId(block, options.idField);
      // A nested template reference (a snippet, a template-owned form, a page built
      // on a multi-block template) keeps its own marks and is EXPANDED here, in the
      // same pass: the admin merges once and the editor frame does not expand again.
      // Not the layout this one replaces: what it held is the page's content.
      // A run of blocks of ONE nested instance is expanded together, or each would
      // see a single block of its template and lose the fixed blocks between its
      // slots. The shared state's current template/instance are restored after.
      const nested =
        templateIdOf(block) &&
        instanceOf(block) &&
        !templateIdsMatch(templateIdOf(block), templateId) &&
        !(ctx.previousTemplateId && templateIdsMatch(templateIdOf(block), ctx.previousTemplateId));
      if (nested) {
        const run = { [blockId]: block };
        const runIds = [blockId];
        while (
          u + 1 < content.length &&
          instanceOf(content[u + 1].block) === instanceOf(block)
        ) {
          u += 1;
          const nextId = content[u].blockId || objectListItemId(content[u].block, options.idField);
          run[nextId] = content[u].block;
          runIds.push(nextId);
        }
        const outer = {
          instanceId: templateState.instanceId,
          templateId: templateState.templateId,
        };
        const expanded = expandTemplatesSync(runIds, {
          ...options,
          blocks: run,
          templateState,
          allowedLayouts: undefined,
          idField: undefined,
        });
        templateState.instanceId = outer.instanceId;
        templateState.templateId = outer.templateId;
        for (const { '@uid': id, ...expandedBlock } of expanded) {
          out.push({ id, block: expandedBlock });
        }
        continue;
      }
      out.push({
        id: blockId,
        block: {
          ...withTemplate(block, { id: templateId, instance: instanceId, slot: slotId }),
          ...(orphaned && { _orphaned: true }),
        },
      });
    }
  }
  return out;
}
/**
 * A region's blocks, each passed through `fn`, written to `target`. An object_list's
 * items are mapped in place, so this doesn't need to know their id field.
 */
function mapChildBlocks(target, source, field, fn) {
  if (field.isObjectList) {
    const path = field.regionPath || [];
    ensureMutablePath(target, path)[field.region] = getAtPath(source, path)[field.region].map(fn);
    return;
  }
  setChildBlockEntries(
    target,
    field,
    getChildBlockEntries(source, field).map(({ id, block }) => ({ id, block: fn(block) })),
  );
}

/**
 * What identifies a list across calls: its content, which survives the caller handing it
 * back as a clone or a reactive proxy. An object_list item's id is in its content; a
 * blocks_layout child's is beside it.
 */
function regionKey(entries) {
  return JSON.stringify(entries.map(({ id, block }) => {
    const { '@uid': _uid, ...content } = block;
    return [id, content];
  }));
}

/**
 * An open block that shares the slot of the fixed block it is in: the merge
 * would find the fixed block as content of its own slot, and nest it in itself
 * (inka#708). The editor refuses it when a template is locked
 * (validateTemplatePlaceholders, `open-in-fixed-slot`); content that has it
 * anyway stops the merge here, saying what to fix.
 */
function openInFixedSlot(block, fixedBlock) {
  return new Error(
    `expandTemplates: a ${block['@type'] ?? 'block'} block is open inside a fixed ` +
      `${fixedBlock['@type'] ?? 'block'} block and shares its slot "${slotOf(fixedBlock)}". ` +
      `An open block inside a fixed one is a place of its own: give it a slot of its own.`,
  );
}

/**
 * A fixed block's regions are its own to expand: the merge has no schema, and only the
 * block's code knows its regions and an object_list's id field. So they are left as the
 * template has them, in this instance, and the instance's state records them as waiting
 * for the block's call to the merge (fillWaitingRegion). Read
 * docs/frontend-guide/templates.md "Expand every container" before changing this.
 */
function leaveRegionsWaiting(stamped, tplBlock, ctx) {
  const fields = getChildFields(tplBlock, null, { templateChildren: true });
  for (const field of fields) {
    for (const block of getChildBlocks(tplBlock, field)) {
      if (templateIdOf(block) && !isFixed(block) && slotOf(block) && slotOf(block) === slotOf(tplBlock)) {
        throw openInFixedSlot(block, tplBlock);
      }
    }
  }
  clearRegions(stamped, fields);
  for (const field of fields) {
    const inInstance = (block) => withTemplate(block, { instance: ctx.instanceId });
    mapChildBlocks(stamped, tplBlock, field, inInstance);
    // A list's ids are in its items, for the block's own call to read by its idField.
    const entries = field.isObjectList
      ? getChildBlocks(tplBlock, field).map((block) => ({ id: null, block: inInstance(block) }))
      : getChildBlockEntries(tplBlock, field).map(({ id, block }) => ({ id, block: inInstance(block) }));
    if (entries.length === 0) continue;
    ctx.waitingRegions.set(regionKey(entries), {
      blockType: tplBlock['@type'],
      region: [...(field.regionPath || []), field.region].join('/'),
      filled: null,
    });
  }
}

/**
 * The region a block's call to the merge has brought, if it is one still waiting (or
 * already filled, when it is rendered again) in this state.
 */
function waitingRegion(blocks, layout, isObjectList, templateState) {
  const ctx = templateState.instances[instanceOf(blocks[layout[0]])];
  if (!ctx?.waitingRegions?.size) return null;
  const entries = layout.map((id) => ({ id: isObjectList ? null : id, block: blocks[id] }));
  return ctx.waitingRegions.get(regionKey(entries)) ?? null;
}

/**
 * Fill a region its template left waiting, by the same rules as any region, from the
 * content collected when the template was applied. A region can be rendered more than
 * once (a double render, a re-computed property), and its content is consumed by the
 * fill, so the result is kept.
 */
function fillWaitingRegion(region, blocks, layout, isObjectList, idField, templateState, options) {
  if (!region.filled) {
    const instanceId = instanceOf(blocks[layout[0]]);
    const outer = { instanceId: templateState.instanceId, templateId: templateState.templateId };
    templateState.instanceId = instanceId;
    templateState.templateId = templateState.instances[instanceId].templateId;
    const entries = layout.map((id) => {
      const { '@uid': _uid, ...block } = blocks[id];
      return { id, block };
    });
    const filled = fillRegionEntries(entries, templateState, { ...options, idField });
    templateState.instanceId = outer.instanceId;
    templateState.templateId = outer.templateId;
    region.filled = filled.map(({ id, block }) => ({
      ...block,
      ...(isObjectList ? { [idField]: id } : {}),
      '@uid': id,
    }));
  }
  return region.filled;
}

/**
 * Throws if any region a template left waiting was never expanded in this render: a
 * container that renders its children without passing them through the merge, or that
 * passes them with a different templateState. The merge can't see a call that never
 * happens, so this is for the end of a render, where a test or a dev build can ask.
 *
 * @param {Object} templateState - The state shared by every call in the render
 */
export function assertAllExpanded(templateState) {
  const missed = [];
  for (const ctx of Object.values(templateState.instances || {})) {
    for (const { blockType, region, filled } of ctx.waitingRegions?.values() || []) {
      if (!filled) missed.push(`"${blockType}" region "${region}" of template "${ctx.templateId}"`);
    }
  }
  if (missed.length) {
    throw new Error(
      `Never passed through the merge: ${missed.join(', ')}. Every container hands its children ` +
        'to expandTemplatesSync, with the same templateState. See "Expand every container" in the templates guide.',
    );
  }
}

/**
 * A template's identity is the id it was referenced by, never data stored inside it.
 *
 * Returns the template with its own definition blocks labelled `id`, at every depth.
 * Which blocks are its own depends on whether the template labels itself:
 *
 * - It does (the first templateId in layout order is its label): the blocks carrying
 *   that label, whatever it says — a definition may name an address it no longer has
 *   (moved, renamed, served under a mount prefix). An unlabelled block in such a
 *   template is still malformed, and the merge still drops it.
 * - It doesn't: every block with a slotId. A definition need not name itself — where
 *   it lives already says what it is.
 *
 * Blocks naming a different template are nested templates, left as they are with
 * their content. The input is not modified; when nothing needs relabelling the same
 * object is returned. Memoized per (template, id).
 *
 * @param {Object} template - Template document data
 * @param {string} id - The id the template was referenced by
 * @returns {Object} The template, adopted under `id`
 */
const adoptedTemplates = new WeakMap();
export function adoptTemplate(template, id) {
  if (!template || typeof template !== 'object' || !id) return template;
  let byId = adoptedTemplates.get(template);
  if (byId?.has(id)) return byId.get(id);

  // The template's own label, if it stored one: the first templateId in layout order.
  let ownLabel = null;
  for (const blockId of allRegionIds(template.blocks_layout)) {
    const label = templateIdOf(template.blocks?.[blockId]);
    if (label) {
      ownLabel = label;
      break;
    }
  }
  const isDefinitionBlock = (block) =>
    ownLabel ? templateIdOf(block) === ownLabel : !templateIdOf(block) && Boolean(slotOf(block));

  const adopt = (value) => {
    if (Array.isArray(value)) {
      const items = value.map(adopt);
      return items.some((item, i) => item !== value[i]) ? items : value;
    }
    if (!value || typeof value !== 'object') return value;
    const isBlock = typeof value['@type'] === 'string' || slotOf(value) !== undefined;
    if (isBlock && templateIdOf(value) && templateIdOf(value) !== ownLabel) {
      return value; // a nested template, with its own content
    }
    let out = value;
    for (const [key, child] of Object.entries(value)) {
      const next = adopt(child);
      if (next !== child) {
        if (out === value) out = { ...value };
        out[key] = next;
      }
    }
    if (isBlock && isDefinitionBlock(value) && templateIdOf(value) !== id) {
      if (out === value) out = { ...value };
      assignTemplate(out, { id: id });
    }
    return out;
  };

  const adopted = adopt(template);
  if (!byId) {
    byId = new Map();
    adoptedTemplates.set(template, byId);
  }
  byId.set(id, adopted);
  return adopted;
}

/**
 * The query parameters that ask a Plone page response to carry these templates too,
 * through collective.restapi.searchexpansion (`expand=search`): one search for the
 * templates' own paths, full objects. Add them to the page request with `expand=search`
 * (beside any other expansions); loadTemplates then takes the templates from
 * @components.search and fetches only what is missing. For templates a frontend knows
 * it needs before it has the page: its forced layouts.
 *
 * @param {string[]} ids template ids (site paths, e.g. "/templates/footer-layout")
 * @returns {[string, string][]} entries for URLSearchParams
 */
export function templateSearchParams(ids) {
  return [
    ...ids.map((id) => ['expand.search.path.query', id]),
    ['expand.search.path.depth', '0'],
    ['expand.search.fullobjects', '1'],
    ['expand.search.b_size', String(ids.length)],
  ];
}

/**
 * Load all templates referenced in data, including nested templates.
 * Recursively scans data for templateId references, loads them,
 * then scans loaded templates for more references until all are loaded.
 *
 * Templates the page response already carries are used, not requested again: a page
 * fetched with templateSearchParams (`expand=search`, collective.restapi.searchexpansion)
 * carries them in `data['@components'].search.items`, and `loadTemplate` is only called
 * for what is still missing. Without that expansion every template is fetched.
 *
 * @param {Object} data - Page data to scan for template references (the whole response, @components included)
 * @param {Function} loadTemplate - Async function: (templateId) => Promise<templateData>
 * @param {Object} preloadedTemplates - Already-loaded templates: { templateId: templateData }. Caller owns the cache.
 * @param {Array} extraTemplateIds - Additional template IDs to fetch (e.g. forced layouts not referenced in page data)
 * @returns {Promise<Object>} Map of templateId -> template data (includes preloaded + newly fetched)
 */
export async function loadTemplates(
  data,
  loadTemplate,
  preloadedTemplates = {},
  extraTemplateIds = [],
) {
  // Start with caller-provided templates (caller owns the cache)
  const templates = { ...preloadedTemplates };
  const loaded = new Set(Object.keys(preloadedTemplates));
  const failed = new Map();

  // Helper to scan an object for templateId references
  function collectTemplateIds(obj, visited = new Set()) {
    const ids = new Set();

    function scan(o) {
      if (!o || typeof o !== 'object') return;
      if (visited.has(o)) return;
      visited.add(o);

      if (Array.isArray(o)) {
        for (const item of o) scan(item);
        return;
      }

      if (templateIdOf(o) && typeof templateIdOf(o) === 'string') {
        ids.add(templateIdOf(o));
      }

      for (const value of Object.values(o)) {
        scan(value);
      }
    }

    scan(obj);
    return ids;
  }

  // Collect template IDs referenced in the page data, plus any extra forced layouts.
  let pending = collectTemplateIds(data);
  for (const id of extraTemplateIds) {
    if (id) pending.add(id);
  }

  // Templates a search expansion brought with the page (`expand=search` with the
  // templates' paths, see templateSearchParams): results keyed only by their @id, a
  // URL whose path ends with the template id, whatever the site is mounted under.
  // Taken in over the caller's cache (they arrived with this very response, so they
  // are the freshest copy) and written back to it, like any template fetched here.
  const searchResults = data?.['@components']?.search?.items || [];
  if (searchResults.length) {
    const pathOf = (url) => {
      try {
        return new URL(url).pathname;
      } catch {
        return url;
      }
    };
    for (const id of pending) {
      const found = searchResults.find((item) => {
        const path = pathOf(item?.['@id'] || '');
        return path === id || path.endsWith(id);
      });
      if (found) {
        templates[id] = adoptTemplate(found, id);
        preloadedTemplates[id] = templates[id];
        loaded.add(id);
      }
    }
    // Templates those carry are scanned like fetched ones below.
    for (const id of [...pending]) {
      if (!templates[id]) continue;
      for (const nestedId of collectTemplateIds(templates[id])) pending.add(nestedId);
    }
  }

  // Keep loading until no new templates found
  while (pending.size > 0) {
    // Filter out already loaded/failed
    const toLoad = Array.from(pending).filter(
      (id) => !loaded.has(id) && !failed.has(id),
    );
    pending.clear();

    if (toLoad.length === 0) break;

    // Load in parallel with a per-template timeout so a hanging request
    // doesn't block INITIAL_DATA indefinitely.
    //
    // The bound is settable, because this race wraps the CALLER's loadTemplate:
    // a frontend that retries a transient failure (ours retries three times,
    // for a backend busy enough to time out a fetch) never gets to finish, the
    // race cancels it at 5s and the page fails with "not found in pre-loaded
    // templates". Environments where the backend is legitimately slow to warm
    // — a mock serving a whole distribution from disk on its first request —
    // raise it; the default is unchanged and a hang is still bounded.
    const TEMPLATE_LOAD_TIMEOUT =
      Number(globalThis.process?.env?.HYDRA_TEMPLATE_LOAD_TIMEOUT) || 5000;
    const results = await Promise.all(
      toLoad.map(async (id) => {
        try {
          const template = await Promise.race([
            loadTemplate(id),
            new Promise((_, reject) =>
              setTimeout(
                () =>
                  reject(
                    new Error(
                      `Template load timed out after ${TEMPLATE_LOAD_TIMEOUT}ms`,
                    ),
                  ),
                TEMPLATE_LOAD_TIMEOUT,
              ),
            ),
          ]);
          return { id, template };
        } catch (error) {
          console.warn(`[HYDRA] Failed to load template ${id}:`, error);
          return { id, template: null, error };
        }
      }),
    );

    // Process results and collect nested template IDs
    for (const { id, template, error } of results) {
      if (template) {
        loaded.add(id);
        templates[id] = adoptTemplate(template, id);
        preloadedTemplates[id] = templates[id]; // Write back to caller's cache

        // Scan this template for nested template references (its own blocks now
        // carry `id`, already loaded, so it never asks for itself again)
        const nestedIds = collectTemplateIds(templates[id]);
        for (const nestedId of nestedIds) {
          if (!loaded.has(nestedId) && !failed.has(nestedId)) {
            pending.add(nestedId);
          }
        }
      } else {
        failed.set(id, error);
      }
    }
  }

  const errors = Array.from(failed.entries()).map(([templateId, error]) => ({
    templateId,
    error,
  }));
  return { templates, errors };
}

/**
 * Async version of expandTemplates.
 * Loads templates on-demand using loadTemplates callback, then delegates to expandTemplatesSync.
 *
 * Expands ONE list of blocks. It has no schema, so a container's children, a template's
 * own or a plain container's, are expanded only when the caller passes them through
 * here too, naming an object_list's idField. Every renderer — each frontend AND the
 * admin — re-enters every container. Read docs/frontend-guide/templates.md "Expand
 * every container" before changing how this is called.
 *
 * The merge's rules are docs/frontend-guide/templates.md "How the Merge Works":
 * change that section, this code and packages/helpers/mergeTemplates.rules.test.js together.
 *
 * @param {Array} inputItems - Input items (block IDs or block objects)
 * @param {Object} options - Configuration options
 * @param {Object} options.blocks - Blocks dict for ID lookup
 * @param {Object} options.templateState - Mutable state object (pass {} on first call)
 * @param {Function} options.loadTemplate - Async callback: (templateId) => Promise<templateData>
 * @param {Array} options.allowedLayouts - Force layout from this list if no matching layout applied
 * @returns {Promise<Array>} Items with @uid field
 */
export async function expandTemplates(inputItems, options = {}) {
  const { blocks: blocksDict, loadTemplate, preloadedTemplates } = options;

  // Build data object for loadTemplates to scan
  const data = blocksDict
    ? { blocks: blocksDict, blocks_layout: { items: inputItems } }
    : { items: inputItems };

  // Load templates referenced in the page data, seeded with caller's cache
  const { templates } = await loadTemplates(
    data,
    loadTemplate,
    preloadedTemplates,
  );

  // Delegate to sync version with pre-loaded templates.
  // Don't pass loadTemplate — it's async and expandTemplatesSync requires
  // sync loaders. Instead, catch "not found" errors and retry after awaiting.
  const { loadTemplate: _drop, ...syncOptions } = options;
  const loaded = new Set(Object.keys(templates));
  while (true) {
    try {
      return expandTemplatesSync(inputItems, {
        ...syncOptions,
        templates,
      });
    } catch (e) {
      const match = e.message?.match(/^Template "(.+)" not found/);
      if (match && loadTemplate && !loaded.has(match[1])) {
        const missingId = match[1];
        loaded.add(missingId);
        try {
          templates[missingId] = await loadTemplate(missingId);
          continue;
        } catch {
          // loadTemplate failed — fall through to rethrow
        }
      }
      throw e;
    }
  }
}

/**
 * =============================================================================
 * TEMPLATE MERGE — the single merge used for BOTH applying and saving templates.
 * =============================================================================
 *
 * There is ONE merge (this file's expandTemplates / expandTemplatesSync). The
 * admin-side `mergeTemplatesIntoPage` is a thin wrapper that calls THIS merge for
 * BOTH directions — load (apply) and save — and only adds what a pure helper
 * can't: async loading of referenced templates (loadTemplates). Region walking,
 * nested containers, and instance-id stamping all live here and must NOT be
 * re-implemented there (no separate `processBlocksRecursive`).
 *
 * ── WHAT A TEMPLATE MUST CONTAIN ──────────────────────────────────────────────
 *  - `blocks`: one flat dict of blocks, shared by every region.
 *  - `blocks_layout`: a dict of REGIONS (named ordered id lists). `items` is the
 *    default region; others (e.g. `footer`) are declared in the schema. How a
 *    region is stored is a choice; the merge treats all regions uniformly.
 *  - Every template block carries `slotId` (stable identity used to MATCH a
 *    template slot to the corresponding instance block — matching is by slotId,
 *    not block id; ids are regenerated on apply) and may be `fixed`/`readOnly`
 *    (Volto flags; fixed blocks are template-owned).
 *  - `templateId` is NOT on every block. It marks a block as a template-INSTANCE
 *    REFERENCE — the signal `expandTemplatesSync` scans for to decide "apply a
 *    template here." Only the TOP instance block of a template carries it; its
 *    nested CONTENT blocks (a footer column, a grid cell) do NOT — they belong via
 *    nesting + `slotId`. CRITICAL: never stamp `templateId` onto nested content
 *    (it makes the per-call re-entry try to re-apply the whole template → infinite
 *    recursion; see RECOGNIZING NESTED CONTAINERS).
 *  - A template NEEDN'T carry a `templateInstanceId`, but it's fine if it does —
 *    save is merge(template, page), so a saved template ends up with one. The id
 *    is generated on apply (or reused if the page already holds an instance of
 *    this template).
 *  - EVERY block (top AND nested content) carries its RESOLVED instance id,
 *    stamped by the merge: a child keeps the PARENT's id while its `templateId`
 *    matches (nested content has none → keeps the parent's), and a genuinely
 *    foreign nested `templateId` starts a NEW id. So same-template nesting is one
 *    instance; a different nested `templateId` is a nested instance. Consumers use
 *    the plain flat check (`block.templateInstanceId === editedInstance`) — no
 *    ancestry walk. (Note: the instance id is stamped; the templateId is NOT — see
 *    above.)
 *  - SLOT CONSTRAINT: slot blocks sharing a `slotId` must be CONTIGUOUS in their
 *    region and that `slotId` must not be reused elsewhere in the same template
 *    unless consecutive — so a slot maps to one unambiguous run of content.
 *  - Nested containers are detected from DATA, never schema:
 *      • blocks_layout container: a block with its own `blocks` + `blocks_layout`.
 *      • object_list container: a block field holding an array whose items carry
 *        `templateId` (read by the list's idField, which the caller names).
 *  - A template MAY embed a DIFFERENT template (a nested block whose `templateId`
 *    differs from the one being applied). It is re-instanced as a SEPARATE
 *    instance — a template-in-a-template. [NOT YET SUPPORTED: the merge currently
 *    flattens it into the parent; see tnt tests.]
 *
 * ── HOW THE MERGE IS PERFORMED — merge(target, source) ────────────────────────
 *  Overlay the SOURCE's slot content onto the TARGET's structure, matching by
 *  `slotId`, recursing into every nested container and region, and:
 *      • KEEP the TARGET's instance id (reuse the target's existing instance of
 *        this template, else generate a fresh one),
 *      • STRIP the SOURCE's instance id (it is never carried into the result).
 *
 *  There is no separate "forward" and "reverse" merge — same op, swapped roles:
 *      APPLY = merge(page,     template)  page is target → page's instance id;
 *                                         template content fills the slots.
 *      SAVE  = merge(template, page)      template is target → its own fresh id;
 *                                         the page's edits fill the slots; the
 *                                         editing page's instance id is dropped.
 *
 *  A nested block whose `templateId` differs from the one being applied is a
 *  foreign template: re-instanced with its own id. Because every block then
 *  carries its true instance id, the plain flat unlock check naturally locks the
 *  inner template when editing the outer (inner id !== edited id) — editing the
 *  outer does not unlock the inner, which may have different edit permissions.
 *
 * ── FILLING SLOTS, INCLUDING DEEP ONES ────────────────────────────────────────
 *  A non-fixed slot is a PLACEHOLDER: it is filled with the source blocks sharing
 *  its `slotId`, and the content MOVES to wherever the slot sits in the target —
 *  even deep inside a fixed container. The source content is collected ONCE, deeply,
 *  by slotId into the instance state (`ctx.pendingContent`, via collectContentFromTree)
 *  when the template is encountered. Each call then expands ONE list: the top-level call
 *  fills the top slots and records each fixed block's regions as waiting in the instance
 *  state (leaveRegionsWaiting). The block's own call fills them (fillWaitingRegion →
 *  fillRegionEntries), naming an object_list's idField; the merge has no schema, so only
 *  the block's code can. A fixed-but-NON-readOnly block takes the source's edited value +
 *  block id from `ctx.existingFixedBlockIds` (the editable-fixed flow); readOnly keeps the
 *  template's content. Each slot's content is consumed as it fills, so it lands exactly
 *  once, and a region's result is kept for when it is rendered again.
 *
 * ── RECOGNIZING ALREADY-EXPANDED CONTENT (pure data, no object identity) ───────
 *  This merge is pure JSON-in / JSON-out. On the first encounter of a fresh
 *  `templateId` reference it mints ONE `templateInstanceId`, records it in
 *  `templateState.instances`, and stamps every emitted block (all levels) with it.
 *  Recognition on re-entry is then trivial and DATA-DERIVED: a level whose first block
 *  carries a `templateInstanceId` present in `templateState.instances` (i.e. minted
 *  THIS pass) is finished CONTENT → emit as-is. A `templateId` that is not a live
 *  instance is an unexpanded reference → apply. blocks_layout and object_list are ONE
 *  concept (an ordered list of blocks, differing only in storage) and share this single
 *  path — no special-casing. A list the instance's state has as waiting is filled instead,
 *  checked first.
 *
 *  Why data and not object identity: an earlier design kept a Map keyed by the
 *  blocks-dict OBJECT REFERENCE. It missed the instant the caller passed a
 *  different-but-equal object — a Vue REACTIVE PROXY, a clone, or a postMessage copy —
 *  so recognition failed and the template re-applied forever (a Vue `block.vue`
 *  setupStatefulComponent stack overflow / blank iframe). Recognizing from the
 *  instanceId every block already carries makes cloning / proxying / serialization
 *  irrelevant.
 *
 *  The discriminator is "minted THIS pass" (in templateState.instances), NOT merely
 *  "has an instanceId": switch-layout legitimately RE-APPLIES over blocks that still
 *  carry a PRIOR instanceId (not in this pass's set), so those correctly fall to the
 *  main path and are replaced.
 * =============================================================================
 */

/**
 * Synchronous version of expandTemplates.
 * Requires all templates to be pre-loaded in options.templates.
 * Falls back to options.loadTemplate (must be synchronous) if a required template
 * is not in the pre-loaded map. Throws if loadTemplate returns a Promise or if
 * the template still can't be found.
 *
 * This function is called recursively: the top-level BlocksRenderer calls it for
 * the page layout, and the expanded result may contain container blocks (columns,
 * accordions, etc.) whose child BlocksRenderers call it again. Each call expands one
 * list: a region its template left waiting is filled by that region's own call.
 *
 * templateState is shared across all BlocksRenderer instances on the page (via
 * Vue provide/inject or similar). It must be a fresh {} for each page render to
 * avoid stale state across navigations.
 *
 * @param {Array} inputItems - Input items (block IDs or block objects)
 * @param {Object} options - Configuration options
 * @param {Object} options.templates - Map of templateId -> template data (REQUIRED)
 * @param {Object} options.templateState - Mutable state object (pass {} on first call)
 * @param {Array} options.allowedLayouts - Force layout from this list if no matching layout applied
 * @returns {Array} Items with @uid field
 */
/**
 * An object_list item's id, read from its idField. Items without one would all
 * get `@uid: undefined`, collapse onto the last item and render it everywhere
 * (a whole table showing its last cell), so a missing id is a content error.
 */
/**
 * Two object_list items sharing an id resolve to one item — the same collapse as
 * a missing id — so a repeated id is a content error too.
 */
function assertUniqueObjectListIds(items, idField) {
  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item === 'string') continue;
    const id = item[idField];
    if (id == null) continue; // a missing id is reported by objectListItemId
    if (seen.has(id)) {
      throw new Error(
        `expandTemplatesSync: object_list repeats "${idField}" "${id}" (type ${item['@type'] ?? 'unknown'}). ` +
          'Every item needs its own id.',
      );
    }
    seen.add(id);
  }
}

function objectListItemId(item, idField) {
  const id = item[idField];
  if (!id) {
    throw new Error(
      `expandTemplatesSync: object_list item has no "${idField}" (type ${item['@type'] ?? 'unknown'}). ` +
        'Every item needs its own id: if this list is keyed by another field, pass its idField. ' +
        'Content imported from markdown gets one minted on import.',
    );
  }
  return id;
}

// Expands ONE list of blocks. It has no schema, so a container's children, a template's
// own or a plain container's, are expanded only when the caller passes them through
// here too, naming an object_list's idField. Every renderer — each frontend AND the
// admin — re-enters every container. Read docs/frontend-guide/templates.md "Expand
// every container" before changing how this is called.
//
// The merge's rules are docs/frontend-guide/templates.md "How the Merge Works":
// change that section, this code and packages/helpers/mergeTemplates.rules.test.js together.
export function expandTemplatesSync(inputItems, options = {}) {
  const {
    blocks: blocksDict,
    templateState,
    templates,
    allowedLayouts,
    loadTemplate,
    idField, // For an object_list: the field its items are keyed by ('@id', 'field_id', 'key', …). Required; never guessed.
    editMode: editModeOverride, // explicit edit-mode signal for SSR frontends that have no window.name
  } = options;

  if (options.idFieldMap) {
    throw new Error(
      'expandTemplatesSync has no idFieldMap: it expands one list per call, so pass that ' +
        'list\'s idField. See "Expand every container" in the templates guide.',
    );
  }

  const items = [];
  const addItem = (block, blockId) => {
    items.push({ ...block, '@uid': blockId });
  };

  // In edit mode, admin handles template merging - pass blocks through as-is.
  // Templates option is only needed for view-mode expansion, so the check
  // for it runs after this early return.
  // A server-rendered frontend (Astro/Nuxt render API) has no window.name, so _isEditMode() can't
  // see the edit iframe — it signals edit mode explicitly instead. Fall back to the window-based
  // detector when no override is given (the browser edit iframe + view render).
  const editMode =
    editModeOverride !== undefined ? editModeOverride : _isEditMode();
  // A list of blocks (not of ids) is keyed by a field only the block's code knows.
  const listItem = (inputItems || []).find((item) => item && typeof item === 'object');
  if (listItem && !idField) {
    throw new Error(
      `expandTemplatesSync: this list holds blocks (type ${listItem['@type'] ?? 'unknown'}), not ids, ` +
        'and no idField says which field they are keyed by. Pass the list\'s idField ' +
        "('@id', 'field_id', 'key', …); none is guessed. See \"Expand every container\" in the templates guide.",
    );
  }
  if (idField) assertUniqueObjectListIds(inputItems || [], idField);
  if (editMode) {
    return (inputItems || [])
      .map((item) => {
        if (typeof item === 'string') {
          const block = blocksDict?.[item];
          return block ? { ...block, '@uid': item } : null;
        }
        // Object_list items: map idField → @uid
        if (idField && item && !item['@uid']) return { ...item, '@uid': objectListItemId(item, idField) };
        return item;
      })
      .filter(Boolean);
  }

  if (!templates) {
    throw new Error(
      'expandTemplatesSync requires options.templates with pre-loaded templates',
    );
  }

  // templateState is REQUIRED, with no default. It carries the cross-call
  // recognition state (instances minted this pass + their ctx). It must be created ONCE per
  // render and passed to EVERY expand call (top-level + every nested re-entry). A
  // default {} would silently hand each call its own state, so a nested re-entry
  // couldn't see what the top-level registered → it would re-apply the template →
  // infinite recursion. Failing loudly forces callers to share one state.
  if (!templateState) {
    throw new Error(
      'expandTemplatesSync requires options.templateState — create ONE per render and pass the same object to every expand call (top-level and every nested re-entry). There is no default on purpose.',
    );
  }

  // Normalize items
  const normalizedItems = (inputItems || [])
    .map((item) => {
      if (typeof item === 'string') {
        const block = blocksDict?.[item];
        if (!block) {
          console.warn(
            `[HYDRA] expandTemplatesSync: block not found for ID: ${item}`,
          );
          return null;
        }
        return { ...block, '@uid': item };
      }
      // Object_list items: map idField → @uid
      if (idField && item && !item['@uid']) return { ...item, '@uid': objectListItemId(item, idField) };
      return item;
    })
    .filter(Boolean);

  const blocks = Object.fromEntries(
    normalizedItems.map((item) => [item['@uid'], item]),
  );
  const layout = normalizedItems.map((item) => item['@uid']);

  // Initialize global state structures if needed
  if (!templateState.instances) {
    templateState.instances = {};
  }

  if (layout.length > 0 && !allowedLayouts?.length) {
    const isObjectList = typeof inputItems[0] !== 'string';
    const region = waitingRegion(blocks, layout, isObjectList, templateState);
    if (region) {
      return fillWaitingRegion(region, blocks, layout, isObjectList, idField, templateState, options);
    }
  }

  // Re-entry recognized from DATA (no object identity) — the SAME check for object_list
  // and blocks_layout. Templates can start at ANY level (a snippet carrying its own
  // templateId + instanceId, or a forced layout that mints one), so there is nothing
  // special about the top level and the two storages are treated equally. A level whose
  // first block carries a templateInstanceId minted THIS render pass (present in
  // templateState.instances) is already-expanded content → emit as-is. It survives the
  // caller handing the dict back as a Vue reactive proxy / clone / postMessage copy —
  // what broke the object-reference Map (nuxt block.vue overflow). A templateId that is
  // NOT a live instance (a fresh reference, or a prior-pass instance on reload) falls
  // through and is applied; allowedLayouts = a forced apply / switch, must re-apply.
  // Relies on templateState being ONE object for the whole render (never reset
  // mid-render), so a top-level apply's instances are visible to every re-entry.
  if (!allowedLayouts?.length && layout.length > 0) {
    const firstBlock = blocks[layout[0]];
    if (
      instanceOf(firstBlock) &&
      templateState.instances?.[instanceOf(firstBlock)]
    ) {
      for (const id of layout) {
        if (blocks[id]) addItem(blocks[id], id);
      }
      return items;
    }
  }

  if (layout.length === 0 && !allowedLayouts?.length) {
    return items;
  }

  // Recognise a DIFFERENT templateInstanceId as a different instance. The apply below
  // uses ONE instance per call (the first block's), so a layout spanning several
  // instances — e.g. two of the same template inserted separately, or two DIFFERENT
  // templates (v2: multiple templates editable on one page) — would process only the
  // first and drop the rest. Expand each instance's contiguous run on its own (sharing
  // this templateState) and concatenate in order.
  //
  // This fires EVEN when allowedLayouts is present. A page-level field always carries
  // allowedLayouts (its layout menu, e.g. [null, layoutA, layoutB]) so the earlier code
  // skipped the split on every re-render and collapsed a multi-instance page into one
  // forced layout — dropping every instance but the first. The split is only wrong for a
  // genuine forced single-layout SWITCH (the user picks one layout to re-home the whole
  // page), which passes exactly one allowedLayout; a menu list (length ≠ 1) is a
  // re-render and must re-recognize the existing instances. allowedLayouts is dropped in
  // the per-run recursion so each already-applied run re-applies its own template.
  const forcedSingleLayout = allowedLayouts?.length === 1;
  if (!forcedSingleLayout) {
    const seenInstances = new Set();
    for (const id of layout) {
      const b = blocks[id];
      if (templateIdOf(b) && instanceOf(b))
        seenInstances.add(instanceOf(b));
    }
    if (seenInstances.size > 1) {
      let run = null;
      const flushRun = () => {
        if (!run) return;
        for (const it of expandTemplatesSync(run.ids, {
          ...options,
          blocks,
          allowedLayouts: undefined,
        }))
          items.push(it);
        run = null;
      };
      for (const id of layout) {
        const key = instanceOf(blocks[id]) ?? null;
        if (!run || run.key !== key) {
          flushRun();
          run = { key, ids: [] };
        }
        run.ids.push(id);
      }
      flushRun();
      return items;
    }
  }

  // Determine templateId and instanceId for this call
  let templateId = null;
  let existingInstanceId = null;
  for (const blockId of layout) {
    const block = blocks[blockId];
    if (templateIdOf(block)) {
      templateId = templateIdOf(block);
      existingInstanceId = instanceOf(block);
      break;
    }
  }

  // Track previous templateId before allowedLayouts may override it
  const previousTemplateId = templateId;

  if (allowedLayouts?.length > 0) {
    // Determine if this is a layout (all blocks belong to the template) or an
    // inserted template (template blocks mixed with standalone blocks).
    // allowedLayouts should only enforce on layouts, not on inserted templates.
    const isLayout =
      templateId &&
      layout.every((blockId) => {
        const block = blocks[blockId];
        return instanceOf(block) === existingInstanceId;
      });

    // Use path-normalised comparison: block templateId may be a full URL
    // (e.g. from Plone's resolveuid) while allowedLayouts may be paths.
    // Only a genuine forced SWITCH re-homes a page. A page-level blocks field
    // always carries its allowedLayouts — that is the layout MENU, not an
    // instruction — so re-homing on every render meant a page laid out with a
    // template the current menu doesn't list (a content-type layout offered only
    // on that type) was moved to allowedLayouts[0]: `null` by the menu's own
    // convention, i.e. its layout REMOVED on load, fixed blocks and all, and
    // persisted by the next save. The same distinction the multi-instance split
    // already makes above: exactly one allowedLayout is a switch, a list is a
    // re-render.
    if (
      isLayout &&
      forcedSingleLayout &&
      !allowedLayouts.some((l) => templateIdsMatch(l, templateId))
    ) {
      templateId = allowedLayouts[0];
      existingInstanceId = null;
    } else if (!templateId) {
      // No template found — apply the forced layout
      templateId = allowedLayouts[0];
      existingInstanceId = null;
    }
  }

  // Template removal: allowedLayouts forced null but a template was applied.
  // Use same merge logic with a synthetic "container" template (just a default slot)
  // so content is properly extracted from nested structures, then strip markers.
  let removingTemplate = false;
  if (!templateId && previousTemplateId) {
    removingTemplate = true;
    templateId = '__none__';
    templates['__none__'] = {
      blocks: { __default__: withTemplate({ '@type': 'slate' }, { slot: 'default' }) },
      blocks_layout: { items: ['__default__'] },
    };
  }

  // No template to apply - pass through
  if (!templateId) {
    for (const blockId of layout) {
      if (blocks[blockId]) {
        addItem(blocks[blockId], blockId);
      }
    }
    return items;
  }

  // A template's own DEFINITION is not a use of it. A region whose template blocks ARE
  // the template's own blocks — the same ids AND the same content, because it is the same
  // document — is the template document itself, opened or viewed as a page. (Ids alone
  // aren't enough: a page can be saved with the template's ids and stale content, which
  // must be re-applied.) Merging it against itself re-keys its nested blocks (uids minted from its instance):
  // ids the admin, which never merges a document against its own template
  // (skipOwnTemplate), doesn't know. Leave it as it is. Register its instance, so its
  // containers' re-entries are recognised as expanded; and remember the definition, so
  // this render doesn't force the same template into another region of its own page
  // (the admin drops a document's own template from the forced layouts, too).
  if (!removingTemplate) {
    const ownTemplate = templates?.[templateId];
    const templateBlockIds = layout.filter((id) => templateIdOf(blocks[id]));
    // At any depth, through the container API, blocks_layout and object_list alike:
    // a container's re-entry brings a region nested inside the definition, whose
    // blocks are nested in the template — found by the merge's own region rule.
    // A list's items are found by the idField this call was given: the template's
    // own lists are keyed the same way, and nothing else knows the key.
    if (
      ownTemplate?.blocks &&
      templateBlockIds.length > 0 &&
      templateBlockIds.every((id) => {
        const own = findTemplateBlock(ownTemplate.blocks, id, listItem ? idField : null);
        return own !== null && isSameTemplateBlock(blocks[id], own);
      })
    ) {
      if (!templateState.definitions) templateState.definitions = new Set();
      templateState.definitions.add(templateDocPath(ownTemplate, templateId));
      if (existingInstanceId) {
        templateState.instances[existingInstanceId] = { templateId, definition: true };
      }
      for (const blockId of layout) {
        if (blocks[blockId]) addItem(blocks[blockId], blockId);
      }
      return items;
    }
    // A forced layout of a template this render met as a definition: its own page.
    if (
      !existingInstanceId &&
      allowedLayouts?.length &&
      templateState.definitions?.has(templateDocPath(templates?.[templateId], templateId))
    ) {
      for (const blockId of layout) {
        if (blocks[blockId]) addItem(blocks[blockId], blockId);
      }
      return items;
    }
  }

  // Get or generate instanceId.
  // A merge keeps the TARGET's instance id and strips the SOURCE's, in both directions:
  // a page keeps its instance's id when its template is applied, and a template keeps
  // its own when a page's instance is merged into it ("Change on all pages").
  // For forced layouts (no existing instanceId), mint one — but re-expanding the SAME
  // input in one pass must reuse it so the block uids minted from it (mintChildBlockId)
  // stay stable (idempotency, e.g. a React/StrictMode double render). Key that by a
  // DATA id (the first block id, a string), NOT the dict object — so it survives a Vue
  // proxy / clone / postMessage copy, unlike the WeakMap it replaces.
  let instanceId = existingInstanceId;
  if (!instanceId) {
    const idemKey = layout[0];
    if (idemKey && templateState.generatedInstanceIds?.[idemKey]) {
      instanceId = templateState.generatedInstanceIds[idemKey];
    } else {
      // Derive the id deterministically from the region's first block id so the
      // server render and the client hydration mint the SAME instance id (and so
      // the same block uids, mintChildBlockId) — a random id differs
      // between the two passes and causes a hydration mismatch. An EMPTY forced
      // layout has no first block id, but the forced template id itself is a
      // stable seed (one region, one forced template): without it, every block
      // of a forced chrome template changed uid on hydration, and the editor's
      // pathmap/selectors (e.g. `uid#field` reveal handles) pointed at the
      // server pass's dead uids. Random only when there is truly no seed.
      // Distinctness: TWO forced layouts of the same template in one pass
      // (same templateState) must not share an instance — count per template,
      // so the Nth forced application seeds `${templateId}#${N}`. Region
      // render order is the same on the server and the client, so the counter
      // yields the same ids both passes.
      let forcedSeed = null;
      if (!idemKey && allowedLayouts?.length === 1) {
        if (!templateState.forcedSeedCounts) templateState.forcedSeedCounts = {};
        const nth = templateState.forcedSeedCounts[allowedLayouts[0]] || 0;
        templateState.forcedSeedCounts[allowedLayouts[0]] = nth + 1;
        forcedSeed = `${allowedLayouts[0]}#${nth}`;
      }
      // A caller that knows where this is (the admin: the page and its field)
      // gives `templateState.scope`, so the same seed on another page differs.
      const scoped = (seed) => (templateState.scope ? `${templateState.scope}|${seed}` : seed);
      instanceId = idemKey
        ? deterministicUUID(scoped(idemKey))
        : forcedSeed
          ? deterministicUUID(scoped(forcedSeed))
          : generateUUID();
      if (idemKey) {
        if (!templateState.generatedInstanceIds)
          templateState.generatedInstanceIds = {};
        templateState.generatedInstanceIds[idemKey] = instanceId;
      }
    }
  }

  // Shared on templateState so filling a region (fillRegionEntries) sees the current
  // template + instance.
  templateState.templateId = templateId;
  templateState.instanceId = instanceId;

  // Get or create instance context.
  // Always rebuild ctx when the instanceId is re-encountered (e.g. after save,
  // the API returns blocks with the same templateInstanceId but different content).
  // The ctx is mutated during processing (pendingContent consumed, emittedSlotIds
  // populated) so it cannot be reused.
  let ctx = templateState.instances[instanceId];
  if (ctx) {
    delete templateState.instances[instanceId];
    ctx = null;
  }

  if (!ctx) {
    ctx = {
      templateId,
      template: null,
      instanceId,
      emittedSlotIds: new Set(),
      pendingContent: new Map(),
      waitingRegions: new Map(),
      existingFixedBlockIds: new Map(),
      leadingStandaloneBlocks: [],
      trailingStandaloneBlocks: [],
      newTemplateIds: new Set(),
      // The layout this one replaces, when the page switches layouts.
      previousTemplateId:
        previousTemplateId && !templateIdsMatch(previousTemplateId, templateId) ? previousTemplateId : null,
    };
    templateState.instances[instanceId] = ctx;

    // Initialize content collection for this instance
    if (existingInstanceId) {
      const allStandaloneBlocks = [];
      collectContentFromTree(
        { blocks, blocks_layout: { items: layout } },
        existingInstanceId,
        ctx.pendingContent,
        allStandaloneBlocks,
        ctx.existingFixedBlockIds,
      );

      let foundFirstTemplateBlock = false;
      let lastTemplateBlockIndex = -1;
      for (let i = 0; i < layout.length; i++) {
        const block = blocks[layout[i]];
        if (instanceOf(block) === existingInstanceId) {
          if (!foundFirstTemplateBlock) foundFirstTemplateBlock = true;
          lastTemplateBlockIndex = i;
        }
      }

      for (let i = 0; i < layout.length; i++) {
        const blockId = layout[i];
        const block = blocks[blockId];
        if (!block) continue;
        if (!templateIdOf(block) && !instanceOf(block) && !slotOf(block)) {
          if (
            !foundFirstTemplateBlock ||
            i <
              layout.indexOf(
                layout.find((id, idx) => {
                  const b = blocks[id];
                  return (
                    instanceOf(b) === existingInstanceId &&
                    idx <= lastTemplateBlockIndex
                  );
                }),
              )
          ) {
            ctx.leadingStandaloneBlocks.push({ blockId, block });
          } else if (i > lastTemplateBlockIndex) {
            ctx.trailingStandaloneBlocks.push({ blockId, block });
          }
        }
      }
    } else {
      for (const blockId of layout) {
        const block = blocks[blockId];
        if (!block) continue;
        // A block of a template that is neither this layout nor the page's
        // previous one — a snippet the page inserted (allowedTemplates) — is
        // the page's content, not a leftover of a layout: it goes in default
        // whole, marks and all, to expand as its snippet. The previous layout
        // is the template of the page's first templated block
        // (previousTemplateId); only ITS blocks are leftovers.
        if (
          templateIdOf(block) &&
          !templateIdsMatch(templateIdOf(block), templateId) &&
          !(previousTemplateId && templateIdsMatch(templateIdOf(block), previousTemplateId))
        ) {
          if (!ctx.pendingContent.has('default')) {
            ctx.pendingContent.set('default', []);
          }
          ctx.pendingContent.get('default').push({ blockId, block });
          continue;
        }
        if (templateIdOf(block) && templateIdOf(block) !== templateId) {
          ctx.newTemplateIds.add(templateIdOf(block));
        }
        if (
          isFixed(block) &&
          templateIdOf(block) &&
          templateIdOf(block) !== templateId
        ) {
          if (isReadOnly(block)) {
            // Dropped — but not what the author put INSIDE it. A layout whose
            // frame is a single container block keeps the page's content in
            // that frame, so letting it go whole loses the page.
            collectNestedAuthorContent(block, ctx.pendingContent);
            continue;
          }
          if (slotOf(block)) {
            addFixedBlock(ctx.existingFixedBlockIds, slotOf(block), { blockId, block });
          }
          continue;
        }
        // A block of THIS template with no instance id: a page's, before a forced
        // layout's first application to it, or a template definition's, when a page's
        // instance is merged into it. It is this instance's, at every depth, and is
        // collected as any instance's blocks are: its fixed blocks by slot, to keep
        // their ids (an editable one its edits), its slots' content whole.
        if (templateIdOf(block) && templateIdsMatch(templateIdOf(block), templateId) && !instanceOf(block)) {
          const own = (b) =>
            templateIdOf(b) && templateIdsMatch(templateIdOf(b), templateId) && !instanceOf(b);
          collectContentFromTree(
            { blocks: { [blockId]: markInstance(block, own, instanceId) }, blocks_layout: { items: [blockId] } },
            instanceId,
            ctx.pendingContent,
            [],
            ctx.existingFixedBlockIds,
          );
          continue;
        }
        if (slotOf(block)) {
          const slotId = slotOf(block);
          if (!ctx.pendingContent.has(slotId)) {
            ctx.pendingContent.set(slotId, []);
          }
          ctx.pendingContent.get(slotId).push({ blockId, block });
        } else {
          if (!ctx.pendingContent.has('default')) {
            ctx.pendingContent.set('default', []);
          }
          ctx.pendingContent.get('default').push({ blockId, block });
        }
      }
    }
  }

  // What an earlier switch hid (its slot was missing from that layout) is the
  // page's content for its slot, as if it were still drawn: a layout with the
  // slot shows it again, and a slot with content is never given the
  // template's block. templateState.hidden comes from mergeTemplatesIntoPage
  // and is only read: expandTemplates re-runs a pass that met a template it
  // hadn't loaded, so what is taken back and what is hidden are recorded by id.
  if (ctx.previousTemplateId && templateState.hidden?.length) {
    if (!templateState.restored) templateState.restored = new Set();
    for (const entry of templateState.hidden) {
      const slotId = slotOf(entry.block);
      if (!ctx.pendingContent.has(slotId)) ctx.pendingContent.set(slotId, []);
      ctx.pendingContent.get(slotId).push(entry);
      templateState.restored.add(entry.blockId);
    }
  }

  // Load template from pre-loaded map, falling back to sync loadTemplate callback.
  if (!ctx.template) {
    let template = adoptTemplate(templates[templateId], templateId);
    if (!template && loadTemplate) {
      template = loadTemplate(templateId);
      if (!template || typeof template.then === 'function') {
        throw new Error(
          `loadTemplate for "${templateId}" must return data synchronously, not a Promise. Use expandTemplates() for async loading, or pre-load templates via loadTemplates().`,
        );
      }
      template = adoptTemplate(template, templateId);
      templates[templateId] = template;
    }
    if (!template) {
      throw new Error(
        `Template "${templateId}" not found in pre-loaded templates. Available: ${Object.keys(templates).join(', ')}`,
      );
    }
    ctx.template = template;
  }

  const { template, pendingContent, leadingStandaloneBlocks, trailingStandaloneBlocks } = ctx;

  // Process template (same as async version from here).
  // Every region of the template, not just `items`.
  const templateLayout = allRegionIds(template.blocks_layout);
  let firstFixedIndex = -1;
  let lastFixedIndex = -1;
  const slotPositions = {};

  for (let i = 0; i < templateLayout.length; i++) {
    const tplBlock = template.blocks?.[templateLayout[i]];
    if (!slotOf(tplBlock)) continue;
    if (isFixed(tplBlock)) {
      if (firstFixedIndex === -1) firstFixedIndex = i;
      lastFixedIndex = i;
    } else {
      if (firstFixedIndex === -1) {
        slotPositions[slotOf(tplBlock)] = 'top';
      } else if (i > lastFixedIndex) {
        slotPositions[slotOf(tplBlock)] = 'bottom';
      } else {
        slotPositions[slotOf(tplBlock)] = 'middle';
      }
    }
  }

  // The page's region is a region like any other (fillRegionEntries). Content with
  // no slot, or whose slot this template doesn't have, goes to its default slot,
  // else the bottom slot outside the last fixed block, else the top one; else it
  // is dropped. Content in a fixed block's slot is that block's copy: the fixed
  // block replaces it.
  //
  // Switching layouts, content in a named slot the incoming layout lacks is
  // hidden instead, as a converted block keeps the fields its new type has no
  // place for: kept with the page while it is edited (templateState.hidden), and
  // shown again by a layout with that slot. Moved to default, it lost its slot,
  // and switching back placed the template's block in it again. Removing the
  // layout keeps everything, so nothing is hidden then.
  const slots = templateSlotIds(template);
  ctx.leftovers = [];
  for (const [slotId, content] of pendingContent) {
    if (!slots.has(slotId)) {
      if (ctx.previousTemplateId && !removingTemplate && slotId !== 'default') {
        if (!templateState.hiding) templateState.hiding = new Map();
        for (const { blockId, block } of content) {
          const { '@uid': _uid, ...kept } = block;
          templateState.restored?.delete(blockId);
          templateState.hiding.set(blockId, { blockId, block: kept });
        }
      } else {
        ctx.leftovers.push(...content);
      }
      pendingContent.delete(slotId);
    }
  }
  const positioned = (where) => Object.keys(slotPositions).find((slot) => slotPositions[slot] === where);
  ctx.leftoverSlotId = slots.has('default')
    ? 'default'
    : positioned('bottom') ?? positioned('top') ?? null;

  for (const { blockId, block } of leadingStandaloneBlocks) {
    addItem(block, blockId);
  }
  const templateEntries = templateLayout.map((id) => ({ id, block: template.blocks?.[id] }));
  for (const { id, block } of fillRegionEntries(templateEntries, templateState, options)) {
    addItem(block, id);
  }

  for (const { blockId, block } of trailingStandaloneBlocks) {
    addItem(block, blockId);
  }

  // Template removal: strip all template markers so blocks are clean
  if (removingTemplate) {
    for (const item of items) {
      clearTemplate(item);
      delete item.nextSlotId;
      delete item.prevSlotId;
      delete item.childSlotIds;
      delete item._orphaned;
    }
  }

  return items;
}
