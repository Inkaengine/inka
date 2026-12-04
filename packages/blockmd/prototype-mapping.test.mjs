/**
 * Prototype-tag mapping (design: docs/superpowers/specs/2026-08-14-blockmd-unified-mapping-design.md).
 *
 * A prototype is a `<block>` tag read declaratively. Its `${type/part}` refs
 * are the pattern: they both locate the markdown nodes an instance spans and
 * map them to fields. These tests build the mechanism up from the simplest
 * case (one node -> one block) toward the accordion (scoped prototypes,
 * refs-as-pattern, implicit remainder region).
 */
import { describe, it, expect } from 'vitest';
import { parsePrototypes, matchBlocks, keyBlocks, unkeyBlocks, emitBlocks, emitPage, decodePage } from './prototype-mapping.mjs';
import { fieldText } from '@volto-hydra/helpers/blockText.js';

describe('prototype mapping', () => {
  it('maps a paragraph to a slate block via a single-node prototype', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const blocks = matchBlocks(protos, 'Hello world.');
    expect(blocks).toEqual([
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Hello world.' }] }] },
    ]);
  });

  // Which shape an image address is stored in is the FIELD's, not the
  // markdown's. The image block's `url` must be a plain string -- its
  // deserializer calls path2uid() on it with no type check, so an object there
  // makes every save of the page 500. A custom-named image field
  // (hero.image, summary.image) is the opposite: plone.restapi resolves a bare
  // string only in url/href/preview_image, so under any other name the
  // reference object is the only shape anything resolves. `src` gives the
  // string, `link` gives the reference, and the prototype says which the
  // field takes -- blockmd has no schema to ask.
  it('maps an image address as a plain string with `src`', () => {
    const protos = parsePrototypes('<block is="image" url="${img/src}" />');
    expect(matchBlocks(protos, '![](/img.png)')).toEqual([
      { '@type': 'image', url: '/img.png' },
    ]);
  });

  it('maps the same address as one reference object with `link`', () => {
    const protos = parsePrototypes('<block is="hero" image="${img/link}" />');
    expect(matchBlocks(protos, '![](/img.png)')).toEqual([
      { '@type': 'hero', image: { '@id': '/img.png' } },
    ]);
  });

  it('a preview_image is one reference too, not a list of one', () => {
    // It is a single picker, so the dict is the shape the widget writes, and
    // `/link` gives exactly that. `/links` is the list, for a picker that
    // selects several -- one name per shape.
    const protos = parsePrototypes('<block is="video" preview_image="${img/link}" />');
    expect(matchBlocks(protos, '![](/poster.png)')).toEqual([
      { '@type': 'video', preview_image: { '@id': '/poster.png' } },
    ]);
  });

  it('an optional `link` with no image stores nothing rather than an empty object', () => {
    const protos = parsePrototypes('<block is="hero" heading="${h/text}" image="${img?/link}" />');
    expect(matchBlocks(protos, '## Just a heading')).toEqual([
      { '@type': 'hero', heading: 'Just a heading' },
    ]);
  });

  it('maps a paragraph + image to one image block via a two-node prototype', () => {
    const protos = parsePrototypes(
      '<block is="image" description="${p/text}" url="${img/src}" alt="${img/alt}" />',
    );
    const blocks = matchBlocks(protos, 'A caption.\n\n![alt text](/img.png)');
    expect(blocks).toEqual([
      { '@type': 'image', description: 'A caption.', url: '/img.png', alt: 'alt text' },
    ]);
  });

  it('prefers the longer pattern, falling back to the shorter (leftmost-longest)', () => {
    const protos = parsePrototypes([
      '<block is="slate" value="${p/slate}" />',
      '<block is="image" description="${p/text}" url="${img/src}" alt="${img/alt}" />',
    ].join('\n'));
    // A lone paragraph -> slate (the 2-node image pattern can't match two
    // paragraphs); a paragraph + image -> image.
    const blocks = matchBlocks(protos, 'Just prose.\n\nA caption.\n\n![alt](/i.png)');
    expect(blocks).toEqual([
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Just prose.' }] }] },
      { '@type': 'image', description: 'A caption.', url: '/i.png', alt: 'alt' },
    ]);
  });

  it('a tagged leaf with a single slate value emits its wrapped form (not data-json)', () => {
    // A block whose whole body is one slate `value` (e.g. `introduction`) is
    // tagged — a bare paragraph is already `slate`, so the explicit tag is what
    // marks it. Emitting its wrapped form (body = readable markdown), even
    // alongside the `slate` catch-all and carrying template-slot-fill fields.
    const withSlate = parsePrototypes(
      '<block is="slate" value="${p,h*,ul,ol,blockquote,strong,em/slate}" />',
    ).concat(parsePrototypes('<block is="introduction" value="${p,h*/slate}" />', { explicit: true }));
    const intro = { '@type': 'introduction', value: [{ type: 'p', children: [{ text: 'A lead paragraph.' }] }] };
    expect(emitBlocks(withSlate, [intro])).toContain('<block is="introduction">');
    expect(matchBlocks(withSlate, emitBlocks(withSlate, [intro]))).toEqual([intro]);
    // A template slot-fill (slotId/templateId/fixed/readOnly) still wraps, with
    // its value in the body — not dumped whole into a data-json blob.
    const slot = { '@type': 'introduction', value: [{ type: 'p', children: [{ text: 'Slot lead.' }] }],
      slotId: 'default', templateId: '/inka-templates/event-view', templateInstanceId: 'tpl-ev-def', fixed: false, readOnly: false };
    const slotMd = emitBlocks(withSlate, [slot]);
    expect(slotMd).toContain('<block is="introduction"');
    expect(slotMd).not.toContain('data-json=\'{"value"');
  });

  it('href: a plain-string url field maps to/from a `[text](url)` link', () => {
    // Unlike `${…/link}` (the `[{'@id'}]` widget), `${…/href}` is a plain url
    // string — so a long url (e.g. a maps embed) rides in link syntax, not a
    // data-json attr. Tagged so a bare paragraph-link stays slate.
    const protos = parsePrototypes('<block is="maps" title="${a/text}" url="${a/href}" />', { explicit: true });
    const md = '<block is="maps">\n\n[Our office](https://maps.example/a/very/long/embed/url)\n\n</block>';
    const blocks = matchBlocks(protos, md);
    expect(blocks).toEqual([
      { '@type': 'maps', title: 'Our office', url: 'https://maps.example/a/very/long/embed/url' },
    ]);
    // and back out to the same link
    expect(emitBlocks(protos, blocks)).toContain('[Our office](https://maps.example/a/very/long/embed/url)');
  });

  it('scopes a panel prototype in a region and splits the accordion at each h2', () => {
    // The accordion prototype nests a region whose `panel` item is delimited by
    // h2; the panel's content is the implicit remainder. (uid-keying deferred:
    // panel content is asserted as an ordered `blocks` list, not a dict.)
    const protos = parsePrototypes([
      '<block is="slate" value="${p/slate}" />',
      '<block is="accordion" right_arrows>',
      '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="panel" title="${h2/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const md = [
      '<block is="accordion">', '',
      '## First', '', 'First body.', '',
      '## Second', '', 'Second body.', '',
      '</block>',
    ].join('\n');
    const blocks = matchBlocks(protos, md);
    expect(blocks).toEqual([{
      '@type': 'accordion',
      right_arrows: true, // literal-attr coercion (string -> boolean) deferred
      panels: [
        { '@type': 'panel', title: 'First', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'First body.' }] }] }] },
        { '@type': 'panel', title: 'Second', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Second body.' }] }] }] },
      ],
    }]);
  });
});

describe('uid keying', () => {
  it('keys a flat block list into a blocks dict + blocks_layout from assignments', () => {
    const blocks = [
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] },
      { '@type': 'separator', styles: { align: 'left' } },
    ];
    const assignments = [
      { uid: 'p-1', type: 'slate' },
      { uid: 'sep-1', type: 'separator' },
    ];
    expect(keyBlocks(blocks, assignments, accProto)).toEqual({
      blocks: {
        'p-1': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] },
        'sep-1': { '@type': 'separator', styles: { align: 'left' } },
      },
      blocks_layout: { items: ['p-1', 'sep-1'] },
    });
  });

  it('fails loudly when an assignment type does not anchor the block type', () => {
    const blocks = [{ '@type': 'slate', value: [] }];
    const assignments = [{ uid: 'x-1', type: 'image' }];
    expect(() => keyBlocks(blocks, assignments)).toThrow(/anchor|type/i);
  });

  const accProto = parsePrototypes([
    '<block is="accordion">',
    '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="panel" title="${h2/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('keys a nested accordion depth-first: block uid, panel @id, then child uids', () => {
    const blocks = [{
      '@type': 'accordion', right_arrows: true,
      panels: [
        { title: 'First', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] }] },
        { title: 'Second', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'B' }] }] }] },
      ],
    }];
    const assignments = [
      { uid: 'acc-1', type: 'accordion' },
      { id: 'panel-1' },
      { uid: 's-1', type: 'slate' },
      { id: 'panel-2' },
      { uid: 's-2', type: 'slate' },
    ];
    expect(keyBlocks(blocks, assignments, accProto)).toEqual({
      blocks: {
        'acc-1': {
          '@type': 'accordion', right_arrows: true,
          panels: [
            { '@id': 'panel-1', title: 'First', blocks: { 's-1': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] } }, blocks_layout: { items: ['s-1'] } },
            { '@id': 'panel-2', title: 'Second', blocks: { 's-2': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'B' }] }] } }, blocks_layout: { items: ['s-2'] } },
          ],
        },
      },
      blocks_layout: { items: ['acc-1'] },
    });
  });

  it('decodes accordion markdown end-to-end: matchBlocks then keyBlocks', () => {
    const protos = parsePrototypes([
      '<block is="slate" value="${p/slate}" />',
      '<block is="accordion" right_arrows>',
      '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="panel" title="${h2/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const md = [
      '<block is="accordion">', '',
      '## First', '', 'First body.', '',
      '## Second', '', 'Second body.', '',
      '</block>',
    ].join('\n');
    const assignments = [
      { uid: 'acc-1', type: 'accordion' },
      { id: 'panel-1' }, { uid: 's-1', type: 'slate' },
      { id: 'panel-2' }, { uid: 's-2', type: 'slate' },
    ];
    const keyed = keyBlocks(matchBlocks(protos, md), assignments, protos);
    expect(keyed.blocks['acc-1'].panels.map((p) => [p['@id'], p.title, p.blocks_layout.items])).toEqual([
      ['panel-1', 'First', ['s-1']],
      ['panel-2', 'Second', ['s-2']],
    ]);
    expect(keyed.blocks['acc-1'].panels[0].blocks['s-1'].value)
      .toEqual([{ type: 'p', children: [{ text: 'First body.' }] }]);
    expect(keyed.blocks_layout).toEqual({ items: ['acc-1'] });
  });

  it('mints uids when assignments are empty, preserving order and structure', () => {
    const blocks = [
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] },
      { '@type': 'separator', styles: { align: 'left' } },
    ];
    const keyed = keyBlocks(blocks, [], accProto);
    const ids = keyed.blocks_layout.items;
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);                 // unique
    expect(Object.keys(keyed.blocks)).toEqual(ids);    // dict keys track layout order
    expect(keyed.blocks[ids[0]]['@type']).toBe('slate');
    expect(keyed.blocks[ids[1]]['@type']).toBe('separator');
    expect(keyed.blocks[ids[0]].value).toEqual([{ type: 'p', children: [{ text: 'A' }] }]);
  });

  it('mints panel @ids and child uids for a container when assignments are empty', () => {
    const blocks = [{
      '@type': 'accordion', right_arrows: true,
      panels: [
        { title: 'First', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'A' }] }] }] },
        { title: 'Second', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'B' }] }] }] },
      ],
    }];
    const keyed = keyBlocks(blocks, [], accProto);
    const accId = keyed.blocks_layout.items[0];
    const panels = keyed.blocks[accId].panels;
    const ids = [accId, ...panels.map((p) => p['@id']), ...panels.flatMap((p) => p.blocks_layout.items)];
    expect(new Set(ids).size).toBe(ids.length);        // every minted id unique across the page
    expect(panels.map((p) => p.title)).toEqual(['First', 'Second']);
    const child0 = panels[0].blocks_layout.items[0];
    expect(panels[0].blocks[child0]['@type']).toBe('slate');
    expect(panels[0].blocks[child0].value).toEqual([{ type: 'p', children: [{ text: 'A' }] }]);
  });
});

