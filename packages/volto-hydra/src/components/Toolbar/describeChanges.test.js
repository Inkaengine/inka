/**
 * What the leave dialog lists, and Save's corner counts: the changes since the
 * page had nothing unsaved, one per thing the author changed.
 */
import { describe, test, expect } from 'vitest';
import { buildBlockPathMap } from '../../utils/blockPath';
import { describeChanges, startOnceLoaded, textOf } from './describeChanges';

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

const intl = { formatMessage: (m) => m?.defaultMessage || m?.id || '' };
const field = (def) => ({ blockSchema: { properties: def } });
const blocksConfig = {
  slate: field({ value: { widget: 'slate' } }),
  image: field({ url: {}, href: { widget: 'object_browser' } }),
  columns: field({ items: { widget: 'blocks_layout' } }),
  // Two lists of blocks of their own type.
  cards: field({
    left: {
      widget: 'object_list',
      allowedBlocks: ['card'],
      typeField: '@type',
      idField: '@id',
    },
    right: {
      widget: 'object_list',
      allowedBlocks: ['card'],
      typeField: '@type',
      idField: '@id',
    },
  }),
  card: field({ title: {} }),
  // Panels with no type of their own, each holding blocks.
  accordion: field({
    panels: {
      widget: 'object_list',
      idField: '@id',
      schema: {
        properties: { title: {}, items: { widget: 'blocks_layout' } },
      },
    },
  }),
};

