import { htmlText, searchTextOptions, withSearchableText } from './searchableText.js';

/**
 * Inka #634: a page's search text holds what a visitor sees, from every block, once.
 * plone.restapi visits a block's `blocks` and `data.blocks`, and reads each block's
 * `searchableText`. So each visited block carries its own text and whatever the visit can't
 * reach.
 */
const slate = (text) => [{ type: 'p', children: [{ text }] }];

const schemas = {
  slate: { properties: { value: { widget: 'slate' } } },
  card: {
    properties: {
      title: { type: 'string' },
      description: { widget: 'textarea' },
      href: { widget: 'url' },
      variant: { type: 'string', choices: [['a', 'A']] },
    },
  },
  section: {
    properties: { title: { type: 'string' }, items: { widget: 'blocks_layout' } },
  },
  accordion: {
    properties: {
      data: {
        widget: 'object',
        schema: { properties: { items: { widget: 'blocks_layout' } } },
      },
    },
  },
  panel: { properties: { title: { type: 'string' }, items: { widget: 'blocks_layout' } } },
  table: {
    properties: {
      caption: { type: 'string' },
      table: {
        widget: 'object',
        schema: {
          properties: {
            rows: {
              widget: 'object_list',
              idField: 'key',
              schema: {
                properties: {
                  cells: { widget: 'object_list', idField: 'key', typeField: '@type' },
                },
              },
            },
          },
        },
      },
    },
  },
  tableCell: { properties: { blocks: { widget: 'object_list', idField: '@id', typeField: '@type' } } },
  tableHeaderCell: { properties: { value: { widget: 'slate' } } },
  form: {
    properties: {
      title: { type: 'string' },
      subblocks: {
        widget: 'object_list',
        idField: 'field_id',
        schema: { properties: { label: { type: 'string' }, field_id: { type: 'string', widget: 'hidden' } } },
      },
    },
  },
  quiz: {
    properties: {
      questions: { widget: 'object_list', idField: 'field_id', typeField: 'field_type' },
    },
  },
  choice: {
    searchableFields: ['label', 'options'],
    properties: {
      label: { type: 'string' },
      options: {
        type: 'array',
        multilingual_options: { labels: 'labelled', switch: 'labelled_on' },
      },
      labelled: {
        widget: 'object_list',
        schema: {
          properties: {
            label: { type: 'string' },
            value: { type: 'string', multilingual_options: { language_independent: true } },
          },
        },
      },
      labelled_on: { type: 'boolean' },
    },
  },
  tags: {
    searchableFields: ['words'],
    properties: { words: { type: 'array', multilingual_options: { labels: 'named' } } },
  },
  inObject: {
    properties: {
      box: { widget: 'object', schema: { properties: { items: { widget: 'blocks_layout' } } } },
    },
  },
  pdf: {
    searchableFields: ['file'],
    properties: { file: { widget: 'object_browser' } },
  },
  ordered: {
    searchableFields: ['second', 'first'],
    properties: { first: { type: 'string' }, second: { type: 'string' }, third: { type: 'string' } },
  },
  empty: { properties: {} },
};
const options = {
  schemaFor: (block) => {
    const schema = schemas[block['@type']];
    if (!schema || block.showing === undefined) return schema ?? null;
    // As a fieldRule does: a field that isn't showing isn't in this block's schema.
    return { properties: { [block.showing]: schema.properties[block.showing] } };
  },
  fieldsFor: (type) => schemas[type]?.searchableFields,
};

const pageOf = (blocks, items = Object.keys(blocks)) => ({ blocks, blocks_layout: { items } });
// What restapi reads from a block, as the backend indexes it: the words of its HTML. It falls
// back to a slate block's `plaintext`, which save removes, so nothing stale is read.
const read = (block) => (block.searchableText === undefined ? undefined : htmlText(block.searchableText));
const stored = (block, format) =>
  withSearchableText(pageOf({ b: block }), { ...options, format }).blocks.b.searchableText;
const htmlOf = (block) => stored(block, 'html');
const textOf = (block) => read(withSearchableText(pageOf({ b: block }), options).blocks.b);

// What plone.restapi's indexer does with a block: its children, then itself.
function indexed(block) {
  const children = [...Object.values(block.data?.blocks ?? {})];
  if (block.blocks && !Array.isArray(block.blocks)) children.push(...Object.values(block.blocks));
  return [...children.flatMap(indexed), read(block) || ''].filter(Boolean);
}
const allText = (block) => indexed(withSearchableText(pageOf({ b: block }), options).blocks.b);