describe('object_list idField (schema-free, named on the region)', () => {
  const protos = () => parsePrototypes([
    '<block is="tbl">',
    '  <region name="rows" widget="object_list" idField="key" typeField="@type">',
    '    <block is="row" label="${h3/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));
  const body = '<block is="tbl">\n\n### Row A\n\n### Row B\n\n</block>';

  it('keys object_list items by the region idField, not a hardcoded @id', () => {
    const keyed = keyBlocks(matchBlocks(protos(), body), [], protos()); // [] = mint uids/ids
    const tbl = Object.values(keyed.blocks)[0];
    expect(Object.keys(tbl.rows[0]).sort()).toEqual(['@type', 'key', 'label']); // @type (default typeField) + `key` idField, no @id
    expect(tbl.rows[0].label).toBe('Row A');
    expect(typeof tbl.rows[0].key).toBe('string');
  });

  it('round-trips: unkey reads the item id back from the idField', () => {
    const p = protos();
    const keyed = keyBlocks(matchBlocks(p, body), [], p);
    const { blocks } = unkeyBlocks(keyed, p);
    // the idField is stripped (it becomes an assignment); @type is KEPT — it's
    // the item's type carrier for a tier-3 data-json fallback (emitItem drops it
    // in the clean form, where decode re-stamps it from the prototype).
    expect(blocks[0].rows).toEqual([{ '@type': 'row', label: 'Row A' }, { '@type': 'row', label: 'Row B' }]);
  });

  it('still defaults to @id when the region names no idField', () => {
    const p = parsePrototypes([
      '<block is="tbl">',
      '  <region name="rows" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="row" label="${h3/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const keyed = keyBlocks(matchBlocks(p, body), [], p);
    expect(Object.keys(Object.values(keyed.blocks)[0].rows[0]).sort()).toEqual(['@id', '@type', 'label']);
  });
});

describe('emit', () => {
  it('emits a slate block as bare paragraph markdown', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const block = { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Hello world.' }] }] };
    expect(emitBlocks(protos, [block])).toBe('Hello world.');
  });
});

describe('emit multi-node', () => {
  it('emits an image-with-caption block as paragraph + image markdown', () => {
    const protos = parsePrototypes(
      '<block is="image" description="${p/text}" url="${img/src}" alt="${img/alt}" />',
    );
    const block = { '@type': 'image', description: 'A caption.', url: '/img.png', alt: 'alt text' };
    expect(emitBlocks(protos, [block])).toBe('A caption.\n\n![alt text](/img.png)');
  });

  it('emits `![]` (not `![undefined]`) when the alt field is absent', () => {
    // The prototype declares an optional `alt`, so p.alt (the field NAME) is
    // truthy; a block with no alt VALUE must still render an empty alt, or it
    // round-trips to the literal string "undefined" and the block tier-3s.
    const protos = parsePrototypes(
      '<block is="image" url="${img/src}" alt="${img?/alt}" title="${img?/title}" />',
    );
    const block = { '@type': 'image', url: '/img.png' }; // no alt, no title
    expect(emitBlocks(protos, [block])).toBe('![](/img.png)');
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([block]);
  });
});

describe('a field named as no HTML attribute can be', () => {
  // CommonMark reads a line as an HTML tag only if its attribute names are
  // legal; `@id` is not, so such a tag decodes as a paragraph of text.
  const protos = parsePrototypes('<block is="slate" value="${p,h*/slate}" />');
  const video = { '@type': 'video', '@id': 'v1', url: '/v.mp4', size: 'full' };
  const heading = { '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'Next' }] }] };

  it('rides in the tag\'s data, so the block comes back', () => {
    expect(matchBlocks(protos, emitBlocks(protos, [video]))).toEqual([video]);
  });

  it('leaves the block after it as markdown', () => {
    const md = emitBlocks(protos, [video, heading]);
    expect(matchBlocks(protos, md)).toEqual([video, heading]);
    expect(md).toContain('## Next');
  });
});

describe('`/text` of a text block reads its words as search text does', () => {
  // One rule for where a word ends, as the helpers' slateText has it: blocks
  // (paragraphs, list items) are separate words; inline content runs on, so a
  // bold syllable stays inside its word. A field read with `/text` from rich text
  // and the search text of that text must not disagree.
  const protos = parsePrototypes(
    '<block is="slate" value="${p,ul,ol/slate}" words="${p,ul,ol/text}" />',
  );

  it('a list: each item is its own words', () => {
    const [block] = matchBlocks(protos, '- Masterbrand – the default\n- Co-brand – a custom logo\n- Endorsed');
    expect(block.words).toBe('Masterbrand – the default Co-brand – a custom logo Endorsed');
    expect(block.words).toBe(fieldText(block.value));
  });

  it('a nested list: its items are words too', () => {
    const [block] = matchBlocks(protos, '- One\n  - Inner\n- Two');
    expect(block.words).toBe(fieldText(block.value));
    expect(block.words).toBe('One Inner Two');
  });

  it('inline formatting and links run on inside a word', () => {
    const [block] = matchBlocks(protos, 'Un**bold**ed and [linked](https://example.org)ness.');
    expect(block.words).toBe('Unbolded and linkedness.');
    expect(block.words).toBe(fieldText(block.value));
  });

  it('a space at a link\'s edge still parts two words', () => {
    const [block] = matchBlocks(protos, 'If your agency requires[ Independent](https://example.org) branding');
    expect(block.words).toBe('If your agency requires Independent branding');
    expect(block.words).toBe(fieldText(block.value));
  });

  it('a link\'s text read into a field keeps its spaces: it is the value as written', () => {
    const linkProtos = parsePrototypes('<block is="maps" title="${a/text}" url="${a/href}" />');
    const [block] = matchBlocks(linkProtos, '[Namur, Belgium ](https://example.org/map)');
    expect(block.title).toBe('Namur, Belgium ');
  });

  it('a space at the end of a paragraph is not a word', () => {
    const value = [{ type: 'p', children: [{ text: 'Uploading of content. ' }] }];
    const md = emitBlocks(protos, [{ '@type': 'slate', value, words: fieldText(value) }]);
    expect(md).not.toContain('data-json');
    const [block] = matchBlocks(protos, md);
    expect(block.value).toEqual(value);
    expect(block.words).toBe('Uploading of content.');
    expect(block.words).toBe(fieldText(block.value));
  });
});

describe('optional NODE (absent) matching — one prototype, present or absent', () => {
  // A `${p?/text}` ref means the NODE is optional: the same prototype matches an
  // instance with OR without that node, so a caption/kicker no longer needs its
  // own separate prototype (the two image forms collapse to one).
  it('bare: one image prototype matches both a captioned and an uncaptioned image', () => {
    const protos = parsePrototypes(
      '<block is="image" description="${p?/text}" url="${img/src}" alt="${img?/alt}" />',
    );
    const withCap = matchBlocks(protos, 'A caption.\n\n![alt](/i.png)');
    expect(withCap).toEqual([{ '@type': 'image', description: 'A caption.', url: '/i.png', alt: 'alt' }]);
    const noCap = matchBlocks(protos, '![alt](/i.png)');
    expect(noCap).toEqual([{ '@type': 'image', url: '/i.png', alt: 'alt' }]);
    expect(matchBlocks(protos, emitBlocks(protos, withCap))).toEqual(withCap);
    expect(matchBlocks(protos, emitBlocks(protos, noCap))).toEqual(noCap);
  });

  it('tagged leaf: one teaser prototype matches with/without head_title and description', () => {
    const protos = parsePrototypes(
      '<block is="teaser" title="${h/text}" head_title="${strong?/text}" href="${h/link}" description="${p?/text}" />',
      { explicit: true },
    );
    const full = matchBlocks(protos, '<block is="teaser">\n\n## [T](/x)\n\n**Kick**\n\nBody.\n\n</block>');
    expect(full).toEqual([{ '@type': 'teaser', title: 'T', head_title: 'Kick', href: { '@id': '/x' }, description: 'Body.' }]);
    const noKicker = matchBlocks(protos, '<block is="teaser">\n\n## [T](/x)\n\nBody.\n\n</block>');
    expect(noKicker).toEqual([{ '@type': 'teaser', title: 'T', href: { '@id': '/x' }, description: 'Body.' }]);
    const noBody = matchBlocks(protos, '<block is="teaser">\n\n## [T](/x)\n\n**Kick**\n\n</block>');
    expect(noBody).toEqual([{ '@type': 'teaser', title: 'T', head_title: 'Kick', href: { '@id': '/x' } }]);
    for (const b of [full, noKicker, noBody]) {
      expect(matchBlocks(protos, emitBlocks(protos, b))).toEqual(b);
    }
  });
});

describe('verify-on-emit', () => {
  it('falls back to a tag when the bare form would over-merge with a neighbour', () => {
    const protos = parsePrototypes([
      '<block is="slate" value="${p/slate}" />',
      '<block is="image" description="${p/text}" url="${img/src}" alt="${img/alt}" />',
      '<block is="image" url="${img/src}" alt="${img/alt}" />',
    ].join('\n'));
    // Bare, "Prose." + an image would re-decode as ONE image-with-caption.
    // Verify-on-emit must break that up so it round-trips to two blocks.
    const blocks = [
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Prose.' }] }] },
      { '@type': 'image', url: '/i.png', alt: 'a' },
    ];
    const md = emitBlocks(protos, blocks);
    expect(matchBlocks(protos, md)).toEqual(blocks);
  });
});

describe('emit container', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p/slate}" />',
    '<block is="accordion" right_arrows>',
    '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="panel" title="${h2/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('emits an accordion as a block tag with h2-delimited panels, round-tripping', () => {
    const block = {
      '@type': 'accordion', right_arrows: true,
      panels: [
        { '@type': 'panel', title: 'First', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'First body.' }] }] }] },
        { '@type': 'panel', title: 'Second', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Second body.' }] }] }] },
      ],
    };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('## First');
    expect(md).toContain('<block is="accordion">');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('emit a container with several regions', () => {
  // A page layout: a sidebar and a main column, each a run of blocks. Its
  // regions are keys of one blocks_layout, so nothing in the markdown of the
  // blocks themselves says where one region ends and the next begins.
  const protos = parsePrototypes([
    '<block is="slate" value="${p/slate}" />',
    '<block is="layout">',
    '  <region name="sidebar" widget="blocks_layout" />',
    '  <region name="main" widget="blocks_layout" />',
    '</block>',
  ].join('\n'), { explicit: true });
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });

  it('names each region, so its blocks read back into it', () => {
    const block = { '@type': 'layout', sidebar: [para('Side.')], main: [para('First.'), para('Second.')] };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('<region name="sidebar">');
    expect(md).toContain('<region name="main">');
    expect(md).not.toContain('data-json');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('leaves out a region the block does not have, rather than give up on the block', () => {
    // A layout with no sidebar stores no sidebar key at all.
    const block = { '@type': 'layout', main: [para('Only.')] };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toContain('data-json');
    expect(md).not.toContain('<region name="sidebar">');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('emitPage / full page round-trip', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p/slate}" />',
    '<block is="accordion" right_arrows>',
    '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="panel" title="${h2/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  const keyed = {
    blocks: {
      'acc-1': {
        '@type': 'accordion', right_arrows: true,
        panels: [
          { '@id': 'panel-1', title: 'First', blocks: { 's-1': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'First body.' }] }] } }, blocks_layout: { items: ['s-1'] } },
          { '@id': 'panel-2', title: 'Second', blocks: { 's-2': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Second body.' }] }] } }, blocks_layout: { items: ['s-2'] } },
        ],
      },
    },
    blocks_layout: { items: ['acc-1'] },
  };

  it('reads uids straight from the keyed shape, depth-first', () => {
    const { assignments } = emitPage(protos, keyed);
    expect(assignments).toEqual([
      { uid: 'acc-1' },
      { id: 'panel-1' }, { uid: 's-1' },
      { id: 'panel-2' }, { uid: 's-2' },
    ]);
  });

  it('emits (markdown, assignments) that decode back to the identical keyed page', () => {
    const { markdown, assignments } = emitPage(protos, keyed);
    expect(keyBlocks(matchBlocks(protos, markdown), assignments, protos)).toEqual(keyed);
  });
});

describe('separator (zero-capture node directive)', () => {
  it('decodes --- to a separator and emits it back', () => {
    const protos = parsePrototypes('<block is="separator" _="${hr}" />');
    expect(matchBlocks(protos, '---')).toEqual([{ '@type': 'separator' }]);
    expect(emitBlocks(protos, [{ '@type': 'separator' }])).toBe('---');
  });
});

describe('decodePage (full page: frontmatter + prototypes + assignments + body -> JSON)', () => {
  it('reconstructs block JSON from a markdown page', () => {
    const md = [
      '---',
      '"@type": Document',
      'title: Hi',
      'assignments:',
      '  - { uid: p-1, type: slate }',
      '  - { uid: sep-2, type: separator }',
      'prototypes: |',
      '  <block is="slate" value="${p/slate}" />',
      '  <block is="separator" _="${hr}" />',
      '---',
      '',
      'Hello world.',
      '',
      '---',
      '',
    ].join('\n');
    expect(decodePage(md)).toEqual({
      '@type': 'Document',
      title: 'Hi',
      blocks: {
        'p-1': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Hello world.' }] }] },
        'sep-2': { '@type': 'separator' },
      },
      blocks_layout: { items: ['p-1', 'sep-2'] },
    });
  });

  it('reads the two-section format: blocks-matched / blocks-tagged / blocks-assignments', () => {
    const md = [
      '---',
      '"@type": Document',
      'blocks-assignments:',       // lean: uid only, type derived from the match
      '  - { uid: h-1 }',
      '  - { uid: b-2 }',
      'blocks-matched: |',         // implicit — auto-matched from bare markdown
      '  <block is="slate" value="${p,h*/slate}" />',
      'blocks-tagged: |',          // explicit — only via its tag
      '  <block is="button" title="${a/text}" href="${a/link}" />',
      '---',
      '',
      '# A heading',
      '',
      '<block is="button">',
      '',
      '[Docs](/docs)',
      '',
      '</block>',
      '',
    ].join('\n');
    const page = decodePage(md);
    expect(page.blocks['h-1']).toEqual({ '@type': 'slate', value: [{ type: 'h1', children: [{ text: 'A heading' }] }] });
    expect(page.blocks['b-2']['@type']).toBe('button');
    expect(page.blocks['b-2'].href).toEqual({ '@id': '/docs' });
    expect(page.blocks_layout.items).toEqual(['h-1', 'b-2']);
  });
});

describe('title (match-only h1)', () => {
  it('matches an h1 to a bare title block, storing nothing from it', () => {
    const protos = parsePrototypes('<block is="title" _="${h1}" />');
    expect(matchBlocks(protos, '# Hello')).toEqual([{ '@type': 'title' }]);
  });
});

describe('alternation (slate default over many node kinds)', () => {
  it('a heading decodes to slate via a node set', () => {
    const protos = parsePrototypes('<block is="slate" value="${p|h2|h3/slate}" />');
    expect(matchBlocks(protos, '## A heading'))
      .toEqual([{ '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'A heading' }] }] }]);
  });

  it('breaks an equal-specificity tie by source order — later prototype wins (CSS cascade)', () => {
    // `${h1}` and the `${…h1…}` set are both type-level (equal specificity), so
    // they tie; title declared AFTER slate wins the h1, like a later CSS rule.
    const protos = parsePrototypes([
      '<block is="slate" value="${p,h1,h2/slate}" />',
      '<block is="title" _="${h1}" />',
    ].join('\n'));
    expect(matchBlocks(protos, '# Title\n\n## Sub')).toEqual([
      { '@type': 'title' },
      { '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'Sub' }] }] },
    ]);
  });

  it('the earlier prototype loses the tie — title BEFORE slate makes an h1 a slate', () => {
    const protos = parsePrototypes([
      '<block is="title" _="${h1}" />',
      '<block is="slate" value="${p,h1,h2/slate}" />',
    ].join('\n'));
    expect(matchBlocks(protos, '# X')).toEqual([
      { '@type': 'slate', value: [{ type: 'h1', children: [{ text: 'X' }] }] },
    ]);
  });

  it('a multi-node run is more specific (compound) and outranks a single-node prototype', () => {
    // image+caption (2 type slots) beats bare slate (1) by specificity, though declared first
    const protos = parsePrototypes([
      '<block is="image" description="${p/text}" url="${img/src}" />',
      '<block is="slate" value="${p,h*/slate}" />',
    ].join('\n'));
    const md = '![alt](/x.png)\n\ncaption text';
    expect(matchBlocks(protos, md)).toEqual([
      { '@type': 'image', description: 'caption text', url: '/x.png' },
    ]);
  });
});

describe('lone-bold/italic paragraph parts', () => {
  // topNodes lifts a paragraph whose only child is a strong/em into that node,
  // so a ref can target it directly (`${em/…}`). The part accessors must put the
  // paragraph wrapper back — a slate value is a list of block nodes, not an inline.
  it('${em/slate} reconstructs the paragraph around a lifted italic', () => {
    const protos = parsePrototypes('<block is="x" value="${em/slate}" />');
    expect(matchBlocks(protos, '*just italic*')).toEqual([{
      '@type': 'x',
      value: [{ type: 'p', children: [{ type: 'em', children: [{ text: 'just italic' }] }] }],
    }]);
  });

  it('${em/richtext} yields an HTML rich-text field (the Volto RichText shape)', () => {
    // A `richtext` WIDGET stores HTML, not slate. (Slate FIELDS use `/slate`.)
    const protos = parsePrototypes('<block is="hero" description="${em/richtext}" />');
    expect(matchBlocks(protos, '*Fitted, not forced.*')).toEqual([{
      '@type': 'hero',
      description: { 'content-type': 'text/html', data: '<em>Fitted, not forced.</em>', encoding: 'utf-8' },
    }]);
  });
});

describe('codeExample (tabs region over pre fences)', () => {
  it('decodes tabs split at h3, each a label + fenced code', () => {
    const protos = parsePrototypes([
      '<block is="codeExample">',
      '  <region name="tabs" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const md = [
      '<block is="codeExample">', '',
      '### Bash', '', '```bash', 'echo hi', '```', '',
      '### JS', '', '```javascript', 'console.log(1)', '```', '',
      '</block>',
    ].join('\n');
    expect(matchBlocks(protos, md)).toEqual([{
      '@type': 'codeExample',
      tabs: [
        { '@type': 'tab', label: 'Bash', language: 'bash', code: 'echo hi' },
        { '@type': 'tab', label: 'JS', language: 'javascript', code: 'console.log(1)' },
      ],
    }]);
  });
});

describe('tier-3 data tag decode', () => {
  it('reconstructs a raw block from a self-closing data tag', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const md = '<block is="separator" data-json=\'{"styles":{"align":"left"}}\' />';
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'separator', styles: { align: 'left' } }]);
  });

  it('keeps every attribute as a field, a `uid` too, and merges data-json', () => {
    // A block's uid comes from the page's assignments, never a tag attribute, so
    // an attribute named `uid` is a field of that name: dropping it lost data.
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const md = '<block is="button" uid="b-1" title="Go" data-json=\'{"inneralign":"left"}\' />';
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'button', uid: 'b-1', title: 'Go', inneralign: 'left' }]);
  });
});

