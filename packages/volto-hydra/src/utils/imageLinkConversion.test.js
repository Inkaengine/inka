import { describe, test, expect, vi } from 'vitest';

vi.mock('../context/index.js', () => ({
  getHydraSchemaContext: () => null,
  setHydraSchemaContext: () => {},
  getLiveBlockData: () => null,
}));

import { convertFieldValue } from '@volto-hydra/helpers';

// -----------------------------------------------------------------------------
// `image_link` names ONE reference, so the conversion gives one object.
//
// convertFieldValue takes a target TYPE, not a field, so the type has to carry
// the multiplicity — and now it does: `link` for a single picker, `links` for a
// multi one, `image_link` for an image (only ever `mode: 'image'`, so always
// single). Derived from the picker's `mode`, which is what decides how many the
// author can pick.
//
// It mattered: a mapping onto a video block's `preview_image` carried the
// source image's url across as a list of one, so a field holding one image
// stored a selection list — and the same conversion feeds listing renderers,
// which have no schema to ask.
// -----------------------------------------------------------------------------

describe('convertFieldValue(value, "image_link")', () => {
  test('a url string becomes one reference object', () => {
    expect(convertFieldValue('/images/a.png', 'image_link')).toEqual({ '@id': '/images/a.png' });
  });

  test('one object passes through, keeping its metadata', () => {
    const ref = { '@id': '/images/a.png', image_field: 'image', image_scales: { image: [{ width: 1 }] } };
    expect(convertFieldValue(ref, 'image_link')).toEqual(ref);
  });

  test('a list of one is unwrapped — that is what content still holds', () => {
    const entry = { '@id': '/images/a.png', image_field: 'image' };
    expect(convertFieldValue([entry], 'image_link')).toEqual(entry);
  });

  test('a list of several keeps the first: the field holds one image', () => {
    expect(convertFieldValue([{ '@id': '/a' }, { '@id': '/b' }], 'image_link')).toEqual({ '@id': '/a' });
  });

  test('nothing stays nothing', () => {
    expect(convertFieldValue(null, 'image_link')).toEqual(null);
    expect(convertFieldValue([], 'image_link')).toEqual([]);
  });

  test('`link` names one reference too — `links` is the one that keeps a list', () => {
    expect(convertFieldValue('/about', 'link')).toEqual({ '@id': '/about' });
    expect(convertFieldValue('/about', 'links')).toEqual([{ '@id': '/about' }]);
  });
});

// -----------------------------------------------------------------------------
// One reference, unless the field really holds several — and then the TYPE says
// so, rather than every caller guessing.
//
// `link` could not say which, so it produced a list and a field holding one
// link stored a list of one. The multiplicity belongs in the type's name:
// `link` (one) and `links` (several), derived from the picker's `mode`, which
// is what decides how many the author can pick. A field that really holds
// several is matched by different markdown anyway, so the two never collide.
// -----------------------------------------------------------------------------

describe('convertFieldValue(value, "link") — one reference', () => {
  test('a url string becomes one object', () => {
    expect(convertFieldValue('/about', 'link')).toEqual({ '@id': '/about' });
  });

  test('a list of one is unwrapped, as content still holds it', () => {
    expect(convertFieldValue([{ '@id': '/about', title: 'About' }], 'link'))
      .toEqual({ '@id': '/about', title: 'About' });
  });

  test('image metadata is dropped: a link is not an image', () => {
    expect(convertFieldValue([{ '@id': '/a', image_field: 'image', image_scales: {} }], 'link'))
      .toEqual({ '@id': '/a' });
  });

  test('nothing stays nothing', () => {
    expect(convertFieldValue([], 'link')).toEqual([]);
    expect(convertFieldValue(null, 'link')).toEqual(null);
  });
});

describe('convertFieldValue(value, "links") — several', () => {
  test('keeps the list, and strips image metadata from each', () => {
    expect(convertFieldValue([{ '@id': '/a', image_scales: {} }, { '@id': '/b' }], 'links'))
      .toEqual([{ '@id': '/a' }, { '@id': '/b' }]);
  });

  test('one object becomes a list of one', () => {
    expect(convertFieldValue({ '@id': '/a' }, 'links')).toEqual([{ '@id': '/a' }]);
  });

  test('a url string becomes a list of one', () => {
    expect(convertFieldValue('/about', 'links')).toEqual([{ '@id': '/about' }]);
  });
});

// -----------------------------------------------------------------------------
// A single reference into text is its address. Since #880 a single picker holds
// ONE reference, and the text conversions only took the @id out of a LIST, so a
// link mapped onto a text field stored "[object Object]".
// -----------------------------------------------------------------------------

describe('a single reference converted to text', () => {
  test.each(['string', 'textarea'])('%s is its @id', (type) => {
    expect(convertFieldValue({ '@id': '/about', title: 'About' }, type)).toBe('/about');
  });

  test('slate is a paragraph of its @id', () => {
    expect(JSON.stringify(convertFieldValue({ '@id': '/about' }, 'slate'))).toContain('"/about"');
  });
});

// -----------------------------------------------------------------------------
// Converting a block gives each image field the shape the editor writes there
// (storedImageShape, #880): ONE image reference under an ordinary name, the
// plain url under one the server resolves. It gave a plain url everywhere, so a
// card turned into a feature stored a string its own data-shape check refuses.
// -----------------------------------------------------------------------------

describe('converting a block: an image field takes its own shape', async () => {
  const { convertBlockType } = await import('@volto-hydra/helpers/blockSync.js');
  const schema = (properties) => ({ blockSchema: { fieldsets: [{ id: 'default', title: 'Default', fields: Object.keys(properties) }], properties } });
  const blocks = {
    card: {
      id: 'card',
      fieldMappings: { '@default': { title: 'title', image: 'image' } },
      ...schema({ title: { title: 'Title', type: 'string' }, image: { title: 'Image', widget: 'image' } }),
    },
    feature: {
      id: 'feature',
      fieldMappings: { '@default': { title: 'title', image: 'image' } },
      ...schema({ title: { title: 'Title', type: 'string' }, image: { title: 'Image', widget: 'image' } }),
    },
    picture: {
      id: 'picture',
      fieldMappings: { '@default': { title: 'title', image: 'url' } },
      ...schema({ title: { title: 'Title', type: 'string' }, url: { title: 'Image', widget: 'image' } }),
    },
  };

  test('into a field named image: one reference', () => {
    const feature = convertBlockType({ '@type': 'card', title: 'T', image: { '@id': '/images/park.jpg' } }, 'feature', blocks);
    expect(feature.image).toEqual({ '@id': '/images/park.jpg' });
  });

  test('into a field named url: still one reference, its name says nothing', () => {
    const picture = convertBlockType({ '@type': 'card', title: 'T', image: { '@id': '/images/park.jpg' } }, 'picture', blocks);
    expect(picture.url).toEqual({ '@id': '/images/park.jpg' });
  });

  test("into a field returning a string (Volto's image.url): the plain url", () => {
    const image = convertBlockType({ '@type': 'card', title: 'T', image: { '@id': '/images/park.jpg' } }, 'image', {
      ...blocks,
      image: {
        id: 'image',
        fieldMappings: { '@default': { title: 'title', image: 'url' } },
        ...schema({ title: { title: 'Title', type: 'string' }, url: { title: 'Image', widget: 'image', return: 'string' } }),
      },
    });
    expect(image.url).toBe('/images/park.jpg');
  });
});
