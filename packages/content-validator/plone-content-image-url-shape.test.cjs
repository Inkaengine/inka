/**
 * The image block's `url` holds a plain string, and the check that says so.
 *
 * plone.restapi registers one string-only block handler:
 * ImageBlockDeserializerBase (block_type "image") calls
 * path2uid(block["url"]) with no type check. An array or object there raises
 * `AttributeError: 'list' object has no attribute 'startswith'` and EVERY
 * later save of that page returns 500 — whatever the author then tries to
 * change on it.
 *
 * That is not hypothetical. It took editing down on a production site across
 * 63 pages (pretagov-site#140), and nothing caught it: this validator had the
 * right model written down — ARRAY_SHAPED_WIDGETS says an image widget "stores
 * the image's path as a string, with its image_field and image_scales beside
 * it on the block" — but only enforced the other direction, a bare string in a
 * field whose widget stores a list.
 *
 * Deliberately narrow. The crash is specific to the image BLOCK's `url`,
 * because that is the only field ImageBlockDeserializer is registered for.
 * Every other media field goes through ResolveUIDDeserializerBase, which walks
 * lists and objects correctly, so an array there is not an error — and for a
 * custom-named field it is the only shape the server resolves at all.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { checkIntegrity } = require('./plone-content-validator.js');

const SCHEMAS = {
  image: {
    group: 'media',
    blockSchema: {
      properties: {
        url: { title: 'Image', widget: 'image' },
        href: { title: 'Link', widget: 'object_browser', mode: 'link' },
      },
    },
  },
  hero: {
    group: 'media',
    blockSchema: { properties: { image: { title: 'Image', widget: 'image' } } },
  },
};

const page = (blocks) => ({
  rel: 'page',
  data: { '@id': '/page', UID: 'PUID', blocks, blocks_layout: { items: Object.keys(blocks) } },
});

const run = (blocks) =>
  checkIntegrity([page(blocks)], { idFieldMap: {}, schemasFor: () => SCHEMAS });

const unsavable = (r) => r.errors.filter((e) => /every save|path2uid|plain string/i.test(e));

describe("the image block's url", () => {
  it('reports an array there, naming what it breaks', () => {
    const r = run({ i: { '@type': 'image', url: [{ '@id': '/images/a', image_field: 'image' }] } });
    assert.equal(unsavable(r).length, 1, r.errors.join('\n'));
  });

  it('reports a single reference object there too', () => {
    const r = run({ i: { '@type': 'image', url: { '@id': '/images/a' } } });
    assert.equal(unsavable(r).length, 1, r.errors.join('\n'));
  });

  it('accepts the string, with its metadata beside it', () => {
    const r = run({
      i: {
        '@type': 'image',
        url: '/images/a',
        image_field: 'image',
        image_scales: { image: [{ width: 1 }] },
      },
    });
    assert.equal(unsavable(r).length, 0, r.errors.join('\n'));
  });

  it('leaves other media fields alone: an array is right for a custom name', () => {
    // hero.image is not a name plone.restapi resolves, so the object shape is
    // the ONLY form that gets image_scales there.
    const r = run({ h: { '@type': 'hero', image: [{ '@id': '/images/a', image_field: 'image' }] } });
    assert.equal(unsavable(r).length, 0, r.errors.join('\n'));
  });

  it('leaves the image block\'s own href alone — that one holds a link', () => {
    const r = run({ i: { '@type': 'image', url: '/images/a', href: [{ '@id': '/about' }] } });
    assert.equal(unsavable(r).length, 0, r.errors.join('\n'));
  });
});

/**
 * The same question asked of the widget's own arguments, not just of the one
 * field the server refuses.
 *
 * `storedImageShape` reads them: the field's NAME (plone.restapi resolves a
 * bare string only in url/href/preview_image) and an explicit `return`, which
 * a schema uses when it knows better than the name does. A value that is not
 * the shape those arguments call for is wrong whatever it points at.
 */
describe("a widget:image field's own arguments", () => {
  const WITH_RETURN = {
    hero: {
      group: 'media',
      blockSchema: {
        properties: {
          image: { title: 'Image', widget: 'image' },
          thumb: { title: 'Thumb', widget: 'image', return: 'string' },
          gallery: { title: 'Gallery', widget: 'image', return: 'multiple' },
        },
      },
    },
  };
  const runWith = (blocks) =>
    checkIntegrity([page(blocks)], { idFieldMap: {}, schemasFor: () => WITH_RETURN });
  const shapeErrors = (r) =>
    r.errors.filter((e) => /holds \d+ images|but it holds one|return: "string"/i.test(e));

  it('reports several images where the field holds one', () => {
    // The widget cannot produce this — bad data, not an older shape.
    const r = runWith({
      h: { '@type': 'hero', image: [{ '@id': '/images/a' }, { '@id': '/images/b' }] },
    });
    assert.equal(shapeErrors(r).length, 1, r.errors.join('\n'));
  });

  it('accepts one object, and a list of one as content still holds it', () => {
    assert.equal(shapeErrors(runWith({ h: { '@type': 'hero', image: { '@id': '/' } } })).length, 0);
    assert.equal(shapeErrors(runWith({ h: { '@type': 'hero', image: [{ '@id': '/' }] } })).length, 0);
  });

  it('a name the server resolves accepts BOTH shapes, since the server does', () => {
    // preview_image is in ResolveUIDSerializerBase.fields, so a bare string is
    // resolved there — and so is an `@id` inside an object. The name-derived
    // shape says what the editor should WRITE; reading it as a refusal
    // reported four teaser.preview_image arrays that plone.volto handles.
    const schemas = {
      teaser: { group: 'common', blockSchema: { properties: { preview_image: { widget: 'image' } } } },
    };
    const run = (v) => checkIntegrity([page({ t: { '@type': 'teaser', preview_image: v } })],
      { idFieldMap: {}, schemasFor: () => schemas });
    const bad = (r) => r.errors.filter((e) => /plain string|return: "string"|holds one/i.test(e));
    assert.equal(bad(run('/')).length, 0, 'a string is resolved in this field');
    assert.equal(bad(run([{ '@id': '/' }])).length, 0, 'so is an @id inside an object');
    assert.equal(bad(run({ '@id': '/' })).length, 0);
  });

  it('honours an explicit return: string', () => {
    const r = runWith({ h: { '@type': 'hero', thumb: { '@id': '/' } } });
    assert.equal(shapeErrors(r).length, 1, r.errors.join('\n'));
  });

  it('honours an explicit return: multiple — several is what it holds', () => {
    const r = runWith({
      h: { '@type': 'hero', gallery: [{ '@id': '/' }, { '@id': '/images/b' }] },
    });
    assert.equal(shapeErrors(r).length, 0, r.errors.join('\n'));
  });
});