const names = {
  pathMapOf: (formData) => buildBlockPathMap(formData, blocksConfig, intl),
  defaultsOf: (id, formData, pathMap) =>
    ({ image: { size: 'l', styles: { align: 'left' }, tags: ['a'] } })[
      pathMap[id].blockType
    ] || {},
  fieldTitle: (name) => ({ title: 'Title' })[name] || name,
  blockTitle: (block) =>
    ({
      slate: 'Text',
      image: 'Image',
      columns: 'Columns',
      cards: 'Cards',
      card: 'Card',
      accordion: 'Accordion',
    })[block['@type']],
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

  test('a field emptied is a change; one a restored draft lacks is not', () => {
    expect(said(page(), page({ title: '' }))).toEqual(['field Title']);
    const restored = page();
    delete restored.description;
    expect(said(page({ description: 'Told' }), restored)).toEqual([]);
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

  test('anchors the editor harvests from the page are not changes', () => {
    const after = page();
    after.blocks.a = { ...after.blocks.a, _linkableAnchors: [{ id: 'x' }] };
    expect(said(page(), after)).toEqual([]);
  });

  test('a link or an image chosen in a block is an edit of that block', () => {
    const chosen = (href) => {
      const p = page();
      p.blocks.b = { ...p.blocks.b, href };
      return p;
    };
    const about = [{ '@id': '/about', '@type': 'Document', title: 'About' }];
    const team = [{ '@id': '/team', '@type': 'Document', title: 'Team' }];
    expect(said(page(), chosen(about))).toEqual(['edited Image']);
    expect(said(chosen(about), chosen(team))).toEqual(['edited Image']);
    expect(said(chosen(about), page())).toEqual(['edited Image']);
  });

  test("a link chosen in a page's field is a change of that field", () => {
    const related = (...ids) =>
      page({
        relatedItems: ids.map((id) => ({ '@id': id, '@type': 'Document' })),
      });
    expect(said(related(), related('/about'))).toEqual(['field relatedItems']);
    expect(said(related('/about'), related('/about', '/team'))).toEqual([
      'field relatedItems',
    ]);
  });

  test('the same link in two blocks: each block is told apart', () => {
    const linked = (a, b) =>
      page({
        blocks: {
          i1: { '@type': 'image', url: '/1.png', href: a },
          i2: { '@type': 'image', url: '/2.png', href: b },
        },
        blocks_layout: { items: ['i1', 'i2'] },
      });
    const about = [{ '@id': '/about', '@type': 'Document' }];
    expect(said(linked([], []), linked(about, about))).toEqual([
      'edited Image',
      'edited Image',
    ]);
    expect(said(linked(about, about), linked([], about))).toEqual([
      'edited Image',
    ]);
  });

  test('what a link fills in is not a change; claiming or linking it is', () => {
    const link = [{ '@id': '/about', '@type': 'Document' }];
    const image = (rest) =>
      page({
        blocks: { i: { '@type': 'image', href: link, ...rest } },
        blocks_layout: { items: ['i'] },
      });
    const owns = (...fields) => ({ _pullFrom: { href: fields } });
    // Selected for the first time: its empty title is filled from the link.
    expect(
      said(image({}), image({ title: 'About', ...owns('title') })),
    ).toEqual([]);
    // The page linked to was renamed since.
    expect(
      said(
        image({ title: 'About', ...owns('title') }),
        image({ title: 'About us', ...owns('title') }),
      ),
    ).toEqual([]);
    // The author types over it, or says it is theirs, or links it again.
    expect(said(image({}), image({ title: 'Mine', ...owns() }))).toEqual([
      'edited Image',
    ]);
    expect(
      said(
        image({ title: 'About', ...owns('title') }),
        image({ title: 'About', ...owns() }),
      ),
    ).toEqual(['edited Image']);
    expect(
      said(
        image({ title: 'Mine' }),
        image({ title: 'About', ...owns('title') }),
      ),
    ).toEqual(['edited Image']);
  });

  test("a field's default written into it is not a change; unsetting one is", () => {
    const image = (rest) =>
      page({
        blocks: { i: { '@type': 'image', ...rest } },
        blocks_layout: { items: ['i'] },
      });
    const opened = { size: 'l', styles: { align: 'left' }, tags: ['a'] };
    expect(said(image({}), image(opened))).toEqual([]);
    expect(said(image({}), image({ ...opened, size: 's' }))).toEqual([
      'edited Image',
    ]);
    expect(said(image(opened), image({ ...opened, tags: [] }))).toEqual([
      'edited Image',
    ]);
  });

  const card = (id, title) => ({ '@id': id, '@type': 'card', title });
  const cards = (left, right) =>
    page({
      blocks: { k: { '@type': 'cards', left, right } },
      blocks_layout: { items: ['k'] },
    });

  test("a list's own blocks are blocks: added, edited, moved, moved over", () => {
    const one = card('1', 'One');
    const two = card('2', 'Two');
    expect(said(cards([one], []), cards([one, two], []))).toEqual([
      'added Card',
    ]);
    expect(said(cards([one], []), cards([card('1', 'Uno')], []))).toEqual([
      'edited Card',
    ]);
    expect(said(cards([one, two], []), cards([two, one], []))).toEqual([
      'moved Card down',
    ]);
    expect(said(cards([one, two], []), cards([one], [two]))).toEqual([
      'moved Card',
    ]);
  });

  test("a container's last block removed is not an edit of the container", () => {
    const one = card('1', 'One');
    expect(said(cards([one], []), cards([], []))).toEqual(['removed Card']);
  });

  test('an item with no type is part of its block; blocks in it are blocks', () => {
    const accordion = (title, text) =>
      page({
        blocks: {
          x: {
            '@type': 'accordion',
            panels: [
              {
                '@id': 'p1',
                title,
                blocks: { t: slate(text) },
                blocks_layout: { items: ['t'] },
              },
            ],
          },
        },
        blocks_layout: { items: ['x'] },
      });
    expect(said(accordion('A', 'one'), accordion('B', 'one'))).toEqual([
      'edited Accordion',
    ]);
    expect(said(accordion('A', 'one'), accordion('A', 'two'))).toEqual([
      'edited Text',
    ]);
  });

  test('textOf: the words of a text block, shortened', () => {
    expect(textOf(slate('Short'))).toBe('Short');
    expect(textOf(slate('a'.repeat(60)), 10)).toBe('aaaaaaaaa…');
  });
});

describe('startOnceLoaded', () => {
  const start = page();
  // Loading fills in a default and merges a template's block.
  const load = (formData) => ({
    ...formData,
    blocks: {
      ...formData.blocks,
      b: { ...formData.blocks.b, size: 'l' },
      t: slate('From the template'),
    },
    blocks_layout: { items: ['a', 'b', 'c', 't'] },
  });
  const unsaved = (before, first, loaded = load(before)) =>
    said(startOnceLoaded({ start, before, loaded, first }, names), loaded);

  test('what loading fills in is not a change', () => {
    expect(unsaved(start, true)).toEqual([]);
  });

  test('a value the author sets for the first time, once loaded, is one', () => {
    const loaded = load(start);
    const from = startOnceLoaded(
      { start, before: start, loaded, first: true },
      names,
    );
    const after = {
      ...loaded,
      blocks: { ...loaded.blocks, b: { ...loaded.blocks.b, alt: 'A cat' } },
    };
    expect(said(from, after)).toEqual(['edited Image']);
  });

  test('a field changed before the page loaded stays a change', () => {
    expect(unsaved(page({ title: 'Typed early' }), true)).toEqual([
      'field Title',
    ]);
  });

  test('another front end loading the page keeps the changes made since', () => {
    const edited = page();
    edited.blocks.a = slate('Edited');
    expect(
      said(
        startOnceLoaded(
          { start, before: edited, loaded: edited, first: false },
          names,
        ),
        edited,
      ),
    ).toEqual(['edited Text']);
  });
});
