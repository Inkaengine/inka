/**
 * Types for the bridge and the helpers a frontend imports. Opt in with
 *
 * ```ts
 * /// <reference types="@inka/types/modules" />
 * ```
 *
 * or `"types": ["@inka/types/modules"]` in tsconfig.
 *
 * A declaration here REPLACES the module's own exports for the project that
 * opts in: TypeScript reads it instead of the JavaScript. So each module
 * declared here declares everything a frontend imports from it, and an export
 * missing here can't be imported while opted in: add it here. Modules not
 * declared here (`blockSync.js`, `slateStyles.js`, …) keep whatever
 * TypeScript makes of their JavaScript.
 *
 * This file is a script (no top-level import), so these are ambient
 * declarations; each imports its types inside itself.
 */

declare module '@volto-hydra/hydra-js' {
  import type { Bridge, BridgeOptions, PageData } from '@inka/types';

  export type { Bridge, BridgeOptions };

  /** The uid the bridge gives page-level fields (title, description, …). */
  export const PAGE_BLOCK_UID: '_page';

  /**
   * Open the bridge to the editor and send it the frontend's config. Once per
   * page load; a second call keeps the first bridge.
   */
  export function initBridge<Page = PageData>(options?: BridgeOptions<Page>): Bridge<Page>;
  export function initBridge<Page = PageData>(
    adminOrigin: string | null | undefined,
    options?: BridgeOptions<Page>,
  ): Bridge<Page>;

  /** The editor's token, inside the admin's iframe only; null elsewhere. */
  export function getAccessToken(): string | null;
  export function getTokenFromCookie(): string | null;
  /** In the admin's iframe for editing (`hydra-edit:` window name, or `?_edit=true`). */
  export function isEditMode(): boolean;
  /** `Accept`, and `Authorization` when there is a token. */
  export function getAuthHeaders(): Record<string, string>;
}

declare module '@volto-hydra/helpers' {
  import type {
    BlockData,
    ExpandedBlock,
    ExpandedItems,
    ExpandListingBlocksOptions,
    ExpandTemplatesOptions,
    ExpandTemplatesSyncOptions,
    ExtraCriteria,
    Fetcher,
    ImageValue,
    LoadTemplate,
    LoadTemplatesResult,
    PagingInfo,
    PloneFetchItemsOptions,
    Querystring,
    QuerystringSearchBody,
    SlateNode,
    StaticBlocksOptions,
    Templates,
  } from '@inka/types';

  export * from '@volto-hydra/helpers/templateMembership.js';
  export { isComplete, ruleMet, rulesHold } from '@volto-hydra/helpers/questionRules.js';

  // Templates
  /**
   * Load every template the page names (and those nested in them), using any
   * the response already carries (`templateSearchParams`). Writes back into `preloadedTemplates`.
   */
  export function loadTemplates(
    data: unknown,
    loadTemplate: LoadTemplate,
    preloadedTemplates?: Templates,
    extraTemplateIds?: string[],
  ): Promise<LoadTemplatesResult>;
  /** Query parameters asking a page response to carry these templates (`expand=search`). */
  export function templateSearchParams(ids: string[]): Array<[string, string]>;
  /** Expand ONE list of blocks; every container's children go through it too. */
  export function expandTemplatesSync(
    inputItems: ReadonlyArray<string | BlockData>,
    options: ExpandTemplatesSyncOptions,
  ): ExpandedBlock[];
  export function expandTemplates(
    inputItems: ReadonlyArray<string | BlockData>,
    options: ExpandTemplatesOptions,
  ): Promise<ExpandedBlock[]>;
  /** A template's own document that doesn't name itself: never force a layout on it. */
  export function isUnlabelledDefinition(
    doc: { blocks?: unknown; blocks_layout?: unknown },
    idFieldMap?: Record<string, Record<string, string>> | null,
  ): boolean;

  // Containers
  export interface RegionDescriptor {
    region?: string;
    isObjectList?: boolean;
    regionPath?: string[];
    /** An object_list's id field. Required for one. */
    idField?: string;
  }
  /** A region's children as ordered `{ id, block }`, whichever way it's stored. */
  export function getChildBlockEntries(
    parentBlock: object,
    descriptor?: RegionDescriptor,
  ): Array<{ id: string; block: BlockData }>;
  export function getChildBlocks(parentBlock: object, descriptor?: RegionDescriptor): BlockData[];
  /** Every region of a container, as descriptors for getChildBlockEntries. */
  export function getChildFields(
    block: object,
    idFieldMap?: Record<string, Record<string, string>> | null,
    options?: { allObjectLists?: boolean; templateChildren?: boolean },
  ): RegionDescriptor[];

