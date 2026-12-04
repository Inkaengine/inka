/**
 * On a multilingual site, a shortcuts strip offers the values the page's
 * language uses: the catalog is asked for that language's items and the
 * language-neutral ones (indexed as ''), as ploneFetchItems asks. A value only
 * English items carry would find nothing on a Vietnamese search page.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { searchShortcutsFetcher } from './index.js';

const ANY = 'plone.app.querystring.operation.selection.any';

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
      json: async () => ({
        items: [{ '@id': 'http://api/vi/a', Subject: ['suc-khoe'] }],
        items_total: 1,
        subjects: ['suc-khoe'],
      }),
    };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const page = { start: 0, size: 10 };
const block = { searchUrl: [{ '@id': '/vi/tim-kiem' }] };

const catalogQuery = () => {
  const searches = calls.filter((c) => c.method === 'POST');
  expect(searches).toHaveLength(1);
  return searches[0].body.query;
};

describe('searchShortcutsFetcher: the page language', () => {
  test("asks the catalog for the page's language and the neutral items", async () => {
    await searchShortcutsFetcher({
      apiUrl: 'http://api',
      contextPath: '/vi/tin-tuc',
      language: 'vi',
    })(block, page);
    expect(catalogQuery()).toContainEqual({
      i: 'Language',
      o: ANY,
      v: ['vi', ''],
    });
  });

  test('still asks for the whole site', async () => {
    await searchShortcutsFetcher({
      apiUrl: 'http://api',
      contextPath: '/vi/tin-tuc',
      language: 'vi',
    })(block, page);
    expect(catalogQuery()).toContainEqual({
      i: 'path',
      o: 'plone.app.querystring.operation.string.absolutePath',
      v: '/',
    });
  });

  test('without a language, the query is unchanged', async () => {
    await searchShortcutsFetcher({
      apiUrl: 'http://api',
      contextPath: '/vi/tin-tuc',
    })(block, page);
    expect(catalogQuery().some((c) => c.i === 'Language')).toBe(false);
  });

  test("the page's own values are read from the page, with no search", async () => {
    await searchShortcutsFetcher({
      apiUrl: 'http://api',
      contextPath: '/vi/tin-tuc',
      language: 'vi',
    })({ ...block, pageField: 'subjects' }, page);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });
});