// The forms before bound attributes, which the reader must now refuse. Kept out
// of the tags the migration rewrote, so they stay as written.
const OLD_UNQUOTED = ['<block is="toc"', 'levels=3 />'].join(' ');
const OLD_DICT = ['<block is="toc"', 'styles:align="left" />'].join(' ');
const OLD_TYPE = ['<block', 'type="toc" />'].join(' ');

describe('a value that is not plain text is a bound attribute: `:field` holds JSON', () => {
  // As in Vue: `field="…"` is always text, and `:field="…"` is always data.
  // Markdown decodes without schemas, so the syntax alone has to say a value is
  // a number, a list or an object; one rule says it for all of them, per field,
  // so one such field no longer sends its whole block to data-json.
  const cases = [
    ['an object', { '@type': 'separator', styles: { align: 'left', backgroundColor: 'grey' } },
      [`:styles='{"align":"left","backgroundColor":"grey"}'`]],
    ['a colon in a key', { '@type': 'image', styles: { 'size:noprefix': 'medium' } },
      [`:styles='{"size:noprefix":"medium"}'`]],
    ['typed values', { '@type': 'separator', styles: { noLine: false, span: 2 } },
      [`:styles='{"noLine":false,"span":2}'`]],
    ['a list', { '@type': 'cards', itemDefaults_elements: ['copy'] },
      [`:itemDefaults_elements='["copy"]'`]],
    ['an empty list', { '@type': 'search', facets: [] }, [':facets="[]"']],
    ['a nested object', { '@type': 'listing', querystring: { query: [{ i: 'portal_type', v: ['News Item'] }] } },
      [`:querystring='{"query":[{"i":"portal_type","v":["News Item"]}]}'`]],
    ['a number and a boolean', { '@type': 'toc', levels: 3, ordered: false }, [':levels="3"', ':ordered="false"']],
    ['null', { '@type': 'toc', title: null }, [':title="null"']],
    ['text a plain attribute cannot hold', { '@type': 'toc', title: 'Say "hi"' }, [`:title='"Say \\"hi\\""'`]],
    ["an apostrophe inside bound JSON", { '@type': 'toc', tags: ["editor's"] }, [':tags=\'["editor&#39;s"]\'']],
  ];
  for (const [name, block, wantAttrs] of cases) {
    it(`emits ${name} as attrs and round-trips`, () => {
      const md = emitBlocks([], [block]);
      for (const a of wantAttrs) expect(md).toContain(a);
      expect(md).not.toContain('data-json');
      expect(matchBlocks([], md)).toEqual([block]);
    });
  }

  it('drops an empty dict field entirely', () => {
    const md = emitBlocks([], [{ '@type': 'separator', styles: {}, title: 'X' }]);
    expect(md).not.toContain('styles');
    expect(matchBlocks([], md)).toEqual([{ '@type': 'separator', title: 'X' }]);
  });

  it('keeps a prototyped block light when it also has a list field', () => {
    const protos = parsePrototypes([
      '<block is="slate" value="${p|h2/slate}" />',
      '<block is="cards">',
      '  <region name="blocks" widget="blocks_layout">',
      '    <block is="card" title="${h2/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const block = { '@type': 'cards', itemDefaults_elements: ['copy'], blocks: [{ '@type': 'card', title: 'One' }] };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain(`:itemDefaults_elements='["copy"]'`);
    expect(md).toContain('## One');
    expect(md).not.toContain('data-json');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('a field named `type` is an ordinary attribute: the tag names its type with `is`', () => {
    const block = { '@type': 'inPageAlert', type: 'info', copy: [{ type: 'p', children: [{ text: 'Hi' }] }] };
    const md = emitBlocks([], [block]);
    expect(md).toMatch(/^<block is="inPageAlert" type="info" :copy=/);
    expect(md).not.toContain('data-json');
    expect(matchBlocks([], md)).toEqual([block]);
  });

  it('a field named like the tag\'s own attribute goes to data-json alone', () => {
    const block = { '@type': 'x', is: 'a field', copy: 'Text' };
    const md = emitBlocks([], [block]);
    expect(md).toBe(`<block is="x" copy="Text" data-json='{"is":"a field"}' />`);
    expect(matchBlocks([], md)).toEqual([{ '@type': 'x', copy: 'Text', is: 'a field' }]);
  });

  it('refuses a block tag that names its type with `type`', () => {
    expect(() => matchBlocks([], OLD_TYPE)).toThrow(/is="…"/);
  });

  it('refuses an unquoted value: text is quoted, data is bound', () => {
    expect(() => matchBlocks([], OLD_UNQUOTED)).toThrow(/:levels/);
  });

  it('refuses the old `field:key` object form', () => {
    expect(() => matchBlocks([], OLD_DICT)).toThrow(/:styles/);
  });

  it('still decodes the legacy data-json form (backward compatible)', () => {
    const md = '<block is="separator" data-json=\'{"styles":{"align":"left"}}\' />';
    expect(matchBlocks([], md)).toEqual([{ '@type': 'separator', styles: { align: 'left' } }]);
  });
});

describe('codeExample emit + tier-3 emit', () => {
  const cx = parsePrototypes([
    '<block is="codeExample">',
    '  <region name="tabs" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('emits a codeExample back to wrapped tabs (round-trip)', () => {
    const block = { '@type': 'codeExample', tabs: [
      { '@type': 'tab', label: 'Bash', language: 'bash', code: 'echo hi' },
      { '@type': 'tab', label: 'JS', language: 'javascript', code: 'console.log(1)' },
    ] };
    expect(matchBlocks(cx, emitBlocks(cx, [block]))).toEqual([block]);
  });

  it('emits an un-prototyped type as a tier-3 data tag that decodes back', () => {
    const block = { '@type': 'button', title: 'Go', inneralign: 'left' };
    expect(matchBlocks(cx, emitBlocks(cx, [block]))).toEqual([block]);
  });
});

describe('slateTable (iterate-children regions)', () => {
  // The REAL default declaration: a row is a `${tr}`, a header cell a
  // `${th/slate}`, a data cell a `${td/slate}`, the cell's `type` its type field.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const md = ['<block is="slateTable">', '', '| A | B |', '| --- | --- |', '| c | d |', '', '</block>'].join('\n');

  it('decodes table -> rows -> cells, the first row header cells', async () => {
    const r = matchBlocks(await protosP, md);
    expect(r[0]['@type']).toBe('slateTable');
    expect(r[0].table.rows.map((row) => row.cells.map((c) => [c.type, c.value[0].children[0].text])))
      .toEqual([[['header', 'A'], ['header', 'B']], [['data', 'c'], ['data', 'd']]]);
  });

  // Frontends render rows and cells keyed by their id (`expand(rows, null, 'key')`).
  // Without one, every row and cell shares `@uid: undefined`, collapses to the last
  // item, and the whole table shows the last cell's text.
  it('keying gives every row and cell its own key', async () => {
    const protos = await protosP;
    const { blocks } = keyBlocks(matchBlocks(protos, md), [], protos);
    const table = Object.values(blocks).find((b) => b['@type'] === 'slateTable');
    const rowKeys = table.table.rows.map((row) => row.key);
    const cellKeys = table.table.rows.flatMap((row) => row.cells.map((c) => c.key));
    expect(rowKeys.every(Boolean)).toBe(true);
    expect(cellKeys.every(Boolean)).toBe(true);
    expect(new Set([...rowKeys, ...cellKeys]).size).toBe(rowKeys.length + cellKeys.length);
  });

  it('emits a markdown table and decodes back', async () => {
    const protos = await protosP;
    const cell = (type, x) => ({ type, value: [{ type: 'p', children: [{ text: x }] }] });
    const block = { '@type': 'slateTable', table: { celled: true, rows: [
      { cells: [cell('header', 'A'), cell('header', 'B')] },
      { cells: [cell('data', 'c'), cell('data', 'd')] },
    ] } };
    const out = emitBlocks(protos, [block]);
    expect(out).toContain('| A | B |');
    expect(out).toContain('table.celled');
    expect(out).not.toMatch(/data-json/);
    expect(matchBlocks(protos, out)).toEqual([block]);
  });
});

describe('typed attributes', () => {
  // A bound field decodes AT ITS position, so what emit writes next is in the
  // authored order — a re-emit of unchanged content is byte-identical.
  it('keeps a dict field where it was written', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const [block] = matchBlocks(protos, `<block is="toc" :styles='{"align":"left"}' :levels="3" />`);
    expect(Object.keys(block)).toEqual(['@type', 'styles', 'levels']);
  });

  it('decodes HTML booleans (bare=true), bound numbers, quoted strings', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const md = '<block is="toc" celled :levels="3" title="Contents" />';
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'toc', celled: true, levels: 3, title: 'Contents' }]);
  });
});

describe('gridBlock (scoped teaser, blocks_layout, no per-card wrapper)', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p|h2/slate}" />',
    '<block is="image" url="${img/src}" alt="${img/alt}" />',
    '<block is="gridBlock">',
    '  <region name="blocks" widget="blocks_layout">',
    '    <block is="teaser" title="${h2/text}" description="${p/text}" url="${img/src}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('reads each ## card + copy + image as a teaser, and round-trips', () => {
    const md = [
      '<block is="gridBlock">', '',
      '## Card One', '', 'Copy one.', '', '![](/a)', '',
      '## Card Two', '', 'Copy two.', '', '![](/b)', '',
      '</block>',
    ].join('\n');
    const block = matchBlocks(protos, md)[0];
    expect(block['@type']).toBe('gridBlock');
    expect(block.blocks.map((t) => [t['@type'], t.title, t.description, t.url])).toEqual([
      ['teaser', 'Card One', 'Copy one.', '/a'],
      ['teaser', 'Card Two', 'Copy two.', '/b'],
    ]);
    // the scoped teaser is inside the grid; the same markdown outside would be slate/image
    expect(matchBlocks(protos, '## Solo\n\nText.').every((b) => b['@type'] === 'slate')).toBe(true);
  });
});

describe('columns (nested blocks_layout container-in-container)', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p,strong,em/slate}" />',
    '<block is="columns">',
    '  <region name="columns" widget="blocks_layout">',
    '    <block is="column">',
    '      <region name="items" widget="blocks_layout" />',
    '    </block>',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('decodes columns -> column -> slates, ordered by the region\'s own layout key', () => {
    const md = [
      '<block is="columns">', '',
      '<block is="column">', '', '**Compliance**', '', 'Body one.', '', '</block>', '',
      '<block is="column">', '', '**Design**', '', 'Body two.', '', '</block>', '',
      '</block>',
    ].join('\n');
    const block = matchBlocks(protos, md)[0];
    expect(block['@type']).toBe('columns');
    // region name "columns" -> children at block.columns; nested "items" -> block.items
    expect(block.columns.map((c) => c['@type'])).toEqual(['column', 'column']);
    expect(block.columns[0].items.map((s) => s['@type'])).toEqual(['slate', 'slate']);
  });
});

describe('h* any heading', () => {
  it('matches any heading level for the slate default', () => {
    const protos = parsePrototypes('<block is="slate" value="${p|h*/slate}" />');
    expect(matchBlocks(protos, '#### Deep')).toEqual([{ '@type': 'slate', value: [{ type: 'h4', children: [{ text: 'Deep' }] }] }]);
    expect(matchBlocks(protos, 'Text.')).toEqual([{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Text.' }] }] }]);
  });
});

describe('relative heading depth ${h}', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p|h*/slate}" />',
    '<block is="accordion">',
    '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="panel" title="${h/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('resolves to the delimiter level at the current depth', () => {
    const md2 = ['<block is="accordion">', '', '## Two A', '', '### deeper', '', '## Two B', '', 'x', '', '</block>'].join('\n');
    const b2 = matchBlocks(protos, md2, 2)[0]; // depth 2 -> split at h2
    expect(b2.panels.map((p) => p.title)).toEqual(['Two A', 'Two B']);
    expect(b2.panels[0].blocks[0].value[0].type).toBe('h3'); // ### stays as content

    const md3 = ['<block is="accordion">', '', '### Three A', '', '### Three B', '', '</block>'].join('\n');
    const b3 = matchBlocks(protos, md3, 3)[0]; // depth 3 -> same ${h} now splits at h3
    expect(b3.panels.map((p) => p.title)).toEqual(['Three A', 'Three B']);
  });
});

describe('relative depth round-trip', () => {
  it('emits ${h} at the current depth and decodes back', () => {
    const protos = parsePrototypes([
      '<block is="slate" value="${p|h*/slate}" />',
      '<block is="accordion">',
      '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="panel" title="${h/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'));
    const block = { '@type': 'accordion', panels: [
      { '@type': 'panel', title: 'One', blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'body' }] }] }] },
    ] };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('## One'); // depth 2 -> h2
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('grid headline as heading (container scalar-ref)', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p|h*/slate}" />',
    '<block is="gridBlock" headline="${h/text}">',
    '  <region name="blocks" widget="blocks_layout">',
    '    <block is="teaser" title="${h/text}" description="${p/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('reads a leading heading as headline, cards one deeper, round-trips', () => {
    const block = { '@type': 'gridBlock', headline: 'The Grid', blocks: [
      { '@type': 'teaser', title: 'Card One', description: 'Copy.' },
      { '@type': 'teaser', title: 'Card Two', description: 'More.' },
    ] };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('## The Grid');
    expect(md).toContain('### Card One');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('a grid with no headline emits none and round-trips', () => {
    const block = { '@type': 'gridBlock', blocks: [{ '@type': 'teaser', title: 'Only', description: 'x' }] };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/^## /m); // no h2 headline line
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('local overrides', () => {
  const acc = parsePrototypes([
    '<block is="slate" value="${p|h*/slate}" />',
    '<block is="accordion" right_arrows>',
    '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="panel" title="${h/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('attribute override: an instance attr beats the prototype default', () => {
    const md = ['<block is="accordion" :right_arrows="false">', '', '## A', '', 'x', '', '</block>'].join('\n');
    expect(matchBlocks(acc, md)[0].right_arrows).toBe(false); // proto default is true
  });

  it('light tag: a named-type tag with a clean body decodes via its prototype', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    expect(matchBlocks(protos, '<block is="slate">\n\nHello.\n\n</block>'))
      .toEqual([{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Hello.' }] }] }]);
  });

  it('inline <region>: an explicit region tag sets that region content', () => {
    const md = [
      '<block is="accordion">', '',
      '<region name="panels" idField="@id" typeField="@type">', '',
      '## First', '', 'one', '',
      '## Second', '', 'two', '',
      '</region>', '',
      '</block>',
    ].join('\n');
    expect(matchBlocks(acc, md)[0].panels.map((p) => p.title)).toEqual(['First', 'Second']);
  });
});

describe('<fields> tag', () => {
  const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');

  it('hoists an uncovered field, keeping the body clean, and round-trips', () => {
    const block = { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Prose.' }] }], styles: { align: 'left' } };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('Prose.');       // body stays clean markdown
    expect(md).toContain('<fields');      // styles hoisted, not tier-3
    expect(md).not.toMatch(/data='[^']*"value"/); // value is NOT dumped in data
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('decodes multiple fields from one <fields> tag', () => {
    const md = '<block is="slate">\n\nHi.\n\n<fields fixed data-json=\'{"styles":{"align":"left"}}\' />\n\n</block>';
    expect(matchBlocks(protos, md)).toEqual([
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Hi.' }] }], fixed: true, styles: { align: 'left' } },
    ]);
  });
});

describe('<fields> enclosing (propagate fields to every wrapped block)', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p/slate}" />',
    '<block is="separator" _="${hr}" />',
  ].join('\n'));

  it('stamps a wrapper\'s fields onto every enclosed block as defaults', () => {
    const md = [
      '<fields slotId="rendering" templateInstanceId="ti-1">', '',
      'First.', '',
      'Second.', '',
      '</fields>',
    ].join('\n');
    expect(matchBlocks(protos, md)).toEqual([
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'First.' }] }], slotId: 'rendering', templateInstanceId: 'ti-1' },
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Second.' }] }], slotId: 'rendering', templateInstanceId: 'ti-1' },
    ]);
  });

  it('lets an enclosed block override an inherited field (block wins)', () => {
    const md = [
      '<fields slotId="rendering">', '',
      '<block is="slate" slotId="schema">', '', 'Body.', '', '</block>', '',
      '</fields>',
    ].join('\n');
    expect(matchBlocks(protos, md)[0].slotId).toBe('schema');
  });

  it('merges nested wrappers — outer fills what inner did not set', () => {
    const md = [
      '<fields templateInstanceId="ti-1">', '',
      '<fields slotId="rendering">', '',
      'Body.', '',
      '</fields>', '',
      '</fields>',
    ].join('\n');
    expect(matchBlocks(protos, md)[0]).toMatchObject({
      '@type': 'slate', templateInstanceId: 'ti-1', slotId: 'rendering',
    });
  });
});

