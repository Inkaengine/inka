/**
 * A block's button-bar settings (align, buttons and size widgets) on its
 * toolbar: which bars a schema has, what each button shows and writes, and
 * which bars fit in the toolbar's room — whole, never part of one.
 */
import { describe, test, expect, vi } from 'vitest';
import { createIntl } from 'react-intl';

import { buttonBarsOf, fitButtonBars, buttonWidthOf, BUTTON_BAR_WIDGETS } from './toolbarButtonBars.js';
import { sidebarBlockSchema } from './sidebarBlockSchema.js';

// The admin's build loads an .svg as an icon object { attributes, content };
// vitest loads it as a file path, which would read as a text label.
vi.mock('@plone/volto/icons/image-left.svg', () => ({ default: { attributes: {}, content: 'left' } }));
vi.mock('@plone/volto/icons/image-fit.svg', () => ({ default: { attributes: {}, content: 'fit' } }));
vi.mock('@plone/volto/icons/image-right.svg', () => ({ default: { attributes: {}, content: 'right' } }));
vi.mock('@plone/volto/icons/image-full.svg', () => ({ default: { attributes: {}, content: 'full' } }));

const intl = createIntl({ locale: 'en', messages: {} });

const schemaOf = (properties, fieldsets) => ({
  ...(fieldsets ? { fieldsets } : {}),
  properties,
  required: [],
});

describe('buttonBarsOf', () => {
  test('the button-bar widgets are align, buttons and size', () => {
    expect(BUTTON_BAR_WIDGETS).toEqual(['align', 'buttons', 'size']);
  });

  test('reads align, buttons and size bars in fieldset order', () => {
    const schema = schemaOf(
      {
        cols: { title: 'Columns', widget: 'buttons', actions: ['2', '3'] },
        align: { title: 'Alignment', widget: 'align' },
        title: { title: 'Title' },
        size: { title: 'Size', widget: 'size' },
      },
      [
        { id: 'a', title: 'A', fields: ['size', 'title'] },
        { id: 'b', title: 'B', fields: ['align', 'cols'] },
      ],
    );
    expect(buttonBarsOf(schema, {}, intl).map((b) => b.field)).toEqual(['size', 'align', 'cols']);
  });

  test('without fieldsets, reads them in properties order', () => {
    const schema = schemaOf({
      align: { title: 'Alignment', widget: 'align' },
      cols: { title: 'Columns', widget: 'buttons', actions: ['2', '3'] },
    });
    expect(buttonBarsOf(schema, {}, intl).map((b) => b.field)).toEqual(['align', 'cols']);
  });

  test('ignores image_size and other widgets', () => {
    const schema = schemaOf(
      {
        size: { title: 'Size', widget: 'image_size' },
        kind: { title: 'Kind', widget: 'select', choices: [['a', 'A']] },
      },
      [{ id: 'default', title: 'Default', fields: ['size', 'kind'] }],
    );
    expect(buttonBarsOf(schema, {}, intl)).toEqual([]);
  });

  test('skips a field the rules hide', () => {
    const schema = schemaOf(
      { align: { title: 'Alignment', widget: 'align', mode: 'hidden' } },
      [{ id: 'default', title: 'Default', fields: ['align'] }],
    );
    expect(buttonBarsOf(schema, {}, intl)).toEqual([]);
  });

  test('align without actions uses left, center, right, full with Volto icons', () => {
    const schema = schemaOf({ align: { title: 'Alignment', widget: 'align' } });
    const [bar] = buttonBarsOf(schema, { align: 'left' }, intl);
    expect(bar.title).toBe('Alignment');
    expect(bar.buttons.map((b) => b.name)).toEqual(['left', 'center', 'right', 'full']);
    expect(bar.buttons.map((b) => b.label)).toEqual(['Left', 'Center', 'Right', 'Full']);
    expect(bar.buttons.every((b) => b.icon && b.text === null)).toBe(true);
    expect(bar.buttons.map((b) => b.pressed)).toEqual([true, false, false, false]);
  });

  test('size labels come from actionsInfoMap text', () => {
    const schema = schemaOf({
      size: {
        title: 'Size',
        widget: 'size',
        actions: ['full', 'l'],
        actionsInfoMap: { full: ['Full', 'Full width'], l: ['L', 'Large'] },
      },
    });
    const [bar] = buttonBarsOf(schema, { size: 'l' }, intl);
    expect(bar.buttons).toEqual([
      { name: 'full', value: 'full', label: 'Full width', icon: null, text: 'Full', pressed: false },
      { name: 'l', value: 'l', label: 'Large', icon: null, text: 'L', pressed: true },
    ]);
  });

  test('size without actions uses S, M, L and applies filterActions', () => {
    const schema = schemaOf({ size: { title: 'Size', widget: 'size', filterActions: ['s', 'l'] } });
    const [bar] = buttonBarsOf(schema, {}, intl);
    expect(bar.buttons.map((b) => [b.name, b.text, b.label])).toEqual([
      ['s', 'S', 'Small'],
      ['l', 'L', 'Large'],
    ]);
  });

  test('an action with no info shows and is named by its name', () => {
    const schema = schemaOf({ cols: { title: 'Columns', widget: 'buttons', actions: ['2'] } });
    const [bar] = buttonBarsOf(schema, {}, intl);
    expect(bar.buttons[0]).toMatchObject({ name: '2', text: '2', label: '2', icon: null });
  });

  test('an icon given as data is passed through for the Icon component', () => {
    const svg = { attributes: { viewBox: '0 0 24 24' }, content: '<rect/>' };
    const schema = schemaOf({
      cols: { title: 'Columns', widget: 'buttons', actions: ['2'], actionsInfoMap: { 2: [svg, '2 columns'] } },
    });
    const [bar] = buttonBarsOf(schema, {}, intl);
    expect(bar.buttons[0]).toMatchObject({ icon: svg, text: null, label: '2 columns' });
  });

  test('object actions', () => {
    const style = { '--x': '1' };
    const schema = schemaOf({
      look: { title: 'Look', widget: 'buttons', actions: [{ name: 'a', style }, { name: 'b', style: { '--x': '2' } }] },
    });
    const [bar] = buttonBarsOf(schema, { look: { '--x': '1' } }, intl);
    expect(bar.buttons[0].value).toEqual(style);
    expect(bar.buttons.map((b) => b.pressed)).toEqual([true, false]);
  });

  test('pressed falls back to default', () => {
    const schema = schemaOf({ size: { title: 'Size', widget: 'size', default: 'l' } });
    const block = {};
    const [bar] = buttonBarsOf(schema, block, intl);
    expect(bar.buttons.map((b) => b.pressed)).toEqual([false, false, true]);
    expect(block).toEqual({});
  });

  test('a default given as a value matches by value', () => {
    const schema = schemaOf({
      look: { title: 'Look', widget: 'buttons', default: { '--x': '2' }, actions: [{ name: 'a', style: { '--x': '1' } }, { name: 'b', style: { '--x': '2' } }] },
    });
    const [bar] = buttonBarsOf(schema, {}, intl);
    expect(bar.buttons.map((b) => b.pressed)).toEqual([false, true]);
  });

  test('align defaults to center', () => {
    const schema = schemaOf({ align: { title: 'Alignment', widget: 'align' } });
    const [bar] = buttonBarsOf(schema, {}, intl);
    expect(bar.buttons.find((b) => b.pressed).name).toBe('center');
  });

  test('buttons with no actions gives no bar', () => {
    const schema = schemaOf({ cols: { title: 'Columns', widget: 'buttons' } });
    expect(buttonBarsOf(schema, {}, intl)).toEqual([]);
  });
});

