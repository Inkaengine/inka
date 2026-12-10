import { slotOf } from './templateMembership.js';
/**
 * inka#705 case 3: a commit ("Change on all pages") moved a layout template's
 * `default` slot into a sidebar the layout doesn't draw, so every page using it
 * showed no content.
 *
 * In the merge, a template block that is neither fixed nor slotted counts as
 * the `default` slot. An editor's `empty` placeholder in a region the page
 * stores before `main` was taken for it, and the slot moved there. A
 * placeholder is not page content, and where a slot lands must not depend on
 * the order the page happens to store its regions in.
 */
import { describe, test, expect } from 'vitest';
import { mergeInstanceIntoTemplate } from './mergeTemplates.js';

const T = '/templates/plain';
const I = 'instance-1';
const member = { '@template': { '@id': T, instance: I } };

const template = {
  '@id': T,
  blocks: {
    layout: {
      '@type': 'contentLayout', '@template': { '@id': T, slot: 'layout', fixed: true, readOnly: true }, blocks: {
        title: { '@type': 'title', '@template': { '@id': T, slot: 'hero', fixed: true, readOnly: true } },
        body: { '@type': 'slate', '@template': { '@id': T, slot: 'default' }, value: [{ type: 'p', children: [{ text: 'Slot' }] }] },
      },
      blocks_layout: { hero: ['title'], main: ['body'], leftSidebar: [], rightSidebar: [] },
    },
  },
  blocks_layout: { items: ['layout'] },
};

/** The page's instance, its regions stored in `order`, with `inLeft` in its left sidebar. */
const pageWith = (order, inLeft) => {
  const regions = { hero: ['t'], main: ['c'], leftSidebar: inLeft ? ['e'] : [], rightSidebar: [] };
  return {
    blocks: {
      layout: {
        '@type': 'contentLayout',
        ...member,
        blocks: {
          t: { '@type': 'title', ...member, '@template': { ...member['@template'], slot: 'hero', fixed: true, readOnly: true } },
          c: { '@type': 'slate', ...member, value: [{ type: 'p', children: [{ text: 'Page text' }] }], '@template': { ...member['@template'], slot: 'default' } },
          ...(inLeft && { e: inLeft }),
        },
        blocks_layout: Object.fromEntries(order.map((region) => [region, regions[region]])),
        '@template': { ...member['@template'], slot: 'layout', fixed: true, readOnly: true },
      },
    },
    blocks_layout: { items: ['layout'] },
  };
};

const commit = async (page) => {
  let n = 0;
  const { merged } = await mergeInstanceIntoTemplate(template, page, I, { idFieldMap: {}, uuidGenerator: () => `u${++n}` });
  const layout = Object.values(merged.blocks).find((b) => b['@type'] === 'contentLayout');
  const typesIn = (region) => (layout.blocks_layout[region] || []).map((id) => layout.blocks[id]['@type']);
  return { hero: typesIn('hero'), main: typesIn('main'), leftSidebar: typesIn('leftSidebar') };
};

const SIDEBAR_FIRST = ['hero', 'leftSidebar', 'main', 'rightSidebar'];
const MAIN_FIRST = ['hero', 'main', 'leftSidebar', 'rightSidebar'];

describe('a commit leaves a slot where the template has it', () => {
  test('a slot-less placeholder in a region stored before main does not take the default slot', async () => {
    const placeholder = { '@type': 'empty', '@template': { ...member['@template'], fixed: false } };
    expect(await commit(pageWith(SIDEBAR_FIRST, placeholder))).toEqual({ hero: ['title'], main: ['slate'], leftSidebar: [] });
  });

  test('nor does one marked as the default slot', async () => {
    const placeholder = { '@type': 'empty', ...member, '@template': { ...member['@template'], slot: 'default', fixed: false } };
    expect(await commit(pageWith(SIDEBAR_FIRST, placeholder))).toEqual({ hero: ['title'], main: ['slate'], leftSidebar: [] });
  });

  test('the order the page stores its regions in decides nothing', async () => {
    const placeholder = { '@type': 'empty', '@template': { ...member['@template'], fixed: false } };
    expect(await commit(pageWith(SIDEBAR_FIRST, placeholder))).toEqual(await commit(pageWith(MAIN_FIRST, placeholder)));
  });
});

