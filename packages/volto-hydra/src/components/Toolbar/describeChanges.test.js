/**
 * What the leave dialog lists, and Save's corner counts: the changes since the
 * page had nothing unsaved, one per thing the author changed.
 */
import { describe, test, expect } from 'vitest';
import { describeChanges, textOf } from './describeChanges';

const slate = (text) => ({
  '@type': 'slate',
  value: [{ type: 'p', children: [{ text }] }],
});

const page = (overrides = {}) => ({
  '@id': 'http://localhost/page',
  title: 'A page',
  description: '',
  modified: '2026-01-01',
  blocks: {
    a: slate('First paragraph'),
    b: { '@type': 'image', url: '/x.png' },
    c: {
      '@type': 'columns',
      blocks: { c1: slate('In a column') },
      blocks_layout: { items: ['c1'] },
    },
  },
  blocks_layout: { items: ['a', 'b', 'c'] },
  ...overrides,
});

const names = {
  fieldTitle: (name) => ({ title: 'Title' })[name] || name,
  blockTitle: (block) =>
    ({ slate: 'Text', image: 'Image', columns: 'Columns' })[block['@type']],
};

const said = (before, after) =>
  describeChanges(before, after, names).map((c) =>
    [c.kind, c.name, c.direction].filter(Boolean).join(' '),
  );

describe('describeChanges', () => {
  test('nothing changed, nothing said', () => {
    expect(said(page(), page())).toEqual([]);
  });

  test('a field the author changed, by its title', () => {
    expect(said(page(), page({ title: 'Another' }))).toEqual(['field Title']);
  });

  test('the modified date and other bookkeeping are not changes', () => {
    expect(
      said(page(), page({ modified: '2026-02-02', review_state: 'x' })),
    ).toEqual([]);
  });

  test('a block edited, and only that block, even inside a container', () => {
    const after = page();
    after.blocks.c = {
      ...after.blocks.c,
      blocks: { c1: slate('Changed in a column') },
    };
    expect(said(page(), after)).toEqual(['edited Text']);
  });

  test('a block added and one removed', () => {
    const after = page();
    delete after.blocks.b;
    after.blocks.d = slate('New');
    after.blocks_layout = { items: ['a', 'd', 'c'] };
    expect(said(page(), after)).toEqual(['added Text', 'removed Image']);
  });

  test('a block moved is one move, not every block after it', () => {
    const after = page();
    after.blocks_layout = { items: ['c', 'a', 'b'] };
    expect(said(page(), after)).toEqual(['moved Columns up']);
  });

  test('a block dragged into a container is a move', () => {
    const after = page();
    after.blocks = {
      b: after.blocks.b,
      c: {
        ...after.blocks.c,
        blocks: { c1: after.blocks.c.blocks.c1, a: after.blocks.a },
        blocks_layout: { items: ['c1', 'a'] },
      },
    };
    after.blocks_layout = { items: ['b', 'c'] };
    expect(said(page(), after)).toEqual(['moved Text']);
  });

  test('a container removed is said once, not once per block inside', () => {
    const after = page();
    delete after.blocks.c;
    after.blocks_layout = { items: ['a', 'b'] };
    expect(said(page(), after)).toEqual(['removed Columns']);
  });

  test('ids the editor adds to text are not changes', () => {
    const after = page();
    after.blocks.a = {
      '@type': 'slate',
      value: [{ type: 'p', nodeId: 1, children: [{ text: 'First paragraph' }] }],
    };
    expect(said(page(), after)).toEqual([]);
  });

  test('textOf: the words of a text block, shortened', () => {
    expect(textOf(slate('Short'))).toBe('Short');
    expect(textOf(slate('a'.repeat(60)), 10)).toBe('aaaaaaaaa…');
  });
});
