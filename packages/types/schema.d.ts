/**
 * Block schemas: the JSON-schema-style definitions Volto's forms read, with
 * the keys Inka adds for regions, links, images and its own widgets.
 */
import type { BlockData } from './content';
import type { FieldRule, FieldRuleObject } from './field-rules';

/**
 * A field's DATA type. Not its editor: `{ type: 'textarea' }` is not a
 * textarea, and the bridge silently won't make it editable. Name the editor in `widget`.
 */
export type FieldDataType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'date' | 'datetime';

/** Widgets Inka registers or replaces, and the Volto ones its docs use. Any widget in Volto's registry works. */
export type WidgetName =
  // Inka's regions (replacing Volto's own)
  | 'blocks_layout'
  | 'object_list'
  | 'object'
  // Inka's own
  | 'blockTypeSelect'
  | 'schemaFieldSelect'
  | 'vocabularySelect'
  | 'blockPicker'
  | 'querystringSelect'
  | 'field_mapping'
  // Volto's
  | 'slate'
  | 'textarea'
  | 'text'
  | 'url'
  | 'email'
  | 'password'
  | 'number'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'date'
  | 'datetime'
  | 'select'
  | 'array'
  | 'token'
  | 'buttons'
  | 'align'
  | 'size'
  | 'color_picker'
  | 'image'
  | 'object_browser'
  | 'querystring'
  | 'query_sort_on'
  | 'select_querystring_field'
  | 'hidden'
  | (string & {});

/** A choice: `[value, label]`. */
export type Choice = [value: string, label: string];

/** Search-text and translation hints on a field. */
export interface MultilingualOptions {
  /** A token rather than words (a width, an anchor): left out of search text and translation. */
  language_independent?: boolean;
  /** For a list of words that are values too (a form's options): the object list a translation's labels go in. */
  labels?: string;
  /** The field turned on to use those labels. */
  switch?: string;
}

/** Slate style rules a region (or slate field) applies to the rich text inside it. Deny accumulates, allow replaces. */
export interface SlateStyleRules {
  /** Element types allowed (block formats and inline ones; a link is `a`). Unset allows all. */
  allowedStyles?: string[] | null;
  disallowedStyles?: string[];
  allowedMarks?: string[] | null;
  disallowedMarks?: string[];
}

/** One field of a schema. Most keys are Volto's; the region keys are Inka's. */
export interface FieldDef extends SlateStyleRules {
  title?: string;
  description?: string;
  type?: FieldDataType;
  widget?: WidgetName;
  default?: unknown;
  placeholder?: string;
  /** Volto's choice field. */
  factory?: 'Choice' | 'Multiple Choice' | (string & {});
  choices?: Choice[];
  /** A vocabulary to pick terms from, e.g. `{ '@id': 'plone.app.vocabularies.Keywords' }`. */
  vocabulary?: { '@id': string };
  noValueOption?: boolean;
  /** Item schema for Volto's `array` and list widgets. */
  items?: { choices?: Choice[]; [key: string]: unknown };
  minimum?: number;
  maximum?: number;
  isMulti?: boolean;
  /**
   * Link and image pickers: `'link'` and `'image'` pick one reference, `'multiple'` a list.
   * `'hidden'` hides the field in the sidebar.
   */
  mode?: 'link' | 'image' | 'multiple' | 'hidden' | (string & {});
  allowExternals?: boolean;
  /** Override what a picker stores. `'string'`: a bare address, scales beside it on the block. */
  return?: 'single' | 'multiple' | 'string';
  /** The metadata a link field keeps of its target. */
  selectedItemAttrs?: string[];
  /** `widget: 'buttons'`: the values offered. */
  actions?: string[];
  /** `widget: 'buttons'`: each value's `[icon, label]`. */
  actionsInfoMap?: Record<string, [icon: string, label: string]>;
  /** An optional part of the page: on the canvas only when it has a value; the eye button reveals it to fill in. */
  optionalOnCanvas?: boolean;
  multilingual_options?: MultilingualOptions;

