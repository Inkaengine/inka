<template>
  <!-- Caller controls item rendering via scoped slot -->
  <slot :items="items" />
  <!-- Render own paging when no shared paging was passed in -->
  <Paging v-if="ownsPaging && paging?.totalPages > 1" :paging="paging" :build-url="buildPagingUrl" />
</template>

<script setup>
import { computed, ref, reactive, watch, inject, unref } from 'vue';
import { expandListingBlocks, ploneFetchItems, relatedItemsFetcher, searchShortcutsFetcher, rssFetcher, searchSort } from '@hydra-js/helpers';

const props = defineProps({
  id: { type: String, required: true },
  block: { type: Object, required: true },
  // Shared paging state (for combined paging in containers like gridBlock).
  // When null, the listing creates and owns its own paging with default page size.
  paging: { type: Object, default: null },
  // Number of items already seen by prior staticBlocks calls (for grid position tracking)
  seen: { type: Number, default: 0 },
  apiUrl: { type: String, required: true },
  contextPath: { type: String, required: true },
});

const route = useRoute();

// The facets of the search block this listing is in (none elsewhere).
const searchFacets = inject('searchFacets', null);
const SELECTION_ANY = 'plone.app.querystring.operation.selection.any';

const facetField = (facet) => (typeof facet.field === 'object' ? facet.field?.value || '' : facet.field || '');

// The criteria the search block's facets ask for, from the URL's
// `facet.<field>` values. This frontend knows each facet's kind, so it picks
// the operation: a checkbox or select facet is any of its chosen values. (The
// date-range and toggle widgets here set nothing.)
function facetCriteria(query) {
  const criteria = [];
  for (const facet of unref(searchFacets) || []) {
    const field = facetField(facet);
    const type = facet.type || 'checkboxFacet';
    if (!field || (type !== 'checkboxFacet' && type !== 'selectFacet')) continue;
    const values = [query[`facet.${field}`] ?? []].flat().filter(Boolean);
    if (values.length) criteria.push({ i: field, o: SELECTION_ANY, v: values });
  }
  return criteria;
}

function buildExtraCriteria(query) {
  return {
    ...('SearchableText' in query ? { SearchableText: query.SearchableText } : {}),
    criteria: facetCriteria(query),
    // The chosen sort, else relevance with a keyword, else the listing's own.
    ...searchSort(query.SearchableText, query.sort_on, query.sort_order),
  };
}

// Create own paging if none shared.
const ownsPaging = !props.paging;
const DEFAULT_PAGE_SIZE = 6;

// Parse our own paging segment out of the URL. The route is reactive,
// so this re-evaluates whenever the iframe navigates to a paging URL
// like `/path/@pg_<id>_<n>` — paging.start follows without a remount.
const listingPage = computed(() => {
  if (!ownsPaging) return 0;
  const slug = route.params.slug || [];
  const prefix = `@pg_${props.id}_`;
  for (const part of slug) {
    if (part.startsWith(prefix)) {
      const n = Number(part.slice(prefix.length));
      if (Number.isFinite(n)) return n;
    }
  }
  return 0;
});

const paging = props.paging || reactive({ start: listingPage.value * DEFAULT_PAGE_SIZE, size: DEFAULT_PAGE_SIZE });

async function fetchListing(query) {
  const opts = {
    blocks: { [props.id]: props.block },
    fetchItems: {
      listing: ploneFetchItems({ apiUrl: props.apiUrl, contextPath: props.contextPath, extraCriteria: buildExtraCriteria(query) }),
      relatedItemsListing: relatedItemsFetcher({ apiUrl: props.apiUrl, contextPath: props.contextPath }),
      searchShortcuts: searchShortcutsFetcher({ apiUrl: props.apiUrl, contextPath: props.contextPath }),
      rssFeed: rssFetcher(),
    },
    seen: props.seen,
    itemTypeField: 'variation',
  };
  if (paging) {
    opts.paging = { start: paging.start, size: paging.size };
  }
  return await expandListingBlocks([props.id], opts);
}

// Initial fetch
const result = await fetchListing(route.query);
const items = ref(result.items);
if (paging) Object.assign(paging, result.paging);

// The page we should be showing. When we OWN paging it comes from our own
// `@pg_<id>_n` URL segment; when paging is SHARED (a gridBlock combines all its
// children under one pager) the container writes the window into `props.paging`
// and THAT is the source of truth. The old watch tracked only `listingPage`,
// which is hard-wired to 0 in the shared case — so a shared grid's page never
// changed here, the listing never re-fetched, and the pager stayed on page 1.
const pageStart = computed(() =>
  ownsPaging ? listingPage.value * DEFAULT_PAGE_SIZE : (props.paging?.start ?? 0),
);

// Re-fetch whenever the query, the block, or the page-to-show changes.
watch(
  [() => route.query, () => props.block, pageStart],
  async ([newQuery]) => {
    paging.start = pageStart.value;
    const result = await fetchListing(newQuery);
    items.value = result.items;
    if (paging) Object.assign(paging, result.paging);
  },
  { deep: false },
);

// Build paging URL for own paging (per-listing)
let contextPath = props.contextPath;
const buildPagingUrl = (page) => {
  if (page === 0) return contextPath;
  // Strip a trailing slash so a root context gives "/@pg_…" not "//@pg_…".
  return `${contextPath.replace(/\/+$/, '')}/@pg_${props.id}_${page}`;
};
</script>
