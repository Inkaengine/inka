import { describe, test, expect } from 'vitest';
import {
  storedLinkShape,
  linkRefs,
} from '@volto-hydra/helpers/mappingConversions.js';

// -----------------------------------------------------------------------------
// What shape an object_browser field STORES.
//
// The list was never a reference-encoding convention: it is
// ObjectBrowserWidget's own value shape, a SELECTION list, with
// maximumSelectionSize to cap it. `mode` is what says whether the field selects
// one thing or several -- 'link' and 'image' are single pickers, 'multiple'
// (the widget's default) is the multi one -- so that is what the stored shape
// follows, exactly as storedImageShape follows the field name.
//
// Two readers used to assume the list unconditionally (blockFieldErrors and
// _linkUrl), which is why a field holding one link stored a list of one.
// -----------------------------------------------------------------------------

describe('storedLinkShape', () => {
  test('a single picker stores one object', () => {
    for (const mode of ['link', 'image']) {
      expect(storedLinkShape('href', { widget: 'object_browser', mode })).toBe('single');
    }
  });

  test('a multi picker stores a list', () => {
    expect(storedLinkShape('related', { widget: 'object_browser', mode: 'multiple' })).toBe(
      'multiple',
    );
  });

  test('no mode follows the widget, which defaults to multiple', () => {
    // Not a guess: ObjectBrowserWidget's defaultProps are mode/return
    // 'multiple', so an undeclared field really does offer multi-select, and
    // its stored list is correct for what the author was given.
    expect(storedLinkShape('href', { widget: 'object_browser' })).toBe('multiple');
  });

  test('an explicit `return` beats the mode', () => {
    expect(
      storedLinkShape('href', { widget: 'object_browser', mode: 'multiple', return: 'single' }),
    ).toBe('single');
  });

  test('a copy-from-target field is judged by the field it wraps', () => {
    expect(
      storedLinkShape('href', {
        widget: 'copyFromTargetField',
        baseWidget: { widget: 'object_browser', mode: 'link' },
      }),
    ).toBe('single');
  });
});

describe('linkRefs', () => {
  const ref = { '@id': '/about', title: 'About' };

  test('reads one object, a list, or nothing', () => {
    expect(linkRefs(ref)).toEqual([ref]);
    expect(linkRefs([ref])).toEqual([ref]);
    expect(linkRefs(undefined)).toEqual([]);
    expect(linkRefs(null)).toEqual([]);
    expect(linkRefs([])).toEqual([]);
  });

  test('a bare string names no reference, and is not read as one', () => {
    // The link widget cannot edit a string, so a reader that tolerated one
    // would hide data that needs fixing -- and a convenience conversion here
    // made the editor's validation accept a string and made _linkUrl stop
    // refusing one, against what both already asserted.
    expect(linkRefs('/about')).toEqual([]);
    expect(linkRefs(['/about', { '@id': '/ok' }])).toEqual([{ '@id': '/ok' }]);
  });

  test('ignores anything else that names no reference', () => {
    expect(linkRefs({ title: 'no id' })).toEqual([]);
    expect(linkRefs(42)).toEqual([]);
    expect(linkRefs('')).toEqual([]);
  });

  test('drops the holes a cleared selection leaves', () => {
    expect(linkRefs([null, ref, undefined])).toEqual([ref]);
  });
});
