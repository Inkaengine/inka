import { instanceOf } from './templateMembership.js';
/**
 * A block and the blocks inside it may share its slot: they are one place. The
 * merge never finds the block as content of its own slot (inka#708: a section
 * template set fixed and read-only, whose child shared its slot, hung on its
 * first save).
 */
import { describe, test, expect } from 'vitest';
import { mergeTemplatesIntoPage, mergeInstanceIntoTemplate } from './mergeTemplates.js';

const T = '/templates/shared';
let count = 0;
const uuidGenerator = () => `uuid-${++count}`;

async function open(page, tpl) {
  const { merged } = await mergeTemplatesIntoPage(page, {
    loadTemplate: async () => tpl,
    pageBlocksFields: { items: { allowedLayouts: [T] } },
    uuidGenerator,
    idFieldMap: {},
  });
  return merged;
}

const EMPTY_PAGE = { '@id': '/p', blocks: {}, blocks_layout: { items: [] } };
const text = (t, extra = {}) => ({ '@type': 'slate', text: t, ...extra, '@template': { '@id': T, ...extra['@template'] } });
const box = (slotId, children, extra = {}) => ({
  '@type': 'box',
  blocks: Object.fromEntries(children.map(([id, b]) => [id, b])),
  blocks_layout: { items: children.map(([id]) => id) },
  ...extra,
  '@template': { '@id': T, slot: slotId, fixed: true, readOnly: true, ...extra['@template'] },
});
const regionTexts = (container) => container.blocks_layout.items.map((id) => container.blocks[id].text);
const boxes = (doc) => doc.blocks_layout.items.map((id) => doc.blocks[id]).filter((b) => b['@type'] === 'box');

describe('a slot id shared by a container and what is inside it', () => {
  // Make template from a section, then set it Fixed and read-only: the section
  // and its text share the slot (inka#708).
  const tpl = {
    '@id': T,
    blocks: { sec: box('default', [['p', text('Section text', { '@template': { slot: 'default', fixed: true, readOnly: true } })]]) },
    blocks_layout: { items: ['sec'] },
  };

  test('a page opened on it gets the section once, with its text inside it once', async () => {
    const opened = await open(EMPTY_PAGE, tpl);
    const [sec] = boxes(opened);
    expect(opened.blocks_layout.items).toHaveLength(1);
    expect(regionTexts(sec)).toEqual(['Section text']);
  });

  test('opening it again, as a save and reload does, changes nothing', async () => {
    const once = await open(EMPTY_PAGE, tpl);
    const twice = await open(once, tpl);
    expect(twice).toEqual(once);
  });

  test('"Change on all pages" merges the page back without nesting the section in itself', async () => {
    const opened = await open(EMPTY_PAGE, tpl);
    const { merged } = await mergeInstanceIntoTemplate(
      tpl,
      opened,
      instanceOf(Object.values(opened.blocks)[0]),
      { uuidGenerator, idFieldMap: {} },
    );
    const [sec] = boxes(merged);
    expect(regionTexts(sec)).toEqual(['Section text']);
  });
});
