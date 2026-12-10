/**
 * Which page the empty-region sweep empties as a whole: an ordinary page, not a
 * template's (whose blocks are locked) and not the site root. Wherever a
 * project's content is mounted — under a prefix beside other content, as
 * Inka's own fixtures are at /_test_data, or at the root, as a frontend's
 * fixtures usually are.
 */
import { describe, test, expect } from 'vitest';
import { buildEmptyRegionCases, regionHolderCases, offerRegionHolder, oncePerBlock } from './discover-blocks.js';

const block = (pagePath, blockData = {}) => ({ blockType: 'slate', pagePath, blockId: 'b1', blockData });
const pageCase = (blocks) => buildEmptyRegionCases({}, blocks).find((c) => c.parentType === 'page');

describe('the page case of the empty-region sweep', () => {
  test('fixtures under /_test_data beside a site root and docs: the first fixture page', () => {
    const blocks = [
      block('/'),
      block('/docs/intro'),
      block('/_test_data/templates/layout', { '@template': { '@id': '/_test_data/templates/layout' } }),
      block('/_test_data/test-page'),
      block('/_test_data/another-page'),
    ];
    expect(pageCase(blocks)).toMatchObject({ field: '*', pagePath: '/_test_data/another-page', blockId: '_page' });
  });

  test('fixtures at the root: the first ordinary page', () => {
    const blocks = [
      block('/'),
      block('/templates/site-footer', { '@template': { '@id': '/templates/site-footer' } }),
      block('/dev/blocks/accordion'),
      block('/dev/blocks/callout'),
    ];
    expect(pageCase(blocks)).toMatchObject({ field: '*', pagePath: '/dev/blocks/accordion', blockId: '_page' });
  });

  test('no page case when every page is the site root or a template', () => {
    const blocks = [block('/'), block('/templates/site-footer', { readOnly: true })];
    expect(pageCase(blocks)).toBeUndefined();
  });
});

describe('which example a region is emptied on', () => {
  // A container that draws only one of its regions at a time (a layout whose
  // sidebar setting picks left or right) draws nothing for the other. Emptying
  // that region on an example with the setting the other way checks nothing
  // but the setting. An example that has blocks in the region draws it.
  const layoutConfig = {
    layout: {
      blockSchema: {
        properties: {
          leftSidebar: { widget: 'blocks_layout' },
          rightSidebar: { widget: 'blocks_layout' },
        },
      },
    },
  };
  const layout = (blockId, blocks_layout) => ({
    blockType: 'layout', pagePath: '/dev/layout', blockId, blockData: { blocks_layout },
  });
  const caseFor = (blocks, field) =>
    buildEmptyRegionCases(layoutConfig, blocks).find((c) => c.parentType === 'layout' && c.field === field);

  test('each region is emptied on an example that has blocks in it', () => {
    const blocks = [layout('left-one', { leftSidebar: ['nav'] }), layout('right-one', { rightSidebar: ['aside'] })];
    expect(caseFor(blocks, 'leftSidebar')).toMatchObject({ blockId: 'left-one' });
    expect(caseFor(blocks, 'rightSidebar')).toMatchObject({ blockId: 'right-one' });
  });

  test('an object_list region counts its items', () => {
    const config = { form: { blockSchema: { properties: { fields: { widget: 'object_list' } } } } };
    const form = (blockId, fields) => ({ blockType: 'form', pagePath: '/dev/form', blockId, blockData: { fields } });
    const c = buildEmptyRegionCases(config, [form('none', []), form('some', [{ id: 'q1' }])]).find((x) => x.field === 'fields');
    expect(c).toMatchObject({ blockId: 'some' });
  });

  test('with no example holding blocks there, any example of the container', () => {
    expect(caseFor([layout('left-one', { leftSidebar: ['nav'] })], 'rightSidebar')).toMatchObject({ blockId: 'left-one' });
  });

  test("an ordinary page still wins over a template's locked block holding blocks there", () => {
    const blocks = [
      { ...layout('templated', { rightSidebar: ['aside'] }), blockData: { '@template': { '@id': '/t', readOnly: true }, blocks_layout: { rightSidebar: ['aside'] } } },
      layout('plain', {}),
    ];
    expect(caseFor(blocks, 'rightSidebar')).toMatchObject({ blockId: 'plain' });
  });

  test("a block in a template's open slot is the page's own, so one holding blocks there wins", () => {
    // A page's content in a slot carries the template's id, but it isn't
    // locked: an editor empties its regions like any other block's.
    const blocks = [
      { ...layout('in-slot', { rightSidebar: ['aside'] }), blockData: { '@template': { '@id': '/t', slot: 'example', fixed: false, readOnly: false }, blocks_layout: { rightSidebar: ['aside'] } } },
      layout('plain', {}),
    ];
    expect(caseFor(blocks, 'rightSidebar')).toMatchObject({ blockId: 'in-slot' });
  });
});

