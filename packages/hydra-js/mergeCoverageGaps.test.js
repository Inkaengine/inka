import { slotOf } from '@volto-hydra/helpers/templateMembership.js';
import { describe, test, expect } from 'vitest';
import { expandEveryContainer } from './expandEveryContainer.testutil.js';
import { expandTemplatesSync } from '@volto-hydra/helpers';

/**
 * Coverage for merge cases that were previously untested (gaps #2-#4):
 *  2. an object_list array whose items include a SLOT placeholder filled from user content
 *  3. a container with MULTIPLE blocks_layout regions (each filled independently)
 *  4. the "minted THIS pass" recognition boundary — a loaded (prior-pass) instance is
 *     re-applied, not passed through as stale content.
 */

describe('gap #2 — object_list slot placeholder filled from user content', () => {
  const template = {
    '@id': '/t/slider',
    blocks: {
      slider: {
        '@type': 'slider', '@template': { fixed: true, readOnly: true, '@id': '/t/slider', slot: 'slider' },
        slides: [
          { '@id': 'intro', '@type': 'slide', '@template': { fixed: true, readOnly: true, '@id': '/t/slider', slot: 'intro' }, title: 'Intro' },
          { '@id': 'user-slot', '@type': 'slide', '@template': { '@id': '/t/slider', slot: 'slides' } }, // non-fixed = slot
        ],
      },
    },
    blocks_layout: { items: ['slider'] },
  };

  test('user slides fill the object_list slot; the fixed intro slide is kept', () => {
    const pageBlocks = {
      s1: { '@id': 's1', '@type': 'slide', '@template': { slot: 'slides' }, title: 'User Slide 1' },
      s2: { '@id': 's2', '@type': 'slide', '@template': { slot: 'slides' }, title: 'User Slide 2' },
    };
    const result = expandEveryContainer(['s1', 's2'], {
      blocks: pageBlocks, templates: { '/t/slider': template }, templateState: {}, allowedLayouts: ['/t/slider'],
      idFieldMap: { slider: { slides: '@id' } },
    });
    const slider = result.find((b) => b['@type'] === 'slider');
    expect(slider).toBeDefined();
    expect(Array.isArray(slider.slides)).toBe(true);
    const titles = slider.slides.map((s) => s.title);
    expect(titles).toContain('Intro');       // fixed template slide kept
    expect(titles).toContain('User Slide 1'); // user content filled the slot
    expect(titles).toContain('User Slide 2');
  });
});

describe('gap #3 — multi-region container: every blocks_layout region is filled', () => {
  const template = {
    '@id': '/t/multi',
    blocks: {
      box: {
        '@type': 'box', '@template': { fixed: true, readOnly: true, '@id': '/t/multi', slot: 'box' },
        blocks: {
          'main-slot': { '@type': 'slate', '@template': { '@id': '/t/multi', slot: 'main' } },
          'foot-slot': { '@type': 'slate', '@template': { '@id': '/t/multi', slot: 'foot' } },
        },
        blocks_layout: { main: ['main-slot'], foot: ['foot-slot'] }, // TWO regions
      },
    },
    blocks_layout: { items: ['box'] },
  };

  test('user content lands in the correct region (main vs foot), not cross-contaminated', () => {
    const pageBlocks = {
      'u-main': { '@type': 'slate', '@template': { slot: 'main' }, value: [{ text: 'MAIN' }] },
      'u-foot': { '@type': 'slate', '@template': { slot: 'foot' }, value: [{ text: 'FOOT' }] },
    };
    const result = expandEveryContainer(['u-main', 'u-foot'], {
      blocks: pageBlocks, templates: { '/t/multi': template }, templateState: {}, allowedLayouts: ['/t/multi'],
    });
    const box = result.find((b) => b['@type'] === 'box');
    expect(box).toBeDefined();
    expect(box.blocks_layout.main).toBeDefined();
    expect(box.blocks_layout.foot).toBeDefined();
    const text = (ids) => ids.map((id) => box.blocks[id]?.value?.[0]?.text);
    expect(text(box.blocks_layout.main)).toContain('MAIN');
    expect(text(box.blocks_layout.foot)).toContain('FOOT');
    // no cross-contamination between regions
    expect(text(box.blocks_layout.main)).not.toContain('FOOT');
    expect(text(box.blocks_layout.foot)).not.toContain('MAIN');
  });
});

