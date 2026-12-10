/**
 * On a multilingual site, a listing or search keeps to the page's language:
 * the frontend passes the page's `language`, and the search asks for that
 * language's items and the language-neutral ones (shared assets, items left at
 * the site root), which Plone indexes under ''. The language is applied when
 * the listing is fetched, never saved into the block.
 *
 * Without a language, the query is what it was. A Language criterion the
 * block or a search facet sets itself wins. A folder-contents listing is
 * already inside the page's language folder, so it stays a GET of the folder.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { ploneFetchItems } from './index.js';

const ANY = 'plone.app.querystring.operation.selection.any';
const RELATIVE = 'plone.app.querystring.operation.string.relativePath';
const ABSOLUTE = 'plone.app.querystring.operation.string.absolutePath';

// Each path's translations, as GET <path>/@translations lists them: the other
// languages' items.
const TRANSLATIONS = {
  '/en/news': [
    { '@id': 'http://api/fr/actualites', language: 'fr' },
    { '@id': 'http://api/vi/tin-tuc', language: 'vi' },
  ],
  '/en/events': [{ '@id': 'http://api/vi/su-kien', language: 'vi' }],
};

let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    const translations = url.match(/^http:\/\/api(.*)\/\+\+api\+\+\/@translations$/);
    if (translations) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          '@id': url,
          items: TRANSLATIONS[translations[1]] ?? [],
        }),
      };
    }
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

const fetcher = (options = {}) =>
  ploneFetchItems({ apiUrl: 'http://api', contextPath: '/vi/news', ...options });

const NEWS = {
  query: [
    { i: 'portal_type', o: ANY, v: ['News Item'] },
    { i: 'path', o: ABSOLUTE, v: '/' },
  ],
  sort_on: 'effective',
};

const sentQuery = () => {
  expect(calls).toHaveLength(1);
  expect(calls[0].method).toBe('POST');
  return calls[0].body.query;
};
const languageCriteria = (query) => query.filter((c) => c.i === 'Language');

describe('ploneFetchItems: the page language', () => {
  test("asks for the page's language and the language-neutral items", async () => {
    await fetcher({ language: 'vi' })({ querystring: NEWS }, { start: 0, size: 10 });
    expect(languageCriteria(sentQuery())).toEqual([
      { i: 'Language', o: ANY, v: ['vi', ''] },
    ]);
  });

  test("keeps the listing's own criteria", async () => {
    await fetcher({ language: 'vi' })({ querystring: NEWS }, { start: 0, size: 10 });
    const query = sentQuery();
    for (const criterion of NEWS.query) expect(query).toContainEqual(criterion);
  });

  test('without a language, the query is unchanged', async () => {
    await fetcher()({ querystring: NEWS }, { start: 0, size: 10 });
    expect(languageCriteria(sentQuery())).toEqual([]);
  });

  test('applies to a search block, with its text and facets', async () => {
    await fetcher({
      language: 'vi',
      extraCriteria: {
        SearchableText: 'report',
        criteria: [{ i: 'Subject', o: ANY, v: ['health'] }],
      },
    })({ querystring: NEWS }, { start: 0, size: 10 });
    const query = sentQuery();
    expect(languageCriteria(query)).toEqual([
      { i: 'Language', o: ANY, v: ['vi', ''] },
    ]);
    expect(query.some((c) => c.i === 'SearchableText')).toBe(true);
    expect(query).toContainEqual({ i: 'Subject', o: ANY, v: ['health'] });
  });

  test("the block's own Language criterion wins", async () => {
    const everyLanguage = {
      ...NEWS,
      query: [...NEWS.query, { i: 'Language', o: ANY, v: ['en'] }],
    };
    await fetcher({ language: 'vi' })(
      { querystring: everyLanguage },
      { start: 0, size: 10 },
    );
    expect(languageCriteria(sentQuery())).toEqual([
      { i: 'Language', o: ANY, v: ['en'] },
    ]);
  });

  test("a search block's Language facet wins", async () => {
    await fetcher({
      language: 'vi',
      extraCriteria: { criteria: [{ i: 'Language', o: ANY, v: ['en'] }] },
    })({ querystring: NEWS }, { start: 0, size: 10 });
    expect(languageCriteria(sentQuery())).toEqual([
      { i: 'Language', o: ANY, v: ['en'] },
    ]);
  });

  test('a folder-contents listing is still a GET of the folder', async () => {
    await fetcher({ language: 'vi' })(
      {
        querystring: {
          query: [{ i: 'path', o: RELATIVE, v: '.::1' }],
          sort_on: 'getObjPositionInParent',
        },
      },
      { start: 0, size: 10 },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('GET');
    expect(new URL(calls[0].url).pathname).toBe('/vi/news/++api++');
  });
});

/**
 * A translation's blocks are copied from the English page, so an absolute
 * location in one still names the English folder (`/en/news`), where the
 * page's language has nothing to find. It is read as that folder's
 * translation in the page's language, when there is one.
 */
