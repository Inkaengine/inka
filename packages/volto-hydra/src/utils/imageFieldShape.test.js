import { describe, test, expect } from 'vitest';
import {
  storedImageShape,
  imageValueInShape,
  imageOnChangeArgs,
} from '@volto-hydra/helpers/mappingConversions.js';

// -----------------------------------------------------------------------------
// What shape a widget:image field STORES.
//
// Not a style question. plone.restapi resolves a plain string value, and gives
// it `image_scales`, only for the three field names in
// ResolveUIDSerializerBase.fields. A custom-named field gets scales only
// through an object's `@id`, so there the object shape is the ONLY form that
// survives a round trip: `image_scales` is stripped on save and re-attached on
// read, and for a custom name the string form is never re-attached.
//
// On top of that, Volto's own image block REQUIRES the string: restapi's
// ImageBlockDeserializer calls path2uid(block["url"]) with no type check, so an
// object there makes every save of the page 500.
// -----------------------------------------------------------------------------

describe('storedImageShape', () => {
  test('a field the server resolves as a string stores a string', () => {
    for (const name of ['url', 'href', 'preview_image']) {
      expect(storedImageShape(name, { widget: 'image' })).toBe('string');
    }
  });

  test('a custom-named field stores ONE object, not a list of one', () => {
    // hero_block.image, summary.image, process.image: `image` is not in
    // ResolveUIDSerializerBase.fields, so only `@id` gets it scales. And one
    // image is one reference -- a list of one was the picker's own value shape
    // leaking into storage. `multiple` stays available for a field that really
    // holds several; across that site's content, 134 of 134 held exactly one.
    for (const name of ['image', 'picture', 'logo', 'background']) {
      expect(storedImageShape(name, { widget: 'image' })).toBe('single');
    }
  });

  test('an explicit `return` beats the name rule, in both directions', () => {
    expect(storedImageShape('image', { widget: 'image', return: 'string' })).toBe('string');
    expect(storedImageShape('url', { widget: 'image', return: 'single' })).toBe('single');
    expect(storedImageShape('url', { widget: 'image', return: 'multiple' })).toBe('multiple');
  });

  test('a copy-from-target field is judged by the field it wraps', () => {
    expect(
      storedImageShape('url', {
        widget: 'copyFromTargetField',
        baseWidget: { widget: 'image', return: 'single' },
      }),
    ).toBe('single');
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

  test('round trips with storedImageShape for the field names in play', () => {
    // image.url -> a bare string, which is what ImageBlockDeserializer needs.
    expect(imageValueInShape(storedImageShape('url', { widget: 'image' }), url)).toBe(url);
    // hero_block.image -> one object, the only form that gets scales there.
    expect(imageValueInShape(storedImageShape('image', { widget: 'image' }), url)).toEqual({
      '@id': url,
    });
  });
});

// -----------------------------------------------------------------------------
// The full onChange call, not just the value: a string field keeps its
// metadata as onChange's third argument (imageMetadata.js puts it beside the
// field, as core's Blocks/Image/Edit.jsx does), while an object field carries
// it INSIDE the object, because block-level siblings only mean anything where
// the server resolves the block-level value — the three names in
// SERVER_RESOLVED_STRING_FIELDS.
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