describe('emit: hoist shared fields into <fields> wrappers', () => {
  const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
  const keyed = {
    blocks: {
      a: { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'One.' }] }], templateInstanceId: 'ti', slotId: 'schema' },
      b: { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Two.' }] }], templateInstanceId: 'ti', slotId: 'rendering' },
      c: { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Three.' }] }], templateInstanceId: 'ti', slotId: 'rendering' },
    },
    blocks_layout: { items: ['a', 'b', 'c'] },
  };

  it('factors what all blocks share into one outer wrapper (not repeated per block)', () => {
    const { markdown } = emitPage(protos, keyed);
    expect((markdown.match(/templateInstanceId=/g) || []).length).toBe(1); // hoisted once
    expect(markdown).toMatch(/<fields[^>]*slotId="rendering"/);            // b,c share a run
  });

  it('round-trips the hoisted page back to the same blocks', () => {
    const { markdown } = emitPage(protos, keyed);
    expect(matchBlocks(protos, markdown)).toEqual([
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'One.' }] }], templateInstanceId: 'ti', slotId: 'schema' },
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Two.' }] }], templateInstanceId: 'ti', slotId: 'rendering' },
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Three.' }] }], templateInstanceId: 'ti', slotId: 'rendering' },
    ]);
  });
});

describe('link widget (/link)', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*,ul,ol,blockquote,a/slate}" />'),
    ...parsePrototypes('<block is="button" title="${a/text}" href="${a/link}" />', { explicit: true }),
  ];

  it('decodes a button light tag into title + object-browser href', () => {
    const md = '<block is="button">\n\n[Docs](/docs)\n\n</block>';
    expect(matchBlocks(protos, md)).toEqual([
      { '@type': 'button', title: 'Docs', href: { '@id': '/docs' } },
    ]);
  });

  it('leaves a bare lone link as a slate paragraph, not a button', () => {
    expect(matchBlocks(protos, '[Docs](/docs)')[0]['@type']).toBe('slate');
  });

  it('emits a button as a light tag (explicit), the link clean, not tier-3', () => {
    const block = { '@type': 'button', title: 'Docs', href: { '@id': '/docs' } };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('<block is="button">');
    expect(md).toContain('[Docs](/docs)');
    expect(md).not.toContain('data=');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('reads the href from a link inside a heading (teaser)', () => {
    const teaser = parsePrototypes(
      '<block is="teaser" title="${h/text}" href="${h/link}" description="${p/text}" />');
    const block = {
      '@type': 'teaser', title: 'Headline', href: { '@id': '/page' }, description: 'Lorem.',
    };
    const md = emitBlocks(teaser, [block]);
    expect(md).toContain('[Headline](/page)');
    expect(matchBlocks(teaser, md)).toEqual([block]);
  });

  // A teaser's href is a LIST of one (plone.restapi's teaser serializer reads
  // href[0]), so its prototype reads `/links`; one link in the heading is the
  // whole list, both ways.
  it('writes a /links field holding one reference as the heading link (teaser)', () => {
    const teaser = parsePrototypes(
      '<block is="teaser" title="${h/text}" href="${h/links}" description="${p/text}" />');
    const block = {
      '@type': 'teaser', title: 'Headline', href: [{ '@id': '/page' }], description: 'Lorem.',
    };
    const md = emitBlocks(teaser, [block]);
    expect(md).toContain('[Headline](/page)');
    expect(md).not.toContain('href=');
    expect(matchBlocks(teaser, md)).toEqual([block]);
  });
});



describe('required elements — a ref must resolve for the prototype to match', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p|h*|ul|ol|blockquote/slate}" />',
    '<block is="teaser" title="${h/text}" href="${h/link}" description="${p/text}" />',
  ].join('\n'));

  it('does not grab a linkless heading + paragraph as a teaser (href is required)', () => {
    expect(matchBlocks(protos, '## Heading\n\nLorem.').map((b) => b['@type']))
      .toEqual(['slate', 'slate']);
  });

  it('matches a teaser only when the heading actually has a link', () => {
    const [t] = matchBlocks(protos, '## [Read more](/page)\n\nLorem.');
    expect(t['@type']).toBe('teaser');
    expect(t.href).toEqual({ '@id': '/page' });
  });
});

describe('adjacent bare-text leaves are one leaf (Slate normalisation)', () => {
  it('accepts split text leaves as clean, since markdown merges them', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    // Slate can store "Hello world." as two adjacent leaves (an editing artifact);
    // markdown merges them, and the comparison treats the two forms as equal.
    const block = { '@type': 'slate', value: [{ type: 'p', children: [
      { text: 'Hello ' }, { text: 'world.' },
    ] }] };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toContain('data='); // clean, not tier-3
    expect(md).toContain('Hello world.');
  });
});

describe('explicit prototypes — require the tag, never match bare', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*,ul,ol,blockquote/slate}" />'),
    ...parsePrototypes('<block is="teaser" title="${h/text}" href="${h/link}" description="${p/text}" />', { explicit: true }),
  ];

  it('does not grab a bare heading-link + prose (stays two slates)', () => {
    expect(matchBlocks(protos, '## [See docs](/docs)\n\nProse.').map((b) => b['@type']))
      .toEqual(['slate', 'slate']);
  });

  it('matches only via an explicit <block is="teaser"> tag', () => {
    const md = '<block is="teaser">\n\n## [See docs](/docs)\n\nProse.\n\n</block>';
    const [t] = matchBlocks(protos, md);
    expect(t['@type']).toBe('teaser');
    expect(t.href).toEqual({ '@id': '/docs' });
  });
});

describe('format leaning: comma delimiter, data-json, optional assignment type', () => {
  it('comma is the node-set delimiter, matching like pipe (h* wildcard kept)', () => {
    const protos = parsePrototypes('<block is="slate" value="${p,h*,ul,ol,blockquote/slate}" />');
    expect(matchBlocks(protos, '## Head')).toEqual([{ '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'Head' }] }] }]);
    expect(matchBlocks(protos, 'Para.')).toEqual([{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Para.' }] }] }]);
  });

  it('a tier-3 fallback uses data-json, leaving a real `data` field intact', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const md = `<block is="teaser" data-json='{"title":"T","data":{"x":1}}' />`;
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'teaser', title: 'T', data: { x: 1 } }]);
  });

  it('keyBlocks accepts an assignment carrying only a uid (no type)', () => {
    const blocks = [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'x' }] }] }];
    const { blocks: keyed, blocks_layout } = keyBlocks(blocks, [{ uid: 'u1' }]);
    expect(blocks_layout.items).toEqual(['u1']);
    expect(keyed.u1['@type']).toBe('slate');
  });

  it('emitPage no longer writes type into assignments', () => {
    const keyed = { blocks: { u1: { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'hi' }] }] } }, blocks_layout: { items: ['u1'] } };
    const protos = parsePrototypes('<block is="slate" value="${p,h*/slate}" />');
    const { assignments } = emitPage(protos, keyed);
    expect(assignments).toEqual([{ uid: 'u1' }]);
  });
});

describe('greedy container — bare codeExample, no wrapper', () => {
  const protos = parsePrototypes([
    '<block is="slate" value="${p,h*/slate}" />',
    '<block is="codeExample">',
    '  <region name="tabs" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/text}" />',
    '  </region>',
    '</block>',
  ].join('\n'));

  it('greedily consumes consecutive ### + fence panels as one codeExample', () => {
    const md = ['### Nuxt', '```vue', '<template/>', '```', '', '### Next', '```jsx', 'x', '```'].join('\n');
    const [block, ...rest] = matchBlocks(protos, md);
    expect(rest).toEqual([]);
    expect(block['@type']).toBe('codeExample');
    expect(block.tabs.map((t) => t.label)).toEqual(['Nuxt', 'Next']);
    expect(block.tabs.map((t) => t.language)).toEqual(['vue', 'jsx']);
    expect(block.tabs[0].code).toBe('<template/>');
  });

  it('stops at the first node that breaks the pattern (bare prose stays slate)', () => {
    const md = ['### Tab', '```js', 'a', '```', '', 'A paragraph.'].join('\n');
    const blocks = matchBlocks(protos, md);
    expect(blocks.map((b) => b['@type'])).toEqual(['codeExample', 'slate']);
    expect(blocks[1].value[0].type).toBe('p');
  });
});

describe('bold/italic paragraph kinds + optional refs', () => {
  it('captures an all-bold paragraph as a `strong` kind (leaf), round-tripping', () => {
    const protos = parsePrototypes('<block is="hero" headline="${h/text}" kicker="${strong/text}" />', { explicit: true });
    const md = '<block is="hero">\n\n## Title\n\n**Kick**\n\n</block>';
    const b = matchBlocks(protos, md);
    expect(b).toEqual([{ '@type': 'hero', headline: 'Title', kicker: 'Kick' }]);
    expect(matchBlocks(protos, emitBlocks(protos, b))).toEqual(b);
  });

  it('captures an all-italic paragraph as an `em` kind', () => {
    const protos = parsePrototypes('<block is="hero" headline="${h/text}" lead="${em/text}" />', { explicit: true });
    const md = '<block is="hero">\n\n## Title\n\n*Lead in*\n\n</block>';
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'hero', headline: 'Title', lead: 'Lead in' }]);
  });

  it('a paragraph with only SOME bold is NOT a strong kind (stays slate/p)', () => {
    const protos = parsePrototypes('<block is="hero" kicker="${strong/text}" />', { explicit: true });
    // "a **bold** word" is a normal paragraph -> no lone strong -> hero cannot match
    expect(() => matchBlocks(protos, '<block is="hero">\n\na **bold** word\n\n</block>')).toThrow();
  });

  it('an optional item ref (`${strong?/text}`) is skipped when its node is absent', () => {
    const protos = parsePrototypes([
      '<block is="slider">',
      '  <region name="slides" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="slide" title="${h/text}" kicker="${strong?/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true });
    const md = ['<block is="slider">', '', '## One', '', '**Kick**', '', '## Two', '', '</block>'].join('\n');
    const [slider] = matchBlocks(protos, md);
    expect(slider.slides.map((s) => [s.title, s.kicker])).toEqual([['One', 'Kick'], ['Two', undefined]]);
  });
});

describe('vocabulary: title-string + code meta parts', () => {
  it('captures an image title-string via ${img/title}, round-tripping', () => {
    const protos = parsePrototypes('<block is="figure" url="${img/src}" alt="${img/alt}" caption="${img/title}" />', { explicit: true });
    const md = '<block is="figure">\n\n![the alt](/x.png "the caption")\n\n</block>';
    const b = matchBlocks(protos, md);
    expect(b).toEqual([{ '@type': 'figure', url: '/x.png', alt: 'the alt', caption: 'the caption' }]);
    expect(matchBlocks(protos, emitBlocks(protos, b))).toEqual(b);
  });

  it('captures a link title-string via ${a/title}, round-tripping', () => {
    const protos = parsePrototypes('<block is="cta" label="${a/text}" href="${a/link}" tip="${a/title}" />', { explicit: true });
    const md = '<block is="cta">\n\n[click me](/go "the tooltip")\n\n</block>';
    const b = matchBlocks(protos, md);
    expect(b[0].tip).toBe('the tooltip');
    expect(matchBlocks(protos, emitBlocks(protos, b))).toEqual(b);
  });

  it('captures a code-fence info string via ${pre/meta}, round-tripping', () => {
    const protos = parsePrototypes('<block is="snippet" language="${pre/lang}" code="${pre/text}" opts="${pre/meta}" />', { explicit: true });
    const md = '<block is="snippet">\n\n```js highlight=1-3\ncode()\n```\n\n</block>';
    const b = matchBlocks(protos, md);
    expect(b[0]).toMatchObject({ language: 'js', opts: 'highlight=1-3', code: 'code()' });
    expect(matchBlocks(protos, emitBlocks(protos, b))).toEqual(b);
  });
});

describe('labelled section matching (${p[Heading]/part})', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*/slate}" />'),
    ...parsePrototypes([
    '<block is="page" summary="${p[Summary]/text}" intro="${p[Intro]/text}">',
    '  <region name="blocks" widget="blocks_layout">',
    '    <block is="slate" value="${p,h*/slate}" />',
    '  </region>',
    '</block>',
  ].join('\n'), { explicit: true })];

  it('captures the paragraph under a named heading, by label not position', () => {
    const md = [
      '<block is="page">', '',
      '## Intro', '', 'The intro paragraph.', '',
      '## Summary', '', 'The summary paragraph.', '',
      '</block>',
    ].join('\n');
    const [b] = matchBlocks(protos, md);
    expect(b.summary).toBe('The summary paragraph.');
    expect(b.intro).toBe('The intro paragraph.');
  });
});

describe('labelled section emit (round-trip)', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*/slate}" />'),
    ...parsePrototypes([
      '<block is="page" summary="${p[Summary]/text}" intro="${p[Intro]/text}">',
      '  <region name="blocks" widget="blocks_layout">',
      '    <block is="slate" value="${p,h*/slate}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true })];

  it('decode -> emit -> decode yields the same block (labelled sections)', () => {
    const md = [
      '<block is="page">', '',
      '## Intro', '', 'The intro paragraph.', '',
      '## Summary', '', 'The summary paragraph.', '',
      '</block>',
    ].join('\n');
    const [b] = matchBlocks(protos, md);
    const emitted = emitBlocks(protos, [b]);
    const [b2] = matchBlocks(protos, emitted);
    expect(b2).toEqual(b);
  });
});

