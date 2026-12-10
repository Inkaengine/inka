import { describe, it, expect } from 'vitest';
import { versionOf } from './pageVersion';

/** A page the CMS dates, as every ordinary content item is dated. */
const dated = (over = {}) => ({
  '@type': 'Document', modified: '2026-06-22T18:38:04',
  title: 'About', blocks: { a: { '@type': 'slate' } }, ...over,
});

/** A Plone site root: no Dublin Core dates at all, but still an editable page. */
const siteRoot = (over = {}) => ({
  '@type': 'Plone Site', modified: null, created: null,
  title: 'PretaGov', description: '', blocks: { a: { '@type': 'slate' } },
  blocks_layout: { items: ['a'] },
  // Ambient: these move without anyone editing this page.
  items: [{ '@id': '/about' }], items_total: 1, is_folderish: true,
  lock: { locked: false, stealable: true }, parent: {},
  '@id': 'https://api.example', '@components': {},
  ...over,
});

describe('the token a save is checked against', () => {
  it('is the modification date when the CMS keeps one', async () => {
    expect(await versionOf(dated())).toBe('2026-06-22T18:38:04');
  });

  it('falls back to a digest for a page the CMS does not date', async () => {
    const version = await versionOf(siteRoot());
    expect(version).toMatch(/^sha256:[0-9a-f]{16}$/);
  });

  it('is the same token for the same page read twice', async () => {
    // Two reads that changed nothing must not read as a conflict.
    expect(await versionOf(siteRoot())).toBe(await versionOf(siteRoot()));
  });

  it('does not depend on the order keys arrive in', async () => {
    const forwards = siteRoot();
    const backwards = Object.fromEntries(Object.entries(forwards).reverse());
    expect(await versionOf(backwards)).toBe(await versionOf(forwards));
  });

  it('changes when the page changes', async () => {
    const edited = siteRoot({ blocks: { a: { '@type': 'slate', value: 'new' } } });
    expect(await versionOf(edited)).not.toBe(await versionOf(siteRoot()));
  });

  it('covers every field, including ones no one here has thought of', async () => {
    // The point of hashing the whole payload: a type's own fields, and any
    // field added later, are covered without a list to keep up to date.
    const withCustom = siteRoot({ someFieldAddedLater: 'x' });
    expect(await versionOf(withCustom)).not.toBe(await versionOf(siteRoot()));
  });

  it('ignores what the page contains, not what it is', async () => {
    // Adding a child page changes items/items_total on the FOLDER. That is not
    // an edit to this page, and must not refuse one.
    const gainedAChild = siteRoot({ items: [{ '@id': '/about' }, { '@id': '/new' }], items_total: 2 });
    expect(await versionOf(gainedAChild)).toBe(await versionOf(siteRoot()));
  });

  it('ignores the lock, which the editor itself takes', async () => {
    // get_page opens the editor, which locks the page. If the lock counted,
    // every edit would conflict with its own read.
    const locked = siteRoot({ lock: { locked: true, creator: 'ann', stealable: true } });
    expect(await versionOf(locked)).toBe(await versionOf(siteRoot()));
  });

  it('ignores image_scales, which the API computes on every read', async () => {
    // Derived, never stored. A scale generated between two reads would
    // otherwise read as someone having edited the page.
    const scaled = siteRoot({
      blocks: { a: { '@type': 'slate' }, img: { '@type': 'image', image_scales: { preview: [{ width: 400 }] } } },
    });
    const bare = siteRoot({ blocks: { a: { '@type': 'slate' }, img: { '@type': 'image' } } });
    expect(await versionOf(scaled)).toBe(await versionOf(bare));
  });

  it('ignores the addressing the API wraps every answer in', async () => {
    const elsewhere = siteRoot({ '@id': 'https://other.example', '@components': { workflow: {} } });
    expect(await versionOf(elsewhere)).toBe(await versionOf(siteRoot()));
  });
});
