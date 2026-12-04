import { describe, test, expect } from 'vitest';
import {
  storedImageShape,
  imageValueInShape,
  imageOnChangeArgs,
} from '@volto-hydra/helpers/mappingConversions.js';

// -----------------------------------------------------------------------------
// What shape a widget:image field STORES: what its widget arguments say, and
// nothing else. One image is one reference, `{ '@id', image_field,
// image_scales }`, wherever it sits; `return` asks for another shape outright.
//
// Plone resolves an object's `@id` in any field of any block and puts the
// image's scales inside it on read, so the object needs no special name. The
// field's NAME used to decide (`url`, `href` and `preview_image` stored a bare
// string); that made the same widget store two shapes, and it is gone.
// -----------------------------------------------------------------------------

describe('storedImageShape', () => {
  test('every image field stores ONE object, whatever it is called', () => {
    // One image is one reference -- a list of one was the picker's own value
    // shape leaking into storage. `multiple` stays available for a field that
    // really holds several.
    for (const name of ['url', 'href', 'preview_image', 'image', 'picture', 'logo']) {
      expect(storedImageShape(name, { widget: 'image' })).toBe('single');
    }
  });

  test('`return` asks for another shape outright', () => {
    expect(storedImageShape('url', { widget: 'image', return: 'string' })).toBe('string');
    expect(storedImageShape('image', { widget: 'image', return: 'string' })).toBe('string');
    expect(storedImageShape('url', { widget: 'image', return: 'multiple' })).toBe('multiple');
  });

  test('a copy-from-target field is judged by the field it wraps', () => {
    expect(
      storedImageShape('url', {
        widget: 'copyFromTargetField',
        baseWidget: { widget: 'image', return: 'string' },
      }),
    ).toBe('string');
  });

  test('a `return` nobody implements fails loudly rather than guessing', () => {
    expect(() => storedImageShape('url', { widget: 'image', return: 'array' })).toThrow(
      /return/,
    );
  });
});

describe('imageValueInShape', () => {
  const url = 'https://example.com/photo.jpg';

  test('builds each shape', () => {
    expect(imageValueInShape('string', url, 'photo.jpg')).toBe(url);
    expect(imageValueInShape('single', url, 'photo.jpg')).toEqual({
      '@id': url,
      title: 'photo.jpg',
    });
    expect(imageValueInShape('multiple', url, 'photo.jpg')).toEqual([
      { '@id': url, title: 'photo.jpg' },
    ]);
  });

  test('omits an absent title rather than storing undefined', () => {
    expect(imageValueInShape('single', url)).toEqual({ '@id': url });
    expect(imageValueInShape('multiple', url)).toEqual([{ '@id': url }]);
  });

  test('round trips with storedImageShape', () => {
    expect(imageValueInShape(storedImageShape('url', { widget: 'image' }), url)).toEqual({
      '@id': url,
    });
    expect(imageValueInShape(storedImageShape('url', { widget: 'image', return: 'string' }), url)).toBe(url);
  });
});

// -----------------------------------------------------------------------------
// The full onChange call, not just the value: a string field keeps its
// metadata as onChange's third argument (imageMetadata.js puts it beside the
// field, as core's Blocks/Image/Edit.jsx does), while an object field carries
// it INSIDE the object, which is where Plone's serializer puts the scales of
// an object's `@id` on the way back.
// -----------------------------------------------------------------------------

describe('imageOnChangeArgs', () => {
  const url = '/images/photo.jpg';
  const meta = { title: 'Photo', image_field: 'image', image_scales: { image: [{ width: 1 }] } };

  test('a string field hands the metadata over as the third argument', () => {
    expect(imageOnChangeArgs('string', url, meta)).toEqual([
      url,
      { title: 'Photo', image_field: 'image', image_scales: { image: [{ width: 1 }] } },
    ]);
  });

  test('an object field carries the metadata inside, and sends no third argument', () => {
    expect(imageOnChangeArgs('single', url, meta)).toEqual([
      { '@id': url, title: 'Photo', image_field: 'image', image_scales: { image: [{ width: 1 }] } },
      undefined,
    ]);
  });

  test('a list field wraps that same object', () => {
    const [value, third] = imageOnChangeArgs('multiple', url, meta);
    expect(value).toEqual([
      { '@id': url, title: 'Photo', image_field: 'image', image_scales: { image: [{ width: 1 }] } },
    ]);
    expect(third).toBeUndefined();
  });

  test('absent metadata leaves no empty keys behind', () => {
    expect(imageOnChangeArgs('string', url)).toEqual([url, undefined]);
    expect(imageOnChangeArgs('single', url)).toEqual([{ '@id': url }, undefined]);
  });

  test('an external URL has no scales, so only the title travels', () => {
    expect(imageOnChangeArgs('single', 'https://example.com/p.jpg', { title: 'example.com/p.jpg' }))
      .toEqual([{ '@id': 'https://example.com/p.jpg', title: 'example.com/p.jpg' }, undefined]);
  });

  test('a held image keeps its pending ref where withUploaded will find it', () => {
    // pendingImages.withUploaded recurses, so a ref inside an object has its
    // `@id` replaced and the scales land INSIDE that object. The ref must
    // therefore sit at `@id` for an object field, not be left bare.
    expect(imageOnChangeArgs('single', 'inka-pending:abc')).toEqual([
      { '@id': 'inka-pending:abc' },
      undefined,
    ]);
  });
});
