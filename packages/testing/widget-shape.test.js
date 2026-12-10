/**
 * A URL or a site path must be stored in a field whose widget gives a link
 * control. Volto's internal_url widget is one: it holds a path on the site.
 */
import { describe, test, expect } from 'vitest';
import { collectWidgetShapeIssues } from './discover-blocks.js';
import { urlInShape } from '@volto-hydra/helpers/mappingConversions.js';

const issuesFor = (widget, value) => {
  const out = [];
  const schema = { properties: { searchUrl: { title: 'Search page URL', ...(widget ? { widget } : {}) } } };
  collectWidgetShapeIssues({ '@type': 'shortcuts', searchUrl: value }, schema, '/page', 'b1', out, 'shortcuts');
  return out.flatMap((r) => r.issues);
};

describe('a path or URL value', () => {
  test('is accepted in an internal_url field', () => {
    expect(issuesFor('internal_url', '/case-studies')).toEqual([]);
  });

  test('is accepted in a url field', () => {
    expect(issuesFor('url', 'https://example.com/')).toEqual([]);
  });

  test('is reported in a plain text field', () => {
    expect(issuesFor(undefined, '/case-studies')).toEqual([
      expect.stringContaining('field "searchUrl": value looks like a URL/link'),
    ]);
  });
});

describe('an `@` key a block has no reason to carry', () => {
  // A schema can't declare an `@` field, so the only `@` keys a block may carry are its
  // identity: `@type`, `@uid`, and on a list item the key its list is keyed by. This
  // check once skipped every `@` key, and a stray `@id` sat on six NSW docs blocks.
  const undeclared = (block, pathInfo) => {
    const found = new Map();
    const schema = { properties: { title: { title: 'Title' } } };
    collectWidgetShapeIssues(block, schema, '/page', 'b1', [], 'card', found,
      { blockSchema: schema }, {}, [], pathInfo, null);
    return [...found.values()].map((f) => f.field);
  };

  test('an `@id` on a page block is reported', () => {
    expect(undeclared({ '@type': 'card', '@id': 'footer-vid-edit', title: 'T' })).toEqual(['@id']);
  });

  test('not `@id` on an item of a list keyed by it, nor `@type` or `@uid`', () => {
    expect(undeclared({ '@type': 'card', '@uid': 'b1', '@id': 'one', title: 'T' }, { idField: '@id' })).toEqual([]);
  });
});

// -----------------------------------------------------------------------------
// What an object_browser field holds follows its `mode`: ONE reference where
// the picker selects one thing, a list where it selects several. The check
// required the array in every mode, from when the object browser was thought
// to give only lists — which is why a field holding one link stored a list of
// one, and why switching to the single object made block-sanity fail.
// -----------------------------------------------------------------------------

const browserIssues = (mode, value) => {
  const out = [];
  const schema = { properties: { href: { title: 'Link', widget: 'object_browser', ...(mode ? { mode } : {}) } } };
  collectWidgetShapeIssues({ '@type': 'card', href: value }, schema, '/page', 'b1', out, 'card');
  return out.flatMap((r) => r.issues);
};

const REF = { '@id': '/about' };

describe('a single picker (mode: link / image)', () => {
  test.each(['link', 'image'])('accepts one reference object (%s)', (mode) => {
    expect(browserIssues(mode, REF)).toEqual([]);
  });

  test.each(['link', 'image'])('accepts a list of one, as content holds it (%s)', (mode) => {
    expect(browserIssues(mode, [REF])).toEqual([]);
  });

  test('refuses several: the widget cannot produce them', () => {
    expect(browserIssues('link', [REF, { '@id': '/contact' }])[0]).toMatch(/holds one reference/);
  });

  test('still refuses a value naming no reference', () => {
    expect(browserIssues('image', { title: 'no id' })[0]).toMatch(/one reference object/);
    expect(browserIssues('image', 7)[0]).toMatch(/one reference object/);
  });
});

