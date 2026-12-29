import { describe, test, expect } from 'vitest';
import { stripEmptyBlocks } from './blockPath.js';

/**
 * Every unfilled block goes in one save, wherever it is (#979).
 *
 * Taking an item out of an object_list moves the ones after it, and a block is
 * found by its path, so the order they are taken out in matters.
 */
const intl = { formatMessage: (m) => m.defaultMessage };
const region = { widget: 'blocks_layout', allowedBlocks: ['slate', 'stack'] };
const list = {
  widget: 'object_list',
  idField: '@id',
  typeField: '@type',
  allowedBlocks: ['panel', 'stack'],
};
const blocksConfig = {
  Document: {
    id: 'Document',
    blockSchema: { properties: { items: { widget: 'blocks_layout' } } },
  },
  // A list of typed items, each able to hold a region or a list of its own.
  stack: { id: 'stack', blockSchema: { properties: { panels: list } } },
  panel: { id: 'panel', blockSchema: { properties: { items: region } } },
  slate: { id: 'slate' },
};

const empty = (id) => ({ '@id': id, '@type': 'empty' });
const text = { '@type': 'slate', plaintext: 'kept' };
const panel = (id, blocks) => ({
  '@id': id,
  '@type': 'panel',
  blocks,
  blocks_layout: { items: Object.keys(blocks) },
});
const stack = (id, panels) => ({ '@id': id, '@type': 'stack', panels });
const page = (panels) => ({
  '@type': 'Document',
  blocks: { top: { '@type': 'stack', panels } },
  blocks_layout: { items: ['top'] },
});
const strip = (panels) =>
  stripEmptyBlocks(page(panels), blocksConfig, intl).blocks.top.panels;

describe('stripEmptyBlocks in an object_list', () => {
  test('an empty item, then an item holding an empty block', () => {
    expect(
      strip([empty('e1'), panel('p1', { t1: text, e2: { '@type': 'empty' } })]),
    ).toEqual([panel('p1', { t1: text })]);
  });

  test('empty blocks in several items, with empty items between them', () => {
    expect(
      strip([
        panel('p1', { e1: { '@type': 'empty' }, t1: text }),
        empty('e2'),
        panel('p2', { t2: text, e3: { '@type': 'empty' } }),
        empty('e4'),
        panel('p3', { e5: { '@type': 'empty' }, t3: text }),
      ]),
    ).toEqual([
      panel('p1', { t1: text }),
      panel('p2', { t2: text }),
      panel('p3', { t3: text }),
    ]);
  });

  test('a list inside an item of a list', () => {
    expect(
      strip([
        empty('e1'),
        stack('s1', [
          empty('e2'),
          panel('p1', { e3: { '@type': 'empty' }, t1: text }),
        ]),
      ]),
    ).toEqual([stack('s1', [panel('p1', { t1: text })])]);
  });

  test('more than ten items: the tenth is after the second', () => {
    const items = Array.from({ length: 12 }, (_, i) => [
      empty(`e${i}`),
      panel(`p${i}`, { [`t${i}`]: text, [`x${i}`]: { '@type': 'empty' } }),
    ]).flat();
    expect(strip(items)).toEqual(
      Array.from({ length: 12 }, (_, i) => panel(`p${i}`, { [`t${i}`]: text })),
    );
  });

  test('ids that are numbers, which an object lists first', () => {
    expect(
      strip([empty('20'), panel('p1', { t1: text, 3: { '@type': 'empty' } })]),
    ).toEqual([panel('p1', { t1: text })]);
  });
});
