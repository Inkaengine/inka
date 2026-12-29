/**
 * A region's `default` is what it starts with and what it is refilled with
 * (blockPath.region-default.test.js). The editor refills a region an author
 * empties, and deleting its last block is the usual way: that refill is the
 * same default, so a search's results listing comes back with the item type
 * and mapping its region gives it, not as a bare listing nothing can draw.
 */
import { applyBlockDefaults } from '@plone/volto/helpers';
import { describe, test, expect } from 'vitest';
import { buildBlockPathMap } from './blockPath.js';
import { deleteBlocks } from './blockSync.js';
import { setInjectedVoltoConfig } from './injectedVoltoConfig.js';

// A refill SEEDS blocks, and seeding runs the block's defaults through the
// injected `applyBlockDefaults` — the seam that keeps blockPath.js loadable
// offline (injectedVoltoConfig.js). The addon injects it at init and the jsdom
// project's setup mirrors that; the node project these pure helpers run in has
// no setup by design, so the test injects what it exercises. Without it the
// seam reads undefined and seeding throws rather than skipping, which is the
// point of a seam you must fill.
setInjectedVoltoConfig({ applyBlockDefaults });

const intl = { formatMessage: (m) => m?.defaultMessage || m?.id || '' };
const QUERY = [{ i: 'path', o: 'absolutePath', v: '/' }];
const finder = {
  properties: {
    results: {
      widget: 'blocks_layout',
      allowedBlocks: ['list', 'note'],
      defaultBlockType: 'list',
      default: [
        { '@type': 'list', query: QUERY, variation: 'row' },
        { '@type': 'note', text: 'Nothing else' },
      ],
    },
  },
};
const blocksConfig = {
  _page: { id: '_page', schema: () => ({ properties: { items: { widget: 'blocks_layout' } } }) },
  finder: { id: 'finder', schema: () => finder },
  list: { id: 'list', blockSchema: { properties: { query: { type: 'array' }, variation: { type: 'string' } } } },
  note: { id: 'note', blockSchema: { properties: { text: { type: 'string' } } } },
};
const counter = (prefix) => {
  let n = 0;
  return () => `${prefix}-${++n}`;
};

describe('deleting the last block of a region', () => {
  test('refills it with its default, as when it was first filled', () => {
    const form = {
      '@type': 'Document',
      blocks: {
        f1: {
          '@type': 'finder',
          blocks: { mine: { '@type': 'list', query: [{ i: 'Subject', o: 'any', v: ['x'] }], variation: 'row' } },
          blocks_layout: { results: ['mine'] },
        },
      },
      blocks_layout: { items: ['f1'] },
    };
    const map = buildBlockPathMap(form, blocksConfig, intl);
    const { formData, deleted } = deleteBlocks(form, map, ['mine'], {
      blocksConfig,
      intl,
      uuidGenerator: counter('r'),
    });
    expect(deleted).toEqual(['mine']);
    const region = formData.blocks.f1;
    const ids = region.blocks_layout.results;
    expect(ids.map((id) => region.blocks[id])).toMatchObject([
      { '@type': 'list', query: QUERY, variation: 'row' },
      { '@type': 'note', text: 'Nothing else' },
    ]);
  });

  test('an object_list region gets its default items back, each with a fresh id', () => {
    const tabs = {
      widget: 'object_list',
      idField: '@id',
      schema: { properties: { label: { type: 'string' }, language: { type: 'string' } } },
      default: [{ '@id': 'tab-1', label: 'JavaScript', language: 'javascript' }],
    };
    const cfg = { ...blocksConfig, codeSample: { id: 'codeSample', schema: () => ({ properties: { tabs } }) } };
    const form = {
      '@type': 'Document',
      blocks: { c1: { '@type': 'codeSample', tabs: [{ '@id': 'mine', label: 'Python', language: 'python' }] } },
      blocks_layout: { items: ['c1'] },
    };
    const map = buildBlockPathMap(form, cfg, intl);
    const { formData, deleted } = deleteBlocks(form, map, ['mine'], { blocksConfig: cfg, intl, uuidGenerator: counter('t') });
    expect(deleted).toEqual(['mine']);
    const refilled = formData.blocks.c1.tabs;
    expect(refilled).toMatchObject([{ label: 'JavaScript', language: 'javascript' }]);
    expect(refilled[0]['@id']).not.toBe('tab-1');
  });
});
