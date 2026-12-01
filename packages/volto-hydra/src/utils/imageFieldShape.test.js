import { describe, test, expect } from 'vitest';
import {
  storedImageShape,
  imageValueInShape,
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

  test('a custom-named field stores the object shape', () => {
    // hero_block.image, summary.image, process.image: `image` is not in
    // ResolveUIDSerializerBase.fields, so only `@id` gets it scales.
    for (const name of ['image', 'picture', 'logo', 'background']) {
      expect(storedImageShape(name, { widget: 'image' })).toBe('multiple');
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
    // hero_block.image -> an object, the only form that gets scales there.
    expect(imageValueInShape(storedImageShape('image', { widget: 'image' }), url)).toEqual([
      { '@id': url },
    ]);
  });
});