describe('ploneFetchItems: an absolute location in a translated page', () => {
  const frenchPage = (options = {}) =>
    ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/fr/a-propos',
      language: 'fr',
      navigationRoot: '/fr',
      ...options,
    });
  const at = (location) => ({
    querystring: {
      query: [
        { i: 'portal_type', o: ANY, v: ['News Item'] },
        { i: 'path', o: ABSOLUTE, v: location },
      ],
      sort_on: 'effective',
    },
  });
  const searches = () => calls.filter((c) => c.method === 'POST');
  const lookups = () => calls.filter((c) => c.url.endsWith('/@translations'));
  const sentPaths = () => {
    expect(searches()).toHaveLength(1);
    return searches()[0].body.query.filter((c) => c.i === 'path');
  };

  test("names the folder's translation in the page's language", async () => {
    await frenchPage()(at('/en/news'), { start: 0, size: 10 });
    expect(lookups().map((c) => c.url)).toEqual([
      'http://api/en/news/++api++/@translations',
    ]);
    expect(sentPaths()).toEqual([
      { i: 'path', o: ABSOLUTE, v: '/fr/actualites' },
    ]);
  });

  test('keeps its depth', async () => {
    await frenchPage()(at('/en/news::1'), { start: 0, size: 10 });
    expect(sentPaths()).toEqual([
      { i: 'path', o: ABSOLUTE, v: '/fr/actualites::1' },
    ]);
  });

  test('with no translation in that language, names the folder as it is', async () => {
    await frenchPage()(at('/en/events'), { start: 0, size: 10 });
    expect(sentPaths()).toEqual([{ i: 'path', o: ABSOLUTE, v: '/en/events' }]);
  });

  test.each([
    ['inside the page’s own navigation root', '/fr/actualites'],
    ['the site root', '/'],
    ['a folder by its UID', 'abc123'],
  ])('%s is not looked up', async (_, location) => {
    await frenchPage()(at(location), { start: 0, size: 10 });
    expect(lookups()).toEqual([]);
  });

  test('without a language, nothing is looked up', async () => {
    await frenchPage({ language: undefined })(at('/en/news'), {
      start: 0,
      size: 10,
    });
    expect(lookups()).toEqual([]);
    expect(sentPaths()).toEqual([{ i: 'path', o: ABSOLUTE, v: '/en/news' }]);
  });
});

describe('ploneFetchItems: the page language, with the rest of the query', () => {
  test('a "same as this page" Language criterion wins', async () => {
    await ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/vi/news',
      language: 'vi',
      contextContent: {
        '@id': 'http://api/vi/news',
        UID: 'page-uid',
        language: { token: 'en', title: 'English' },
      },
    })(
      {
        querystring: {
          query: [
            ...NEWS.query,
            { i: 'Language', o: 'inka.operation.thisPage', v: '' },
          ],
          sort_on: 'effective',
        },
      },
      { start: 0, size: 10 },
    );
    expect(languageCriteria(sentQuery())).toEqual([
      { i: 'Language', o: ANY, v: ['en'] },
    ]);
  });

  test('the folder put first is asked for in the page language too', async () => {
    await fetcher({ language: 'vi' })(
      {
        querystring: {
          query: [{ i: 'path', o: ABSOLUTE, v: '/vi/news/::1' }],
          sort_on: 'effective',
        },
      },
      { start: 0, size: 10 },
    );
    const searches = calls.filter((c) => c.method === 'POST');
    expect(searches).toHaveLength(2);
    for (const { body } of searches) {
      expect(languageCriteria(body.query)).toEqual([
        { i: 'Language', o: ANY, v: ['vi', ''] },
      ]);
    }
  });
});

