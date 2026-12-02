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
// convertFieldValue takes a target TYPE, not a field, so for most types it
// cannot know whether the field holds one thing or several — `link` really is
// ambiguous, since object_browser's mode may be 'link' (one) or 'multiple'.
// `image_link` is not: widgetToTargetType only ever returns it for
// `mode: 'image'`, which is a single picker. The shape follows from the type
// alone.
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

  test('`link` is left as the list, because its mode may hold several', () => {
    expect(convertFieldValue('/about', 'link')).toEqual([{ '@id': '/about' }]);
  });
});