describe('gap #4 — a loaded (prior-pass) instance is re-applied, not passed through as stale', () => {
  const template = {
    '@id': '/t/box',
    blocks: {
      box: {
        '@type': 'box', '@template': { fixed: true, readOnly: true, '@id': '/t/box', slot: 'box' },
        blocks: {
          title: { '@type': 'slate', '@template': { fixed: true, readOnly: true, '@id': '/t/box', slot: 'title' }, value: [{ text: 'Template Title' }] },
          body: { '@type': 'slate', '@template': { '@id': '/t/box', slot: 'body' } },
        },
        blocks_layout: { items: ['title', 'body'] },
      },
    },
    blocks_layout: { items: ['box'] },
  };

  test('readOnly title is re-injected from the template (not the page-stored STALE value)', () => {
    // A fresh render pass (empty templateState) over a page saved with a STALE fixed
    // title. Its instanceId is NOT minted this pass, so it falls through to apply and
    // re-injects the template content — proving recognition keys on "minted this pass".
    const pageBlocks = {
      box: {
        '@type': 'box', '@template': { fixed: true, readOnly: true, '@id': '/t/box', instance: 'stale', slot: 'box' },
        blocks: {
          t: { '@type': 'slate', '@template': { fixed: true, readOnly: true, '@id': '/t/box', instance: 'stale', slot: 'title' }, value: [{ text: 'STALE TITLE' }] },
          b: { '@type': 'slate', '@template': { '@id': '/t/box', instance: 'stale', slot: 'body' }, value: [{ text: 'My Body' }] },
        },
        blocks_layout: { items: ['t', 'b'] },
      },
    };
    const result = expandEveryContainer(['box'], {
      blocks: pageBlocks, templates: { '/t/box': template }, templateState: {},
    });
    const box = result.find((b) => b['@type'] === 'box');
    expect(box).toBeDefined();
    const title = Object.values(box.blocks).find((b) => slotOf(b) === 'title');
    const body = Object.values(box.blocks).find((b) => slotOf(b) === 'body');
    expect(title?.value?.[0]?.text).toBe('Template Title'); // re-injected, not STALE
    expect(body?.value?.[0]?.text).toBe('My Body');          // user content preserved
  });
});

describe("a template's definition is not a use of it — in every region, both storages", () => {
  // A definition opened as a page: its regions hold the template's OWN blocks. Each
  // container's re-entry brings one of its nested regions; the merge must recognise it
  // as the definition too, whether the region is blocks_layout or an object_list.
  const template = {
    '@id': '/t/def',
    blocks: {
      cols: {
        '@type': 'columns', '@template': { fixed: true, readOnly: true, '@id': '/t/def', slot: 'cols' },
        blocks: {
          cell: { '@type': 'slate', '@template': { fixed: true, readOnly: true, '@id': '/t/def', slot: 'cell' }, plaintext: 'Cell' },
        },
        blocks_layout: { items: ['cell'] },
      },
      slider: {
        '@type': 'slider', '@template': { fixed: true, readOnly: true, '@id': '/t/def', slot: 'slider' },
        slides: [
          { '@id': 'slide-1', '@type': 'slide', '@template': { fixed: true, readOnly: true, '@id': '/t/def', slot: 'slide' }, title: 'One' },
          { '@id': 'slide-2', '@type': 'slide', '@template': { fixed: true, readOnly: true, '@id': '/t/def', slot: 'slide' }, title: 'Two' },
        ],
      },
    },
    blocks_layout: { items: ['cols', 'slider'] },
  };
  const expand = (items, options) =>
    expandEveryContainer(items, { templates: { '/t/def': template }, templateState: {}, editMode: false, ...options })
      .map((b) => b['@uid']);

  test('a nested blocks_layout region of the definition is left as it is', () => {
    const { blocks } = structuredClone(template.blocks.cols);
    expect(expand(['cell'], { blocks })).toEqual(['cell']);
  });

  test('a nested object_list region of the definition is left as it is', () => {
    const slides = structuredClone(template.blocks.slider.slides);
    expect(expand(slides, { idField: '@id' })).toEqual(['slide-1', 'slide-2']);
  });
});