describe('the text of a block', () => {
  test('its text fields, in schema order, without links and tokens', () => {
    expect(textOf({
      '@type': 'card',
      description: 'Second',
      title: 'First',
      href: 'https://example.com/not-text',
      variant: 'a',
    })).toBe('First Second');
  });

  test('a slate field reads as what was typed', () => {
    expect(textOf({ '@type': 'slate', value: slate('Typed words') })).toBe('Typed words');
  });

  test('blocks inside slate stay separate words: list items, paragraphs', () => {
    const li = (text) => ({ type: 'li', children: [{ text }] });
    const value = [
      { type: 'p', children: [{ text: 'Intro' }] },
      { type: 'ul', children: [li('first item; and'), li('the second')] },
    ];
    expect(textOf({ '@type': 'slate', value })).toBe('Intro first item; and the second');
  });

  test('a nested list starts new words, though its item has text before it', () => {
    // A list item holds its own words and then the list nested under it.
    const value = [{
      type: 'ul',
      children: [
        { type: 'li', children: [{ text: 'One' }, { type: 'ul', children: [{ type: 'li', children: [{ text: 'Inner' }] }] }] },
        { type: 'li', children: [{ text: 'Two' }] },
      ],
    }];
    expect(textOf({ '@type': 'slate', value })).toBe('One Inner Two');
  });

  test('inline elements inside slate run on with the text around them', () => {
    const value = [{
      type: 'p',
      children: [{ text: 'un' }, { type: 'strong', children: [{ text: 'believ' }] }, { text: 'able ' },
        { type: 'link', data: { url: '/x' }, children: [{ text: 'here' }] }, { text: '' }],
    }];
    expect(textOf({ '@type': 'slate', value })).toBe('unbelievable here');
  });

  test('a slate block\'s text is its searchableText, and a stored plaintext goes', () => {
    const value = [{ type: 'ul', children: [{ type: 'li', children: [{ text: 'One' }] }, { type: 'li', children: [{ text: 'Two' }] }] }];
    const block = withSearchableText(pageOf({ b: { '@type': 'slate', value, plaintext: 'An old version' } }), options).blocks.b;
    expect(read(block)).toBe('One Two');
    expect('plaintext' in block).toBe(false);
  });

  test('a plaintext at any depth goes, though the block has no text', () => {
    const page = withSearchableText(pageOf({
      s: {
        '@type': 'section',
        blocks: { c: { '@type': 'slate', value: slate(''), plaintext: 'Was here' } },
        blocks_layout: { items: ['c'] },
      },
    }), options);
    expect('plaintext' in page.blocks.s.blocks.c).toBe(false);
  });

  test('a container carries its own text; its children carry theirs', () => {
    const page = withSearchableText(pageOf({
      s: {
        '@type': 'section',
        title: 'Heading',
        blocks: {
          z: { '@type': 'slate', value: slate('Second') },
          a: { '@type': 'slate', value: slate('First') },
        },
        blocks_layout: { items: ['a', 'z'] },
      },
    }), options);
    expect(read(page.blocks.s)).toBe('Heading');
    expect(read(page.blocks.s.blocks.a)).toBe('First');
    expect(read(page.blocks.s.blocks.z)).toBe('Second');
  });

  test('nothing is indexed twice, with containers at every depth', () => {
    expect(allText({
      '@type': 'accordion',
      data: {
        blocks: {
          p1: {
            '@type': 'panel',
            title: 'Panel title',
            blocks: { c: { '@type': 'slate', value: slate('Panel text'), plaintext: 'Panel text' } },
            blocks_layout: { items: ['c'] },
          },
        },
        blocks_layout: { items: ['p1'] },
      },
    }).sort()).toEqual(['Panel text', 'Panel title']);
  });

  test('a region in an object restapi does not walk goes on the block', () => {
    expect(allText({
      '@type': 'inObject',
      box: {
        blocks: { c: { '@type': 'slate', value: slate('Boxed') } },
        blocks_layout: { items: ['c'] },
      },
    })).toEqual(['Boxed']);
  });

  test('a table: object lists, untyped rows and typed cells', () => {
    expect(textOf({
      '@type': 'table',
      caption: 'A caption',
      table: {
        rows: [
          { key: 'r1', cells: [{ key: 'c1', '@type': 'tableHeaderCell', value: slate('Header') }] },
          {
            key: 'r2',
            cells: [{ key: 'c2', '@type': 'tableCell', blocks: [{ '@id': 's', '@type': 'slate', value: slate('Cell') }] }],
          },
        ],
      },
    })).toBe('A caption Header Cell');
  });

  test('a form: its questions, not their ids', () => {
    expect(textOf({
      '@type': 'form',
      title: 'Tell us',
      subblocks: [{ field_id: 'q1', label: 'Your name' }],
    })).toBe('Tell us Your name');
  });

  test('a block type can name its fields, in the order it wants', () => {
    expect(textOf({ '@type': 'ordered', first: 'One', second: 'Two', third: 'Three' })).toBe('Two One');
  });

  test('a named field holding a picked item reads as its title', () => {
    expect(textOf({
      '@type': 'pdf',
      file: [{ '@id': '/files/report', title: 'Annual report', getObjSize: '2 MB' }],
    })).toBe('Annual report');
  });

  test('a field it names that this block is not showing is still left out', () => {
    expect(textOf({ '@type': 'ordered', first: 'One', second: 'Two', showing: 'first' })).toBe('One');
  });

  test('a block type with no schema fails loudly', () => {
    expect(() => textOf({ '@type': 'unknown' })).toThrow(/unknown/);
  });
});

