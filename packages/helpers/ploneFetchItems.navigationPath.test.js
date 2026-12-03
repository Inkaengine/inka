/**
 * "Navigation path" (`string.path`) is read from the navigation root of the
 * page asked from (plone.app.querystring's `_navigationPath`). ploneFetchItems
 * asks from the site root, whose navigation root is the site, so it resolves
 * the location for the page itself, from the `navigationRoot` the frontend
 * passes: on a multilingual site, the page's language folder.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { ploneFetchItems } from './index.js';

const ANY = 'plone.app.querystring.operation.selection.any';
const NAVIGATION = 'plone.app.querystring.operation.string.path';
const ABSOLUTE = 'plone.app.querystring.operation.string.absolutePath';

let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    return {
      ok: true,
      status: 200,
      json: async () => ({ items: [], items_total: 0 }),
    };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const listing = (location) => ({
  querystring: {
    query: [
      { i: 'portal_type', o: ANY, v: ['News Item'] },
      { i: 'path', o: NAVIGATION, v: location },
    ],
    sort_on: 'effective',
  },
});

const sentPaths = async (options, location) => {
  await ploneFetchItems({
    apiUrl: 'http://api',
    contextPath: '/vi/about',
    ...options,
  })(listing(location), { start: 0, size: 10 });
  const searches = calls.filter((c) => c.method === 'POST');
  expect(searches).toHaveLength(1);
  return searches[0].body.query.filter((c) => c.i === 'path');
};

describe('ploneFetchItems: a navigation path', () => {
  test.each([
    ['a folder', '/news', '/vi/news'],
    ['the navigation root itself', '/', '/vi'],
    ['a depth', '/news::1', '/vi/news::1'],
    ['a path already under the root', '/vi/news', '/vi/news'],
    ['a folder by its UID', 'abc123', 'abc123'],
  ])('%s is read from the navigation root', async (_, location, resolved) => {
    expect(await sentPaths({ navigationRoot: '/vi' }, location)).toEqual([
      { i: 'path', o: ABSOLUTE, v: resolved },
    ]);
  });

  test('without a navigation root, it is read from the site root', async () => {
    expect(await sentPaths({}, '/news')).toEqual([
      { i: 'path', o: ABSOLUTE, v: '/news' },
    ]);
  });
});

describe('ploneFetchItems: a navigation path, with the rest of the location', () => {
  const fetchFor = (location, options = {}) =>
    ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/vi/about',
      navigationRoot: '/vi',
      ...options,
    })(listing(location), { start: 0, size: 10 });
  const posted = () =>
    calls
      .filter((c) => c.method === 'POST')
      .map((c) => c.body.query.find((q) => q.i === 'path'));

  test('a navigation root given with a trailing slash', async () => {
    await fetchFor('/news', { navigationRoot: '/vi/' });
    expect(posted()).toEqual([{ i: 'path', o: ABSOLUTE, v: '/vi/news' }]);
  });

  test('a folder left out ("/news/*") is the one under the navigation root', async () => {
    await fetchFor('/news/*');
    // The folder's UID is looked up to leave it out, then the search.
    expect(posted()).toEqual([
      { i: 'path', o: ABSOLUTE, v: '/vi/news::0' },
      { i: 'path', o: ABSOLUTE, v: '/vi/news' },
    ]);
  });

  test('a folder put first ("/news/::1") is the one under the navigation root', async () => {
    await fetchFor('/news/::1');
    expect(posted()).toEqual([
      { i: 'path', o: ABSOLUTE, v: '/vi/news::0' },
      { i: 'path', o: ABSOLUTE, v: '/vi/news::1' },
    ]);
  });

  test.each([
    ['an absolute path', ABSOLUTE, '/news', '/news'],
    [
      'a relative path',
      'plone.app.querystring.operation.string.relativePath',
      '../news',
      '/vi/news',
    ],
  ])('%s is not read from the navigation root', async (_, o, v, resolved) => {
    await ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/vi/about',
      navigationRoot: '/vi',
    })(
      {
        querystring: {
          query: [{ i: 'path', o, v }],
          sort_on: 'effective',
        },
      },
      { start: 0, size: 10 },
    );
    expect(posted()).toEqual([{ i: 'path', o: ABSOLUTE, v: resolved }]);
  });
});
