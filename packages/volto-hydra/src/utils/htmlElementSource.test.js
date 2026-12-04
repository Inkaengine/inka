/**
 * A pasted HTML element is a conversion SOURCE, like a block of another type.
 *
 * `fieldMappings['@img']` on a block says "a pasted <img> becomes me", keyed
 * as every other mapping is: the source's field (the element's attribute) to
 * this block's field. So a pasted image goes to whichever block the frontend
 * says takes one, and Inka names no block for it (#909).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../context/index.js', () => ({
  getHydraSchemaContext: () => null,
  setHydraSchemaContext: () => {},
  getLiveBlockData: () => null,
}));

import { convertBlockType, validateConversionRegistry } from './blockSync.js';
import { fieldMappingProblems, getConvertibleTypes } from '@volto-hydra/helpers/conversionValidation.js';
import { isHtmlElementSource } from '@volto-hydra/helpers/conversionValidation.js';

const schema = (properties) => ({ blockSchema: { properties } });

const registry = () => ({
  picture: {
    ...schema({ url: { title: 'Image', widget: 'image' }, alt: { title: 'Alt' } }),
    fieldMappings: { '@img': { src: 'url', alt: 'alt' } },
  },
  slate: { ...schema({ value: { widget: 'slate' } }) },
});

describe('an HTML element as a conversion source', () => {
  it('is an @-key naming an element, never a catalog key', () => {
    expect(isHtmlElementSource('@img')).toBe(true);
    expect(isHtmlElementSource('@table')).toBe(true);
    expect(isHtmlElementSource('@default')).toBe(false);
    expect(isHtmlElementSource('@target')).toBe(false);
    expect(isHtmlElementSource('picture')).toBe(false);
  });

  it('reaches the blocks that map from it', () => {
    expect(getConvertibleTypes('@img', registry()).map((t) => t.type)).toEqual(['picture']);
  });

  it('reaches only those allowed where it lands', () => {
    expect(getConvertibleTypes('@img', registry(), ['slate'])).toEqual([]);
  });

  it('converts into the field its mapping names, in that field\'s shape', () => {
    const block = convertBlockType({ '@type': '@img', src: '/images/beach.jpg', alt: 'A beach' }, 'picture', registry());
    expect(block).toEqual({ '@type': 'picture', url: { '@id': '/images/beach.jpg' }, alt: 'A beach' });
  });

  it('is a valid mapping key, not an unregistered block type', () => {
    expect(validateConversionRegistry(registry()).filter((p) => p.rule === 'unknown-target')).toEqual([]);
    expect(fieldMappingProblems(registry())).toEqual([]);
  });

  it('still names a field the block has', () => {
    const r = registry();
    r.picture.fieldMappings['@img'] = { src: 'nope' };
    expect(fieldMappingProblems(r).map((p) => p.message)).toEqual([
      expect.stringMatching(/@img.*nope/),
    ]);
  });
});
