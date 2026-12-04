import { describe, test, expect } from 'vitest';
import { validateTemplatePlaceholders } from './formDataValidation.js';

/**
 * validateTemplatePlaceholders enforces the slot-grouping rules a template author must follow:
 *   1. blocks with the same slotId must be contiguous
 *   2. different slot groups must be separated by a fixed block
 *
 * It used to validate ONLY the page's `items` region (a single flat pass over
 * formData.blocks_layout.items), so a violation in ANOTHER page region (footer) or inside a
 * nested container (blocks_layout OR object_list) went unreported. It must walk every region of
 * the whole tree, region-aware.
 */
describe('validateTemplatePlaceholders — every region, every container (region-aware)', () => {
  const twoAdjacentSlots = { message: /separated by a fixed block/ };

  test('catches a slot-grouping violation in a NON-items page region (footer)', () => {
    const formData = {
      blocks: {
        'ok-1': { '@type': 'slate' },
        'slot-a': { '@type': 'slate', '@template': { slot: 'x' } },
        'slot-b': { '@type': 'slate', '@template': { slot: 'y' } },
      },
      // items is clean; the footer region has two slot groups with no fixed separator.
      blocks_layout: { items: ['ok-1'], footer: ['slot-a', 'slot-b'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors['slot-b']?._layout?.message).toMatch(
      twoAdjacentSlots.message,
    );
  });

  test('catches a violation inside a NESTED blocks_layout container', () => {
    const formData = {
      blocks: {
        cols: {
          '@type': 'columns',
          blocks: {
            sa: { '@type': 'slate', '@template': { slot: 'x' } },
            sb: { '@type': 'slate', '@template': { slot: 'y' } },
          },
          blocks_layout: { items: ['sa', 'sb'] },
        },
      },
      blocks_layout: { items: ['cols'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors['sb']?._layout?.message).toMatch(
      twoAdjacentSlots.message,
    );
  });

  test('catches a violation inside a NESTED object_list container (slider slides)', () => {
    const formData = {
      blocks: {
        sl: {
          '@type': 'slider',
          slides: [
            { '@id': 'sa', '@type': 'slate', '@template': { '@id': '/t', slot: 'x' } },
            { '@id': 'sb', '@type': 'slate', '@template': { '@id': '/t', slot: 'y' } },
          ],
        },
      },
      blocks_layout: { items: ['sl'] },
    };
    // An object_list is a region because the SCHEMA says so: the map names
    // the field and the key its items are addressed by. Without it this walk
    // skips object_lists — the templateId shortcut is the merge's alone now.
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData, {
      slider: { slides: '@id' },
    });
    expect(valid).toBe(false);
    expect(blocksErrors['sb']?._layout?.message).toMatch(
      twoAdjacentSlots.message,
    );
  });

  // --- regression: the original page-items rules still hold ---

  test('still flags two adjacent slot groups in the page items region', () => {
    const formData = {
      blocks: {
        'slot-a': { '@type': 'slate', '@template': { slot: 'x' } },
        'slot-b': { '@type': 'slate', '@template': { slot: 'y' } },
      },
      blocks_layout: { items: ['slot-a', 'slot-b'] },
    };
    const { valid } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
  });

  test('valid when slot groups are separated by a fixed block, across regions', () => {
    const formData = {
      blocks: {
        'f-1': { '@type': 'slate', '@template': { fixed: true, slot: 'top' } },
        'sx-1': { '@type': 'slate', '@template': { slot: 'x' } },
        'sx-2': { '@type': 'slate', '@template': { slot: 'x' } },
        'f-2': { '@type': 'slate', '@template': { fixed: true, slot: 'mid' } },
        'sy-1': { '@type': 'slate', '@template': { slot: 'y' } },
        foot: { '@type': 'slate', '@template': { fixed: true, slot: 'footer' } },
      },
      blocks_layout: {
        items: ['f-1', 'sx-1', 'sx-2', 'f-2', 'sy-1'],
        footer: ['foot'],
      },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(true);
    expect(Object.keys(blocksErrors)).toHaveLength(0);
  });
});

/**
 * A template's blocks are matched to a page's by slot, so a block of a template
 * that names no slot belongs nowhere: the merge drops it, or moves it to another
 * region on every save (inka#708). And a slot is one place: the same slot id in
 * two regions of one template sends its content to whichever the merge meets
 * first. Both are refused, with what to do about it. A block and the blocks
 * inside it may share its slot: that is one place. Ordinary page blocks, with
 * no template, have no slot and need none.
 */
describe('validateTemplatePlaceholders — every template block names its own slot', () => {
  const T = '/templates/layout';

  test('refuses a template block that names no slot, and says to name it', () => {
    const formData = {
      blocks: {
        head: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'head' } },
        loose: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', fixed: false } },
      },
      blocks_layout: { items: ['head', 'loose'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors.loose?._layout?.message).toMatch(/names no slot/);
    expect(blocksErrors.loose?._layout?.message).toMatch(/name/i);
    expect(blocksErrors.head).toBeUndefined();
  });

  test('refuses a placeholder in a template region that names no slot', () => {
    const formData = {
      blocks: { ph: { '@type': 'empty', '@template': { '@id': T, instance: 'i1', readOnly: true } } },
      blocks_layout: { items: ['ph'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors.ph?._layout?.message).toMatch(/names no slot/);
  });

  test('says nothing about ordinary page blocks, which have no template', () => {
    const formData = {
      blocks: { a: { '@type': 'slate' }, b: { '@type': 'image' } },
      blocks_layout: { items: ['a', 'b'] },
    };
    expect(validateTemplatePlaceholders(formData).valid).toBe(true);
  });

  test('refuses one slot id in two regions of one template, naming both', () => {
    const formData = {
      blocks: {
        layout: {
          '@type': 'contentLayout', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'layout' }, blocks: {
            m: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default' } },
            s: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default' } },
          },
          blocks_layout: { main: ['m'], sidebar: ['s'] },
        },
      },
      blocks_layout: { items: ['layout'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    const message = blocksErrors.s?._layout?.message;
    expect(message).toMatch(/"default"/);
    expect(message).toMatch(/main/);
    expect(message).toMatch(/sidebar/);
  });

  // An open block and the blocks inside it share its slot: example content,
  // taken whole, one place.
  test("an open block's contents may share its slot", () => {
    const formData = {
      blocks: {
        layout: {
          '@type': 'contentLayout', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'layout' }, blocks: {
            grid: {
              '@type': 'gridBlock', '@template': { '@id': T, instance: 'i1', slot: 'default' }, blocks: { c1: { '@type': 'teaser', '@template': { '@id': T, instance: 'i1', slot: 'default' } } },
              blocks_layout: { items: ['c1'] },
            },
          },
          blocks_layout: { main: ['grid'] },
        },
      },
      blocks_layout: { items: ['layout'] },
    };
    expect(validateTemplatePlaceholders(formData).valid).toBe(true);
  });

  // An open block inside a fixed one is a different place: the fixed block is
  // the template's, the open one is where the page puts its content. Sharing
  // the fixed block's slot, the merge finds the fixed block as content of its
  // own slot (inka#708: a section made a template, then set Fixed, hung on its
  // first save). It needs a slot of its own.
  test("refuses an open block that shares the slot of a fixed block it is in", () => {
    const formData = {
      blocks: {
        sec: {
          '@type': 'section', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'default' }, blocks: { p: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default' } } },
          blocks_layout: { items: ['p'] },
        },
      },
      blocks_layout: { items: ['sec'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors.p?._layout?.message).toMatch(/"default"/);
    expect(blocksErrors.p?._layout?.message).toMatch(/its own/);
    expect(blocksErrors.sec).toBeUndefined();
  });

  test('accepts fixed blocks inside a fixed block sharing its slot: default content', () => {
    const formData = {
      blocks: {
        sec: {
          '@type': 'section', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'default' }, blocks: { p: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default', fixed: true, readOnly: true } } },
          blocks_layout: { items: ['p'] },
        },
      },
      blocks_layout: { items: ['sec'] },
    };
    expect(validateTemplatePlaceholders(formData).valid).toBe(true);
  });

  // An open block is example content, taken whole with what is inside it: a
  // block inside it with a slot of its own would be a second slot hidden in it.
  test("refuses a block inside an open one with a slot other than the open block's", () => {
    const formData = {
      blocks: {
        layout: {
          '@type': 'contentLayout', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'layout' }, blocks: {
            grid: {
              '@type': 'gridBlock', '@template': { '@id': T, instance: 'i1', slot: 'default' }, blocks: { c1: { '@type': 'teaser', '@template': { '@id': T, instance: 'i1', slot: 'cards' } } },
              blocks_layout: { items: ['c1'] },
            },
          },
          blocks_layout: { main: ['grid'] },
        },
      },
      blocks_layout: { items: ['layout'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors.c1?._layout?.message).toMatch(/"default"/);
  });

  // A fixed block is the template's own; an open block's contents are example
  // content the page replaces whole, so a fixed block inside it would go with it.
  test('refuses a fixed block inside an open one', () => {
    const formData = {
      blocks: {
        layout: {
          '@type': 'contentLayout', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'layout' }, blocks: {
            grid: {
              '@type': 'gridBlock', '@template': { '@id': T, instance: 'i1', slot: 'default' }, blocks: { c1: { '@type': 'teaser', '@template': { '@id': T, instance: 'i1', slot: 'default', fixed: true } } },
              blocks_layout: { items: ['c1'] },
            },
          },
          blocks_layout: { main: ['grid'] },
        },
      },
      blocks_layout: { items: ['layout'] },
    };
    const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
    expect(valid).toBe(false);
    expect(blocksErrors.c1?._layout?.message).toMatch(/fixed/i);
  });

  test('the same slot id in two different templates is two slots', () => {
    const formData = {
      blocks: {
        a: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default' } },
        sep: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', fixed: true, readOnly: true, slot: 'sep' } },
      },
      blocks_layout: { items: ['a', 'sep'], footer: ['b'] },
    };
    formData.blocks.b = { '@type': 'slate', '@template': { '@id': '/templates/footer', instance: 'f1', slot: 'default' } };
    expect(validateTemplatePlaceholders(formData).valid).toBe(true);
  });

  test('two instances of one template each have their own slots', () => {
    const formData = {
      blocks: {
        a: { '@type': 'slate', '@template': { '@id': T, instance: 'i1', slot: 'default' } },
        b: { '@type': 'slate', '@template': { '@id': T, instance: 'i2', slot: 'default' } },
      },
      blocks_layout: { items: ['a'], footer: ['b'] },
    };
    expect(validateTemplatePlaceholders(formData).valid).toBe(true);
  });
});