describe('a text button is as wide as its text', () => {
  // A fake measure: 7px a character.
  const textWidth = (text) => text.length * 7;

  test('an icon or short text keeps the standard width', () => {
    expect(buttonWidthOf({ icon: {}, text: null }, { textWidth })).toBe(32);
    expect(buttonWidthOf({ icon: null, text: 'S' }, { textWidth })).toBe(32);
  });

  test('a long text label widens its button to the text and its padding', () => {
    expect(buttonWidthOf({ icon: null, text: 'Extra large' }, { textWidth })).toBe(11 * 7 + 12);
  });

  test('fitButtonBars charges a text bar what its buttons really take', () => {
    const wide = { field: 'w', title: 'w', buttons: [{ text: 'Extra large' }, { text: 'S' }] };
    const cost = 11 * 7 + 12 + 32 + 8;
    expect(fitButtonBars([wide], cost, { textWidth }).shown).toHaveLength(1);
    expect(fitButtonBars([wide], cost - 1, { textWidth }).shown).toHaveLength(0);
  });
});

describe('fitButtonBars', () => {
  const bar = (field, n) => ({ field, title: field, buttons: Array.from({ length: n }, (_, i) => ({ name: String(i) })) });

  test('shows bars in order while they fit, and says what room is left', () => {
    const { shown, leftoverPx } = fitButtonBars([bar('a', 3), bar('b', 2)], 200);
    expect(shown.map((b) => b.field)).toEqual(['a', 'b']);
    expect(leftoverPx).toBe(200 - (3 * 32 + 8) - (2 * 32 + 8));
  });

  test('fitButtonBars shows a later bar when an earlier one does not fit', () => {
    const { shown, leftoverPx } = fitButtonBars([bar('big', 5), bar('small', 3)], 140);
    expect(shown.map((b) => b.field)).toEqual(['small']);
    expect(leftoverPx).toBe(140 - 104);
  });

  test('fitButtonBars never splits a bar', () => {
    expect(fitButtonBars([bar('big', 5)], 160).shown).toEqual([]);
  });

  test('no room at all shows nothing', () => {
    expect(fitButtonBars([bar('a', 1)], -10)).toEqual({ shown: [], leftoverPx: -10 });
  });
});

describe('sidebarBlockSchema', () => {
  test('sidebarBlockSchema uses itemSchema for an object-list item', () => {
    const itemSchema = {
      fieldsets: [{ id: 'default', title: 'Default', fields: ['align'] }],
      properties: { align: { title: 'Alignment', widget: 'align' } },
    };
    const map = { row1: { isObjectListItem: true, itemSchema } };
    expect(sidebarBlockSchema(map, 'row1')).toEqual({ ...itemSchema, required: [] });
  });

  test('drops container (blocks) fields', () => {
    const resolvedBlockSchema = {
      fieldsets: [{ id: 'default', title: 'Default', fields: ['align', 'blocks'] }],
      properties: {
        align: { title: 'Alignment', widget: 'align' },
        blocks: { title: 'Blocks', widget: 'blocksid_list' },
      },
    };
    const map = { b1: { _schemaRef: 's1' }, _schemas: { s1: resolvedBlockSchema } };
    const schema = sidebarBlockSchema(map, 'b1');
    expect(schema.fieldsets[0].fields).toEqual(['align']);
    expect(Object.keys(schema.properties)).toEqual(['align']);
  });

  test('a template instance has no schema of its own: none, and nothing logged', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const map = { inst1: { isTemplateInstance: true, path: null, blockData: { '@type': 'Template: X' } }, _schemas: {} };
    expect(sidebarBlockSchema(map, 'inst1')).toBeNull();
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  test('a real block with no schema is still logged', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(sidebarBlockSchema({ b1: { path: ['blocks', 'b1'] }, _schemas: {} }, 'b1')).toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
