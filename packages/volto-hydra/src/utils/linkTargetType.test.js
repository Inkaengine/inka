import { describe, test, expect } from 'vitest';
import { widgetToTargetType, targetKind } from '@volto-hydra/helpers/mappingConversions.js';

// The picker's `mode` is what decides how many the author can pick, so it is
// what decides the conversion type: one reference, several, or an image's.
describe('the target type carries the multiplicity', () => {
  test('object_browser by mode', () => {
    expect(widgetToTargetType('object_browser', { mode: 'link' })).toBe('link');
    expect(widgetToTargetType('object_browser', { mode: 'image' })).toBe('image_link');
    expect(widgetToTargetType('object_browser', { mode: 'multiple' })).toBe('links');
    // The widget's own default is multiple, so an undeclared mode means several.
    expect(widgetToTargetType('object_browser', {})).toBe('links');
  });

  test('a url field holds one reference', () => {
    expect(widgetToTargetType('url', {})).toBe('link');
  });

  test('targetKind agrees about which are image references', () => {
    expect(targetKind({ widget: 'object_browser', mode: 'image' })).toBe('image_link');
    expect(targetKind({ widget: 'object_browser', mode: 'link' })).toBe('link');
  });
});

import { isAccepted, conversionFor } from '@volto-hydra/helpers/mappingConversions.js';

// -----------------------------------------------------------------------------
// A multi picker must be offered the conversion that KEEPS the list.
//
// targetKind answered 'link' for an object_browser in any mode but image, so a
// multi field was offered the `link` conversion — which now gives one
// reference, and would quietly reduce a field holding several to its first.
// -----------------------------------------------------------------------------

const single = { widget: 'object_browser', mode: 'link' };
const multi = { widget: 'object_browser', mode: 'multiple' };
const imageRef = { widget: 'object_browser', mode: 'image' };

describe('what a mapping target holds', () => {
  test('targetKind distinguishes one from several', () => {
    expect(targetKind(single)).toBe('link');
    expect(targetKind(multi)).toBe('links');
    expect(targetKind(imageRef)).toBe('image_link');
    // A url field holds one address.
    expect(targetKind({ widget: 'url' })).toBe('link');
  });

  test('an address source is offered the conversion its target holds', () => {
    expect(conversionFor('address', single)).toBe('link');
    expect(conversionFor('address', multi)).toBe('links');
    expect(isAccepted('address', single, 'link')).toBe(true);
    expect(isAccepted('address', multi, 'links')).toBe(true);
  });

  test('and not the one that would change how many it holds', () => {
    expect(isAccepted('address', multi, 'link')).toBe(false);
    expect(isAccepted('address', single, 'links')).toBe(false);
  });

  test('an image source still maps onto a link field as an image reference', () => {
    expect(conversionFor('image', imageRef)).toBe('image_link');
  });
});

import { getFieldType, linkFields } from '@volto-hydra/helpers/copyFromTargetMapping.js';

// -----------------------------------------------------------------------------
// A mapping's `link` is one reference and `links` is a list — the same answer
// wherever a mapping's type is chosen, stored or judged.
// -----------------------------------------------------------------------------

describe('copy-from-target reads the same distinction', () => {
  test('a single picker is a link field; a multi one holds several', () => {
    expect(getFieldType(single)).toBe('link');
    expect(getFieldType(multi)).toBe('links');
    expect(getFieldType({ widget: 'object_browser', mode: 'image' })).toBe('image');
    expect(getFieldType({ widget: 'url' })).toBe('link');
  });

  test('only a single picker can be the field a pull reads its target from', () => {
    // You pull FROM one target. A multi picker used to fall through to the JSON
    // type ('string'), so it was excluded by accident rather than by rule.
    const config = {
      blockSchema: {
        properties: {
          href: single,
          related: multi,
          picture: { widget: 'object_browser', mode: 'image' },
          title: { type: 'string' },
        },
      },
    };
    expect(linkFields(config)).toEqual(['href']);
  });
});