describe('the format: plain text unless the frontend asks for HTML', () => {
  test('plain text by default: the words, as plone.restapi indexes them', () => {
    expect(stored({ '@type': 'card', title: 'First', description: 'Second' })).toBe('First Second');
  });

  test('html when asked for', () => {
    expect(stored({ '@type': 'card', title: 'First' }, 'html')).toBe('<div data-field="title">First</div>');
  });

  test('the same words either way', () => {
    const value = [{ type: 'p', children: [{ text: 'un' }, { type: 'strong', children: [{ text: 'believ' }] }, { text: 'able' }] }];
    expect(htmlText(stored({ '@type': 'slate', value }, 'html'))).toBe(stored({ '@type': 'slate', value }));
  });

  test('another format fails loudly', () => {
    expect(() => stored({ '@type': 'card', title: 'T' }, 'markdown')).toThrow(/markdown/);
  });

  test('a blocks config takes the format too', () => {
    const intl = { formatMessage: (m) => m?.defaultMessage ?? '' };
    const blocksConfig = { card: { id: 'card', blockSchema: { properties: { title: { type: 'string' } } } } };
    const page = pageOf({ b: { '@type': 'card', title: 'T' } });
    expect(withSearchableText(page, searchTextOptions(blocksConfig, intl, page, { format: 'html' })).blocks.b.searchableText)
      .toBe('<div data-field="title">T</div>');
    expect(withSearchableText(page, searchTextOptions(blocksConfig, intl, page)).blocks.b.searchableText).toBe('T');
  });
});

