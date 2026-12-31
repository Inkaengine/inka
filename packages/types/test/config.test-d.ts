// Compile-time tests: the frontend guide's examples must type-check, and the
// mistakes it warns about must not. Run with `pnpm --filter @inka/types test`.
import type { BlockConfig, BlockSchema, BlocksConfig, FieldRules, InkaConfig } from '@inka/types';

// custom-blocks.md, "Defining a custom block"
export const slider: InkaConfig = {
  page: {
    schema: {
      properties: {
        items: { widget: 'blocks_layout', title: 'Content', allowedBlocks: ['slate', 'image', 'slider'] },
        header: { widget: 'blocks_layout', title: 'Header', allowedBlocks: ['slate'], maxLength: 3 },
        announcement: {
          title: 'Announcement',
          widget: 'blocks_layout',
          allowedLayouts: ['/templates/site-announcement'],
          allowedBlocks: ['globalAlert'],
          defaultBlockType: 'empty',
          disallowedStyles: ['.nsw-small', 'sub'],
        },
      },
    },
  },
  blocks: {
    slider: {
      id: 'slider',
      title: 'Slider',
      icon: 'data:...',
      group: 'common',
      restricted: false,
      mostUsed: true,
      disableCustomSidebarEditForm: false,
      blockSchema: {
        properties: {
          slider_timing: { title: 'Delay', widget: 'float' },
          slides: { title: 'Slides', widget: 'blocks_layout', allowedBlocks: ['slide', 'picture'], defaultBlockType: 'slide' },
        },
      },
    },
    slide: {
      id: 'slide',
      title: 'Slide',
      group: 'common',
      restricted: true,
      blockSchema: {
        properties: {
          url: { title: 'Link', widget: 'object_browser', mode: 'link', allowExternals: true },
          title: { title: 'Title' },
          image: { title: 'Image', widget: 'image' },
          description: { title: 'Description', widget: 'slate' },
        },
      },
    },
    // Rules added to Inka's own text block.
    slate: {
      schemaEnhancer: {
        fieldRules: {
          value: { when: { 'value@styles': { contains: 'h5' } }, warning: 'Use Heading 4 or above.' },
        },
      },
    },
  },
  voltoConfig: {
    blocks: { requiredBlocks: ['title'], groupBlocksOrder: [{ id: 'text', title: 'Text' }] },
    settings: {
      deferImageUploads: true,
      searchableTextFormat: 'html',
      slate: {
        blockFormats: [{ type: 'h2', label: 'Heading 2' }],
        styleMenu: { blockStyles: [{ cssClass: 'nsw-small', label: 'Small' }], inlineStyles: [] },
      },
    },
  },
};

// custom-blocks.md, "Schema Enhancers" and the rules after it.
export const rules: FieldRules = {
  advancedOptions: { when: { mode: 'advanced' }, else: false },
  maxItems: { when: { maxItems: { isSet: true, lt: { field: 'minItems' } } }, error: 'The maximum is below the minimum.' },
  image: [
    {
      when: { 'image_scales.image.0.content-type': { isNot: 'image/svg+xml' } },
      error: 'A pictogram must be an SVG.',
    },
    {
      when: { 'image_scales.image.0.width': { gt: { field: 'image_scales.image.0.height', times: 1.1 } } },
      warning: 'A pictogram is drawn square.',
    },
  ],
  year: { when: { title: { regex: { pattern: '\\b20\\d\\d\\b', flags: 'i' } } }, else: false },
  media: { when: { elements: { containsAny: ['image', 'video'] } }, else: false },
  value: [
    { when: { 'value@styles': { contains: 'h3' }, '@stylesBefore': { firstOf: ['h2', 'h3', 'h4'], isSet: false } }, warning: '…' },
  ],
  blocks: [
    { when: { '../../headerMode': { oneOf: ['row', 'both'] }, '../@index': { lt: 1 } }, set: { maxLength: 1 } },
    false,
  ],
  columnCount: { when: { count: { gte: 2 } }, else: { mode: 'hidden' } },
};

// container-blocks.md: object_list, typed items, object, typeRule, synced types.
export const containers: BlockSchema = {
  properties: {
    slides: {
      title: 'Slides',
      widget: 'object_list',
      idField: '@id',
      schema: { properties: { title: { title: 'Title' }, image: { title: 'Image', widget: 'image' } } },
    },
    facets: { title: 'Facets', widget: 'object_list', allowedBlocks: ['checkboxFacet', 'selectFacet'], typeField: 'type', defaultBlockType: 'checkboxFacet' },
    table: {
      widget: 'object',
      schema: { properties: { rows: { widget: 'object_list', idField: 'key', addMode: 'table' } } },
    },
    cells: {
      widget: 'object_list',
      typeField: '@type',
      allowedBlocks: ['tableCell', 'tableHeaderCell'],
      typeRule: [{ when: { '@index': { lt: 1 } }, set: 'tableHeaderCell' }, { set: 'tableCell' }],
    },
    items: { widget: 'blocks_layout', itemTypeField: 'variation', allowedBlocks: ['teaser', 'picture'] },
    variation: { widget: 'blockTypeSelect', filterConvertibleFrom: '@default', default: 'teaser' },
    results: {
      widget: 'blocks_layout',
      allowedBlocks: ['listing'],
      default: [{ '@type': 'listing', querystring: { query: [{ i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/' }] } }],
    },
    sortOnOptions: { title: 'Sort-by options', type: 'array', widget: 'querystringSelect', indexes: 'sortable', multiple: true },
  },
};

// fieldMappings and the listing recipe.
export const teaser: BlockConfig = {
  title: 'Teaser',
  group: 'common',
  blockSchema: { properties: {} },
  fieldMappings: {
    '@default': { getURL: 'href', title: 'title', image: 'preview_image', Subject: { field: 'title', type: 'string' } },
    '@target': { '@source': 'href', title: 'title' },
    '@img': { src: 'url', alt: 'alt' },
    picture: { href: 'href', alt: 'title' },
  },
  schemaEnhancer: {
    inheritSchemaFrom: { typeField: 'variation', mappingField: 'fieldMapping', parentControlled: { teaser: ['head_title'] } },
  },
  searchableFields: ['title', 'description'],
};

// The mistakes the guide warns about.
export const mistakes: BlocksConfig = {
  // @ts-expect-error a block needs a title (the editor refuses to load without one)
  noTitle: { group: 'common', blockSchema: { properties: {} } },
  // @ts-expect-error a block needs a blockSchema
  noSchema: { title: 'No schema', group: 'common' },
  wrongType: {
    title: 'Wrong type',
    group: 'common',
    // @ts-expect-error `type` is the data type; a widget name belongs in `widget`
    blockSchema: { properties: { body: { title: 'Body', type: 'textarea' } } },
  },
  badRule: {
    title: 'Bad rule',
    group: 'common',
    blockSchema: { properties: {} },
    // @ts-expect-error `else` hides (false) or redefines; `true` means nothing
    schemaEnhancer: { fieldRules: { a: { when: { b: 1 }, else: true } } },
  },
  badMapping: {
    title: 'Bad mapping',
    group: 'common',
    blockSchema: { properties: {} },
    // @ts-expect-error not a conversion Inka has
    fieldMappings: { '@default': { title: { field: 'title', type: 'html' } } },
  },
};
