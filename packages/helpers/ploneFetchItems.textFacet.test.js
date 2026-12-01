import { ploneFetchItems } from './index.js';

// A listing's facets are placed by the kind of index each is on, which the
// site's @querystring lists: ploneFetchItems passes its `indexes` to the body.
let bodies;
beforeEach(() => {
  bodies = [];
  globalThis.fetch = vi.fn(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ items: [], items_total: 0 }) };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const P = 'plone.app.querystring.operation.';
const indexes = {
  portal_type: { operations: [`${P}selection.any`, `${P}selection.none`] },
  Title: { operations: [`${P}string.contains`] },
};
const block = { '@type': 'listing', querystring: { query: [{ i: 'portal_type', o: `${P}selection.any`, v: ['Document'] }] } };

describe('ploneFetchItems: a facet on a text index', () => {
  test('searches its words, as one string', async () => {
    const fetchItems = ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/blog',
      extraCriteria: { 'facet.Title': ['annual report'] },
      indexes,
    });
    await fetchItems(block, { start: 0, size: 10 });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].query).toContainEqual({ i: 'Title', o: `${P}string.contains`, v: 'annual report' });
  });

  test('without the indexes, fails naming the facet', async () => {
    const fetchItems = ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/blog',
      extraCriteria: { 'facet.Title': ['annual report'] },
    });
    await expect(fetchItems(block, { start: 0, size: 10 })).rejects.toThrow(/facet\.Title/);
    expect(bodies).toEqual([]);
  });
});