  // Regions: `widget: 'blocks_layout'` and `widget: 'object_list'`.
  /** The block types this region accepts. */
  allowedBlocks?: string[];
  /** What fills the region when it's emptied: a type, or `'empty'` to leave it empty until an author adds something. */
  defaultBlockType?: string;
  maxLength?: number;
  /** Templates offered in the BlockChooser's Templates group. */
  allowedTemplates?: string[];
  /** Layouts offered (and the first forced on a region that chose none). `null` offers "no layout". */
  allowedLayouts?: Array<string | null>;
  /** Names a sibling field whose value is every child's type. */
  itemTypeField?: string;

  // `widget: 'object_list'`
  /** The field each item's id is kept in (`@id`, `key`, `field_id`, …). Required for a region; none is assumed. */
  idField?: string;
  /** Typed items: the field each item's type is kept in (default `@type`). */
  typeField?: string;
  /** The item schema (`object_list`), or the nested fields (`object`). */
  schema?: BlockSchema;
  /** `false`: a plain list of objects edited in the sidebar, not sub-blocks on the canvas. */
  subBlocks?: boolean;
  addMode?: 'table';
  /** Typed items: picks an item's type by position. A rule whose `set` is a type name. */
  typeRule?: FieldRuleObject[];

  // Inka's own widgets.
  /** `vocabularySelect`: only vocabularies whose name matches this expression. */
  vocabularyFilter?: string;
  /** `blockPicker`: where to look. */
  scope?: 'siblings' | '..' | (string & {});
  /** `blockPicker`: only blocks before this one. */
  direction?: 'before';
  /** `blockPicker`: the types offered. */
  blockTypes?: string[];
  /** `blockPicker`: the field of the chosen block to store. */
  valueField?: string;
  /** `blockPicker`: the field a candidate is named by. */
  labelField?: string;
  /** `querystringSelect`: which indexes are offered. */
  indexes?: 'sortable' | 'all';
  /** `querystringSelect` (and Volto's selects): store a list. */
  multiple?: boolean;
  /** `querystringSelect`: the "none" entry's words. */
  emptyLabel?: string;
  /** `blockTypeSelect`: which sub-blocks field's `allowedBlocks` to offer (`'..'`: the parent's). */
  blocksField?: string;
  /** `blockTypeSelect`: only types whose `fieldMappings` accept this source, usually `@default`. */
  filterConvertibleFrom?: string;
  /** `field_mapping`: the source fields offered, with the kind of value each holds. */
  sourceFields?: Record<string, { title: string; type: 'string' | 'image' | 'date' | 'array' | 'boolean' }>;

  /** Volto widgets take options of their own. */
  [option: string]: unknown;
}

/** A region kept in the parent's `blocks`/`blocks_layout`. Its name is the region key. */
export interface BlocksLayoutField extends FieldDef {
  widget: 'blocks_layout';
  /** The children it starts with, and is refilled with: each a block's data without an id. */
  default?: Array<Partial<BlockData> & { '@type': string }>;
}

/** A region (or plain list) stored inline as an array on the field. */
export interface ObjectListField extends FieldDef {
  widget: 'object_list';
  default?: Array<Record<string, unknown>>;
}

/** Sub-fields grouped under one key; regions inside it nest inside it. */
export interface ObjectField extends FieldDef {
  widget: 'object';
  schema: BlockSchema;
}

export interface Fieldset {
  id: string;
  title: string;
  fields: string[];
  required?: string[];
}

export interface BlockSchema {
  /** For an `object_list` item schema: names the sidebar's "Add …" button. */
  title?: string;
  fieldsets?: Fieldset[];
  properties: Record<string, FieldDef>;
  required?: string[];
}

/** A block config's `schemaEnhancer`. Rules go here, never inside `blockSchema`. */
export interface SchemaEnhancerRecipe {
  fieldRules?: Record<string, FieldRule>;
  inheritSchemaFrom?: InheritSchemaFrom;
  [recipe: string]: unknown;
}

/** Parent-controlled child fields (synchronised containers, listings). */
export interface InheritSchemaFrom {
  /** The sibling field naming the child type, where there is no blocks field to put `itemTypeField` on (listings). */
  typeField?: string;
  /** Where a per-block `fieldMapping` is stored. Needed for the FieldMappingWidget. */
  mappingField?: string;
  /** `{ childType: [fields the parent claims] }`. Replaces the `@default` fallback for that type. */
  parentControlled?: Record<string, string[]>;
  /** Prefix of the inherited fields on the parent (default `itemDefaults`). */
  defaultsField?: string;
}