describe('the HTML: each field marked with its path, for a translator', () => {
  test('a field is an element holding its text, its path in data-field', () => {
    expect(htmlOf({ '@type': 'card', title: 'First', description: 'Second' })).toBe(
      '<div data-field="title">First</div><div data-field="description">Second</div>',
    );
  });

  test('text is escaped', () => {
    expect(htmlOf({ '@type': 'card', title: 'A & <b> "q"' })).toBe(
      '<div data-field="title">A &amp; &lt;b&gt; "q"</div>',
    );
  });

  test('slate keeps its markup, each element marked with its position in the value', () => {
    const value = [{
      type: 'p',
      children: [{ text: 'un' }, { type: 'strong', children: [{ text: 'believ' }] }, { text: 'able ' },
        { type: 'link', data: { url: '/x', target: '_blank' }, children: [{ text: 'here' }] }],
    }, { type: 'ul', children: [{ type: 'li', children: [{ text: 'one' }] }] }];
    expect(htmlOf({ '@type': 'slate', value })).toBe(
      '<div data-field="value" data-format="slate">'
      + '<p data-slate="0">un<strong data-slate="1">believ</strong>able <a data-slate="2">here</a></p>'
      + '<ul data-slate="3"><li data-slate="4">one</li></ul></div>',
    );
  });

  test('what an element holds besides its words is not in the text: a link\'s address', () => {
    const link = (url, item) => [{ type: 'p', children: [{ type: 'link', data: { url, item }, children: [{ text: 'here' }] }] }];
    expect(htmlOf({ '@type': 'slate', value: link('/a') }))
      .toBe(htmlOf({ '@type': 'slate', value: link('../b.md', { '@id': '/b', title: 'B' }) }));
  });

  test('a text leaf with marks of its own is marked with its position among the leaves', () => {
    const value = [{ type: 'p', children: [{ text: 'Plain ' }, { text: 'Bold', bold: true }] }];
    expect(htmlOf({ '@type': 'slate', value })).toContain('Plain <span data-slate-leaf="1">Bold</span>');
  });

  test('object lists are reached by position, not by their items\' ids', () => {
    const html = htmlOf({
      '@type': 'table',
      caption: 'A caption',
      table: {
        rows: [
          { key: 'r1', cells: [{ key: 'c1', '@type': 'tableHeaderCell', value: slate('Header') }] },
          { key: 'r2', cells: [{ key: 'c2', '@type': 'tableCell', blocks: [{ '@id': 's', '@type': 'slate', value: slate('Cell') }] }] },
        ],
      },
    });
    expect(html).toContain('data-field="caption"');
    expect(html).toContain('data-field="table/rows/0/cells/0/value"');
    expect(html).toContain('data-field="table/rows/1/cells/0/blocks/0/value"');
  });

  test('a block inside a region the visit can\'t reach is under its key in blocks', () => {
    expect(htmlOf({
      '@type': 'inObject',
      box: { blocks: { c: { '@type': 'slate', value: slate('Boxed') } }, blocks_layout: { items: ['c'] } },
    })).toContain('data-field="box/blocks/c/value"');
  });

  test('a key holding / or ~ is escaped as JSON Pointer escapes it', () => {
    expect(htmlOf({
      '@type': 'inObject',
      box: { blocks: { 'a/b~c': { '@type': 'card', title: 'T' } }, blocks_layout: { items: ['a/b~c'] } },
    })).toContain('data-field="box/blocks/a~1b~0c/title"');
  });

  test('a picked item\'s title is found but not translated: it is the item\'s own', () => {
    expect(htmlOf({ '@type': 'pdf', file: [{ '@id': '/files/report', title: 'Annual report' }] })).toBe(
      '<div data-field="file" data-format="reference" translate="no">Annual report</div>',
    );
  });
});

describe('the HTML names every container in the block: a guide to its ids', () => {
  /**
   * A translation's blocks are copies, each under a new id at every depth (Inka's Translate,
   * cloneBlocksForTranslation). A backend that writes translations has no schema, so the
   * search text names each container whose items have ids, with or without words: a region's
   * holder (`data-regions`: the object holding `blocks` and `blocks_layout`, every list in the
   * layout naming keys of `blocks`), and an object list (`data-list`, keyed by `data-id-field`).
   * A child the indexer visits carries its own.
   */
  const guide = (html) => [...html.matchAll(/<div (data-regions|data-list)="([^"]*)"(?: data-id-field="([^"]*)")?><\/div>/g)]
    .map(([, kind, at, idField]) => (kind === 'data-list' ? `list ${at} by ${idField}` : `regions ${at}`));

  test('object lists at any depth, each with the field its items are keyed by', () => {
    const html = htmlOf({
      '@type': 'table',
      table: {
        rows: [
          { key: 'r1', cells: [{ key: 'c1', '@type': 'tableHeaderCell', value: slate('Header') }] },
          { key: 'r2', cells: [{ key: 'c2', '@type': 'tableCell', blocks: [{ '@id': 's', '@type': 'slate', value: slate('Cell') }] }] },
        ],
      },
    });
    expect(guide(html)).toEqual([
      'list table/rows by key',
      'list table/rows/0/cells by key',
      'list table/rows/1/cells by key',
      'list table/rows/1/cells/0/blocks by @id',
    ]);
  });

  test('a list whose items have no words is named too', () => {
    const html = htmlOf({ '@type': 'form', subblocks: [{ field_id: 'f1' }] });
    expect(guide(html)).toEqual(['list subblocks by field_id']);
    expect(htmlText(html)).toBe('');
  });

  test('regions the indexer visits: the block\'s own, and data\'s', () => {
    expect(guide(htmlOf({
      '@type': 'section',
      title: 'Jobs',
      blocks: { c: { '@type': 'card', title: 'Its own' } },
      blocks_layout: { items: ['c'], aside: [] },
    }))).toEqual(['regions ']);
    expect(guide(htmlOf({
      '@type': 'accordion',
      data: { blocks: { p: { '@type': 'panel', title: 'P' } }, blocks_layout: { items: ['p'] } },
    }))).toEqual(['regions data']);
  });

  test('a region it doesn\'t visit, and what its blocks hold, at their keys', () => {
    const html = htmlOf({
      '@type': 'inObject',
      box: {
        blocks: {
          s: {
            '@type': 'section',
            blocks: { f: { '@type': 'form', subblocks: [{ field_id: 'f1' }] } },
            blocks_layout: { items: ['f'] },
          },
        },
        blocks_layout: { items: ['s'] },
      },
    });
    expect(guide(html)).toEqual([
      'regions box',
      'regions box/blocks/s',
      'list box/blocks/s/blocks/f/subblocks by field_id',
    ]);
  });

  test('a block with no words and children has a guide and nothing else', () => {
    const page = withSearchableText(pageOf({
      b: { '@type': 'section', blocks: { c: { '@type': 'empty' } }, blocks_layout: { items: ['c'] } },
    }), { ...options, format: 'html' });
    expect(page.blocks.b.searchableText).toBe('<div data-regions=""></div>');
    expect(read(page.blocks.b)).toBe('');
  });

  test('a block with no containers has none', () => {
    expect(htmlOf({ '@type': 'card', title: 'T' })).toBe('<div data-field="title">T</div>');
  });

  test('plain text has no guide', () => {
    expect(stored({ '@type': 'form', title: 'T', subblocks: [{ field_id: 'f1' }] }, 'text')).toBe('T');
  });
});