describe('def-list term matching (${dd[Term]/part})', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*/slate}" />'),
    ...parsePrototypes([
      '<block is="eventMetadata" start="${dd[Start]/text}" location="${dd[Location]/text}">',
      '  <region name="blocks" widget="blocks_layout">',
      '    <block is="slate" value="${p,h*/slate}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true })];

  it('captures def-list values by term and round-trips', () => {
    const md = [
      '<block is="eventMetadata">', '',
      'Start', ': 2024-01-01', '',
      'Location', ': Berlin', '',
      '</block>',
    ].join('\n');
    const [b] = matchBlocks(protos, md);
    expect(b.start).toBe('2024-01-01');
    expect(b.location).toBe('Berlin');
    const [b2] = matchBlocks(protos, emitBlocks(protos, [b]));
    expect(b2).toEqual(b);
  });
});

/**
 * Line breaks in a plain-string field — a textarea. Unlike slate, every newline
 * in a textarea's value is the author's own line, so all three markdown spellings
 * of a line break must come back as "\n", and a plain newline too: a textarea's
 * stored value has no wrapping for a newline to be. A hard break used to come
 * back as "" — the `break` node has no value and no children — and <br> came
 * back as the literal text "<br>".
 */
describe('line breaks in a textarea field', () => {
  const protos = parsePrototypes(
    '<block is="image" description="${p/textarea}" url="${img/src}" alt="${img/alt}" />',
  );
  const block = (description) => ({ '@type': 'image', description, url: '/i.png', alt: 'a' });
  const read = (para) => matchBlocks(protos, `${para}\n\n![a](/i.png)`);

  it('round-trips a value containing a line break', () => {
    const b = block('line one\nline two');
    expect(matchBlocks(protos, emitBlocks(protos, [b]))).toEqual([b]);
  });

  it('writes the line break as a trailing backslash', () => {
    expect(emitBlocks(protos, [block('line one\nline two')])).toContain('line one\\\nline two');
  });

  it.each([
    ['a trailing backslash', 'line one\\\nline two'],
    ['two trailing spaces', 'line one  \nline two'],
    ['<br>', 'line one<br>line two'],
    ['a plain newline', 'line one\nline two'],
  ])('reads %s as a line break', (_, para) => {
    expect(read(para)).toEqual([block('line one\nline two')]);
  });
});

describe('object_list regions declare their id and type fields', () => {
  const proto = (attrs) => [
    '<block is="slider">',
    `  <region name="slides" widget="object_list"${attrs}>`,
    '    <block is="slide" title="${h2/text}" />',
    '  </region>',
    '</block>',
  ].join('\n');

  it.each([
    ['no idField', ' typeField="@type"'],
    ['neither', ''],
  ])('rejects a region with %s', (_, attrs) => {
    expect(() => parsePrototypes(proto(attrs))).toThrow(/must declare idField/);
  });

  // One item type (slide) — an omitted typeField means null; the multi-type
  // case is covered in the slateTable/form tests below.
  it('accepts a single-type region with no typeField, as null', () => {
    const [p] = parsePrototypes(proto(' idField="@id"'));
    expect(p.regions[0].typeField).toBeNull();
  });

  it('accepts one that says both', () => {
    expect(() => parsePrototypes(proto(' idField="@id" typeField="@type"'))).not.toThrow();
  });

  it('does not ask blocks_layout regions for them', () => {
    expect(() => parsePrototypes([
      '<block is="gridBlock">',
      '  <region name="blocks" widget="blocks_layout">',
      '    <block is="teaser" title="${h2/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'))).not.toThrow();
  });
});

describe('default slateTable decodes to the Volto table shape', () => {
  // Volto's table rows are `{key, cells}` and cells `{key, type, value}` — the
  // slateTable schema declares both lists with idField `key` and NO type field:
  // every row/cell has the one shape the schema defines. A stamped
  // `@type: "row"`/`"cell"` makes block discovery treat them as block types no
  // frontend registers. Decoded through the REAL default prototypes, not a copy.
  it('rows and cells carry their key and no @type', async () => {
    const { DEFAULT_PROTOTYPES } = await import('./default-prototypes.mjs');
    const protos = [
      ...parsePrototypes(DEFAULT_PROTOTYPES.matched),
      ...parsePrototypes(DEFAULT_PROTOTYPES.tagged, { explicit: true }),
    ];
    const md = ['<block is="slateTable">', '', '| A | B |', '| --- | --- |', '| c | d |', '', '</block>'].join('\n');
    const { blocks } = keyBlocks(matchBlocks(protos, md), [], protos);
    const table = Object.values(blocks).find((b) => b['@type'] === 'slateTable').table;
    for (const row of table.rows) {
      expect(Object.keys(row).sort()).toEqual(['cells', 'key']);
      for (const cell of row.cells) expect(Object.keys(cell).sort()).toEqual(['key', 'type', 'value']);
    }
  });

  // `:typeField="null"` — the same value a schema uses — says the items store no
  // type field: they are typed by their container (hydra's virtual
  // `slateTable:rows`). Only an ABSENT typeField is an error.
  const tableProto = (typeAttr) => [
    '<block is="slateTable">',
    `  <region name="table.rows" idField="key"${typeAttr}>`,
    '    <block is="row" />',
    '  </region>',
    '</block>',
  ].join('\n');

  it('an object_list region may declare :typeField="null" (items store no type)', () => {
    const [proto] = parsePrototypes(tableProto(' :typeField="null"'), { explicit: true });
    expect(proto.regions[0].typeField).toBeNull();
  });

  // With ONE allowed item type there is nothing to tell apart, so leaving
  // typeField off means null. With several, the stored type is the only thing
  // that says which each item is, so it must be declared.
  it('omitting typeField with one item type means null', () => {
    const [proto] = parsePrototypes(tableProto(''), { explicit: true });
    expect(proto.regions[0].typeField).toBeNull();
  });

  const twoTypes = (typeAttr) => [
    '<block is="form">',
    `  <region name="subblocks" widget="object_list" idField="field_id"${typeAttr}>`,
    '    <block is="text" label="${h/text}" />',
    '    <block is="textarea" label="${h/text}" />',
    '  </region>',
    '</block>',
  ].join('\n');

  it('omitting typeField with more than one item type throws', () => {
    expect(() => parsePrototypes(twoTypes(''), { explicit: true })).toThrow(/allows 2 item types .* must declare typeField/);
  });

  it('declaring typeField with more than one item type is fine', () => {
    const [proto] = parsePrototypes(twoTypes(' typeField="field_type"'), { explicit: true });
    expect(proto.regions[0].typeField).toBe('field_type');
  });

  it('an object_list region still must declare idField', () => {
    expect(() => parsePrototypes([
      '<block is="slateTable">', '  <region name="table.rows" :typeField="null">', '    <block is="row" />', '  </region>', '</block>',
    ].join('\n'), { explicit: true })).toThrow(/must declare idField/);
  });
});

describe('container items keep their nested blocks intact', () => {
  // A panel's body is a flat run of markdown nodes. `<fields>` tags and headings
  // that belong to a NESTED `<block>…</block>` are that block's, not the
  // panel's — decode must not read through the nesting. Otherwise every readable
  // form fails its round trip and the whole accordion falls back to data-json.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const panels = async (md) => (await matchBlocks(await protosP, md))[0].panels;

  it("a nested block's <fields> stay on that block, not the panel", async () => {
    const [p] = await panels(['<block is="accordion">', '', '## Panel A', '',
      '<block is="picture">', '', '![](/x.png)', '', '<fields align="left" />', '', '</block>', '', '</block>'].join('\n'));
    expect(p.align).toBeUndefined();
    expect(p.blocks[0].align).toBe('left');
  });

  it('a heading inside a nested block does not start a new panel', async () => {
    const ps = await panels(['<block is="accordion">', '', '## Panel A', '',
      '<block is="slate">', '', '## Sub heading', '', '</block>', '', 'Text', '', '</block>'].join('\n'));
    expect(ps.map((p) => p.title)).toEqual(['Panel A']);
    expect(ps[0].blocks.map((b) => b['@type'])).toEqual(['slate', 'slate']);
  });

  it('an accordion whose panel holds an aligned image, a heading and an aligned separator emits readable, not data-json', async () => {
    const protos = await protosP;
    const acc = { '@type': 'accordion', right_arrows: true, panels: [{ '@type': 'panel', title: 'Panel A', blocks: [
      { '@type': 'picture', url: { '@id': '/x.png' }, align: 'left', size: 'l' },
      { '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'Sub heading' }] }], plaintext: 'Sub heading' },
      { '@type': 'separator', styles: { align: 'left' } },
    ] }] };
    const md = emitBlocks(protos, [acc]);
    expect(md).not.toMatch(/data-json/);
    expect(md).toMatch(/<fields align="left" \/>/);
  });
});

describe('emitPage: hoisting never makes the page less readable', () => {
  // Hoisting pulls fields shared by consecutive blocks into an enclosing
  // <fields> wrapper. If a hoisted field is one the blocks' prototype supplies
  // itself (accordion's right_arrows=true), each stripped block no longer round
  // trips on its own and falls back to data-json — the page still round-trips,
  // but it is less readable. The flat emission must win then.
  it('two adjacent accordions stay readable', async () => {
    const { DEFAULT_PROTOTYPES: D } = await import('./default-prototypes.mjs');
    const protos = [...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true })];
    const acc = (title) => ({ '@type': 'accordion', right_arrows: true, collapsed: false, filtering: false, non_exclusive: false,
      panels: [{ '@type': 'panel', title, blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'body' }] }], plaintext: 'body' }] }] });
    const keyed = keyBlocks([acc('One'), acc('Two')], [], protos);
    const { markdown } = emitPage(protos, keyed);
    expect(markdown).not.toMatch(/data-json/);
    expect(markdown).toMatch(/## One/);
    expect(markdown).toMatch(/## Two/);
  });

  it("a field the prototype supplies itself is never hoisted, even when hoisting would still 'pay'", async () => {
    // Template-slot accordions also share `fixed: false`, which the flat form can
    // only carry as a small data-json attr — so hoisting still looks worthwhile by
    // a raw-tag count. The accordions must stay readable all the same.
    const { DEFAULT_PROTOTYPES: D } = await import('./default-prototypes.mjs');
    const protos = [...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true })];
    const acc = (title) => ({ '@type': 'accordion', right_arrows: true, fixed: false,
      panels: [{ '@type': 'panel', title, blocks: [{ '@type': 'slate', value: [{ type: 'p', children: [{ text: 'body' }] }], plaintext: 'body' }] }] });
    const { markdown } = emitPage(protos, keyBlocks([acc('One'), acc('Two')], [], protos));
    expect(markdown).toMatch(/## One/);
    expect(markdown).toMatch(/## Two/);
    expect(markdown).not.toMatch(/<block is="accordion" data-json/);
  });
});

describe('emitPage: hoisting only takes plain attributes', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const page = async (blocks) => { const protos = await protosP; return emitPage(protos, keyBlocks(blocks, [], protos)).markdown; };

  // A field the prototype captures from the markdown body (a teaser's heading,
  // link and description) belongs in each block's body. Hoisting it strips the
  // body and leaves bare attribute tags.
  it('teasers sharing a title, link and description each keep them as markdown', async () => {
    const t = (align) => ({ '@type': 'teaser', title: 'Same', href: [{ '@id': '/x' }], description: 'Shared words.', styles: { align } });
    const md = await page([t('left'), t('right')]);
    expect(md.match(/## \[Same\]\(\/x\)/g)).toHaveLength(2);
    expect(md).not.toMatch(/data-json/);
  });

  // A value an attribute can't hold (over 200 chars) would force the wrapper into
  // data-json; each block's own form carries it readably, so it isn't hoisted.
  it('does not hoist a value only data-json could carry', async () => {
    const long = 'x'.repeat(250);
    const md = await page([
      { '@type': 'teaser', description: long, styles: { align: 'left' } },
      { '@type': 'teaser', description: long, styles: { align: 'right' } },
    ]);
    expect(md).not.toMatch(/data-json/);
  });

  // `fixed: false` marks a template slot and must be stated. A bound
  // attribute is JSON, so `:fixed="false"` says it without a data-json wrapper.
  it('writes a stated false as :fixed="false", not data-json', async () => {
    const s = (text) => ({ '@type': 'slate', templateId: '/t', fixed: false, value: [{ type: 'p', children: [{ text }] }], plaintext: text });
    const md = await page([s('a'), s('b')]);
    expect(md).toMatch(/:fixed="false"/);
    expect(md).not.toMatch(/data-json/);
  });
});

describe('a block with no prototype is written as attributes where it can be', () => {
  // Booleans and numbers are bound attributes (`:levels="3"`), so a block whose
  // fields are all strings, booleans and numbers is an attribute tag, not a
  // data-json blob.
  it('booleans and numbers stay attributes', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const b = { '@type': 'toc', title: 'On this page', ordered: true, levels: 3, sticky: false };
    const md = emitBlocks(protos, [b]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)[0]).toEqual(b); // lossless: sticky=false is kept as written
  });
});

describe('teasers emit as markdown', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const roundTrip = async (block) => {
    const protos = await protosP;
    const md = emitBlocks(protos, [block]);
    return { md, back: matchBlocks(protos, md)[0] };
  };

  // `null` is "no value": an optional field set to null (a teaser with no kicker)
  // emits like an absent one, and compares equal to it.
  it('a teaser whose head_title is null', async () => {
    const t = { '@type': 'teaser', title: 'T', head_title: null, href: [{ '@id': '/x' }], description: 'D', styles: { align: 'left' } };
    const { md, back } = await roundTrip(t);
    expect(md).not.toMatch(/data-json/);
    expect(md).toMatch(/## \[T\]\(\/x\)/);
    expect(back.head_title).toBeUndefined();
    expect(back.description).toBe('D');
    expect(back.styles).toEqual({ align: 'left' });
  });

  // A teaser needn't have a title or link — then it's just its description.
  it('a teaser with only a description', async () => {
    const t = { '@type': 'teaser', description: 'Just words.', styles: { align: 'center' } };
    const { md, back } = await roundTrip(t);
    expect(md).not.toMatch(/data-json/);
    expect(md).toMatch(/^Just words\.$/m); // a markdown paragraph, not an attribute
    expect(md).not.toMatch(/description=/);
    expect(back).toEqual(t);
  });
});

