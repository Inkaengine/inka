/**
 * Listings, search and paging: `expandListingBlocks`, `staticBlocks`,
 * `ploneFetchItems` and the fetchers a frontend writes for other sources.
 */
import type { BlockData, BlocksDict, ExpandedBlock, ImageRef, PageData, QuerystringCriterion } from './content';

/** A result, as a fetcher gives it: a catalog item, its image packaged into one `image` reference. */
export interface CatalogItem {
  '@id': string;
  '@type'?: string;
  title?: string;
  description?: string;
  review_state?: string | null;
  image?: ImageRef;
  Subject?: string[];
  /** A date the item never had is null. */
  created?: string | null;
  modified?: string | null;
  effective?: string | null;
  [column: string]: unknown;
}

export interface FetchRequest {
  /** Zero-based offset. */
  start: number;
  /** How many items; `0` asks for the total only. */
  size: number;
  signal?: AbortSignal;
}

export interface FetchResult<Item = CatalogItem> {
  items: Item[];
  /** The full count, not just this page's. */
  total: number;
}

export type Fetcher<B extends BlockData = BlockData, Item = CatalogItem> = (
  block: B,
  request: FetchRequest,
) => Promise<FetchResult<Item>>;

/** What a caller passes in. Not mutated. */
export interface PagingInput {
  start?: number;
  size?: number;
}

export interface PageLink {
  start: number;
  /** One-based. */
  page: number;
}

/** What `calculatePaging` gives. */
export interface PagingInfo {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  prev: number | null;
  next: number | null;
  /** A window of about five pages around the current one. */
  pages: PageLink[];
  last?: number | null;
}

/** What `expandListingBlocks` and `staticBlocks` give back. */
export interface Paging extends PagingInfo {
  start: number;
  size: number;
  total: number;
  /** Items seen so far: pass it to the next call's `seen`. */
  seen: number;
}

export interface ExpandedItems<Item = ExpandedBlock> {
  items: Item[];
  paging: Paging;
}

export interface StaticBlocksOptions {
  blocks?: BlocksDict;
  paging?: PagingInput;
  seen?: number;
}

export interface ExpandListingBlocksOptions {
  blocks?: BlocksDict;
  /** Which block types to expand, and how to fetch each one's items. */
  fetchItems: Record<string, Fetcher<any, any>>;
  paging?: PagingInput;
  seen?: number;
  /** The listing field holding its item type: the recipe's `typeField`. Required. */
  itemTypeField: string;
  /** Default `fieldMapping`. */
  mappingField?: string;
  /** Default `itemDefaults`. */
  defaultsField?: string;
}

/** `extraCriteria`: what a search block adds to a listing's query. */
export interface ExtraCriteria {
  SearchableText?: string;
  queryType?: string;
  /** `null` ranks by relevance (needs a `SearchableText`). */
  sort_on?: string | null;
  sort_order?: string;
  /** The search block's facets, as criteria the frontend built. A `facet.*` key throws. */
  criteria?: QuerystringCriterion[];
}

export interface PloneFetchItemsOptions {
  /** The Plone site's URL. Required. */
  apiUrl: string;
  /** Default `/`. */
  contextPath?: string;
  extraCriteria?: ExtraCriteria;
  /** The page the listing is on, if already fetched (for "same as this page" and folder contents). */
  contextContent?: PageData;
  /** Default `fieldMapping`. */
  mappingField?: string;
  /** On a multilingual site, the page's language. */
  language?: string;
  /** The navigation root (on a multilingual site, its language folder). */
  navigationRoot?: string;
}

/** The request body `buildQuerystringSearchBody` makes for `@querystring-search`. */
export interface QuerystringSearchBody {
  query: QuerystringCriterion[];
  sort_on?: string;
  sort_order?: string;
  b_start?: number;
  b_size?: number;
  limit?: number;
  metadata_fields?: string | string[];
  [key: string]: unknown;
}

/** The subset of `/@querystring` a search block reads: facet values and sort labels. */
export interface QuerystringMetadata {
  '@id'?: string;
  indexes?: Record<
    string,
    {
      title?: string;
      operations?: string[];
      values?: Record<string, { title?: string }>;
      values_order?: string[];
      sortable?: boolean;
      [key: string]: unknown;
    }
  >;
  sortable_indexes?: Record<string, { title?: string; [key: string]: unknown }>;
}
