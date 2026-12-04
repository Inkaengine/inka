import { templateOf } from '@volto-hydra/helpers/templateMembership.js';
import { instanceOf, slotOf, templateIdOf } from '@volto-hydra/helpers/templateMembership.js';
/**
 * Where a moved block belongs afterwards.
 *
 * There were two moves and only one of them asked. MOVE_BLOCKS (drag and drop)
 * re-derived membership from the block's new neighbours; the chooser's ask-first
 * drop — convert and move in one update — moved the block and never recomputed,
 * so a block dropped into a template region through that path kept its source
 * membership, or none, and the region it landed in did not own it. One
 * implementation now, and these pin what it owes both callers.
 */
import { describe, test, expect, vi } from 'vitest';

// HydraSchemaContext.js is JSX inside a .js file — esbuild (vitest) can't parse
// it, and nothing here touches the live schema context. Same stub the pathmap
// tests use.
vi.mock('../context', () => ({
  getHydraSchemaContext: () => ({}),
  setHydraSchemaContext: () => () => {},
  getLiveBlockData: () => undefined,
}));

import { buildBlockPathMap, getContainerFieldConfig, insertBlockInContainer } from './blockPath.js';
import { applyMembershipWhereLanded } from './blockSync.js';

const intl = { formatMessage: (m) => m?.defaultMessage || m?.id || '' };
const blocksConfig = {
  _page: {
    id: '_page',
    schema: () => ({
      properties: { items: { widget: 'blocks_layout', allowedBlocks: ['slate'] } },
    }),
  },
  slate: { id: 'slate' },
};

// A page whose middle block belongs to a template instance, with `moved` sitting
// wherever the test puts it.
const pageWith = (items, moved) => ({
  '@type': 'Document',
  blocks: {
    top: { '@type': 'slate' },
    'tpl-a': { '@type': 'slate', '@template': { '@id': 't', instance: 'i1', slot: 'body' } },
    'tpl-b': { '@type': 'slate', '@template': { '@id': 't', instance: 'i1', slot: 'body' } },
    bottom: { '@type': 'slate' },
    moved,
  },
  blocks_layout: { items },
});

const run = (formData, options = {}) => {
  const map = buildBlockPathMap(formData, blocksConfig, intl);
  return applyMembershipWhereLanded(formData, map, 'moved', {
    blocksConfig,
    intl,
    ...options,
  });
};

describe('a moved block takes the membership of where it lands', () => {
  test('landing between two members of an instance joins it', () => {
    const before = pageWith(['top', 'tpl-a', 'moved', 'tpl-b', 'bottom'], {
      '@type': 'slate',
    });
    const after = run(before);
    expect(instanceOf(after.blocks.moved)).toBe('i1');
    expect(slotOf(after.blocks.moved)).toBe('body');
  });

  test('landing outside the instance sheds the membership it arrived with', () => {
    // Dragged OUT of the template: it must stop being template content, or it
    // would be saved back into the template from a page it no longer sits in.
    //
    // "Outside" means no template member ADJACENT to it — membership is derived
    // from the neighbours either side, so a block dropped immediately before a
    // member is still at the template's edge and joins it (the next test).
    const before = pageWith(['moved', 'top', 'tpl-a', 'tpl-b', 'bottom'], {
      '@type': 'slate',
      '@template': { '@id': 't', instance: 'i1', slot: 'body' },
    });
    const after = run(before);
    expect(instanceOf(after.blocks.moved)).toBeUndefined();
    expect(slotOf(after.blocks.moved)).toBeUndefined();
  });

  test('a FIXED member keeps its identity wherever it is dragged', () => {
    // fixed IS the template: a fixed member dragged within it stays itself.
    const before = pageWith(['top', 'moved', 'tpl-a', 'tpl-b', 'bottom'], {
      '@type': 'slate',
      '@template': { '@id': 't', instance: 'i1', slot: 'body', fixed: true },
    });
    const after = run(before);
    expect(instanceOf(after.blocks.moved)).toBe('i1');
    expect(templateOf(after.blocks.moved)?.fixed).toBe(true);
  });

  test('in template edit mode a move INSIDE the template keeps the slot', () => {
    // The author renames slots explicitly; dragging within the template is not
    // how you change one.
    const before = pageWith(['top', 'tpl-a', 'moved', 'tpl-b', 'bottom'], {
      '@type': 'slate',
      '@template': { '@id': 't', instance: 'i1', slot: 'aside' },
    });
    const after = run(before, { templateEditMode: ['i1'] });
    expect(slotOf(after.blocks.moved)).toBe('aside');
    expect(instanceOf(after.blocks.moved)).toBe('i1');
  });

  test('landing at the template\'s edge joins it — the neighbour decides', () => {
    // Immediately before a member: adjacent is inside. This is what makes
    // "add a block after this one" keep working inside a template.
    const before = pageWith(['top', 'moved', 'tpl-a', 'tpl-b', 'bottom'], {
      '@type': 'slate',
    });
    expect(instanceOf(run(before).blocks.moved)).toBe('i1');
  });

  test('in template edit mode a move OUT of the template still sheds it', () => {
    const before = pageWith(['moved', 'top', 'tpl-a', 'tpl-b', 'bottom'], {
      '@type': 'slate',
      '@template': { '@id': 't', instance: 'i1', slot: 'body' },
    });
    const after = run(before, { templateEditMode: ['i1'] });
    expect(instanceOf(after.blocks.moved)).toBeUndefined();
  });

  test('a block that neither arrives nor lands in a template gains nothing', () => {
    const before = pageWith(['top', 'moved', 'bottom', 'tpl-a', 'tpl-b'], {
      '@type': 'slate',
    });
    const moved = run(before).blocks.moved;
    expect(instanceOf(moved)).toBeUndefined();
    expect(templateIdOf(moved)).toBeUndefined();
    expect(slotOf(moved)).toBeUndefined();
  });
});

