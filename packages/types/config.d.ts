/**
 * The config a frontend gives `initBridge`: its page regions, its blocks and
 * other editor settings. It travels to the editor by postMessage, so it must
 * be plain data: functions are lost (strip them before sending).
 */
import type { BlockData } from './content';
import type { BlockSchema, FieldDef, SchemaEnhancerRecipe, SlateStyleRules } from './schema';

/** How a mapped value is converted. */
export type ConversionType =
  | 'string'
  | 'textarea'
  | 'slate'
  | 'link'
  | 'links'
  | 'image_link'
  | 'image'
  | 'array'
  | 'boolean';

/** The catalog fields every Plone site has: the keys of a `@default` mapping, besides a site's own `sourceFields`. */
export type CatalogField =
  | 'getURL'
  | 'title'
  | 'description'
  | 'image'
  | 'hasPreviewImage'
  | 'Subject'
  | 'created'
  | 'modified'
  | 'effective'
  | 'expires'
  | 'start'
  | 'end';

/** A destination field, or the field and the conversion its widget wouldn't call for. */
export type MappingTarget = string | { field: string; type: ConversionType };

export type FieldMapping = Record<string, MappingTarget>;

/**
 * How to build this block from another (`fieldMappings[sourceType]`), from a
 * content item (`@default`), from the item its link points at (`@target`) or
 * from a pasted element (`@img`). Keys are the source's fields, values this block's.
 */
export interface FieldMappings {
  '@default'?: Partial<Record<CatalogField, MappingTarget>> & FieldMapping;
  '@target'?: FieldMapping & { '@source'?: string };
  '@img'?: FieldMapping;
  [sourceType: string]: FieldMapping | undefined;
}

/** A rendering of a block, picked in the sidebar. */
export interface BlockVariation {
  id: string;
  title: string;
  isDefault?: boolean;
  [key: string]: unknown;
}

/** A filled-in block shown to AI agents. */
export interface BlockExample {
  title: string;
  block: BlockData;
}

/**
 * One block type. Extend it for keys your frontend reads from its own config
 * (strip any functions before `initBridge`):
 *
 * ```ts
 * declare module '@inka/types' {
 *   interface BlockConfig { isFullWidth?: boolean }
 * }
 * ```
 */
export interface BlockConfig {
  /** The type's name, the same as its key. */
  id?: string;
  /** The chooser's name for it. Required: a block without one stops the editor loading. */
  title: string;
  /** The chooser group, e.g. `common`. Required. */
  group: string;
  /** A data URL or SVG markup. */
  icon?: string;
  /** What it's for: the sidebar's intro and the chooser's tooltip. May hold markdown links. */
  description?: string;
  /** How to use it, for an AI agent. */
  guidance?: string;
  examples?: BlockExample[];
  /** `true` keeps it out of the chooser (a child-only type). */
  restricted?: boolean;
  mostUsed?: boolean;
  /** Default `true`: the sidebar shows only the schema form. */
  disableCustomSidebarEditForm?: boolean;
  /** Required. A block with no fields sends `{ properties: {} }`. */
  blockSchema: BlockSchema;
  /** The types its regions take, where a region's own field doesn't say. */
  allowedBlocks?: string[];
  /** Types that may not be anywhere inside it, at any depth (add, drop and the type picker all refuse them). */
  disallowDescendantBlocks?: string[];
  /** `'table'`: its first object_list's items are rows of cells, so columns can be added like rows. */
  addMode?: 'table';
  schemaEnhancer?: SchemaEnhancerRecipe;
  fieldMappings?: FieldMappings;
  /** The fields its search text is read from, in order. Default: the text fields, in schema order. */
  searchableFields?: string[];
  variations?: BlockVariation[];
}

/**
 * An entry for a block Inka declares itself (`slate`): rules to add to it,
 * never a definition.
 */
export interface BlockRules {
  schemaEnhancer: SchemaEnhancerRecipe;
  title?: never;
  blockSchema?: never;
}

export type BlocksConfig = Record<string, BlockConfig | BlockRules>;

/** One of a page's blocks fields: a region in the page's `blocks_layout`. */
export interface PageRegion extends SlateStyleRules {
  title?: string;
  widget?: 'blocks_layout';
  allowedBlocks?: string[];
  allowedTemplates?: string[];
  /**
   * Offered in the Layout picker; the first is forced on a page that chose
   * none. `null` offers "no layout" (first, nothing is forced).
   */
  allowedLayouts?: Array<string | null>;
  maxLength?: number;
  defaultBlockType?: string;
  default?: FieldDef['default'];
}

export interface PageConfig {
  schema: {
    properties: Record<string, PageRegion>;
  };
}

/** A paragraph format in the format dropdown. */
export interface SlateBlockFormat {
  type: string;
  label: string;
  icon?: string;
}

/** A style in the style menu: a paragraph style (stored as `styleName`) or a text style. */
export interface SlateStyle {
  cssClass: string;
  label: string;
  icon?: string;
}

export interface SlateSettings {
  /** Replaces volto-slate's whole format dropdown. */
  blockFormats?: SlateBlockFormat[];
  styleMenu?: {
    blockStyles?: SlateStyle[];
    inlineStyles?: SlateStyle[];
  };
  toolbarButtons?: string[];
  [key: string]: unknown;
}

export interface BlockGroup {
  id: string;
  title: string;
}

/** Other editor settings, passed through to Volto's config. */
export interface VoltoConfig {
  blocks?: {
    /** Types a page must keep. */
    requiredBlocks?: string[];
    groupBlocksOrder?: BlockGroup[];
    [key: string]: unknown;
  };
  settings?: {
    slate?: SlateSettings;
    /** Hold new images until the page is saved. See "Uploading images on Save". */
    deferImageUploads?: boolean;
    /** What a block's `searchableText` is written as. */
    searchableTextFormat?: 'text' | 'html';
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** A frontend's editor config: what `initBridge` sends to the editor. */
export interface InkaConfig {
  page?: PageConfig;
  blocks?: BlocksConfig;
  voltoConfig?: VoltoConfig;
}
