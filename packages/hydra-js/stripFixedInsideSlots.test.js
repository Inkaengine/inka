import { templateOf } from '@volto-hydra/helpers/templateMembership.js';
import { describe, test, expect } from 'vitest';
import { stripFixedInsideSlots } from '@volto-hydra/helpers';

/**
 * fixed-XOR-inside-slot: a slot is a per-page user region, so any block inside a slot can
 * only be a slot — never fixed or readOnly. This is the on-save enforcement that catches
 * malformed data from paths that bypass the sidebar dropdown.
 */
describe('stripFixedInsideSlots — enforce fixed-XOR-inside-slot', () => {
  test('a fixed/readOnly block inside a slot is normalized to a plain slot block', () => {
    const form = {
      blocks: {
        // a SLOT: a template block that is neither fixed nor readOnly
        slot1: {
          '@template': { instance: 'i', slot: 'slot1' },
          blocks: {
            child: { '@type': 'slate', '@template': { fixed: true, readOnly: true, instance: 'i', slot: 'child' } },
          },
          blocks_layout: { items: ['child'] },
        },
        // a FIXED container: its children may legitimately stay fixed
        fixedbox: {
          '@template': { fixed: true, instance: 'i', slot: 'fixedbox' },
          blocks: {
            fchild: { '@type': 'slate', '@template': { fixed: true, readOnly: true, instance: 'i', slot: 'fchild' } },
          },
          blocks_layout: { items: ['fchild'] },
        },
      },
      blocks_layout: { items: ['slot1', 'fixedbox'] },
    };
    const out = stripFixedInsideSlots(form);
    // inside a slot → stripped to a plain slot
    expect(templateOf(out.blocks.slot1.blocks.child)?.fixed).toBe(false);
    expect(templateOf(out.blocks.slot1.blocks.child)?.readOnly).toBe(false);
    // inside a fixed container → NOT stripped
    expect(templateOf(out.blocks.fixedbox.blocks.fchild)?.fixed).toBe(true);
    expect(templateOf(out.blocks.fixedbox.blocks.fchild)?.readOnly).toBe(true);
    // the containers themselves are unchanged
    expect(templateOf(out.blocks.slot1)?.fixed).toBeFalsy();
    expect(templateOf(out.blocks.fixedbox)?.fixed).toBe(true);
  });

  test('nested: a slot inside a fixed container strips its own descendants', () => {
    const form = {
      blocks: {
        fixedbox: {
          '@template': { fixed: true, instance: 'i', slot: 'fixedbox' },
          blocks: {
            slot: {
              '@template': { instance: 'i', slot: 'slot' },
              blocks: { deep: { '@type': 'slate', '@template': { fixed: true, instance: 'i', slot: 'deep' } } },
              blocks_layout: { items: ['deep'] },
            },
          },
          blocks_layout: { items: ['slot'] },
        },
      },
      blocks_layout: { items: ['fixedbox'] },
    };
    const out = stripFixedInsideSlots(form);
    expect(templateOf(out.blocks.fixedbox.blocks.slot.blocks.deep)?.fixed).toBe(false); // inside the slot
    expect(templateOf(out.blocks.fixedbox)?.fixed).toBe(true); // fixed container stays fixed
    expect(templateOf(out.blocks.fixedbox.blocks.slot)?.fixed).toBeFalsy(); // the slot stays a slot
  });

  test('no-op (same reference) when nothing is inside a slot', () => {
    const form = {
      blocks: { a: { '@template': { fixed: true, instance: 'i', slot: 'a' } } },
      blocks_layout: { items: ['a'] },
    };
    expect(stripFixedInsideSlots(form)).toBe(form);
  });
});