describe('table cells with block content stay a markdown table', () => {
  // A slate cell is a list of BLOCKS, but a markdown table cell is one line of
  // inline content — `## ` can't go in one. So a heading in a cell is written
  // as inline HTML (`<h2>…</h2>`, which GFM allows in a cell) and the table
  // stays markdown. The demo cells (from the Plone 6 demo export) are exactly
  // `[h2, h3, p(empty), p]`.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const p = (...children) => ({ type: 'p', children });
  const table = (value) => ({ '@type': 'slateTable', table: { rows: [
    { cells: [{ type: 'header', value: [p({ text: 'Title' })] }] },
    { cells: [{ type: 'data', value }] },
  ] } });
  const roundTrip = async (block) => {
    const protos = await protosP;
    const md = emitBlocks(protos, [block]);
    return { md, back: matchBlocks(protos, md)[0] };
  };

  // A grid table can't hold this cell's EMPTY paragraph (it doesn't read back),
  // so the table falls through to the last form: HTML in a GFM table.
  it('headings in a cell are inline <hN> tags in a markdown table', async () => {
    const value = [
      { type: 'h2', children: [{ text: 'Heading H2' }] },
      { type: 'h3', children: [{ text: 'Heading H3' }] },
      p({ text: '' }),
      p({ text: 'Text can be ' }, { type: 'strong', children: [{ text: 'bold' }] }),
    ];
    const { md, back } = await roundTrip(table(value));
    expect(md).not.toMatch(/data-json/);
    expect(md).toContain('| <h2>Heading H2</h2><h3>Heading H3</h3><p></p>Text can be **bold** |');
    expect(back.table.rows[1].cells[0].value).toEqual(value);
  });

  it('adjacent paragraphs in a cell stay separate', async () => {
    const value = [p({ text: 'one' }), p({ text: 'two' })];
    const { md, back } = await roundTrip(table(value));
    expect(md).not.toMatch(/data-json/);
    expect(back.table.rows[1].cells[0].value).toEqual(value);
  });

  it('a one-paragraph cell is still plain inline markdown', async () => {
    const { md } = await roundTrip(table([p({ text: 'plain' })]));
    expect(md).toContain('| plain |');
    expect(md).not.toMatch(/<p>/);
  });

  // Only headings and paragraphs have a GFM cell form; a list makes the table a
  // grid table (real markdown inside the cell), never flattened.
  it('a list in a cell makes a grid table rather than flattening', async () => {
    const value = [{ type: 'ul', children: [{ type: 'li', children: [{ text: 'x' }] }] }];
    const { md, back } = await roundTrip(table(value));
    expect(md).toMatch(/^\+-+\+$/m);
    expect(md).toMatch(/^\| - x +\|$/m);
    expect(back.table.rows[1].cells[0].value).toEqual(value);
  });
});

