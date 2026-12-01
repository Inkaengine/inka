/**
 * What shape a link field is allowed to hold.
 *
 * This rule used to be "a link field holds the list its widget writes",
 * unconditionally — written when the list looked like how a reference is
 * encoded. It isn't: the list is ObjectBrowserWidget's own SELECTION list, and
 * `mode` says whether the author picks one thing or several. A field that
 * holds one link was storing a list of one because of this rule, not because
 * anything read it that way.
 *
 * So the shape now follows `mode` (storedLinkShape). A one-item list on a
 * single-picker field is still accepted: that is what every consumer's content
 * holds today, and a validation error on content that was correct yesterday
 * would stop authors editing pages that are perfectly fine. A list of SEVERAL
 * on a single picker is refused — the widget cannot produce it, so it is bad
 * data rather than old data.
 */
import { describe, expect, test } from 'vitest';

import { blockFieldErrors } from './blockFieldErrors.js';

const schemaFor = (properties) => ({ properties, fieldsets: [{ id: 'default', fields: Object.keys(properties) }] });
const noop = () => ({});
const errorsFor = (properties, blockData) =>
  blockFieldErrors({
    schema: schemaFor(properties),
    blockData,
    validateFieldsPerFieldset: noop,
    formatMessage: (m) => m?.defaultMessage ?? '',
    blocksConfig: {},
    site: {},
  });

const REF = { '@id': '/about', title: 'About' };

describe('a single-picker link field', () => {
  const single = { href: { title: 'Link', widget: 'object_browser', mode: 'link' } };

  test('one reference object is fine', () => {
    expect(errorsFor(single, { href: REF }).href).toBeUndefined();
  });

  test('a one-item list is still fine — that is what content holds today', () => {
    expect(errorsFor(single, { href: [REF] }).href).toBeUndefined();
  });

  test('nothing selected is fine, in either shape', () => {
    expect(errorsFor(single, { href: [] }).href).toBeUndefined();
    expect(errorsFor(single, { href: null }).href).toBeUndefined();
  });

  test('several on a single picker is refused — the widget cannot produce it', () => {
    const errors = errorsFor(single, { href: [REF, { '@id': '/contact' }] });
    expect(errors.href?.join(' ')).toMatch(/one/);
  });

  test('a value that names no reference is refused', () => {
    expect(errorsFor(single, { href: { title: 'no id here' } }).href).toBeDefined();
    expect(errorsFor(single, { href: 42 }).href).toBeDefined();
  });
});

describe('a multi-picker link field', () => {
  const multi = { related: { title: 'Related', widget: 'object_browser', mode: 'multiple' } };

  test('a list is fine, of any length', () => {
    expect(errorsFor(multi, { related: [REF, { '@id': '/contact' }] }).related).toBeUndefined();
  });

  test('one bare object is refused: this field holds a list', () => {
    expect(errorsFor(multi, { related: REF }).related).toBeDefined();
  });
});