describe('a list of values: its words are labels in a translation', () => {
  /**
   * A list of strings can be both what people read and what is stored (a form's plain options:
   * each is the answer it submits). Its schema says so with `multilingual_options.labels`: the
   * field its translation's labels go in, an object list of `{ label, value }`, and optionally
   * `switch`, a field turned on to use them. The HTML names them for a backend with no schema,
   * after the list's words: `<div data-values="…" data-labels="…" data-switch="…"></div>`. The
   * translation keeps the list, so what it stores is the same in every language.
   */
  const question = (more) => ({
    '@type': 'quiz',
    questions: [{ field_id: 'q1', field_type: 'choice', label: 'Can we call?', ...more }],
  });

  test('named after the words, with the fields its labels and switch are in', () => {
    expect(htmlOf(question({ options: ['Yes', 'No'] }))).toBe(
      '<div data-list="questions" data-id-field="field_id"></div>'
      + '<div data-field="questions/0/label">Can we call?</div>'
      + '<div data-field="questions/0/options/0">Yes</div>'
      + '<div data-field="questions/0/options/1">No</div>'
      + '<div data-values="questions/0/options" data-labels="questions/0/labelled"'
      + ' data-switch="questions/0/labelled_on"></div>',
    );
  });

  test('with no switch declared, none is named', () => {
    expect(htmlOf({ '@type': 'tags', words: ['Red'] })).toBe(
      '<div data-field="words/0">Red</div><div data-values="words" data-labels="named"></div>',
    );
  });

  test('an empty list names nothing', () => {
    expect(htmlOf({ '@type': 'tags', words: [] })).toBeUndefined();
  });

  test('its labels already in use are words like any other, the list not named', () => {
    const html = htmlOf(question({
      showing: 'labelled',
      options: ['Yes'],
      labelled_on: true,
      labelled: [{ label: 'Yes please', value: 'yes' }],
    }));
    expect(html).not.toContain('data-values');
    expect(html).toContain('Yes please');
  });

  test('plain text has no guide', () => {
    expect(stored({ '@type': 'tags', words: ['Red'] }, 'text')).toBe('Red');
  });
});

describe('htmlText: the words of the HTML, as the backend indexes them', () => {
  test('block elements and line breaks part words; any other element runs on', () => {
    expect(htmlText('<div><p>un<u>believ</u>able H<sub>2</sub>O re<a href="/x">ad</a></p>'
      + '<ul><li>one</li><li>two</li></ul>line<br>break</div><div>next</div>'))
      .toBe('unbelievable H2O read one two line break next');
  });

  test('entities are decoded and attributes are not words', () => {
    expect(htmlText('<div data-field="title" class="x">A &amp; B&nbsp;C &#39;d&#39;</div>')).toBe("A & B C 'd'");
  });
});