describe('ploneFetchItems: locations in a translated page, with the rest of the query', () => {
  const frenchPage = (options = {}) =>
    ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/fr/a-propos',
      language: 'fr',
      navigationRoot: '/fr',
      ...options,
    });
  const run = (fetchItems, query) =>
    fetchItems({ querystring: { query, sort_on: 'effective' } }, { start: 0, size: 10 });
  const postedPaths = () =>
    calls
      .filter((c) => c.method === 'POST')
      .map((c) => c.body.query.filter((q) => q.i === 'path'));
  const lookups = () => calls.filter((c) => c.url.endsWith('/@translations'));

  test('keeps its ending: the translated folder is put first', async () => {
    await run(frenchPage(), [{ i: 'path', o: ABSOLUTE, v: '/en/news/::1' }]);
    expect(postedPaths()).toEqual([
      [{ i: 'path', o: ABSOLUTE, v: '/fr/actualites::0' }],
      [{ i: 'path', o: ABSOLUTE, v: '/fr/actualites::1' }],
    ]);
  });

  test('each of several locations is looked up', async () => {
    await run(frenchPage(), [
      { i: 'path', o: ABSOLUTE, v: '/en/news' },
      { i: 'path', o: ABSOLUTE, v: '/en/events' },
    ]);
    expect(postedPaths()).toEqual([
      [
        { i: 'path', o: ABSOLUTE, v: '/fr/actualites' },
        { i: 'path', o: ABSOLUTE, v: '/en/events' },
      ],
    ]);
  });

  test('a navigation path is read from the page language folder, with no lookup', async () => {
    await run(frenchPage(), [
      {
        i: 'path',
        o: 'plone.app.querystring.operation.string.path',
        v: '/actualites',
      },
    ]);
    expect(lookups()).toEqual([]);
    expect(postedPaths()).toEqual([
      [{ i: 'path', o: ABSOLUTE, v: '/fr/actualites' }],
    ]);
  });

  test('a relative path is not looked up', async () => {
    await run(frenchPage(), [{ i: 'path', o: RELATIVE, v: '../actualites' }]);
    expect(lookups()).toEqual([]);
  });

  test('on a site with a path of its own, the translation is a site path', async () => {
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body) : undefined,
      });
      const items = url.endsWith('/@translations')
        ? [{ '@id': 'http://host/Plone/fr/actualites', language: 'fr' }]
        : [];
      return { ok: true, status: 200, json: async () => ({ items, items_total: 0 }) };
    });
    await run(frenchPage({ apiUrl: 'http://host/Plone' }), [
      { i: 'path', o: ABSOLUTE, v: '/en/news' },
    ]);
    expect(lookups().map((c) => c.url)).toEqual([
      'http://host/Plone/en/news/++api++/@translations',
    ]);
    expect(postedPaths()).toEqual([
      [{ i: 'path', o: ABSOLUTE, v: '/fr/actualites' }],
    ]);
  });

  const answering = (status) => {
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body) : undefined,
      });
      if (url.endsWith('/@translations')) {
        return { ok: false, status, json: async () => ({ message: 'no' }) };
      }
      return { ok: true, status: 200, json: async () => ({ items: [], items_total: 0 }) };
    });
  };

  test('a folder that is gone (404) is searched as it is, and finds nothing', async () => {
    answering(404);
    await run(frenchPage(), [{ i: 'path', o: ABSOLUTE, v: '/en/gone' }]);
    expect(postedPaths()).toEqual([[{ i: 'path', o: ABSOLUTE, v: '/en/gone' }]]);
  });

  test('any other failed lookup is an error, naming the folder', async () => {
    answering(500);
    await expect(
      run(frenchPage(), [{ i: 'path', o: ABSOLUTE, v: '/en/news' }]),
    ).rejects.toThrow(/\/en\/news.*500/);
  });
});