describe('a multi picker (mode: multiple, or undeclared)', () => {
  test('keeps the list', () => {
    expect(browserIssues('multiple', [REF, { '@id': '/contact' }])).toEqual([]);
    expect(browserIssues(undefined, [REF])).toEqual([]);
  });

  test('refuses one bare object: this field holds several', () => {
    expect(browserIssues('multiple', REF)[0]).toMatch(/object_browser array/);
  });
});

describe('a plain string is not a reference, in any mode', () => {
  // It was accepted for `mode: 'link'`, on the grounds that an external URL or
  // a listing fieldMapping could put one there. An external URL IS a reference
  // (`{"@id": "https://..."}`, which is what the widget writes), and the `link`
  // conversion gives a reference now — so the exception had nothing left to
  // cover, and the editor's own rule refused a string all along.
  test.each(['link', 'image', 'multiple', undefined])('refused for mode: %s', (mode) => {
    const issues = browserIssues(mode, '/about');
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/reference|array/);
  });

  test('an external URL is stored as a reference, and accepted', () => {
    expect(browserIssues('link', { '@id': 'https://example.com' })).toEqual([]);
  });
})

// -----------------------------------------------------------------------------
// The API fills a link reference with its TARGET's summary, and that summary
// carries `image_field` / `image_scales` so a teaser can show the target's
// preview image. The image rule read those markers as "this field holds an
// image, so declare widget: 'image'". It never fired while a link field held a
// LIST -- the markers sat on the entries, not on the value -- and broke block
// sanity on three CI jobs the moment a single picker stored one reference.
// -----------------------------------------------------------------------------

describe("a link reference carrying its target's summary", () => {
  const SUMMARISED = {
    '@id': '/about',
    '@type': 'Document',
    title: 'About us',
    hasPreviewImage: true,
    image_field: 'preview_image',
    image_scales: { preview_image: [{ download: '/about/@@images/x.png', width: 400, height: 300 }] },
  };

  test.each(['link', 'multiple'])('is not an image reference (mode: %s)', (mode) => {
    const value = mode === 'multiple' ? [SUMMARISED] : SUMMARISED;
    expect(browserIssues(mode, value)).toEqual([]);
  });

  test('an image in a field declared as plain text is still caught', () => {
    // What the value-side guess is actually for: a schema claiming text while
    // the content holds an image. A field that declares an address of any kind
    // is judged by its declaration instead, which is why the summary markers
    // above no longer mean anything.
    const out = [];
    const schema = { properties: { caption: { title: 'Caption', type: 'string' } } };
    collectWidgetShapeIssues(
      { '@type': 'hero', caption: { '@id': '/i.png', image_field: 'image', image_scales: {} } },
      schema, '/page', 'b1', out, 'hero',
    );
    expect(out.flatMap((r) => r.issues)[0]).toMatch(/must be declared `widget: 'image'`/);
  });

  test('and a data: URI in a text field', () => {
    const out = [];
    const schema = { properties: { caption: { title: 'Caption', type: 'string' } } };
    collectWidgetShapeIssues(
      { '@type': 'hero', caption: 'data:image/png;base64,iVBORw0KGgo=' },
      schema, '/page', 'b1', out, 'hero',
    );
    expect(out.flatMap((r) => r.issues)[0]).toMatch(/must be declared `widget: 'image'`/);
  });
});

// -----------------------------------------------------------------------------
// Reading a value at the shape its schema declares, rather than guessing.
// -----------------------------------------------------------------------------

describe('urlInShape', () => {
  test.each([
    ['string', '/img.png', '/img.png'],
    ['single', { '@id': '/img.png' }, '/img.png'],
    ['multiple', [{ '@id': '/img.png' }], '/img.png'],
  ])('reads a %s', (shape, value, expected) => {
    expect(urlInShape(shape, value)).toBe(expected);
  });

  test.each([
    ['string', { '@id': '/img.png' }],
    ['single', [{ '@id': '/img.png' }]],
    ['single', '/img.png'],
    ['multiple', { '@id': '/img.png' }],
    ['string', ''],
    ['single', { '@id': '' }],
    ['multiple', []],
    ['single', null],
  ])('a value not in its declared %s shape reads as absent', (shape, value) => {
    // Deliberate: the shape checks report a wrong shape. A reader that took any
    // shape is how a field held two of them unnoticed.
    expect(urlInShape(shape, value)).toBeUndefined();
  });
});