describe('a page', () => {
  test('blocks in every region get their text', () => {
    const page = { blocks: { f: { '@type': 'card', title: 'In the footer' } }, blocks_layout: { footer: ['f'] } };
    expect(read(withSearchableText(page, options).blocks.f)).toBe('In the footer');
  });

  test('text from before is replaced, at any depth', () => {
    const out = withSearchableText(pageOf({
      s: {
        '@type': 'section',
        title: 'New',
        searchableText: 'stale',
        blocks: { c: { '@type': 'empty', searchableText: 'stale' } },
        blocks_layout: { items: ['c'] },
      },
    }), options);
    expect(read(out.blocks.s)).toBe('New');
    expect(out.blocks.s.blocks.c.searchableText).toBeUndefined();
  });

  test('a block with no text carries none, even if it had some', () => {
    const out = withSearchableText(pageOf({ e: { '@type': 'empty', searchableText: 'stale' } }), options);
    expect('searchableText' in out.blocks.e).toBe(false);
  });

  test('the input is not changed', () => {
    const page = pageOf({ b: { '@type': 'card', title: 'T' } });
    const before = JSON.stringify(page);
    withSearchableText(page, options);
    expect(JSON.stringify(page)).toBe(before);
  });
});

describe('template blocks', () => {
  const locked = { '@template': { '@id': '/t', instance: 'i', fixed: true, readOnly: true } };

  test('a block the template owns is left out: shared chrome is on every page', () => {
    expect(textOf({ '@type': 'card', title: 'Shared', ...locked })).toBeUndefined();
  });

  test('an editable fixed block is the page\'s', () => {
    expect(textOf({ '@type': 'card', title: 'Mine', '@template': { ...locked['@template'], readOnly: false } })).toBe('Mine');
  });

  test('page content in a slot inside a locked block is the page\'s', () => {
    expect(allText({
      '@type': 'section',
      title: 'Shared heading',
      ...locked,
      blocks: {
        chrome: { '@type': 'slate', value: slate('Shared text'), plaintext: 'Shared text', ...locked },
        mine: { '@type': 'slate', value: slate('Page text'), '@template': { '@id': '/t', instance: 'i', slot: 's' } },
      },
      blocks_layout: { items: ['chrome', 'mine'] },
    // A locked Text block is the template's like any other: its stored plaintext, which
    // restapi would read, goes too.
    })).toEqual(['Page text']);
  });
});

describe("a template's own document", () => {
  // Its blocks are its own: a person writes them there, and a translator reads them from its
  // search text. Shared chrome is left out of the pages that use it, not out of itself (a
  // template is never a search result: a frontend leaves the type out).
  const intl = { formatMessage: (message) => message?.defaultMessage ?? '' };
  // The site's footer region forces the footer, as a site's chrome does.
  const blocksConfig = {
    _page: {
      id: '_page',
      schema: () => ({
        properties: { items: { widget: 'blocks_layout', allowedLayouts: ['/en/templates/footer'] } },
      }),
    },
    card: { id: 'card', blockSchema: { properties: { title: { type: 'string' } } } },
  };
  const lockedBy = (id) => ({ '@template': { '@id': id, fixed: true, readOnly: true, slot: 's' } });
  const paths = { 'resolveuid/f00': '/en/templates/footer' };
  const textsOf = (page) =>
    Object.values(
      withSearchableText(page, searchTextOptions(blocksConfig, intl, page, { templatePath: (id) => paths[id] ?? id })).blocks,
    ).map(read);
  const doc = (extra, templateId) => ({
    ...extra,
    ...pageOf({ c: { '@type': 'card', title: 'Footer words', ...lockedBy(templateId) } }),
  });

  test('its blocks have their text, named by its path', () => {
    expect(textsOf(doc({ '@id': 'http://site/en/templates/footer' }, '/en/templates/footer'))).toEqual(['Footer words']);
  });

  test('its blocks have their text, named by its uid', () => {
    expect(textsOf(doc({ '@id': '/en/templates/footer', UID: 'f00' }, 'resolveuid/f00'))).toEqual(['Footer words']);
  });

  test('a page using the template still leaves them out', () => {
    expect(textsOf(doc({ '@id': '/en/about', UID: 'ab0' }, 'resolveuid/f00'))).toEqual([undefined]);
    expect(textsOf(doc({ '@id': '/en/about' }, '/en/templates/footer'))).toEqual([undefined]);
  });
});

