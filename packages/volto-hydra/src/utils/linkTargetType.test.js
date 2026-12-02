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
