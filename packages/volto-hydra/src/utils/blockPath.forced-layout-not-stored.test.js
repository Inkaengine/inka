import { templateIdOf } from '@volto-hydra/helpers/templateMembership.js';
/**
 * A region forced to one layout is not saved with the page while all it holds
 * is that layout's locked content.
 *
 * Every renderer applies a forced layout (`allowedLayouts` naming one template)
 * from the template itself, to a region that holds nothing: the stored page
 * needs no copy of it. Yet opening a page merges the layout in, and the save
 * wrote that merge back: a page opened and saved with no change came back with
 * the whole footer copied into it, which a site that keeps its content in git
 * then sees as an edit to that page.
 *
 * A copy is dropped only while it is wholly the layout's `fixed` + `readOnly`
 * blocks. A region holding anything the page owns (a block of its own, a slot
 * it filled, a fixed block it may edit) is saved as before.
 */
import { describe, test, expect, vi } from 'vitest';

vi.mock('../context', () => ({
  getHydraSchemaContext: () => ({}),
  setHydraSchemaContext: () => () => {},
  getLiveBlockData: () => undefined,
  HydraSchemaProvider: ({ children }) => children,
}));
import { mergeTemplatesIntoPage } from '@volto-hydra/helpers/mergeTemplates.js';
import {
  ensureAllContainersHaveBlocks,
  stripEmptyBlocks,
  stripForcedLayoutCopies,
} from './blockPath.js';

const intl = { formatMessage: (m) => m?.defaultMessage || m?.id || '' };
const FOOTER = '/templates/footer-layout';

const blocksConfig = {
  _page: {
    id: '_page',
    schema: () => ({
      properties: {
        items: {
          widget: 'blocks_layout',
          allowedBlocks: ['slate'],
          defaultBlockType: 'slate',
        },
        footer: {
          widget: 'blocks_layout',
          allowedLayouts: [FOOTER],
          allowedBlocks: ['columns', 'slate'],
        },
      },
    }),
  },
  slate: { id: 'slate', blockSchema: { properties: {} } },
  columns: {
    id: 'columns',
    blockSchema: {
      properties: {
        cols: {
          widget: 'blocks_layout',
          allowedBlocks: ['slate'],
          defaultBlockType: 'slate',
        },
      },
    },
  },
};

const text = (words) => [{ type: 'p', children: [{ text: words }] }];

/** The footer: columns holding a heading, both locked unless `editable`. */
const footer = ({ editable = false } = {}) => ({
  '@id': FOOTER,
  '@type': 'Template',
  blocks: {
    cols: {
      '@type': 'columns',
      '@template': { slot: 'cols', '@id': FOOTER, fixed: true, readOnly: true },
      blocks: {
        legal: {
          '@type': 'slate',
          '@template': { slot: 'legal', '@id': FOOTER, fixed: true, readOnly: !editable },
          value: text('Legal'),
        },
      },
      blocks_layout: { cols: ['legal'] },
    },
  },
  blocks_layout: { items: ['cols'] },
});

function counter() {
  let n = 0;
  return () => `id-${(n += 1)}`;
}

/** A page as stored, opened in the editor, then made ready to save as Form does. */
async function openAndSave(page, template = footer()) {
  const uuid = counter();
  const { merged } = await mergeTemplatesIntoPage(page, {
    loadTemplate: async () => template,
    pageBlocksFields: { items: {}, footer: { allowedLayouts: [FOOTER] } },
    uuidGenerator: uuid,
    blocksConfig,
    intl,
  });
  const opened = ensureAllContainersHaveBlocks(merged, blocksConfig, intl, uuid);
  expect(opened.blocks_layout.footer.length).toBeGreaterThan(0);
  return stripForcedLayoutCopies(
    stripEmptyBlocks(opened, blocksConfig, intl),
    blocksConfig,
    intl,
  );
}

const storedPage = (extra = {}) => ({
  '@id': '/a-page',
  '@type': 'Document',
  blocks: { a: { '@type': 'slate', value: text('Body') } },
  blocks_layout: { items: ['a'], footer: [] },
  ...extra,
});

const footerBlocks = (page) =>
  Object.values(page.blocks).filter((b) => templateIdOf(b) === FOOTER);

describe('a region forced to one layout', () => {
  test('is saved empty when it holds only the layout locked', async () => {
    const saved = await openAndSave(storedPage());
    expect(saved.blocks_layout.footer).toEqual([]);
    expect(footerBlocks(saved)).toEqual([]);
    // The page's own content is untouched.
    expect(saved.blocks_layout.items).toEqual(['a']);
    expect(saved.blocks.a.value).toEqual(text('Body'));
  });

  test('a copy saved before is dropped by the next save', async () => {
    const first = await openAndSave(storedPage());
    // As a page saved before this held it: the merged footer, stored.
    const uuid = counter();
    const { merged } = await mergeTemplatesIntoPage(first, {
      loadTemplate: async () => footer(),
      pageBlocksFields: { items: {}, footer: { allowedLayouts: [FOOTER] } },
      uuidGenerator: uuid,
      blocksConfig,
      intl,
    });
    const resaved = await openAndSave(merged);
    expect(resaved.blocks_layout.footer).toEqual([]);
    expect(footerBlocks(resaved)).toEqual([]);
  });

  test('opened again, the layout is back from the template', async () => {
    const saved = await openAndSave(storedPage());
    const { merged } = await mergeTemplatesIntoPage(saved, {
      loadTemplate: async () => footer(),
      pageBlocksFields: { items: {}, footer: { allowedLayouts: [FOOTER] } },
      uuidGenerator: counter(),
      blocksConfig,
      intl,
    });
    const [cols] = merged.blocks_layout.footer.map((id) => merged.blocks[id]);
    expect(cols['@type']).toBe('columns');
    const [legal] = cols.blocks_layout.cols.map((id) => cols.blocks[id]);
    expect(legal.value).toEqual(text('Legal'));
  });

  test('is kept when the layout holds a block the page may edit', async () => {
    const saved = await openAndSave(storedPage(), footer({ editable: true }));
    expect(saved.blocks_layout.footer).toHaveLength(1);
    expect(footerBlocks(saved)).toHaveLength(1);
  });
});
