import { describe, test, expect } from 'vitest';
import { withTemplate } from './templateMembership.js';
import {
  buildBlockPathMap,
  convertContainerBlock,
  ensureEmptyBlockIfEmpty,
  getContainerFieldConfig,
  listContainerChildren,
  mutateBlockInContainer,
  removeTemplateInstance,
  unwrapContainer,
  wrapBlocksInContainer,
} from './blockPath.js';

/**
 * Every operation on a region kept inside a widget:'object' field (#973).
 *
 * Such a region has its own `blocks` dict, in the object (`data.blocks`), not on
 * the block. An operation that reads the block's dict instead finds nothing
 * there and writes the region back without its other blocks.
 */
const intl = { formatMessage: (m) => m.defaultMessage };
const types = ['slate', 'section'];
const inData = (region = 'items') => ({
  widget: 'object',
  schema: {
    properties: {
      heading: { type: 'string' },
      [region]: {
        widget: 'blocks_layout',
        allowedBlocks: types,
        defaultBlockType: 'slate',
      },
    },
  },
});
const blocksConfig = {
  Document: {
    id: 'Document',
    blockSchema: { properties: { items: { widget: 'blocks_layout' } } },
  },
  panels: { id: 'panels', blockSchema: { properties: { data: inData() } } },
  stack: { id: 'stack', blockSchema: { properties: { data: inData() } } },
  section: {
    id: 'section',
    blockSchema: {
      properties: {
        items: { widget: 'blocks_layout', allowedBlocks: ['slate'] },
      },
    },
  },
  // The same region name in two objects.
  twin: {
    id: 'twin',
    blockSchema: { properties: { left: inData(), right: inData() } },
  },
  slate: { id: 'slate' },
};

const text = (t) => ({ '@type': 'slate', plaintext: t });
const page = (block) => ({
  '@type': 'Document',
  blocks: { c: block },
  blocks_layout: { items: ['c'] },
});
const panels = (blocks, items = Object.keys(blocks)) =>
  page({
    '@type': 'panels',
    data: { heading: 'Kept', blocks, blocks_layout: { items } },
  });
const three = () => panels({ p1: text('1'), p2: text('2'), p3: text('3') });

const mapOf = (formData) => buildBlockPathMap(formData, blocksConfig, intl);
const configOf = (id, formData) =>
  getContainerFieldConfig(id, mapOf(formData), formData, blocksConfig, intl);
const ids = (...list) => {
  const queue = [...list];
  return () => queue.shift();
};