/**
 * A moved CONTAINER brings its children, and they belong where it lands too.
 *
 * A well-formed template carries templateId on EVERY block, nested ones included
 * (dropOrphanNested: the merge drops a nested block without one as malformed).
 * Membership was re-derived for the moved block alone, so a container dragged
 * from the page into a template arrived with children that had none: NSW's
 * footer, where a grid dragged into the unlocked footer became a menu column,
 * and committing saved the column with none of its links. A block ADDED into a
 * template never hit this — a new block has no children.
 */
describe("a moved container's children follow its membership", () => {
  const config = {
    ...blocksConfig,
    _page: {
      id: '_page',
      schema: () => ({
        properties: { items: { widget: 'blocks_layout', allowedBlocks: ['slate', 'grid'] } },
      }),
    },
    grid: {
      id: 'grid',
      blockSchema: {
        properties: { blocks_layout: { widget: 'blocks_layout', allowedBlocks: ['slate'] } },
      },
    },
  };
  const grid = (children, extra = {}) => ({
    '@type': 'grid',
    blocks: children,
    blocks_layout: { items: Object.keys(children) },
    ...extra,
  });
  const runWith = (formData, options = {}) =>
    applyMembershipWhereLanded(formData, buildBlockPathMap(formData, config, intl), 'moved', {
      blocksConfig: config,
      intl,
      ...options,
    });

  test('moved INTO a template instance, its children join it too', () => {
    const before = pageWith(['top', 'tpl-a', 'moved', 'tpl-b', 'bottom'], grid({
      c1: { '@type': 'slate' },
      c2: { '@type': 'slate' },
    }));
    const after = runWith(before);
    const joined = after.blocks.moved;
    expect(instanceOf(joined)).toBe('i1');
    for (const id of ['c1', 'c2']) {
      expect(joined.blocks[id], id).toMatchObject({
        '@template': { '@id': templateIdOf(joined), instance: 'i1' },
      });
    }
  });

  // Every block of a template has a slot, nested ones too: the children take
  // the container's. No slot is made up from a region; the merge fills the
  // container's region from the page's copy of it (inka#708).
  test("its children take the container's slot", () => {
    const before = pageWith(['top', 'tpl-a', 'moved', 'tpl-b', 'bottom'], grid({
      c1: { '@type': 'slate' },
      c2: { '@type': 'slate' },
    }));
    const joined = runWith(before).blocks.moved;
    expect(slotOf(joined)).toBeTruthy();
    expect([slotOf(joined.blocks.c1), slotOf(joined.blocks.c2)]).toEqual([slotOf(joined), slotOf(joined)]);
  });

  test('moved OUT of a template instance, its children leave it too', () => {
    const before = pageWith(['moved', 'top', 'tpl-a', 'tpl-b', 'bottom'], grid(
      { c1: { '@type': 'slate', '@template': { '@id': 't', instance: 'i1' } } },
      { '@template': { '@id': 't', instance: 'i1', slot: 'body' } },
    ));
    const after = runWith(before);
    expect(instanceOf(after.blocks.moved)).toBeUndefined();
    expect(instanceOf(after.blocks.moved.blocks.c1)).toBeUndefined();
    expect(templateIdOf(after.blocks.moved.blocks.c1)).toBeUndefined();
  });
});

// ADDING goes through the same rule as moving and pasting: the insert only
// inserts, and applyMembershipWhereLanded gives the new block (no membership of
// its own) the membership of where it landed.
describe('an added block takes the membership of where it landed', () => {
  const cfg = {
    _page: { id: '_page', schema: () => ({ properties: { items: { widget: 'blocks_layout' } } }) },
    column: { id: 'column', schema: () => ({ properties: { items: { widget: 'blocks_layout', allowedBlocks: ['slate'] } } }) },
    slate: { id: 'slate' },
  };
  const add = (form, afterId) => {
    const map = buildBlockPathMap(form, cfg, intl);
    const cc = getContainerFieldConfig(afterId, map, form, cfg, intl);
    const inserted = insertBlockInContainer(form, map, afterId, 'b', { '@type': 'slate' }, cc, 'after');
    return applyMembershipWhereLanded(inserted, buildBlockPathMap(inserted, cfg, intl), 'b', {
      blocksConfig: cfg,
      intl,
      insertAfter: true,
      source: {},
    }).blocks.col1;
  };
  const column = (a) => ({
    '@type': 'Document',
    blocks: {
      col1: {
        '@type': 'column',
        '@template': { fixed: true, readOnly: true, '@id': 'resolveuid/x', instance: 'inst-1', slot: 'col1' },
        blocks: { a: { '@type': 'slate', ...a, '@template': { '@id': 'resolveuid/x', instance: 'inst-1', slot: 'a', ...a?.['@template'] } } },
        blocks_layout: { items: ['a'] },
      },
    },
    blocks_layout: { items: ['col1'] },
  });

  test("beside a slot member: it joins that slot, in the member's instance", () => {
    const col = add(column({}), 'a');
    expect(col.blocks_layout.items).toEqual(['a', 'b']);
    expect(col.blocks.b).toMatchObject({ '@template': { '@id': 'resolveuid/x', instance: 'inst-1', slot: 'a', fixed: false } });
  });

  test('beside a fixed block, no slot facing the gap: a fresh slot, fixed and readOnly like it', () => {
    const col = add(column({ '@template': { fixed: true, readOnly: true } }), 'a');
    expect(col.blocks.b).toMatchObject({
      '@template': { '@id': 'resolveuid/x', instance: 'inst-1', slot: 'slate-1', fixed: true, readOnly: true },
    });
  });
});