describe('a template inserted into the content, or a forced layout', () => {
  // A forced layout frames every page that uses it: its locked blocks say nothing of this one,
  // so they are left out. A template an editor inserts into the page's content is content the
  // page chose: its blocks are found with the page, locked or not.
  const intl = { formatMessage: (message) => message?.defaultMessage ?? '' };
  const blocksConfig = {
    _page: {
      id: '_page',
      schema: () => ({
        properties: { items: { widget: 'blocks_layout', allowedLayouts: [null, '/templates/layout'] } },
      }),
    },
    card: { id: 'card', blockSchema: { properties: { title: { type: 'string' } } } },
  };
  const locked = (id, title) => ({
    '@type': 'card',
    title,
    '@template': { '@id': id, instance: id, slot: 's', fixed: true, readOnly: true },
  });
  const textsOf = (blocks, settings) => {
    const page = { '@id': '/about', ...pageOf(blocks) };
    const out = withSearchableText(page, searchTextOptions(blocksConfig, intl, page, settings)).blocks;
    return Object.fromEntries(Object.entries(out).map(([id, block]) => [id, read(block)]));
  };

  test("a forced layout's locked blocks are left out; an inserted template's are the page's", () => {
    expect(textsOf({
      l: locked('/templates/layout', 'Layout words'),
      s: locked('/templates/snippet', 'Snippet words'),
    })).toEqual({ l: undefined, s: 'Snippet words' });
  });

  test('stored by uid, each is told apart by the path the caller gives for it', () => {
    const paths = { 'resolveuid/l00': '/templates/layout', 'resolveuid/s00': '/templates/snippet' };
    expect(textsOf(
      { l: locked('resolveuid/l00', 'Layout words'), s: locked('resolveuid/s00', 'Snippet words') },
      { templatePath: (id) => paths[id] ?? id },
    )).toEqual({ l: undefined, s: 'Snippet words' });
  });
});

describe('from a blocks config', () => {
  const intl = { formatMessage: (message) => message?.defaultMessage ?? '' };
  const textOf = (blocksConfig, page) =>
    withSearchableText(page, searchTextOptions(blocksConfig, intl, page)).blocks;

  const grid = {
    id: 'grid',
    blockSchema: {
      properties: { elements: { type: 'array' }, items: { widget: 'blocks_layout' } },
    },
  };
  const card = {
    id: 'card',
    schemaEnhancer: {
      fieldRules: {
        description: { when: { '../elements': { contains: 'copy' } }, else: false },
      },
    },
    blockSchema: {
      properties: { title: { type: 'string' }, description: { widget: 'textarea' } },
    },
  };
  const gridPage = (elements) => ({
    blocks: {
      g: {
        '@type': 'grid',
        elements,
        blocks: { c: { '@type': 'card', title: 'Title', description: 'Copy' } },
        blocks_layout: { items: ['c'] },
      },
    },
    blocks_layout: { items: ['g'] },
  });

  test('a rule that reads the parent sees the parent', () => {
    expect(read(textOf({ grid, card }, gridPage(['copy'])).g.blocks.c)).toBe('Title Copy');
  });

  test('a field the parent hides is left out', () => {
    expect(read(textOf({ grid, card }, gridPage([])).g.blocks.c)).toBe('Title');
  });

  const question = {
    id: 'question',
    searchableFields: ['label', 'options'],
    blockSchema: {
      properties: {
        label: { type: 'string' },
        options: { type: 'array', creatable: true },
        answers: {
          widget: 'object_list',
          subBlocks: false,
          schema: {
            properties: {
              label: { type: 'string' },
              value: { type: 'string', multilingual_options: { language_independent: true } },
            },
          },
        },
      },
    },
  };
  const questionPage = (block) => ({
    blocks: { q: { '@type': 'question', ...block } },
    blocks_layout: { items: ['q'] },
  });

  test('a named field holding a list of strings reads as them', () => {
    const blocks = textOf({ question }, questionPage({ label: 'Pick', options: ['Red', 'Blue'] }));
    expect(read(blocks.q)).toBe('Pick Red Blue');
  });

  test('a plain list of objects gives what people read of each', () => {
    const blocks = textOf({ question }, questionPage({
      label: 'Pick',
      answers: [{ label: 'Green', value: 'token' }],
    }));
    expect(read(blocks.q)).toBe('Pick Green');
  });
});