describe("a region inside a widget:'object' field", () => {
  test('changing one block keeps its siblings', () => {
    const before = three();
    const after = mutateBlockInContainer(
      before,
      mapOf(before),
      'p2',
      text('changed'),
      configOf('p2', before),
    );
    expect(after.blocks.c.data).toEqual({
      heading: 'Kept',
      blocks: { p1: text('1'), p2: text('changed'), p3: text('3') },
      blocks_layout: { items: ['p1', 'p2', 'p3'] },
    });
  });

  test('its children are listed with their type and data', () => {
    const before = three();
    const listed = listContainerChildren(
      before.blocks.c,
      configOf('p1', before),
    );
    expect(listed[0]).toEqual({ id: 'p1', type: 'slate', data: text('1') });
  });

  test('wrapping one block keeps its siblings', () => {
    const before = three();
    const { formData } = wrapBlocksInContainer(
      before,
      mapOf(before),
      ['p2'],
      'section',
      blocksConfig,
      intl,
      { uuidGenerator: ids('wrapper') },
    );
    expect(formData.blocks.c.data).toEqual({
      heading: 'Kept',
      blocks: {
        p1: text('1'),
        wrapper: {
          '@type': 'section',
          blocks: { p2: text('2') },
          blocks_layout: { items: ['p2'] },
        },
        p3: text('3'),
      },
      blocks_layout: { items: ['p1', 'wrapper', 'p3'] },
    });
  });

  test('unwrapping one block keeps its siblings', () => {
    const before = panels({
      p1: text('1'),
      s: {
        '@type': 'section',
        blocks: { p2: text('2') },
        blocks_layout: { items: ['p2'] },
      },
      p3: text('3'),
    });
    const { formData } = unwrapContainer(
      before,
      mapOf(before),
      's',
      blocksConfig,
      intl,
    );
    expect(formData.blocks.c.data).toEqual(three().blocks.c.data);
  });

  test('blocks from two objects cannot be wrapped together', () => {
    const side = (id) => ({
      blocks: { [id]: text(id) },
      blocks_layout: { items: [id] },
    });
    const before = page({ '@type': 'twin', left: side('l'), right: side('r') });
    expect(() =>
      wrapBlocksInContainer(
        before,
        mapOf(before),
        ['l', 'r'],
        'section',
        blocksConfig,
        intl,
      ),
    ).toThrow(/must share a parent field and region/);
  });

  test('converting the block keeps the settings beside the region', () => {
    const before = three();
    const after = convertContainerBlock(
      before,
      mapOf(before),
      'c',
      'stack',
      blocksConfig,
      intl,
    );
    expect(after.blocks.c).toEqual({ ...before.blocks.c, '@type': 'stack' });
  });

  test('converting to a block without the object leaves no empty object', () => {
    const before = three();
    delete before.blocks.c.data.heading;
    const after = convertContainerBlock(
      before,
      mapOf(before),
      'c',
      'section',
      blocksConfig,
      intl,
    );
    expect(after.blocks.c).toEqual({
      '@type': 'section',
      blocks: before.blocks.c.data.blocks,
      blocks_layout: { items: ['p1', 'p2', 'p3'] },
    });
  });

  test('refilling an emptied region keeps the other regions of its object', () => {
    const config = structuredClone(blocksConfig);
    config.panels.blockSchema.properties.data.schema.properties.footer = {
      widget: 'blocks_layout',
      allowedBlocks: ['slate'],
    };
    const before = page({
      '@type': 'panels',
      data: {
        blocks: { f: text('f') },
        blocks_layout: { items: [], footer: ['f'] },
      },
    });
    const after = ensureEmptyBlockIfEmpty(
      before,
      { parentId: 'c' },
      buildBlockPathMap(before, config, intl),
      ids('new'),
      config,
      { intl },
    );
    const { data } = after.blocks.c;
    expect(data.blocks_layout).toEqual({ items: ['new'], footer: ['f'] });
    expect(data.blocks.new['@type']).toBe('slate');
    expect(data.blocks.f).toEqual(text('f'));
  });

  test('an empty template slot in it gets its placeholder', () => {
    const member = withTemplate(
      { ...text('fixed'), nextSlotId: 'body' },
      { id: '/t', instance: 'i', fixed: true },
    );
    const before = panels({ m: member });
    const after = ensureEmptyBlockIfEmpty(
      before,
      configOf('m', before),
      mapOf(before),
      ids('new'),
      blocksConfig,
      { intl },
    );
    const { data } = after.blocks.c;
    expect(data.blocks_layout.items).toEqual(['m', 'new']);
    expect(data.blocks.m).toEqual(member);
    expect(data.blocks.new['@type']).toBe('empty');
  });

  test('removing a template from it deletes the fixed blocks and keeps the rest', () => {
    const before = panels({
      fixed: withTemplate(text('fixed'), {
        id: '/t',
        instance: 'i',
        fixed: true,
      }),
      own: withTemplate(text('own'), { id: '/t', instance: 'i', slot: 'body' }),
      other: text('other'),
    });
    const after = removeTemplateInstance(before, mapOf(before), 'i');
    expect(after.blocks.c).toEqual({
      '@type': 'panels',
      data: {
        heading: 'Kept',
        blocks: { own: text('own'), other: text('other') },
        blocks_layout: { items: ['own', 'other'] },
      },
    });
  });
});
