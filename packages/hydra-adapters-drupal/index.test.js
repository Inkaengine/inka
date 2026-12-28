import { DrupalAdapter } from './index.js';

describe('DrupalAdapter.fetchAll', () => {
  it('goes on past a page Drupal left short', async () => {
    // 120 pages, of which this person may not see every tenth. Drupal cuts a
    // page of 50 first, and takes those out of it after.
    const all = Array.from({ length: 120 }, (_, i) => i);
    const adapter = new DrupalAdapter({ cmsBaseUrl: 'http://drupal.test' });
    adapter.fetchJson = async (route, { params }) => {
      const asked = new URLSearchParams(params);
      const from = Number(asked.get('page[offset]'));
      const to = from + Number(asked.get('page[limit]'));
      return {
        data: all
          .slice(from, to)
          .filter((i) => i % 10)
          .map((i) => ({ type: 'node--page', id: String(i), attributes: {} })),
        links: to < all.length ? { next: { href: 'x' } } : {},
      };
    };
    const got = await adapter.fetchAll('/jsonapi/node/page');
    expect(got.map((node) => Number(node.id))).toEqual(
      all.filter((i) => i % 10),
    );
  });
});
