/**
 * Content: the page and blocks a frontend renders, as the API serves them and
 * as `onEditChange` hands them over while editing (the same shape).
 */
import type { SlateValue } from './slate';

/** A block's id: its key in a `blocks` dict, or its id field in an `object_list`. */
export type BlockId = string;

/**
 * A container's regions: each key a region (a `widget: 'blocks_layout'` field
 * name; a page's default region is `items`), each value its ordered block ids.
 */
export interface BlocksLayout {
  items?: BlockId[];
  [region: string]: BlockId[] | undefined;
}

export type BlocksDict = Record<BlockId, BlockData>;

/** Anything holding blocks in `blocks_layout` regions: a page, a container block, a `widget: 'object'` with a region in it. */
export interface Container {
  blocks?: BlocksDict;
  blocks_layout?: BlocksLayout;
}

/**
 * A block's template membership (`@template`). Read it through
 * `@volto-hydra/helpers/templateMembership.js` (`templateIdOf`, `slotOf`,
 * `isFixed`, …), never directly: where membership is kept is that module's business.
 */
export interface TemplateMembership {
  /** The template's path. plone.restapi serves it as a URL; `templateIdOf` gives the path. */
  '@id'?: string;
  /** Which use of the template on the page. */
  instance?: string;
  /** The slot the block sits in. A layout's main slot is `default`. */
  slot?: string;
  /** Placed by the template: can't be moved. */
  fixed?: boolean;
  /** The template's content, not the page's. */
  readOnly?: boolean;
}

/** Where a translated block's words came from. */
export interface TranslationRecord {
  /** The source block's search-text fingerprint when this was written (`sourceFingerprint`). */
  fingerprint?: string;
  by: 'manual' | 'machine';
}

/**
 * The keys every block may carry, whatever its type. Fields of the block's
 * own schema are `unknown` here: narrow them with {@link Block}.
 */
export interface BlockData<Type extends string = string> extends Container {
  '@type': Type;
  '@template'?: TemplateMembership;
  /** On a translation: the id of the block it was translated from. */
  '@canonical'?: string;
  '@translation'?: TranslationRecord;
  /**
   * Shown locked for a reason other than a template (a listing's expanded
   * items, a translation's source). In memory only, never stored. Ask
   * `isReadOnly` rather than reading it.
   */
  readOnly?: boolean;
  /** Which fields a link owns: `{ <link field>: [<fields pulled from it>] }`. */
  _pullFrom?: Record<string, string[]>;
  /** The block's words, written on save for the search index. */
  searchableText?: string;
  /** A block with variations: the chosen one. */
  variation?: string;
  [field: string]: unknown;
}

/**
 * A block of one type with its own fields typed:
 *
 * ```ts
 * type Teaser = Block<'teaser', { title?: string; href?: LinkValue }>;
 * ```
 */
export type Block<Type extends string = string, Fields extends object = {}> = BlockData<Type> & Fields;

/** A block as the template merge (and `staticBlocks` / `expandListingBlocks`) gives it back: with its id as `@uid`. */
export type ExpandedBlock<B extends BlockData = BlockData> = B & { '@uid': BlockId };

/**
 * The placeholder in a region nothing has filled yet. Every renderer has to
 * draw one (as a selectable empty space), in any container. Stripped on save,
 * except an empty slot in a template.
 */
export type EmptyBlock = BlockData<'empty'>;

/** Inka's own text block. */
export type SlateBlock = Block<'slate', { value?: SlateValue; plaintext?: string }>;

/**
 * A reference to an item, as a link field (`widget: 'object_browser'`,
 * `mode: 'link'`) stores it. An external address is `{ '@id': 'https://…', title }`.
 */
export interface LinkRef {
  '@id': string;
  title?: string;
  description?: string;
  '@type'?: string;
  [metadata: string]: unknown;
}

/**
 * What a link field holds. A single picker stores one reference; a multi
 * picker (`mode: 'multiple'`) a list. Content written before single pickers
 * stored one reference holds a list of one, so read it with `linkRefs`.
 */
export type LinkValue = LinkRef | LinkRef[] | null;

/** One scale of an image. */
export interface ImageScaleInfo {
  download: string;
  width: number;
  height: number;
}

/** An image field's scales, as Plone serves them in `image_scales[field][0]`. */
export interface ImageScale extends ImageScaleInfo {
  'content-type'?: string;
  filename?: string;
  size?: number;
  scales?: Record<string, ImageScaleInfo>;
}

export type ImageScales = Record<string, ImageScale[]>;

/** An image field's value (`widget: 'image'`): one reference with its scales inside. */
export interface ImageRef {
  '@id': string;
  image_field?: string;
  image_scales?: ImageScales;
  title?: string;
  [key: string]: unknown;
}

/**
 * A content item's own image field (an Image's `image`, a page's
 * `preview_image`), as plone.restapi serializes it. Not what a block's image
 * field holds: that's a reference ({@link ImageValue}).
 */
export interface ImageField {
  download: string;
  'content-type'?: string;
  filename?: string;
  width?: number;
  height?: number;
  size?: number;
  scales?: Record<string, { download: string; width?: number; height?: number }>;
  [key: string]: unknown;
}

/**
 * What a block's image field holds: one reference, a list (`return: 'multiple'`), or
 * a bare address (`return: 'string'`, with the scales beside it on the block).
 * While editing with `deferImageUploads`, a `blob:` URL. Read it with `getImageUrl`.
 */
export type ImageValue = ImageRef | ImageRef[] | string | null;

/** A catalog query criterion, Plone's `{ i, o, v }`. */
export interface QuerystringCriterion {
  /** The index. */
  i: string;
  /** The operation, e.g. `plone.app.querystring.operation.selection.any`. */
  o: string;
  v?: string | string[] | number | boolean | null;
}

/** A listing's `querystring`. */
export interface Querystring {
  query?: QuerystringCriterion[];
  sort_on?: string;
  sort_order?: 'ascending' | 'descending' | (string & {});
  sort_order_boolean?: boolean;
  b_size?: number | string;
  limit?: number | string;
  depth?: number | string;
}

/** A content item's place in a language's tree, as `@components.translations` lists them. */
export interface TranslationLink {
  '@id': string;
  language: string;
}

/**
 * A page, as the Plone REST API serves it and `onEditChange` hands it over.
 * Only what Inka relies on is typed; a content type's own fields are `unknown`.
 */
export interface PageData extends Container {
  '@id': string;
  '@type': string;
  UID?: string;
  id?: string;
  title?: string;
  description?: string;
  language?: string | { token: string; title?: string };
  review_state?: string | null;
  created?: string;
  modified?: string;
  effective?: string | null;
  preview_image?: ImageField | null;
  /** On an Image. */
  image?: ImageField | null;
  /** A page's preview image when it names an Image rather than holding one. */
  preview_image_link?: LinkRef | null;
  '@components'?: Record<string, unknown>;
  [field: string]: unknown;
}