/**
 * A template keeps a slot that is empty (inka#708): an `empty` naming the slot
 * is the slot, and a commit stores it. Pages never store one; templates do, so
 * a slot nobody has filled yet (a hero's links) still has its place, and a slot
 * an author emptied is still there for every page using the template.
 */
describe('a commit keeps a slot that is empty', () => {
  const emptied = (slotId) => ({ '@type': 'empty', ...member, '@template': { ...member['@template'], slot: slotId, fixed: false } });

  // A slot's contents are the page's, never the template's: the template's own
  // block for the slot stays as it was, and the slot with it.
  test('a slot a page has emptied stays in the template, where it was', async () => {
    const page = pageWith(MAIN_FIRST);
    const layout = page.blocks.layout;
    delete layout.blocks.c;
    layout.blocks.e = emptied('default');
    layout.blocks_layout.main = ['e'];
    let n = 0;
    const { merged } = await mergeInstanceIntoTemplate(template, page, I, { idFieldMap: {}, uuidGenerator: () => `u${++n}` });
    const stored = Object.values(merged.blocks).find((b) => b['@type'] === 'contentLayout');
    const main = stored.blocks_layout.main.map((id) => stored.blocks[id]);
    expect(main.map((b) => [b['@type'], slotOf(b)])).toEqual([['slate', 'default']]);
  });

  test('a region holding only an empty slot keeps it', async () => {
    expect(await commit(pageWith(MAIN_FIRST, emptied('links')))).toEqual({
      hero: ['title'], main: ['slate'], leftSidebar: ['empty'],
    });
  });
});

/**
 * With the template unlocked, a block the author puts in one of its empty slots
 * is the template's: the slot's content until a page fills it (inka#708, as
 * #709 made a block added in an empty region). An empty slot is no content, so
 * the commit takes the author's block in its place.
 */
describe('filling an empty slot of an unlocked template', () => {
  const withEmptySlot = {
    ...template,
    blocks: {
      layout: {
        ...template.blocks.layout,
        blocks: { ...template.blocks.layout.blocks, links: { '@type': 'empty', '@template': { '@id': T, slot: 'links', fixed: false } } },
        blocks_layout: { ...template.blocks.layout.blocks_layout, leftSidebar: ['links'] },
      },
    },
  };

  test("the commit stores the author's block in the slot's place", async () => {
    const page = pageWith(MAIN_FIRST, { '@type': 'slate', ...member, value: [{ type: 'p', children: [{ text: 'A link' }] }], '@template': { ...member['@template'], slot: 'links', fixed: false } });
    let n = 0;
    const { merged } = await mergeInstanceIntoTemplate(withEmptySlot, page, I, { idFieldMap: {}, uuidGenerator: () => `u${++n}` });
    const layout = Object.values(merged.blocks).find((b) => b['@type'] === 'contentLayout');
    const left = layout.blocks_layout.leftSidebar.map((id) => layout.blocks[id]);
    expect(left.map((b) => [b['@type'], slotOf(b)])).toEqual([['slate', 'links']]);
  });

  // The editor's page holds the template's empty slot: the admin's merge puts it there.
  test('an untouched empty slot stays as it is', async () => {
    let n = 0;
    const untouched = pageWith(MAIN_FIRST, { '@type': 'empty', ...member, '@template': { ...member['@template'], slot: 'links', fixed: false } });
    const { merged } = await mergeInstanceIntoTemplate(withEmptySlot, untouched, I, { idFieldMap: {}, uuidGenerator: () => `u${++n}` });
    const layout = Object.values(merged.blocks).find((b) => b['@type'] === 'contentLayout');
    const left = layout.blocks_layout.leftSidebar.map((id) => layout.blocks[id]);
    expect(left.map((b) => [b['@type'], slotOf(b)])).toEqual([['empty', 'links']]);
  });
});