describe('a container example for every region some content fills', () => {
  // Discovery keeps one rich and one simple example of a type, and the
  // empty-region sweep can only choose among those. A region only ONE container
  // fills — a layout's right sidebar, when every other example uses the left —
  // was emptied on an example that doesn't draw it.
  const layoutConfig = {
    layout: { blockSchema: { properties: { leftSidebar: { widget: 'blocks_layout' }, rightSidebar: { widget: 'blocks_layout' } } } },
  };
  const layout = (blockId, blocks_layout) => ({
    blockType: 'layout', pagePath: '/dev/layout', blockId, blockData: { blocks_layout },
  });

  test('a region no kept example fills adds the first container that fills it', () => {
    const kept = [layout('left-one', { leftSidebar: ['nav'] })];
    const holders = new Map([
      // The KEY is only an identity: regionHolderCases reads each entry's own
      // `field`, so the join's separator is no longer part of the contract.
      ['a', { ...layout('left-one', { leftSidebar: ['nav'] }), field: 'leftSidebar' }],
      ['b', { ...layout('right-one', { rightSidebar: ['aside'] }), field: 'rightSidebar' }],
    ]);
    const added = regionHolderCases(kept, holders);
    expect(added).toMatchObject([{ blockId: 'right-one', kind: 'holds:rightSidebar' }]);
    const right = buildEmptyRegionCases(layoutConfig, [...kept, ...added]).find((c) => c.field === 'rightSidebar');
    expect(right).toMatchObject({ blockId: 'right-one' });
  });

  test('a region a kept example already fills adds nothing', () => {
    const kept = [layout('both', { leftSidebar: ['nav'], rightSidebar: ['aside'] })];
    const holders = new Map([['a', { ...layout('other', { rightSidebar: ['x'] }), field: 'rightSidebar' }]]);
    expect(regionHolderCases(kept, holders)).toEqual([]);
  });

  test("a template's locked example filling it doesn't count: an editor can't empty it", () => {
    // A layout definition's own instance can be the simpler example, and it
    // fills the right sidebar; the sweep passes over it as locked, so without
    // the editable one it emptied the right sidebar of a left-sidebar example.
    const locked = {
      blockType: 'layout', pagePath: '/templates/article', blockId: 'in-template',
      blockData: { readOnly: true, blocks_layout: { rightSidebar: ['aside'] } },
    };
    const kept = [layout('left-one', { leftSidebar: ['nav'] }), locked];
    const holders = new Map([['a', { ...layout('right-one', { rightSidebar: ['aside'] }), field: 'rightSidebar' }]]);
    const added = regionHolderCases(kept, holders);
    expect(added).toMatchObject([{ blockId: 'right-one', kind: 'holds:rightSidebar' }]);
    const right = buildEmptyRegionCases(layoutConfig, [...kept, ...added]).find((c) => c.field === 'rightSidebar');
    expect(right).toMatchObject({ blockId: 'right-one' });
  });
});

describe('which container is kept as a region\'s holder', () => {
  // The holder is the region's example for the sweep, which passes over a
  // locked one. Every layout template's own instance fills its rail and is met
  // early, so keeping the first one met kept a locked holder, and the sweep
  // emptied the rail on an example that doesn't draw it, with an editable one
  // filling it on the same site.
  const locked = { blockType: 'layout', pagePath: '/templates/layout-left', blockId: 'layout0', blockData: { readOnly: true } };
  const open = (blockId) => ({ blockType: 'layout', pagePath: '/docs/layout', blockId, blockData: {} });

  test('the first container met, when nothing is kept yet', () => {
    const holders = new Map();
    offerRegionHolder(holders, 'layout|leftSidebar', locked);
    expect(holders.get('layout|leftSidebar')).toBe(locked);
  });

  test('an editable container replaces a locked one', () => {
    const holders = new Map();
    offerRegionHolder(holders, 'layout|leftSidebar', locked);
    offerRegionHolder(holders, 'layout|leftSidebar', open('cl-left'));
    expect(holders.get('layout|leftSidebar')).toMatchObject({ blockId: 'cl-left' });
  });

  test('an editable holder stays: the first one met', () => {
    const holders = new Map();
    offerRegionHolder(holders, 'layout|leftSidebar', open('first'));
    offerRegionHolder(holders, 'layout|leftSidebar', open('second'));
    offerRegionHolder(holders, 'layout|leftSidebar', locked);
    expect(holders.get('layout|leftSidebar')).toMatchObject({ blockId: 'first' });
  });
});

describe('each block discovery found is rendered once', () => {
  // A block's id is unique on its page, not across pages: two fixtures can both
  // call their search "search-block". Rendering one in place of the other
  // dropped the only search that fills its quickAnswer region, and the sweep
  // emptied that region on a search that never draws it.
  test('the same id on two pages is two blocks', () => {
    const a = { blockType: 'search', pagePath: '/search', blockId: 'search-block', kind: 'sample 1' };
    const b = { blockType: 'search', pagePath: '/query-reveal', blockId: 'search-block', kind: 'holds:quickAnswer' };
    expect(oncePerBlock([a, b])).toEqual([a, b]);
  });

  test('the same block found twice is rendered once, as it was first found', () => {
    const a = { blockType: 'grid', pagePath: '/p', blockId: 'g1', kind: 'sample 1' };
    const b = { blockType: 'grid', pagePath: '/p', blockId: 'g1', kind: 'in:page.items' };
    expect(oncePerBlock([a, b])).toEqual([a]);
  });
});
