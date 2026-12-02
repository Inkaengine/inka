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
