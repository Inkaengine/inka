/**
 * inka#987: a page whose template can't be loaded opens in the editor, with the
 * template's blocks as the page last stored them, and the editor is told which
 * template it was. Without `missingTemplates` the merge throws, as before: what
 * a missing template means on a public page is the frontend's choice.
 */
import { describe, test, expect } from 'vitest';
import { keepBlocksWithoutTemplate, mergeTemplatesIntoPage } from './mergeTemplates.js';

const GONE = '/templates/gone';
const HERE = '/templates/here';
const text = (words) => [{ type: 'p', children: [{ text: words }] }];
const mark = (template, slot, { instance, locked } = {}) => ({
  '@id': template,
  slot,
  ...(instance && { instance }),
  ...(locked && { fixed: true, readOnly: true }),
});
const slate = (words, template) => ({ '@type': 'slate', value: text(words), ...(template && { '@template': template }) });

const notFound = Object.assign(new Error('Not Found'), { status: 404 });
const stored = {
  [HERE]: {
    '@id': HERE,
    blocks: { head: slate('Latest heading', mark(HERE, 'head', { locked: true })), body: slate('', mark(HERE, 'default')) },
    blocks_layout: { items: ['head', 'body'] },
  },
};
const merge = async (page, options = {}) => {
  const missingTemplates = new Map();
  const { merged } = await mergeTemplatesIntoPage(page, {
    loadTemplate: async (id) => {
      if (!stored[id]) throw notFound;
      return stored[id];
    },
    pageBlocksFields: { items: {} },
    missingTemplates,
    ...options,
  });
  return { merged, missingTemplates };
};

const pageUsingGone = () => ({
  '@id': '/page',
  blocks: {
    h: slate('Stored heading', mark(GONE, 'head', { instance: 'i1', locked: true })),
    s: {
      '@type': 'section',
      '@template': mark(GONE, 'frame', { instance: 'i1', locked: true }),
      blocks: { n: slate('Nested', mark(GONE, 'nested', { instance: 'i1', locked: true })) },
      blocks_layout: { items: ['n'] },
    },
    b: slate('Page text', mark(GONE, 'default', { instance: 'i1' })),
    own: slate('Outside'),
  },
  blocks_layout: { items: ['h', 's', 'b', 'own'] },
});

describe('a template that is missing', () => {
  test('its blocks stay as the page stored them, at every depth, and it is named', async () => {
    const page = pageUsingGone();
    const { merged, missingTemplates } = await merge(page);
    expect(merged.blocks).toEqual(page.blocks);
    expect(merged.blocks_layout).toEqual(page.blocks_layout);
    expect([...missingTemplates]).toEqual([[GONE, notFound]]);
  });

  test('another template on the page is still merged', async () => {
    const page = pageUsingGone();
    page.blocks.h2 = slate('Old heading', mark(HERE, 'head', { instance: 'i2', locked: true }));
    page.blocks_layout.items.push('h2');
    const { merged, missingTemplates } = await merge(page);
    expect(merged.blocks.h2.value).toEqual(text('Latest heading'));
    expect(merged.blocks.h).toEqual(page.blocks.h);
    expect([...missingTemplates.keys()]).toEqual([GONE]);
  });

  test('one inside a container, and in the slot of a template that is there', async () => {
    const { merged, missingTemplates } = await merge({
      '@id': '/page',
      blocks: {
        h: slate('Old heading', mark(HERE, 'head', { instance: 'i2', locked: true })),
        c: {
          '@type': 'section',
          '@template': mark(HERE, 'default', { instance: 'i2' }),
          blocks: { g: slate('Stored snippet', mark(GONE, 'head', { instance: 'i1', locked: true })) },
          blocks_layout: { items: ['g'] },
        },
      },
      blocks_layout: { items: ['h', 'c'] },
    });
    expect(merged.blocks.h.value).toEqual(text('Latest heading'));
    expect(merged.blocks.c.blocks.g.value).toEqual(text('Stored snippet'));
    expect([...missingTemplates.keys()]).toEqual([GONE]);
  });

  test('blocks stored without an instance get one, so the editor shows them as the template', async () => {
    const { merged } = await merge({
      '@id': '/page',
      blocks: { h: slate('Stored heading', mark(GONE, 'head', { locked: true })), own: slate('Page text') },
      blocks_layout: { items: ['h', 'own'] },
    });
    expect(merged.blocks.h['@template'].instance).toBeTruthy();
    expect(merged.blocks.own).toEqual(slate('Page text'));
  });

  test('a forced layout leaves its region as the page has it', async () => {
    const page = { '@id': '/page', blocks: { own: slate('Page text') }, blocks_layout: { items: ['own'], footer: [] } };
    const { merged, missingTemplates } = await merge(page, {
      pageBlocksFields: { items: {}, footer: { allowedLayouts: [GONE] } },
    });
    expect(merged.blocks).toEqual(page.blocks);
    expect(merged.blocks_layout).toEqual(page.blocks_layout);
    expect([...missingTemplates.keys()]).toEqual([GONE]);
  });

  test('switching to a layout that is there works', async () => {
    const page = pageUsingGone();
    // A layout holds the whole region: with a block outside it, it is an inserted template.
    page.blocks_layout.items.pop();
    const { merged } = await merge(page, { pageBlocksFields: { items: { allowedLayouts: [HERE] } } });
    const words = merged.blocks_layout.items.map((id) => merged.blocks[id].value?.[0].children[0].text);
    expect(words).toContain('Latest heading');
    expect(words).toContain('Page text');
    expect(words).not.toContain('Stored heading');
  });

  test('without missingTemplates the merge throws', async () => {
    await expect(merge(pageUsingGone(), { missingTemplates: undefined })).rejects.toThrow(/not found in pre-loaded/);
  });
});

describe('keepBlocksWithoutTemplate', () => {
  test('its blocks become ordinary ones, at every depth, and nothing else changes', () => {
    const page = pageUsingGone();
    page.blocks.h2 = slate('Another', mark(HERE, 'head', { instance: 'i2', locked: true }));
    page.blocks_layout.items.push('h2');
    const before = structuredClone(page);
    const after = keepBlocksWithoutTemplate(page, 'i1');
    expect(after.blocks.h).toEqual(slate('Stored heading'));
    expect(after.blocks.b).toEqual(slate('Page text'));
    expect(after.blocks.s['@template']).toBeUndefined();
    expect(after.blocks.s.blocks.n).toEqual(slate('Nested'));
    expect(after.blocks.own).toEqual(page.blocks.own);
    expect(after.blocks.h2).toEqual(page.blocks.h2);
    expect(after.blocks_layout).toEqual(page.blocks_layout);
    expect(page).toEqual(before);
  });

  test('inside a list whose items have their own id field', () => {
    const page = {
      blocks: {
        l: {
          '@type': 'slider',
          slides: [{ key: 'a', title: 'One', '@template': mark(GONE, 'one', { instance: 'i1', locked: true }) }],
        },
      },
      blocks_layout: { items: ['l'] },
    };
    const after = keepBlocksWithoutTemplate(page, 'i1', { slider: { slides: 'key' } });
    expect(after.blocks.l.slides).toEqual([{ key: 'a', title: 'One' }]);
  });
});
