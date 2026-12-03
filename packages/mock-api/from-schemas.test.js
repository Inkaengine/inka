/**
 * The steps a served tree gets from the frontend's block schemas, after blockmd has
 * decoded it from the markdown alone: link summaries (only a schema says which field
 * is a link) and a codeExample that shows a block type's schema.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';

let readTree;
let resolveLinkSummaries;
let resolveSchemaExamples;
let schemaRegistryFromBlockDefinitions;
before(async () => {
  ({ readTree } = await import('@inka/blockmd/markdown-mount.mjs'));
  ({ resolveLinkSummaries, resolveSchemaExamples, schemaRegistryFromBlockDefinitions } = await import('./from-schemas.js'));
});

const isFolderish = (type) => !['Image', 'File', 'Link', 'Collection'].includes(type);

describe('link summaries: a bare link gets what a pick stores', () => {
  // Markdown stores a link field as the bare reference `{'@id'}`. Volto keeps,
  // for a picked item, the catalog entry the object browser's search returned
  // (objectBrowserSnapshot), and Plone never fills it in later. So loading puts
  // back exactly that snapshot, from the same function, or a deployed teaser has
  // no title and a PDF link no size. Which field is a link is the WIDGET's
  // (object_browser), not the field name's: `href` is a link on a teaser but a
  // url string on a card.
  const schemaFor = (t) => (t === 'teaser'
    ? { properties: { href: { widget: 'object_browser', mode: 'link' }, title: { type: 'string' } } }
    : t === 'button' ? { properties: { href: { widget: 'object_browser', mode: 'link', selectedItemAttrs: ['description'] } } }
      : t === 'card' ? { properties: { href: { widget: 'url' } } }
        : null);
  // A catalog entry, as the object browser's '_all' search gives it.
  const catalogEntry = (target) => ({
    '@id': `http://site${target['@id']}`, '@type': target['@type'], title: target.title,
    description: target.description ?? '', getObjSize: '1.2 MB',
  });

  const tree = (files, opts = { schemaFor, catalogEntry }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'from-schemas-'));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
    const { items } = readTree(root, { isFolderish });
    fs.rmSync(root, { recursive: true, force: true });
    return resolveLinkSummaries(items, opts);
  };
  const source = (tag) => ['---', '"@type": Document', 'UID: srcuid1234567', 'id: source', '---', '', tag, ''].join('\n');
  const target = '---\n"@type": Document\nUID: tgtuid1234567\nid: target\ntitle: Target Page\ndescription: A described target\n---\n';
  const picked = { '@id': '/target', '@type': 'Document', title: 'Target Page', description: 'A described target', getObjSize: '1.2 MB' };

  it('gives a bare link the catalog entry a pick stores, under its own @id', () => {
    const items = tree({ 'target.md': target, 'source.md': source(`<block is="teaser" data-json='{"href":[{"@id":"/target"}],"title":"See"}' />`) });
    const [teaser] = Object.values(items.get('/source').blocks);
    assert.deepEqual(teaser.href, [picked]);
  });

  // A single picker (mode link or image) holds ONE reference, not a list of
  // one: it gets the same snapshot, or a PDF block's link shows no title.
  it('gives a single reference the same', () => {
    const items = tree({ 'target.md': target, 'source.md': source(`<block is="teaser" data-json='{"href":{"@id":"/target"}}' />`) });
    const [teaser] = Object.values(items.get('/source').blocks);
    assert.deepEqual(teaser.href, picked);
  });

  it("keeps only a field's selectedItemAttrs, with @id and title, as the widget does", () => {
    const items = tree({ 'target.md': target, 'source.md': source(`<block is="button" data-json='{"href":{"@id":"/target"}}' />`) });
    const [button] = Object.values(items.get('/source').blocks);
    assert.deepEqual(button.href, { '@id': '/target', title: 'Target Page', description: 'A described target' });
  });

  it('leaves a url-widget field (an external string) untouched', () => {
    const items = tree({ 'source.md': source(`<block is="card" data-json='{"href":"https://example.com"}' />`) });
    const [card] = Object.values(items.get('/source').blocks);
    assert.equal(card.href, 'https://example.com');
  });

  it('a link to fill with no catalog to fill it from is refused', () => {
    assert.throws(
      () => tree({ 'target.md': target, 'source.md': source(`<block is="teaser" data-json='{"href":{"@id":"/target"}}' />`) }, { schemaFor }),
      /catalogEntry/,
    );
  });
});

describe('an image field loaded from Markdown gets what the image widget stores', () => {
  // A picked image is stored as one reference with its title and scales inside
  // it (imageOnChangeArgs, imagePickMeta). Markdown writes the image alone, so
  // loading puts the same back; without its scales a frontend can only guess
  // which sizes exist.
  const scales = { image: [{ width: 400, height: 200, download: '@@images/image-400-abc.png', scales: {} }] };
  const catalogEntry = (target) => ({
    '@id': `http://site${target['@id']}`, '@type': target['@type'], title: target.title,
    image_field: 'image', image_scales: scales, getObjSize: '6 KB',
  });
  const schemaFor = (t) => (t === 'card'
    ? { properties: { image: { widget: 'image' }, url: { widget: 'image' } } }
    : t === 'gallery' ? { properties: { image: { widget: 'image', return: 'multiple' } } } : null);
  const picture = { '@id': '/pic.png', '@type': 'Image', title: 'A picture' };
  const page = (block) => ({ blocks: { c: block }, blocks_layout: { items: ['c'] } });
  const load = (block) => {
    const items = new Map([['/pic.png', picture], ['/', page(block)]]);
    resolveLinkSummaries(items, { schemaFor, catalogEntry });
    return items.get('/').blocks.c;
  };
  const stored = { '@id': '/pic.png', title: 'A picture', image_field: 'image', image_scales: scales };

  it('one reference gets its title and scales, inside it', () => {
    assert.deepEqual(load({ '@type': 'card', image: { '@id': '/pic.png' } }).image, stored);
  });

  it('a list of them, each', () => {
    assert.deepEqual(load({ '@type': 'gallery', image: [{ '@id': '/pic.png' }] }).image, [stored]);
  });

  it('a name the server resolves holds a plain string, left as written', () => {
    assert.equal(load({ '@type': 'card', url: '/pic.png' }).url, '/pic.png');
  });

  it('the export leaves out what loading puts back', async () => {
    const { withoutLinkSummaries } = await import('./from-schemas.js');
    const loaded = load({ '@type': 'card', image: { '@id': '/pic.png' } });
    const out = withoutLinkSummaries(page(loaded), { schemaFor, catalogEntry, targetOf: (id) => (id === '/pic.png' ? picture : null) });
    assert.deepEqual(out.blocks.c.image, { '@id': '/pic.png' });
  });
});

describe('a codeExample that shows a block type\'s schema', () => {
  const schemaFor = () => schemaRegistryFromBlockDefinitions({
    accordion: { blocks: { accordion: { blockSchema: { properties: { panels: { widget: 'object_list' } } } } } },
  });
  const page = () => ({
    blocks: { 'ce-schema': { '@type': 'codeExample', '@template': { slot: 'schema' }, source: 'accordion', format: 'schema' } },
    blocks_layout: { items: ['ce-schema'] },
  });

  it('shows the registry schema, and consumes the directive', () => {
    const p = resolveSchemaExamples(page(), { schemaFor: schemaFor() });
    const block = p.blocks['ce-schema'];
    assert.deepEqual(JSON.parse(block.tabs[0].code), { properties: { panels: { widget: 'object_list' } } });
    assert.equal('source' in block || 'format' in block, false);
  });

  it('fails loud on a type with no schema', () => {
    const p = page();
    p.blocks['ce-schema'].source = 'video';
    assert.throws(() => resolveSchemaExamples(p, { schemaFor: schemaFor() }), /video/);
  });

  it('builds the registry from the flat sharedBlocksConfig shape too', () => {
    const flat = schemaRegistryFromBlockDefinitions({
      listing: { id: 'listing', blockSchema: { fieldsets: [{ id: 'default' }] } },
      accordion: { blockSchema: { properties: { panels: {} } } },
    });
    assert.deepEqual(flat('listing'), { fieldsets: [{ id: 'default' }] });
    assert.deepEqual(flat('accordion'), { properties: { panels: {} } });
    assert.equal(flat('nope'), undefined);
  });
});

describe('search text where the content stores none', () => {
  // The editor's save writes each block's search text; content read from disk was
  // never saved. With the frontend's config, the mock fills what is missing, by the
  // same rule as save, and keeps what the content stores.
  let withMissingSearchText;
  before(async () => { ({ withMissingSearchText } = await import('./from-schemas.js')); });
  const blocksConfig = { card: { blockSchema: { properties: { title: { type: 'string' } } } } };
  const slate = (text) => [{ type: 'p', children: [{ text }] }];
  const page = (blocks) => ({ blocks, blocks_layout: { items: Object.keys(blocks) } });

  it('fills a block that has none', () => {
    const out = withMissingSearchText(page({ a: { '@type': 'card', title: 'A card' }, b: { '@type': 'slate', value: slate('Words') } }), blocksConfig);
    assert.equal(out.blocks.a.searchableText, 'A card');
    assert.equal(out.blocks.b.searchableText, 'Words');
  });

  it('in the format the frontend writes', () => {
    const out = withMissingSearchText(page({ a: { '@type': 'card', title: 'A card' }, b: { '@type': 'slate', value: slate('Words') } }), blocksConfig, { format: 'html' });
    assert.equal(out.blocks.a.searchableText, '<div data-field="title">A card</div>');
    assert.equal(out.blocks.b.searchableText, '<div data-field="value" data-format="slate"><p data-slate="0">Words</p></div>');
  });

  it('keeps one the content stores', () => {
    const out = withMissingSearchText(page({ a: { '@type': 'card', title: 'A card', searchableText: 'Chosen words' } }), blocksConfig);
    assert.equal(out.blocks.a.searchableText, 'Chosen words');
  });
});

describe('a markdown export leaves out the search text the frontend would give anyway', () => {
  let withoutDefaultSearchText;
  before(async () => { ({ withoutDefaultSearchText } = await import('./from-schemas.js')); });
  const blocksConfig = { card: { blockSchema: { properties: { title: { type: 'string' } } } } };
  const page = (blocks) => ({ blocks, blocks_layout: { items: Object.keys(blocks) } });

  it('drops a default one, and keeps one set to something else', () => {
    const out = withoutDefaultSearchText(page({
      a: { '@type': 'card', title: 'A card', searchableText: 'A card' },
      b: { '@type': 'card', title: 'B card', searchableText: 'Chosen words' },
    }), blocksConfig);
    assert.equal('searchableText' in out.blocks.a, false);
    assert.equal(out.blocks.b.searchableText, 'Chosen words');
  });

  it('in HTML, drops the default HTML, and plain text that is its words: the default before', () => {
    const out = withoutDefaultSearchText(page({
      a: { '@type': 'card', title: 'A card', searchableText: '<div data-field="title">A card</div>' },
      b: { '@type': 'card', title: 'B card', searchableText: 'B card' },
    }), blocksConfig, { format: 'html' });
    assert.equal('searchableText' in out.blocks.a, false);
    assert.equal('searchableText' in out.blocks.b, false);
  });
});

describe('a text link gets back the item it was picked from', () => {
  // The link editor keeps the picked item's catalog metadata beside a text
  // link's address (`data.item`: a file's type and size, which a frontend draws
  // after the link). Markdown writes the link alone, so loading it puts the
  // metadata back from the item the link points at, as the editor would have.
  const schemaFor = () => null;
  const catalogEntry = (target) => ({
    '@id': `http://site${target['@id'] ?? ''}`, portal_type: target['@type'], title: target.title,
    mime_type: 'application/pdf', getObjSize: '1.2 MB', Creator: 'someone',
  });
  const load = (files) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'link-items-'));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
    const { items } = readTree(root, { isFolderish });
    fs.rmSync(root, { recursive: true, force: true });
    return resolveLinkSummaries(items, { schemaFor, catalogEntry });
  };
  const page = (body) => ['---', '"@type": Document', 'UID: srcuid1234567', 'id: source',
    'blocks-matched: |', '  <block is="slate" value="${p,a/slate}" />', '---', '', body, ''].join('\n');
  const report = '---\n"@type": File\nUID: reportuid123456\nid: report.pdf\ntitle: Annual report\n---\n';
  const linkIn = (items) => Object.values(items.get('/source').blocks)[0].value[0].children
    .find((n) => n.type === 'link');

  it("fills the item's metadata, as the link editor keeps it", () => {
    const link = linkIn(load({ 'report.pdf.md': report, 'source.md': page('Read the [annual report](/report.pdf).') }));
    assert.deepEqual(link.data.item, {
      portal_type: 'File', title: 'Annual report', mime_type: 'application/pdf', getObjSize: '1.2 MB',
    });
  });

  it('leaves a link to somewhere outside the site as it is', () => {
    const link = linkIn(load({ 'source.md': page('See [elsewhere](https://example.org/x).') }));
    assert.equal(link.data.item, undefined);
  });
});

describe('a markdown export leaves out a value its schema declares as the default', () => {
  // The editor applies a field's declared default and saves it, and a frontend
  // renders the stored value. So the Markdown leaves a default value out, and
  // loading puts it back: what is deployed is what was stored.
  let withoutSchemaDefaults, withSchemaDefaults;
  before(async () => { ({ withoutSchemaDefaults, withSchemaDefaults } = await import('./from-schemas.js')); });
  const blocksConfig = {
    question: { blockSchema: { properties: {
      label: { type: 'string' },
      required: { type: 'boolean', default: false },
      size: { type: 'string', default: 'l' },
    } } },
  };
  const page = (blocks) => ({ blocks, blocks_layout: { items: Object.keys(blocks) } });

  it('drops a value equal to its default, and keeps any other', () => {
    const out = withoutSchemaDefaults(page({
      a: { '@type': 'question', label: 'Name', required: false, size: 'l' },
      b: { '@type': 'question', label: 'Email', required: true, size: 'm' },
    }), blocksConfig);
    assert.deepEqual(out.blocks.a, { '@type': 'question', label: 'Name' });
    assert.deepEqual(out.blocks.b, { '@type': 'question', label: 'Email', required: true, size: 'm' });
  });

  it('loading puts the default back, so the round trip is exact', () => {
    const stored = page({ a: { '@type': 'question', label: 'Name', required: false, size: 'l' } });
    assert.deepEqual(withSchemaDefaults(withoutSchemaDefaults(stored, blocksConfig), blocksConfig), stored);
  });

  it("keeps a default the block's prototype states, which its bare Markdown implies", () => {
    const out = withoutSchemaDefaults(page({ a: { '@type': 'question', label: 'Name', required: false, size: 'l' } }), blocksConfig,
      { keep: (type, field, value) => type === 'question' && field === 'size' && value === 'l' });
    assert.deepEqual(out.blocks.a, { '@type': 'question', label: 'Name', size: 'l' });
  });

  // Only a prototype stating the default itself keeps it. A table whose plain
  // variant is the first-row-headers one, and whose other variants state
  // `headerMode="col"` or `"both"`, still drops a default `headerMode: "row"`:
  // kept, it matched no variant and was written as an attribute on every table.
  it('keeps a default only where a prototype states that value', async () => {
    const { statedDefaults } = await import('./from-schemas.js');
    const { parsePrototypes } = await import('@inka/blockmd/prototype-mapping.mjs');
    const keep = statedDefaults(parsePrototypes([
      '<block is="image" url="${img/src}" size="l" />',
      '<block is="table" caption="${p?/text}" />',
      '<block is="table" headerMode="col" caption="${p?/text}" />',
    ].join('\n')));
    const config = {
      image: { blockSchema: { properties: { url: { type: 'string' }, size: { type: 'string', default: 'l' } } } },
      table: { blockSchema: { properties: { caption: { type: 'string' }, headerMode: { type: 'string', default: 'row' } } } },
    };
    const out = withoutSchemaDefaults(page({
      i: { '@type': 'image', url: '/a.png', size: 'l' },
      t: { '@type': 'table', caption: 'Rates', headerMode: 'row' },
    }), config, { keep });
    assert.deepEqual(out.blocks.i, { '@type': 'image', url: '/a.png', size: 'l' });
    assert.deepEqual(out.blocks.t, { '@type': 'table', caption: 'Rates' });
  });

  // A field rule can hide a field once another field has its default: a
  // columns block's gap is hidden at an equal layout, and `layout` defaults to
  // equal. Filled from the schema the block had before its defaults, the gap
  // got its default anyway, and the export then found no field to leave it
  // out by, so a block loaded from Markdown came back with `:gap="false"`.
  it("gives a field no default that the block's other defaults hide", () => {
    const config = {
      columns: {
        blockSchema: {
          fieldsets: [{ id: 'default', title: 'Default', fields: ['layout', 'gap'] }],
          properties: { layout: { type: 'string', default: 'equal' }, gap: { type: 'boolean', default: false } },
        },
        schemaEnhancer: { fieldRules: { gap: [{ when: { layout: 'equal' }, set: false }] } },
      },
    };
    const filled = withSchemaDefaults(page({ c: { '@type': 'columns' }, w: { '@type': 'columns', layout: 'wide-left' } }), config);
    assert.deepEqual(filled.blocks.c, { '@type': 'columns', layout: 'equal' });
    assert.deepEqual(filled.blocks.w, { '@type': 'columns', layout: 'wide-left', gap: false });
  });

  it("drops a list item's default without giving the item anything else", () => {
    // A form's fields are typed by `field_type`, not `@type`; reading one as a
    // block shows it a type, which must not be written back into the content.
    const config = {
      form: { blockSchema: { properties: { subblocks: {
        widget: 'object_list', idField: 'field_id', typeField: 'field_type',
        schema: { properties: { label: { type: 'string' }, required: { type: 'boolean', default: false } } },
      } } } },
    };
    const out = withoutSchemaDefaults(page({ f: { '@type': 'form', subblocks: [
      { field_id: 'n', field_type: 'text', label: 'Name', required: false },
      { field_id: 'e', field_type: 'from', label: 'Email', required: true },
    ] } }), config);
    assert.deepEqual(out.blocks.f.subblocks, [
      { field_id: 'n', field_type: 'text', label: 'Name' },
      { field_id: 'e', field_type: 'from', label: 'Email', required: true },
    ]);
  });

  it('keeps a value whose default comes from the value itself, which loading could not put back', () => {
    // A listing in a container takes its item type's default from what it holds:
    // with `card` stored the schema says `card`, without it there is no default.
    const config = {
      teaser: { blockSchema: ({ formData }) => ({ properties: {
        variation: formData?.variation ? { type: 'string', default: formData.variation } : { type: 'string' },
        size: { type: 'string', default: 'l' },
      } }) },
    };
    const stored = page({ t: { '@type': 'teaser', variation: 'card', size: 'l' } });
    const out = withoutSchemaDefaults(stored, config);
    assert.deepEqual(out.blocks.t, { '@type': 'teaser', variation: 'card' });
    assert.deepEqual(withSchemaDefaults(out, config), stored);
  });

  // A grid's item defaults (`itemDefaults_<field>`, from inheritSchemaFrom) are
  // the grid claiming a field for every item: set, even to the field's default,
  // it overrides each item's own value; absent, each item keeps its own. So
  // absent is not the default, and neither is filled or left out: a grid of a
  // light, a dark and a plain card loaded from Markdown as three plain ones.
  it("neither fills nor leaves out a grid's item defaults: absent, each item keeps its own", () => {
    const config = {
      grid: {
        blockSchema: { fieldsets: [{ id: 'default', title: 'Default', fields: ['blocks', 'variation'] }], properties: {
          blocks: { widget: 'blocks_layout', itemTypeField: 'variation', allowedBlocks: ['card'] },
          variation: { widget: 'blockTypeSelect', default: 'card' },
        } },
        schemaEnhancer: { inheritSchemaFrom: { defaultsField: 'itemDefaults' } },
      },
      card: {
        blockSchema: { fieldsets: [{ id: 'default', title: 'Default', fields: ['title', 'colour'] }], properties: {
          title: { type: 'string' },
          colour: { type: 'string', default: '' },
        } },
        // The grid claims what an item isn't filled from: its colour.
        fieldMappings: { '@default': { title: 'title' } },
      },
    };
    const grid = (own) => page({ g: {
      '@type': 'grid', variation: 'card', ...own,
      blocks: { a: { '@type': 'card', title: 'A', colour: 'light' }, b: { '@type': 'card', title: 'B', colour: '' } },
      blocks_layout: { items: ['a', 'b'] },
    } });
    const unclaimed = grid({});
    assert.ok(!('itemDefaults_colour' in withSchemaDefaults(unclaimed, config).blocks.g), 'loading claims nothing for the grid');
    const claimed = grid({ itemDefaults_colour: '' });
    assert.equal(withoutSchemaDefaults(claimed, config).blocks.g.itemDefaults_colour, '', 'the export keeps a claim at the default');
  });

  it('leaves a stored null alone, rather than turning it into the default', () => {
    const out = withSchemaDefaults(page({ a: { '@type': 'question', label: 'Name', size: null } }), blocksConfig);
    assert.equal(out.blocks.a.size, null);
    assert.equal(out.blocks.a.required, false);
  });

  it("gives a region no value: its default is the children it starts with, kept in the block's blocks", () => {
    // A blocks_layout region holds its children in the block's `blocks` and
    // `blocks_layout`, never under its own name. Its default lists the blocks a
    // new one starts with, which is no value for a field called `listing`.
    const config = {
      search: { blockSchema: { properties: {
        listing: { widget: 'blocks_layout', allowedBlocks: ['listing'], default: [{ '@type': 'listing' }] },
      } } },
      listing: { blockSchema: { properties: {} } },
    };
    const stored = page({ s: {
      '@type': 'search',
      blocks: { l: { '@type': 'listing' } },
      blocks_layout: { listing: ['l'] },
    } });
    const out = withSchemaDefaults(stored, config);
    assert.equal('listing' in out.blocks.s, false, JSON.stringify(out.blocks.s));
    assert.deepEqual(out, stored);
  });
});

describe('a markdown export writes a link field as the link alone', () => {
  // Loading a Markdown tree gives each link field what a pick stores of its
  // target (resolveLinkSummaries, objectBrowserSnapshot). The
  // export leaves that summary out again, where loading would put back the
  // same one; it wrote the summary out on every card loaded from Markdown.
  const schemaFor = (type) => (type === 'card'
    ? { properties: { title: { type: 'string' }, url: { widget: 'object_browser' } } } : null);
  const target = { '@id': '/about', '@type': 'Document', title: 'About us', description: 'Who we are' };
  const page = (url) => ({ blocks: { c: { '@type': 'card', title: 'Card', url } }, blocks_layout: { items: ['c'] } });
  const catalogEntry = (item) => ({ '@id': `http://site${item['@id']}`, '@type': item['@type'], title: item.title, description: item.description });

  it('leaves out the summary loading puts back', async () => {
    const { resolveLinkSummaries, withoutLinkSummaries } = await import('./from-schemas.js');
    const items = new Map([['/about', target], ['/', page([{ '@id': '/about' }])]]);
    resolveLinkSummaries(items, { schemaFor, catalogEntry });
    const loaded = items.get('/');
    assert.equal(loaded.blocks.c.url[0].title, 'About us', 'loading gave the link its summary');
    const out = withoutLinkSummaries(loaded, { schemaFor, catalogEntry, targetOf: (id) => items.get(id) ?? null });
    assert.deepEqual(out.blocks.c.url, [{ '@id': '/about' }]);
    assert.equal(loaded.blocks.c.url[0].title, 'About us', 'the loaded page is not changed');
  });

  it('leaves out the summary on a single reference too', async () => {
    const { resolveLinkSummaries, withoutLinkSummaries } = await import('./from-schemas.js');
    const items = new Map([['/about', target], ['/', page({ '@id': '/about' })]]);
    resolveLinkSummaries(items, { schemaFor, catalogEntry });
    const loaded = items.get('/');
    assert.equal(loaded.blocks.c.url.title, 'About us', 'loading gave the link its summary');
    const out = withoutLinkSummaries(loaded, { schemaFor, catalogEntry, targetOf: (id) => items.get(id) ?? null });
    assert.deepEqual(out.blocks.c.url, { '@id': '/about' });
  });

  it("keeps a summary that isn't its target's: the content's own snapshot", async () => {
    const { withoutLinkSummaries } = await import('./from-schemas.js');
    const stale = [{ '@id': '/about', '@type': 'Document', Title: 'About', Description: '', title: 'About', head_title: null, getRemoteUrl: null, hasPreviewImage: false, image_field: '' }];
    const out = withoutLinkSummaries(page(stale), { schemaFor, catalogEntry, targetOf: () => target });
    assert.deepEqual(out.blocks.c.url, stale);
  });
});