describe('tables are pure prototype rules — no names built into the engine', () => {
  // Nothing here is called table/rows/cells/value/header: if the engine knew
  // slateTable's JSON, this block could not round-trip. The prototype alone says
  // a line is a `tr`, a head entry a `th`, a body entry a `td`, and which field
  // stores which.
  const protos = parsePrototypes([
    '<block is="matrix">',
    '  <region name="grid.lines" idField="lid">',
    '    <block is="line" _="${tr}">',
    '      <region name="entries" idField="eid" typeField="kind">',
    '        <block is="head" content="${th/slate}" />',
    '        <block is="body" content="${td/slate}" />',
    '      </region>',
    '    </block>',
    '  </region>',
    '</block>',
  ].join('\n'), { explicit: true });
  const p = (text) => [{ type: 'p', children: [{ text }] }];
  const matrix = (lines, extra = {}) => ({ '@type': 'matrix', grid: { lines, ...extra } });

  it('emits a markdown table from the rules and decodes back', () => {
    const block = matrix([
      { entries: [{ kind: 'head', content: p('A') }, { kind: 'head', content: p('B') }] },
      { entries: [{ kind: 'body', content: p('c') }, { kind: 'body', content: p('d') }] },
    ], { ruled: true });
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(md).toContain('| A | B |');
    expect(md).toContain('| c | d |');
    expect(md).toContain('grid.ruled');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  // GFM's header is its first row only: a head entry anywhere else has no
  // markdown table form, so the block keeps its lossless data form.
  it('a head entry outside the first row is not forced into a markdown table', () => {
    const block = matrix([
      { entries: [{ kind: 'head', content: p('A') }] },
      { entries: [{ kind: 'head', content: p('B') }] },
    ]);
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/^\| /m);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('a false field is data, whatever its name', () => {
  // The engine has no list of fields whose false "matters": a stored false is
  // written like any other value, so nothing depends on a field's name.
  const protos = parsePrototypes('<block is="note" text="${p/text}" />');

  it('a false boolean round-trips', () => {
    const block = { '@type': 'note', text: 'Hi', hidden: false };
    const md = emitBlocks(protos, [block]);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('a false boolean on an un-prototyped block round-trips', () => {
    const block = { '@type': 'other', hidden: false, size: 'l' };
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([block]);
  });
});

describe('an empty block is an empty tag, not JSON', () => {
  // Markdown has no "empty paragraph": bare, it is nothing. A `<block>` tag with
  // an empty body says the block is there and each field it reads through an
  // accessor holds that accessor's empty value — for `/slate`, the empty
  // paragraph an editor starts with.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const empty = [{ type: 'p', children: [{ text: '' }] }];

  it('an empty slate block', async () => {
    const protos = await protosP;
    const block = { '@type': 'slate', value: empty };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(md).toBe('<block is="slate">\n\n</block>');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('an empty slate block with its own fields (a template slot)', async () => {
    const protos = await protosP;
    const block = { '@type': 'slate', slotId: 'default', value: empty, fixed: false };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('node text is escaped by the markdown layer, not interpolated', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);

  // An alt text is plain text: backticks, quotes, brackets and markdown
  // punctuation in it must survive, so it's written through the serializer.
  it('an image alt with backticks, quotes and brackets', async () => {
    const protos = await protosP;
    const block = { '@type': 'image', url: '../images/x.png', align: 'center', size: 'l',
      alt: 'Sidebar with a `‹` arrow: Columns ("My [Columns]"), *not* emphasis.' };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('a long string is still an attribute', () => {
  // A long value is no easier to read as JSON than as an attribute — only a
  // value an attribute can't hold (a `"`, a newline, an object) needs data-json.
  it('an un-prototyped block with a 300-character string', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const block = { '@type': 'heading', alignment: 'left', tag: 'h2', heading: ` ${'Lorem ipsum dolor sit amet. '.repeat(11)}` };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe("a container's own refs never reach into a nested block", () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);

  // gridBlock's `headline="${h/text}"` is the grid's OWN heading. A heading
  // inside a nested `<block is="slate">` belongs to that block: taking it as
  // the headline emptied the slate and invented a headline.
  it('a grid with no headline whose first item is a heading slate', async () => {
    const protos = await protosP;
    const block = { '@type': 'gridBlock', items: [
      { '@type': 'slate', value: [{ type: 'h2', children: [{ text: 'Title' }] }] },
      { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Body.' }] }] },
    ] };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});


describe('hero and slide parts are optional, as the blocks allow', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const roundTrip = async (block) => {
    const protos = await protosP;
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  };

  // site/index.md's hero: no description.
  it('a hero with no description', () => roundTrip({ '@type': 'hero', heading: 'Design-system-first page builder.',
    subheading: 'A headless page builder.', buttonText: 'Try the demo', buttonLink: { '@id': 'https://admin.inka.sh/login' } }));

  it('a hero with an image and no description', () => roundTrip({ '@type': 'hero', heading: 'Welcome',
    subheading: 'Discover amazing content', buttonText: 'Get Started', buttonLink: { '@id': '/docs' },
    // A custom-named image field holds ONE reference: under a name the server
    // does not resolve, the object is the only shape anything resolves.
    image: { '@id': 'https://example.com/hero.png' } }));

  // docs/examples/slider.md: a slide whose button has text but no link yet.
  it('a slide with button text and no link', () => roundTrip({ '@type': 'slider', slides: [
    { '@type': 'slide', title: 'Launch', head_title: 'New', description: 'Discover.', buttonText: 'Learn More',
      preview_image: { '@id': 'https://example.com/1.png' } },
  ] }));
});

describe('a malformed ref is an error, never a literal', () => {
  // `${p[2]?/text}` (the `?` belongs after the node: `${p?[2]/text}`) once
  // parsed as no ref at all, so the field silently became that literal string.
  it('rejects a value that starts a ref but does not parse as one', () => {
    expect(() => parsePrototypes('<block is="x" a="${p[2]?/text}" />')).toThrow(/\$\{p\[2\]\?\/text\}/);
  });
});

describe('a prototype can\'t make a plaintext', () => {
  // Markdown no longer carries it: save writes a Text block's words as its searchableText.
  it('is refused', () => {
    expect(() => parsePrototypes('<block is="slate" value="${p/slate}" plaintext="${p/text}" />'))
      .toThrow(/plaintext/);
  });
});

describe('a slate block\'s stored plaintext is left out', () => {
  // Older content stores a slate block's text again as `plaintext`. Search text is
  // written from the value (searchableText), so markdown neither carries nor makes it.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const value = [{ type: 'h2', children: [{ text: 'Title ' }, { type: 'strong', children: [{ text: 'bold' }] }] }];

  it('a slate block with a plaintext, even an old one, is bare markdown', async () => {
    const protos = await protosP;
    const md = emitBlocks(protos, [{ '@type': 'slate', value, plaintext: 'An older title' }]);
    expect(md).toBe('## Title **bold**');
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'slate', value }]);
  });

  it('decoding markdown gives a slate block no plaintext', async () => {
    const protos = await protosP;
    expect(matchBlocks(protos, 'Some *styled* text.')).toEqual([{ '@type': 'slate',
      value: [{ type: 'p', children: [{ text: 'Some ' }, { type: 'em', children: [{ text: 'styled' }] }, { text: ' text.' }] }] }]);
  });
});

describe('a field read through a ref is absent when empty', () => {
  // Decode never gives a ref'd field an empty string — nothing captured means
  // no field — so for such a field "" and absent are the same value.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);

  it('an empty heading slate whose plaintext is ""', async () => {
    const protos = await protosP;
    const block = { '@type': 'slate', value: [{ type: 'h2', children: [{ text: '' }] }], plaintext: '' };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([{ '@type': 'slate', value: block.value }]);
  });
});

describe('an empty ref\'d field writes nothing', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);

  // An image whose optional caption paragraph is "" — no empty node between it
  // and the image, so a second emit is byte-identical to the first.
  it('an image with description ""', async () => {
    const protos = await protosP;
    const md = emitBlocks(protos, [{ '@type': 'picture', url: { '@id': '/x.png' }, description: '', align: 'center', size: 'l' }]);
    expect(md).toBe('![](/x.png)');
  });
});

describe('highlight, cookieConsent and contextNavigation are markdown', () => {
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const p = (...children) => ({ type: 'p', children });
  const roundTrip = async (block, expected = block) => {
    const protos = await protosP;
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([expected]);
    return md;
  };

  // docs/examples/highlight.md: a rich description (with a link in it) and a
  // call-to-action link. The link's resolved summary is the API's to fill in.
  it('a highlight', async () => {
    const description = [p({ text: 'Lorem ipsum, ' }, { type: 'link', data: { url: './button.md' }, children: [{ text: 'consetetur' }] }, { text: ' elitr.' })];
    const md = await roundTrip(
      { '@type': 'highlight', styles: { descriptionColor: 'highlight-custom-color-1' }, description,
        cta_link: { '@id': '/docs/page', '@type': 'Document', Title: 'Page', hasPreviewImage: false } },
      { '@type': 'highlight', styles: { descriptionColor: 'highlight-custom-color-1' }, description, cta_link: { '@id': '/docs/page' } },
    );
    expect(md).toContain('[consetetur](./button.md)');
  });

  it('a cookie consent', () => roundTrip({ '@type': 'cookieConsent', analyticsPurpose: 'Counts visits.',
    message: [p({ text: 'We use essential cookies.' })] }));

  // A nav is a list of links: each navItem is one `[label](url)` paragraph.
  it('a context navigation', async () => {
    const md = await roundTrip({ '@type': 'contextNavigation', ariaLabel: 'Section navigation', items: [
      { '@type': 'navItem', label: 'Architecture', href: { '@id': '/docs/architecture' } },
      { '@type': 'navItem', label: 'Testing', href: { '@id': '/docs/testing' } },
    ] });
    expect(md).toContain('[Architecture](/docs/architecture)');
  });
});

describe('a paragraph that is only a link is its own node, like bold/italic', () => {
  // The hero schema's description is SLATE (widget: 'slate'), not RichText
  // HTML. It and the button are both paragraphs, so with either missing,
  // position can't tell them apart. A paragraph that is only a link is lifted
  // to an `a` node — as a lone bold/italic paragraph is to strong/em — so the
  // button is `${a/…}` and the description `${p/slate}`.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const roundTrip = async (block) => {
    const protos = await protosP;
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
    return md;
  };
  const desc = [{ type: 'p', children: [{ text: 'We build tools that make content editing delightful.' }] }];

  it('a hero with a description and a button', () => roundTrip({ '@type': 'hero', heading: 'Welcome',
    subheading: 'Discover amazing content', description: desc, buttonText: 'Get Started', buttonLink: { '@id': '/docs' } }));

  it('a hero with a button and no description (site/index.md)', () => roundTrip({ '@type': 'hero', heading: 'Welcome',
    subheading: 'A page builder.', buttonText: 'Try the demo', buttonLink: { '@id': 'https://admin.inka.sh/login' } }));

  it('a hero with a description and no button', () => roundTrip({ '@type': 'hero', heading: 'Welcome', description: desc }));

  it('a paragraph that is only a link is still a slate block', async () => {
    const protos = await protosP;
    expect(matchBlocks(protos, '[See more](./more.md)')).toEqual([{ '@type': 'slate',
      value: [{ type: 'p', children: [{ type: 'link', data: { url: './more.md' }, children: [{ text: 'See more' }] }] }] }]);
  });
});

describe('a hand-wrapped paragraph stays markdown', () => {
  // Docs are written with paragraphs wrapped across lines. A soft wrap reads as
  // a space in the slate value (CommonMark), so the block re-emits as one line.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);

  it('decodes a wrapped paragraph and re-emits it clean', async () => {
    const protos = await protosP;
    const [block] = matchBlocks(protos, 'A listing asking for **this folder**\nis asking the question\nplone.restapi answers.');
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('/text reads prose, /textarea keeps every line', () => {
  const protos = parsePrototypes([
    '<block is="card" kicker="${strong/text}" body="${p/textarea}" />',
  ].join('\n'), { explicit: true });

  it('a soft wrap is a space in /text and a newline in /textarea', () => {
    const [b] = matchBlocks(protos, '<block is="card">\n\n**A long\nwrapped kicker**\n\nFirst line\nsecond line\n\n</block>');
    expect(b.kicker).toBe('A long wrapped kicker');
    expect(b.body).toBe('First line\nsecond line');
  });

  it('a hard break is a newline in both', () => {
    const [b] = matchBlocks(protos, '<block is="card">\n\n**One\\\ntwo**\n\nLine one\\\nline two\n\n</block>');
    expect(b.kicker).toBe('One\ntwo');
    expect(b.body).toBe('Line one\nline two');
  });

  it('a textarea value with newlines round-trips', () => {
    const block = { '@type': 'card', kicker: 'K', body: 'One\ntwo\nthree' };
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([block]);
  });
});

describe('container-cell tables (cells that hold blocks; headerMode by prototype variant)', () => {
  // A table whose data cells hold BLOCKS (a `blocks` region of slates) and whose
  // header cells hold a slate `value`. Which cells are headers follows the
  // table's headerMode, declared as one prototype variant per mode: the cell
  // prototypes say, by kind and position (`td[1]` = first cell of a body row),
  // which shape each cell takes. Nothing about tables is in the engine.
  // The prototype parser is line-based: one tag per line.
  const H = (ref) => `<block is="tableHeaderCell" value="\${${ref}/slate}" />`;
  const D = (kind) => [
    `<block is="tableCell" _="\${${kind}}">`,
    '  <region name="blocks" widget="object_list" idField="@id" typeField="@type">',
    '    <block is="slate" value="${p,h*,ul,ol,blockquote/slate}" />',
    '  </region>',
    '</block>',
  ].join('\n');
  const variant = (mode, cells) => [
    `<block is="table" headerMode="${mode}">`,
    '  <region name="table.rows" idField="key">',
    '    <block is="row" _="${tr}">',
    '      <region name="cells" idField="key" typeField="@type">',
    ...cells.flatMap((c) => c.split('\n').map((l) => `        ${l}`)),
    '      </region>',
    '    </block>',
    '  </region>',
    '</block>',
  ].join('\n');
  const protos = parsePrototypes([
    variant('row', [H('th'), D('td')]),
    variant('none', [D('th'), D('td')]),
    variant('col', [H('th[1]'), D('th'), H('td[1]'), D('td')]),
    variant('both', [H('th'), H('td[1]'), D('td')]),
  ].join('\n'), { explicit: true });

  const para = (text) => ({ type: 'p', children: [{ text }] });
  const slate = (node) => ({ '@type': 'slate', value: [node] });
  const h = (text) => ({ '@type': 'tableHeaderCell', value: [para(text)] });
  const d = (...nodes) => ({ '@type': 'tableCell', blocks: nodes.map(slate) });
  const table = (headerMode, rows) => ({ '@type': 'table', headerMode, table: { rows: rows.map((cells) => ({ cells })) } });
  const roundTrips = (block) => {
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(protos, md)).toEqual([block]);
    return md;
  };

  it('row: the first row is header cells, the rest data cells holding blocks', () => {
    const md = roundTrips(table('row', [[h('Month'), h('Rate')], [d(para('January')), d(para('£85'))]]));
    expect(md).toContain('| Month | Rate |');
    expect(md).toContain('| January | £85 |');
  });

  it('both: the first cell of each body row is a header cell (position, not kind)', () => {
    const md = roundTrips(table('both', [[h('Month'), h('Rate')], [h('January'), d(para('£85'))]]));
    expect(md).toContain('headerMode="both"');
    expect(md).toContain('| January | £85 |');
  });

  it('col: only the first column is headers, the first row included', () => {
    roundTrips(table('col', [[h('Month'), d(para('Rate'))], [h('January'), d(para('£85'))]]));
  });

  it('none: no header cells at all, the markdown header row included', () => {
    roundTrips(table('none', [[d(para('January')), d(para('£85'))], [d(para('February')), d(para('£75'))]]));
  });

  // The form order: a plain GFM table when every cell is one inline run, else
  // a grid table, else a GFM table with HTML (<p>/<hN>) in its cells.
  it('a cell holding several blocks makes a grid table, each a real paragraph', () => {
    const md = roundTrips(table('row', [[h('Item'), h('Detail')], [d(para('Rate')), d(para('£85 a year'), para('£95 after March'))]]));
    expect(md).toMatch(/^\+-+\+/m);
    expect(md).not.toContain('<p>');
  });

  it('a cell slate\'s stored plaintext is left out', () => {
    const withText = parsePrototypes([
      '<block is="table" headerMode="row">',
      '  <region name="table.rows" idField="key">',
      '    <block is="row" _="${tr}">',
      '      <region name="cells" idField="key" typeField="@type">',
      '        <block is="tableHeaderCell" value="${th/slate}" />',
      '        <block is="tableCell" _="${td}">',
      '          <region name="blocks" widget="object_list" idField="@id" typeField="@type">',
      '            <block is="slate" value="${p/slate}" />',
      '          </region>',
      '        </block>',
      '      </region>',
      '    </block>',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true });
    const cell = (extra) => ({ '@type': 'tableCell', blocks: [{ '@type': 'slate', value: [para('£85')], ...extra }] });
    const md = emitBlocks(withText, [table('row', [[h('Month')], [cell({ plaintext: '£85' })]])]);
    expect(md).toContain('| £85 |');
    expect(matchBlocks(withText, md)).toEqual([table('row', [[h('Month')], [cell({})]])]);
  });

  // The stored (keyed) shape: rows and cells carry `key`, a cell's blocks are a
  // LIST of items carrying `@id` -- not a blocks dict. Unkeying for export once
  // read any item `blocks` as a dict + layout and emptied every cell.
  it('a keyed page keeps its cell content through emitPage and back', () => {
    const keyed = {
      blocks: {
        't1': { '@type': 'table', headerMode: 'row', table: { rows: [
          { key: 'r0', cells: [{ '@type': 'tableHeaderCell', key: 'c00', value: [para('Month')] }] },
          { key: 'r1', cells: [{ '@type': 'tableCell', key: 'c10', blocks: [{ '@type': 'slate', '@id': 'p10', value: [para('January')] }] }] },
        ] } },
      },
      blocks_layout: { items: ['t1'] },
    };
    const { markdown, assignments } = emitPage(protos, keyed);
    expect(markdown).toContain('| January |');
    expect(markdown).not.toMatch(/data-json/);
    expect(keyBlocks(matchBlocks(protos, markdown), assignments, protos)).toEqual(keyed);
  });

  // A cell's content goes through the whole engine: its items are picked by
  // their type, like anywhere else -- an image, a tagged block, not only slate.
  const anyBlockCell = parsePrototypes([
    '<block is="table" headerMode="row">',
    '  <region name="table.rows" idField="key">',
    '    <block is="row" _="${tr}">',
    '      <region name="cells" idField="key" typeField="@type">',
    '        <block is="tableHeaderCell" value="${th/slate}" />',
    '        <block is="tableCell" _="${td}">',
    '          <region name="blocks" widget="object_list" idField="@id" typeField="@type">',
    '            <block is="slate" value="${p/slate}" />',
    '            <block is="image" url="${img/src}" alt="${img/alt}" />',
    '            <block is="button" title="${a/text}" href="${a/link}" />',
    '          </region>',
    '        </block>',
    '      </region>',
    '    </block>',
    '  </region>',
    '</block>',
  ].join('\n'), { explicit: true });
  const cellOf = (...blocks) => ({ '@type': 'tableCell', blocks });
  const oneRow = (cell) => table('row', [[h('Thing')], [cell]]);

  it('an image block in a cell is picked by its type and stays a pipe table', () => {
    const block = oneRow(cellOf({ '@type': 'image', url: 'bike.jpg', alt: 'A bike' }));
    const md = emitBlocks(anyBlockCell, [block]);
    expect(md).toContain('| ![A bike](bike.jpg) |');
    expect(matchBlocks(anyBlockCell, md)).toEqual([block]);
  });

  it('a block whose markdown is not inline (a tagged button) makes a grid table', () => {
    const block = oneRow(cellOf({ '@type': 'slate', value: [para('Apply')] }, { '@type': 'button', title: 'Start now', href: { '@id': '/apply' } }));
    const md = emitBlocks(anyBlockCell, [block]);
    expect(md).toMatch(/^\+-+\+$/m);
    expect(md).not.toMatch(/data-json/);
    expect(matchBlocks(anyBlockCell, md)).toEqual([block]);
  });

  it('a cell holding a list is a grid table, the list real markdown inside it', () => {
    const list = { type: 'ul', children: [{ type: 'li', children: [{ text: 'Parking' }] }, { type: 'li', children: [{ text: 'Passes' }] }] };
    const md = roundTrips(table('row', [[h('Item'), h('Detail')], [d(para('Includes')), d(list)]]));
    expect(md).toMatch(/^\+-+\+/m);
    expect(md).toMatch(/- Parking/);
  });
});

describe('a block field named like a tag attribute (`type`)', () => {
  // GOV.UK's alert has a `type` field (warning / important / success). Written as
  // an attribute it collided with the tag's own `type` -- the block's type -- so
  // `<block is="alert" type="warning">` read back as a block of type "warning".
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes(['<block is="alert" heading="${h/text}">', '  <region name="items" widget="blocks_layout" />', '</block>'].join('\n'), { explicit: true }),
  ];

  it('a container keeps its type, and the field, through markdown', () => {
    const block = { '@type': 'alert', type: 'warning', heading: 'You can be fined', items: [] };
    const md = emitBlocks(protos, [block]);
    expect(md).not.toMatch(/data-json='\{"(?!type)/); // only the colliding field rides in data-json
    expect(matchBlocks(protos, md)).toEqual([block]);
  });

  it('a block with no prototype (the raw tag) keeps its type too', () => {
    const block = { '@type': 'unknownThing', type: 'success', label: 'Sent' };
    const md = emitBlocks(protos, [block]);
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('markdown may hold a block\'s search text', () => {
  // `searchableText` is the block's own field to blockmd: stored, it is written and read
  // back like any other. What the frontend would derive anyway is left out by whoever
  // knows that default (the mock API's export, with the frontend's config) before emit.
  const protosP = import('./default-prototypes.mjs').then(({ DEFAULT_PROTOTYPES: D }) => [
    ...parsePrototypes(D.matched), ...parsePrototypes(D.tagged, { explicit: true }),
  ]);
  const value = [{ type: 'p', children: [{ text: 'Hello' }] }];

  it('a block with it round-trips with it', async () => {
    const protos = await protosP;
    const block = { '@type': 'slate', value, searchableText: 'Hello greetings' };
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([block]);
  });

  it('at any depth', async () => {
    const protos = await protosP;
    const callout = {
      '@type': 'callout', searchableText: 'Note',
      blocks: { a: { '@type': 'slate', value, searchableText: 'Hello greetings' } },
      blocks_layout: { items: ['a'] },
    };
    const md = emitBlocks(protos, [callout]);
    const [back] = matchBlocks(protos, md);
    expect(back.searchableText).toBe('Note');
    expect(JSON.stringify(back)).toContain('"searchableText":"Hello greetings"');
    expect(emitBlocks(protos, [back])).toBe(md);
  });

  it('a prototype may make it from the page\'s own words, and then it is bare markdown', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" searchableText="${p/text}" />');
    const block = { '@type': 'slate', value, searchableText: 'Hello' };
    const md = emitBlocks(protos, [block]);
    expect(md).toBe('Hello');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe('trying a form lets a bug through', () => {
  // A form that doesn't fit a block makes way for the next (NoFit). Anything else
  // thrown while trying one is a bug in the content or the engine, and used to be
  // swallowed: a broken Text value went out as a JSON tag as if nothing were wrong.
  it('a Text block whose value holds a null fails the export', () => {
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    expect(() => emitBlocks(protos, [{ '@type': 'slate', value: [null] }])).toThrow(TypeError);
  });
});

describe('fields shared by a run of blocks are written once, in a region too', () => {
  // A page made from a template keeps its content in a slot inside a container (a
  // layout's `main`), and every block there carries the same template membership.
  // Written per block, each paragraph became a <block> tag holding five fields.
  const protos = parsePrototypes([
    '<block is="slate" value="${p,h*/slate}" />',
    '<block is="section">',
    '  <region name="items" widget="blocks_layout">',
    '    <block is="slate" value="${p,h*/slate}" />',
    '  </region>',
    '</block>',
  ].join('\n'));
  const member = { slotId: 'default', fixed: false, readOnly: false, templateId: '/t', templateInstanceId: 'i' };
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }], ...member });
  const section = { '@type': 'section', items: [para('First.'), para('Second.')] };

  it('a region\'s blocks share one <fields> wrapper and are bare markdown', () => {
    const md = emitBlocks(protos, [section]);
    expect(md.match(/<fields /g)).toHaveLength(1);
    expect(md).not.toContain('<block is="slate"');
    expect(md).toContain('First.');
  });

  it('and read back the same', () => {
    const md = emitBlocks(protos, [section]);
    expect(matchBlocks(protos, md)).toEqual([section]);
  });
});

describe("a container's items use the container's own prototypes, whatever else shares their name", () => {
  // Two blocks may both be called `tab`: a code example's tab (a leaf) and a
  // tabs block's tab (a container of blocks). Decoding already reads a region's
  // items with that region's prototypes; keying and unkeying must too, or a
  // tabs block's tabs lose their children to the code example's leaf.
  const protos = [
    ...parsePrototypes([
      '<block is="slate" value="${p/slate}" />',
      '<block is="codeExample">',
      '  <region name="tabs" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="tab" label="${h3/text}" />',
      '  </region>',
      '</block>',
    ].join('\n')),
    ...parsePrototypes([
      '<block is="tabs">',
      '  <region name="items" widget="blocks_layout">',
      '    <block is="tab">',
      '      <region name="items" widget="blocks_layout" />',
      '    </block>',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });
  const stored = {
    blocks: {
      tabs1: {
        '@type': 'tabs',
        blocks: { t1: { '@type': 'tab', title: 'One', blocks: { c1: para('Inside one') }, blocks_layout: { items: ['c1'] } } },
        blocks_layout: { items: ['t1'] },
      },
    },
    blocks_layout: { items: ['tabs1'] },
  };

  it("unkeys a tabs block's tab into its children", () => {
    const { blocks } = unkeyBlocks(structuredClone(stored), protos);
    expect(blocks[0].items[0]).toEqual({ '@type': 'tab', title: 'One', items: [para('Inside one')] });
  });

  it('keys them back to the stored shape', () => {
    const { blocks, assignments } = unkeyBlocks(structuredClone(stored), protos);
    expect(keyBlocks(blocks, assignments, protos)).toEqual(stored);
  });
});

describe('a blocks_layout region inside an object field (Volto\'s accordion `data`)', () => {
  // Volto's accordion keeps its panels one object down: `data.blocks` and
  // `data.blocks_layout.items`. A region named `data.items` reads them there,
  // as `table.rows` reads an object_list inside `table`.
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,h*/slate}" />'),
    ...parsePrototypes([
      '<block is="accordion">',
      '  <region name="data.items" widget="blocks_layout">',
      '    <block is="accordionPanel" title="${h/text}">',
      '      <region name="items" widget="blocks_layout" />',
      '    </block>',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });
  const stored = {
    blocks: {
      acc: {
        '@type': 'accordion',
        toggle: true,
        data: {
          blocks: { p1: { '@type': 'accordionPanel', title: 'First', blocks: { c1: para('Inside') }, blocks_layout: { items: ['c1'] } } },
          blocks_layout: { items: ['p1'] },
        },
      },
    },
    blocks_layout: { items: ['acc'] },
  };

  it('unkeys the panels into data.items, and keys them back', () => {
    const input = structuredClone(stored);
    const { blocks, assignments } = unkeyBlocks(input, protos);
    expect(blocks[0]).toEqual({
      '@type': 'accordion', toggle: true,
      data: { items: [{ '@type': 'accordionPanel', title: 'First', items: [para('Inside')] }] },
    });
    expect(input).toEqual(stored); // the stored data is not changed in place
    expect(keyBlocks(blocks, assignments, protos)).toEqual(stored);
  });

  it('emits the panels as markdown and decodes them back', () => {
    const { blocks } = unkeyBlocks(structuredClone(stored), protos);
    const md = emitBlocks(protos, blocks);
    expect(md).toContain('Inside');
    expect(md).not.toContain(':data');
    expect(matchBlocks(protos, md)).toEqual(blocks);
  });
});

describe("a container's own fields can read the same node twice", () => {
  // A heading is a title and a link at once (`## [Energy](/energy)`), as a
  // teaser reads it; a container's own fields must read it the same way, not
  // lose the link because the title took the heading first.
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes([
      '<block is="panel" title="${h?/text}" url="${h?/link}">',
      '  <region name="items" widget="blocks_layout" />',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });

  it('reads the heading as both the title and the link', () => {
    const block = { '@type': 'panel', title: 'Energy', url: { '@id': '/energy' }, items: [para('Words.')] };
    const md = emitBlocks(protos, [block]);
    expect(md).toContain('## [Energy](/energy)');
    expect(matchBlocks(protos, md)).toEqual([block]);
  });
});

describe("a text link's item snapshot is derived, like a Text block's plaintext", () => {
  // The link editor keeps the picked item's catalog metadata beside a link
  // (`data.item`); loading Markdown puts it back from the item the link points
  // at. So the Markdown writes the link alone, and the block stays Markdown.
  const protos = parsePrototypes('<block is="slate" value="${p,a/slate}" />');
  const link = (data) => ({ '@type': 'slate', value: [{ type: 'p', children: [
    { text: 'Read the ' },
    { type: 'link', data, children: [{ text: 'annual report' }] },
    { text: '.' },
  ] }] });

  it('writes the link alone', () => {
    const md = emitBlocks(protos, [link({ url: '/report.pdf', item: { portal_type: 'File', getObjSize: '1.2 MB' } })]);
    expect(md).toBe('Read the [annual report](/report.pdf).');
  });

  it('reads it back without the snapshot, which loading fills', () => {
    expect(matchBlocks(protos, 'Read the [annual report](/report.pdf).')).toEqual([link({ url: '/report.pdf' })]);
  });
});

describe('a row or cell setting a Markdown table cannot hold rides on the tag, by position', () => {
  // A cell's width has no place in a Markdown table. Rather than write the whole
  // table as data, the tag carries it with the cell's path (`table.rows.0.cells.1.width`),
  // so the table stays a table.
  const protos = parsePrototypes([
    '<block is="table">',
    '  <region name="table.rows" idField="key">',
    '    <block is="row" _="${tr}">',
    '      <region name="cells" idField="key" typeField="@type">',
    '        <block is="headerCell" value="${th/slate}" />',
    '        <block is="dataCell" value="${td/slate}" />',
    '      </region>',
    '    </block>',
    '  </region>',
    '</block>',
  ].join('\n'), { explicit: true });
  const cell = (type, text, extra = {}) => ({ '@type': type, value: [{ type: 'p', children: [{ text }] }], ...extra });
  const block = { '@type': 'table', table: { rows: [
    { cells: [cell('headerCell', 'Name'), cell('headerCell', 'Role', { width: 40 })] },
    { cells: [cell('dataCell', 'Ada'), cell('dataCell', 'Engineer')] },
  ] } };

  it('writes a Markdown table with the width on the tag', () => {
    const md = emitBlocks(protos, [block]);
    expect(md).toContain(':table.rows.0.cells.1.width="40"');
    expect(md).toContain('| Name | Role |');
    expect(md).not.toContain(':table=');
  });

  it('reads the width back onto that cell', () => {
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([block]);
  });
});

describe("a block inside a list is lifted out of it, as Volto's editor does", () => {
  // A list holds only list items and sub-lists (volto-slate's list rule, which
  // its editor now applies). Content saved before that can hold a paragraph
  // directly in a list; it is written as the fixed editor would leave it: the
  // list split there, the block after it, and an empty one (which renders
  // nothing) gone.
  const protos = parsePrototypes('<block is="slate" value="${p,h*,ul,ol,a/slate}" />');
  const li = (text) => ({ type: 'li', children: [{ text }] });

  it('splits the list at a block inside it, and keeps that block', () => {
    // Three top-level nodes are more than one Text block's Markdown can hold, so
    // the split value is kept whole rather than lost.
    const block = { '@type': 'slate', value: [{ type: 'ul', children: [li('one'), { type: 'h2', children: [{ text: 'Two' }] }, li('three')] }] };
    expect(matchBlocks(protos, emitBlocks(protos, [block]))).toEqual([{ '@type': 'slate', value: [
      { type: 'ul', children: [li('one')] },
      { type: 'h2', children: [{ text: 'Two' }] },
      { type: 'ul', children: [li('three')] },
    ] }]);
  });

  it('drops an empty paragraph inside a list', () => {
    const block = { '@type': 'slate', value: [{ type: 'ul', children: [li('one'), li('two'), { type: 'p', children: [{ text: '' }] }] }] };
    expect(emitBlocks(protos, [block])).toBe('- one\n- two');
  });
});

describe("a form's fields, each a question and its hint", () => {
  // A form's fields are an object_list of several item types (text, choice…),
  // with nothing like a heading to split them at, so each is written in its own
  // tag: its question as a definition-list term, its hint as the definition,
  // and a choice field's options as a bullet list.
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes([
      '<block is="form">',
      '  <region name="subblocks" widget="object_list" idField="field_id" typeField="field_type">',
      '    <block is="text" label="${dt/text}" description="${dd?/text}" />',
      '    <block is="single_choice" label="${dt/text}" description="${dd?/text}" input_values="${ul?/items}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const form = { '@type': 'form', title: 'Contact us', subblocks: [
    { field_type: 'text', label: 'Name', description: 'Your full name.', required: true },
    { field_type: 'text', label: 'Phone' },
    { field_type: 'single_choice', label: 'How did you hear about us?', description: 'Pick one.', input_values: ['Search', 'A friend'] },
  ] };

  it('writes each field as its question, its hint and its options', () => {
    const md = emitBlocks(protos, [form]);
    expect(md).toContain('<block is="text">\n\nName\n: Your full name.\n\n<fields :required="true" />\n\n</block>');
    expect(md).toContain('Phone\n:');
    expect(md).toContain('How did you hear about us?\n: Pick one.\n\n- Search\n- A friend');
    expect(md).not.toContain(':subblocks');
  });

  it('reads them back', () => {
    expect(matchBlocks(protos, emitBlocks(protos, [form]))).toEqual([form]);
  });
});

describe('a definition list\'s terms and definitions, by position or by term', () => {
  // `${dt[n]}` / `${dd[n]}` are the nth term and definition of a block's
  // definition list, as `${td[1]}` is a row's first cell; `${dd[Phone]}` is the
  // definition under the term "Phone". A list holding more entries than the
  // prototype names is not this block, rather than losing the rest.
  const protos = parsePrototypes([
    '<block is="slate" value="${p/slate}" />',
    '<block is="contact" first="${dt[1]/text}" firstValue="${dd[1]/text}" second="${dt[2]/text}" secondValue="${dd?[2]/text}" />',
  ].join('\n'));
  const contact = { '@type': 'contact', first: 'Phone', firstValue: '1300 300 300', second: 'Email', secondValue: 'help@example.org' };
  // The writer escapes the `@`, so GFM can't make the address an email link.
  const md = 'Phone\n: 1300 300 300\n\nEmail\n: help\\@example.org';

  it('reads each by position', () => {
    expect(matchBlocks(protos, md)).toEqual([contact]);
  });

  it('writes them back as one list', () => {
    expect(emitBlocks(protos, [contact])).toBe(md);
  });

  it('a list with an entry the prototype does not name is not that block', () => {
    expect(() => matchBlocks(protos, `${md}\n\nWeb\n: example.org`)).toThrow(/no prototype matches node kind: dl/);
  });
});

describe('a list whose item ids are data (keepIds)', () => {
  // A list item's id is minted afresh on every load, which suits a slide or a
  // panel: nothing names it. A form question's is data: another question's rule names
  // its trigger by it, and the answers are stored under it. `keepIds` keeps it
  // in the Markdown, written with the item's other fields, and a load keeps an
  // id the Markdown gives.
  const protos = (keep) => [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes([
      '<block is="form">',
      `  <region name="subblocks" widget="object_list" idField="field_id" typeField="field_type"${keep ? ' keepIds' : ''}>`,
      '    <block is="text" label="${dt/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const keyed = {
    blocks: { 'form-1': { '@type': 'form', subblocks: [
      { field_id: 'contact', field_type: 'text', label: 'Contact you?' },
      {
        field_id: 'details', field_type: 'text', label: 'Details',
        rules: { '@id': 'r1', action: 'show', question: 'contact', condition: 'filled' },
      },
    ] } },
    blocks_layout: { items: ['form-1'] },
  };
  const reload = (p) => {
    const { blocks } = unkeyBlocks(structuredClone(keyed), p);
    const md = emitBlocks(p, blocks);
    return { md, form: Object.values(keyBlocks(matchBlocks(p, md), [], p).blocks)[0] };
  };

  it('writes each item id, and a load keeps it', () => {
    const { md, form } = reload(protos(true));
    expect(md).toContain('field_id="contact"');
    expect(form.subblocks.map((f) => f.field_id)).toEqual(['contact', 'details']);
    expect(form.subblocks[1].rules).toEqual({ '@id': 'r1', action: 'show', question: 'contact', condition: 'filled' });
  });

  it('without it, the ids are left out and minted on load', () => {
    const { md, form } = reload(protos(false));
    expect(md).not.toContain('field_id');
    expect(form.subblocks.map((f) => f.field_id)).not.toContain('contact');
  });
});

describe('a block whose id is data (keepId)', () => {
  // A block's uid is minted afresh on every load: nothing outside a load names
  // it. A form's is data: a backend stores the form's submissions under its
  // block id, so a new one on each load, or one shifted by a block added above,
  // would part the form from its answers. `keepId` on the prototype writes the
  // block's id in the Markdown, and a load keeps it; blocks around it are still
  // minted.
  const protos = (keep) => [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes(`<block is="form"${keep ? ' keepId' : ''} title="\${p/text}" />`, { explicit: true }),
  ];
  const keyed = {
    blocks: {
      'intro-uuid': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Write to us.' }] }] },
      'bb9f8692-e02a-4e53-92a1-fb4d84073a42': { '@type': 'form', title: 'Contact us' },
    },
    blocks_layout: { items: ['intro-uuid', 'bb9f8692-e02a-4e53-92a1-fb4d84073a42'] },
  };
  const reload = (p) => {
    const { blocks } = unkeyBlocks(structuredClone(keyed), p);
    const md = emitBlocks(p, blocks);
    return { md, keyed: keyBlocks(matchBlocks(p, md), [], p) };
  };

  it('writes the block id, and a load keeps it', () => {
    const { md, keyed: k } = reload(protos(true));
    expect(md).toContain('uid="bb9f8692-e02a-4e53-92a1-fb4d84073a42"');
    expect(k.blocks_layout.items[1]).toBe('bb9f8692-e02a-4e53-92a1-fb4d84073a42');
    // The id is the block's key, not one of its fields.
    expect(k.blocks['bb9f8692-e02a-4e53-92a1-fb4d84073a42']).toEqual({ '@type': 'form', title: 'Contact us' });
    // The block beside it has nothing naming it: minted, as before.
    expect(k.blocks_layout.items[0]).not.toBe('intro-uuid');
  });

  it('without it, the id is left out and minted on load', () => {
    const { md, keyed: k } = reload(protos(false));
    expect(md).not.toContain('uid=');
    expect(k.blocks_layout.items).not.toContain('bb9f8692-e02a-4e53-92a1-fb4d84073a42');
  });

  it('a keepId written with a value is refused', () => {
    expect(() => parsePrototypes('<block is="form" keepId="true" />', { explicit: true })).toThrow(/keepId/);
  });
});

describe('a form field reads one question, not the next one too', () => {
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes([
      '<block is="form">',
      '  <region name="subblocks" widget="object_list" idField="field_id" typeField="field_type">',
      '    <block is="text" label="${dt/text}" description="${dd?/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  it('refuses a field tag holding two questions, rather than dropping one', () => {
    const md = '<block is="form">\n\n<block is="text">\n\nName\n: Your name.\n\nPhone\n: Your phone.\n\n</block>\n\n</block>';
    expect(() => matchBlocks(protos, md)).toThrow();
  });
});

describe("a region whose items are a definition list's entries", () => {
  // A block that is a list of terms and definitions (a Definition list of
  // Definition items) is one Markdown definition list: each entry an item, its
  // term the item's title, its definition's content the item's blocks -- as a
  // Markdown table's rows are a table's row items.
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p,a/slate}" />'),
    ...parsePrototypes([
      '<block is="definitionList">',
      '  <region name="items" widget="blocks_layout">',
      '    <block is="definitionItem" title="${dt/text}">',
      '      <region name="items" widget="blocks_layout" />',
      '    </block>',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const para = (text) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });
  const list = { '@type': 'definitionList', items: [
    { '@type': 'definitionItem', title: 'Opening hours', items: [para('9am to 5pm, Monday to Friday.')] },
    { '@type': 'definitionItem', title: 'Street Address', items: [para('2-24 Rawson Place'), para('Haymarket NSW 2000')] },
    { '@type': 'definitionItem', title: 'Phone', items: [para('1300 300 300')] },
  ] };

  it('writes one definition list', () => {
    const md = emitBlocks(protos, [list]);
    expect(md).toMatch(/Opening hours\n: +9am to 5pm, Monday to Friday\./);
    expect(md).toMatch(/Street Address\n: +2-24 Rawson Place\n\n +Haymarket NSW 2000/);
    expect(md).toMatch(/Phone\n: +1300 300 300/);
    expect(md).not.toContain('<block is="definitionItem"');
  });

  it('reads each entry back as an item, a multi-paragraph definition whole', () => {
    expect(matchBlocks(protos, emitBlocks(protos, [list]))).toEqual([list]);
  });
});

describe('<defaults> sets fields on every block beneath it, however nested', () => {
  // `<fields>` sets fields on the blocks of its own region; `<defaults>` reaches
  // everything inside containers too, blocks and list items alike (a template's
  // bookkeeping is on every child of its instance: inheritTemplateMembershipDeep).
  // A child's own value wins.
  const protos = [
    ...parsePrototypes('<block is="slate" value="${p/slate}" />'),
    ...parsePrototypes([
      '<block is="list">',
      '  <region name="links" widget="blocks_layout">',
      '    <block is="slate" value="${p/slate}" />',
      '  </region>',
      '</block>',
      '<block is="accordion">',
      '  <region name="panels" widget="object_list" idField="@id" typeField="@type">',
      '    <block is="panel" title="${h/text}" />',
      '  </region>',
      '</block>',
    ].join('\n'), { explicit: true }),
  ];
  const para = (text, extra = {}) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }], ...extra });
  const T = { templateId: '/t', templateInstanceId: 'i1' };

  it('reads a wrapper onto nested blocks and list items', () => {
    const md = [
      '<defaults templateId="/t" templateInstanceId="i1">', '',
      'Intro.', '',
      '<block is="list">', '', 'Home.', '', '</block>', '',
      '<block is="accordion">', '', '## One', '', 'Inside.', '', '</block>', '',
      '</defaults>',
    ].join('\n');
    const [intro, list, acc] = matchBlocks(protos, md);
    expect(intro).toMatchObject(T);
    expect(list).toMatchObject(T);
    expect(list.links[0]).toMatchObject(T);
    expect(acc).toMatchObject(T);
    expect(acc.panels[0]).toMatchObject(T);
    expect(acc.panels[0].blocks[0]).toMatchObject(T);
  });

  it("keeps a block's own value", () => {
    const md = '<defaults slotId="a">\n\n<block is="list">\n\n<fields slotId="b">\n\nHome.\n\n</fields>\n\n</block>\n\n</defaults>';
    const [list] = matchBlocks(protos, md);
    expect(list.slotId).toBe('a');
    expect(list.links[0].slotId).toBe('b');
  });

  it('a page whose blocks all share a field at every depth writes it once', async () => {
    const blocks = [
      para('Intro.', T),
      { '@type': 'list', ...T, links: [para('Home.', T)] },
    ];
    const { markdown } = emitPage(protos, keyBlocks(structuredClone(blocks), []));
    expect(markdown).toMatch(/^<defaults templateId="\/t" templateInstanceId="i1">/);
    expect(markdown.match(/templateId/g)).toHaveLength(1);
  });
});