// -----------------------------------------------------------------------------
// `widget: 'image'` used to accept a string, one object AND an array, with a
// comment calling all three legitimate -- so it passed the shape that 500s
// every save of a page. The field's WIDGET decides, through the same
// `storedImageShape` the widget writes with: one reference unless `return`
// says otherwise, whatever the field is called.
// -----------------------------------------------------------------------------

const imageIssues = (field, value, def = { widget: 'image' }) => {
  const out = [];
  collectWidgetShapeIssues(
    { '@type': 'hero', [field]: value }, { properties: { [field]: { title: 'I', ...def } } },
    '/page', 'b1', out, 'hero',
  );
  return out.flatMap((r) => r.issues);
};

describe("an image field's shape follows its widget", () => {
  test('a field returning a string holds the bare string', () => {
    expect(imageIssues('url', '/img.png', { widget: 'image', return: 'string' })).toEqual([]);
  });

  test('and refuses an object', () => {
    expect(imageIssues('url', { '@id': '/img.png' }, { widget: 'image', return: 'string' })[0]).toMatch(/bare url string/);
  });

  test('a field named url holds ONE reference like any other', () => {
    expect(imageIssues('url', { '@id': '/img.png' })).toEqual([]);
    expect(imageIssues('url', '/img.png')[0]).toMatch(/ONE reference/);
  });

  test('any other name holds ONE reference', () => {
    expect(imageIssues('image', { '@id': '/img.png' })).toEqual([]);
  });

  test.each([
    ['a bare string', '/img.png'],
    ['a data: URI string', 'data:image/svg+xml,%3Csvg/%3E'],
    ['a list of one', [{ '@id': '/img.png' }]],
  ])('and refuses %s, which nothing resolves under that name', (_label, value) => {
    expect(imageIssues('image', value)[0]).toMatch(/ONE reference/);
  });

  test('a cleared field is unset, not a wrong shape', () => {
    // The editor writes '' for "no image" (the X button on the canvas).
    expect(imageIssues('image', '')).toEqual([]);
    expect(imageIssues('image', [])).toEqual([]);
  });

  test('`return` in the schema overrides the name', () => {
    expect(imageIssues('image', '/img.png', { widget: 'image', return: 'string' })).toEqual([]);
  });
});

describe("Volto's Image block keeps a string in `url`", () => {
  // plone.restapi runs an extra save step on every block of type `image`
  // (ImageBlockDeserializer) that calls path2uid(block["url"]) and fails on
  // anything but a string, so every save of the page returns 500. An image
  // field stores one object unless its `return` says otherwise, so an `image`
  // block whose `url` doesn't say so would write exactly that.
  const issuesOn = (type, def, value) => {
    const out = [];
    collectWidgetShapeIssues({ '@type': type, url: value }, { properties: { url: def } }, '/page', 'b1', out, type);
    return out.flatMap((r) => r.issues);
  };

  test('an `image` block whose url stores an object is reported, naming the fix', () => {
    expect(issuesOn('image', { widget: 'image' }, { '@id': '/images/a' })).toEqual([
      expect.stringMatching(/return: "string".*or.*not called "image"/s),
    ]);
  });

  test("an `image` block declaring return: 'string' is fine", () => {
    expect(issuesOn('image', { widget: 'image', return: 'string' }, '/images/a')).toEqual([]);
  });

  test('any other block may hold its image as an object in url', () => {
    expect(issuesOn('picture', { widget: 'image' }, { '@id': '/images/a' })).toEqual([]);
  });
});