  // Listings and search
  export function expandListingBlocks(
    inputItems: ReadonlyArray<string | BlockData>,
    options: ExpandListingBlocksOptions,
  ): Promise<ExpandedItems>;
  export function staticBlocks(
    inputItems: ReadonlyArray<string | BlockData>,
    options?: StaticBlocksOptions,
  ): ExpandedItems;
  export function calculatePaging(itemsTotal: number, bSize: number, currentPage?: number): PagingInfo;
  /** A fetcher for Plone's `@querystring-search`. */
  export function ploneFetchItems(options: PloneFetchItemsOptions): Fetcher;
  export const RELATION_DIRECTIONS: readonly ['outgoing', 'incoming', 'both'];
  export function relatedItemsFetcher(options: { apiUrl: string; contextPath?: string }): Fetcher;
  export function searchShortcutsFetcher(options: {
    apiUrl: string;
    contextPath?: string;
    language?: string;
  }): Fetcher;
  export function rssFetcher(): Fetcher;
  /** The `@querystring-search` body, or null when the criteria together can match nothing. */
  export function buildQuerystringSearchBody(
    queryConfig: Querystring,
    paging?: { b_start?: number; b_size?: number },
    extraCriteria?: ExtraCriteria,
  ): QuerystringSearchBody | null;
  /** The "same as this page" operation. */
  export const THIS_PAGE: 'inka.operation.thisPage';
  /** The "any language" operation. */
  export const ANY_LANGUAGE: 'inka.operation.anyLanguage';
  /** Is there a keyword Plone's text index can read? */
  export function hasSearchKeyword(text: string | null | undefined): boolean;
  /** Does the reader's chosen sort stay when the search text changes? */
  export function keepsChosenSort(
    beforeText: string | null | undefined,
    nextText: string | null | undefined,
  ): boolean;
  /** The sort part of `extraCriteria`. */
  export function searchSort(
    text: string | null | undefined,
    sortOn: string | null | undefined,
    sortOrder?: string | null,
  ): { sort_on?: string | null; sort_order?: string };

  // Values
  /** A URL for `<img src>` from any image value. Relative paths are prefixed with `apiUrl`. */
  export function getImageUrl(value: ImageValue | Record<string, unknown> | undefined, apiUrl?: string): string;
  /** An absolute API URL as a frontend path. */
  export function contentPath(url: string | null | undefined, apiUrl: string): string;
  /** A slate value with no words in it. Use it to hide an optional slate field. */
  export function isEmptySlate(value: unknown): boolean;
  export function slateNodesText(nodes: SlateNode[] | null | undefined): string;
  /** The fingerprint of a block's search text, or null when it has none. */
  export function sourceFingerprint(block: BlockData | null | undefined): string | null;
}

declare module '@volto-hydra/helpers/templateMembership.js' {
  import type { TemplateMembership } from '@inka/types';

  /** Membership as the helpers name it (`id` is the stored `@id`). */
  export interface Membership {
    id?: string;
    instance?: string;
    slot?: string;
    fixed?: boolean;
    readOnly?: boolean;
  }

  type MaybeBlock = { '@template'?: TemplateMembership; readOnly?: boolean } | null | undefined;

  export const TEMPLATE_KEY: '@template';
  export const MEMBERSHIP_KEYS: readonly ['@template', 'readOnly'];
  /** The template's path (a URL the API served is turned back into one). */
  export function templateIdOf(block: MaybeBlock): string | undefined;
  export function instanceOf(block: MaybeBlock): string | undefined;
  export function slotOf(block: MaybeBlock): string | undefined;
  export function isFixed(block: MaybeBlock): boolean;
  /** Locked: the template's content, or shown locked for another reason. */
  export function isReadOnly(block: MaybeBlock): boolean;
  export function isTemplateMember(block: MaybeBlock): boolean;
  export function templateOf(block: MaybeBlock): Membership | null;
  /** Set membership in place; an undefined value removes that name. */
  export function assignTemplate<B extends object>(block: B, membership: Membership): B;
  export function withTemplate<B extends object>(block: B, membership: Membership): B;
  export function withoutTemplate<B extends object>(block: B): B;
  export function clearTemplate<B extends object>(block: B): B;
}

declare module '@volto-hydra/helpers/questionRules.js' {
  /** A form question's rule. */
  export interface QuestionRule {
    action: 'show' | 'lock' | 'readonly';
    /** The earlier question it reads (its `field_id`). */
    question?: string;
    condition: 'always' | 'value_is' | 'value_is_not' | 'filled' | 'empty';
    value?: string;
  }
  export const ACTIONS: ReadonlyArray<QuestionRule['action']>;
  /** Does the rule say what it reads: a question, or `always`? */
  export function isComplete(rule: Pick<QuestionRule, 'question' | 'condition'>): boolean;
  export function ruleMet(rule: Pick<QuestionRule, 'question' | 'condition' | 'value'>, answers: Record<string, unknown>): boolean;
  /** Do all of a question's rules for `action` hold? null when it has none. */
  export function rulesHold(
    rules: ReadonlyArray<Pick<QuestionRule, 'question' | 'condition' | 'value'> & { action: string }>,
    action: QuestionRule['action'],
    answers: Record<string, unknown>,
  ): boolean | null;
}

declare module '@volto-hydra/helpers/mappingConversions.js' {
  import type { LinkRef } from '@inka/types';
  /** A link field's references, whichever shape it holds. Read the first for a single link. */
  export function linkRefs(value: unknown): LinkRef[];
}
