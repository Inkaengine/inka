/**
 * A slot id is a name the template's author gives to a place content goes, and
 * one name may be used in more than one place: a container's regions and the
 * container itself, or the regions of two containers, can all be `default`.
 * The merge fills each region from what the page holds in THAT region, so a
 * shared name never moves content between regions, or into itself (inka#708:
 * a section template set fixed and read-only, whose child shared its slot, hung
 * on its first save).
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
const text = (t, extra = {}) => ({ '@type': 'slate', templateId: T, text: t, ...extra });
const box = (slotId, children, extra = {}) => ({
  '@type': 'box',
  templateId: T,
  slotId,
  fixed: true,
  readOnly: true,
  blocks: Object.fromEntries(children.map(([id, b]) => [id, b])),
  blocks_layout: { items: children.map(([id]) => id) },
  ...extra,
});
const regionTexts = (container) => container.blocks_layout.items.map((id) => container.blocks[id].text);
const boxes = (doc) => doc.blocks_layout.items.map((id) => doc.blocks[id]).filter((b) => b['@type'] === 'box');

describe('a slot id shared by a container and what is inside it', () => {
  // Make template from a section, then set it Fixed and read-only: the section
  // and its text share the slot (inka#708).
  const tpl = {
    '@id': T,
    blocks: { sec: box('default', [['p', text('Section text', { slotId: 'default', fixed: true, readOnly: true })]]) },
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
      Object.values(opened.blocks)[0].templateInstanceId,
      { uuidGenerator, idFieldMap: {} },
    );
    const [sec] = boxes(merged);
    expect(regionTexts(sec)).toEqual(['Section text']);
  });
});

describe('a slot id shared by the regions of two containers', () => {
  // Two fixed boxes, each with an open slot named `default` for the page's own
  // content: the same name in two places.
  const tpl = {
    '@id': T,
    blocks: {
      left: box('left', [['lp', text('Left example', { slotId: 'default' })]]),
      right: box('right', [['rp', text('Right example', { slotId: 'default' })]]),
    },
    blocks_layout: { items: ['left', 'right'] },
  };

  test("each region keeps the page's own content for it", async () => {
    const opened = await open(EMPTY_PAGE, tpl);
    const instance = boxes(opened)[0].templateInstanceId;
    const [left, right] = boxes(opened);
    const own = (t) => ({ '@type': 'slate', templateId: T, templateInstanceId: instance, slotId: 'default', text: t });
    const page = {
      ...opened,
      blocks: {
        ...opened.blocks,
        [opened.blocks_layout.items[0]]: { ...left, blocks: { a: own('Page left') }, blocks_layout: { items: ['a'] } },
        [opened.blocks_layout.items[1]]: { ...right, blocks: { b: own('Page right') }, blocks_layout: { items: ['b'] } },
      },
    };
    const reopened = await open(page, tpl);
    const [l, r] = boxes(reopened);
    expect(regionTexts(l)).toEqual(['Page left']);
    expect(regionTexts(r)).toEqual(['Page right']);
  });

  test('a region the page has nothing for shows its own example, not the other region\'s', async () => {
    const opened = await open(EMPTY_PAGE, tpl);
    const [l, r] = boxes(opened);
    expect(regionTexts(l)).toEqual(['Left example']);
    expect(regionTexts(r)).toEqual(['Right example']);
  });
});
