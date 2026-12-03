/**
 * Volto's object browser widget stores, for a picked item, exactly what
 * objectBrowserSnapshot gives. The Markdown loader puts back the same
 * snapshot from the helper, so a link written in Markdown deploys as one
 * picked in the editor. If Volto changes what it stores, this fails.
 */
import { describe, expect, test, vi } from 'vitest';

import { ObjectBrowserWidgetComponent } from '@plone/volto/components/manage/Widgets/ObjectBrowserWidget';
import { objectBrowserSnapshot } from '@volto-hydra/helpers/linkItem.js';

const item = {
  '@id': 'http://site/reports/annual.pdf',
  '@type': 'File',
  title: 'Annual report',
  description: 'The year in review',
  getObjSize: '19.5 KB',
  mime_type: 'application/pdf',
};

function pick(fieldDef, { mode = 'link', single = true } = {}) {
  const onChange = vi.fn();
  const widget = new ObjectBrowserWidgetComponent({
    id: 'href',
    mode,
    return: single ? 'single' : undefined,
    value: single ? null : [],
    onChange,
    ...fieldDef,
  });
  widget.onChange(item);
  return onChange.mock.calls[0][1];
}

describe("Volto's object browser stores objectBrowserSnapshot of the picked item", () => {
  test('a single picker, every field the search returned', () => {
    expect(pick({})).toEqual(objectBrowserSnapshot(item, {}));
  });

  test("a single picker with selectedItemAttrs", () => {
    const def = { selectedItemAttrs: ['description', 'getObjSize'] };
    expect(pick(def)).toEqual(objectBrowserSnapshot(item, def));
  });

  test('a multiple picker, a list of the same', () => {
    expect(pick({}, { mode: 'multiple', single: false })).toEqual([objectBrowserSnapshot(item, {})]);
  });
});
