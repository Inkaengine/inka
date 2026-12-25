import { describe, expect, it } from 'vitest';
import { formDataContentEqual } from './index.js';

/**
 * The admin skips an update that changes nothing. A field that is there with
 * nothing in it, such as a WordPress page's, comes back from the canvas not
 * there at all: seen as a change, it sent an update with the split paragraph's
 * id and not the paragraph, and typing after Enter stopped for ten seconds.
 */
describe('formDataContentEqual', () => {
  it('takes a field with no value as no field, at any depth', () => {
    const form = { title: 'A', expires: undefined, blocks: { a: { url: undefined } } };
    expect(formDataContentEqual(form, { title: 'A', blocks: { a: {} } })).toBe(true);
    expect(formDataContentEqual({ title: 'A', blocks: { a: {} } }, form)).toBe(true);
  });

  it('still sees a value go, or change for another field’s', () => {
    expect(formDataContentEqual({ title: 'A' }, { title: undefined })).toBe(false);
    expect(formDataContentEqual({ a: 1, b: undefined }, { a: undefined, b: 1 })).toBe(false);
    expect(formDataContentEqual({ a: null }, {})).toBe(false);
  });
});
