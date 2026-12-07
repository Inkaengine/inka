/**
 * "Any language": a Language criterion with no value of its own, for a
 * listing that lists across languages on a page that would otherwise keep to
 * its own (an "information in other languages" page). The fetcher sends no
 * Language criterion at all, which is how Plone lists every language and the
 * items in none; nothing is saved that a new language would make stale.
 * `Language=all` isn't special in Plone 6: it finds nothing.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { ANY_LANGUAGE, THIS_PAGE, ploneFetchItems, withThisPageOperation } from './index.js';

const ANY = 'plone.app.querystring.operation.selection.any';
const NEWS = { i: 'portal_type', o: ANY, v: ['News Item'] };
const ABSOLUTE = 'plone.app.querystring.operation.string.absolutePath';
const NAVIGATION = 'plone.app.querystring.operation.string.path';

let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    if (String(url).includes('@translations')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [{ '@id': 'http://api/fr/actualites', language: 'fr' }] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ items: [], items_total: 0 }) };
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const listing = (query) => ({ querystring: { query, sort_on: 'effective' } });
const sent = async (query, options = {}) => {
  await ploneFetchItems({
    apiUrl: 'http://api',
    contextPath: '/fr/autres-langues',
    language: 'fr',
    navigationRoot: '/fr',
    ...options,
  })(listing(query), { start: 0, size: 10 });
  const searches = calls.filter((c) => c.method === 'POST');
  expect(searches).toHaveLength(1);
  return searches[0].body.query;
};

describe('ploneFetchItems: "any language"', () => {
  test("on a page with a language, lists every language: no Language criterion, the page's left out", async () => {
    const query = await sent([NEWS, { i: 'Language', o: ANY_LANGUAGE }]);
    expect(query.filter((c) => c.i === 'Language')).toEqual([]);
    expect(query).toContainEqual(NEWS);
  });

  test('without a page language, it is still never sent to Plone', async () => {
    const query = await sent([NEWS, { i: 'Language', o: ANY_LANGUAGE }], { language: undefined, navigationRoot: undefined });
    expect(query.some((c) => c.o === ANY_LANGUAGE)).toBe(false);
    expect(query.filter((c) => c.i === 'Language')).toEqual([]);
  });

  test('a location of the whole site lists every language folder', async () => {
    const query = await sent([NEWS, { i: 'Language', o: ANY_LANGUAGE }, { i: 'path', o: ABSOLUTE, v: '/' }]);
    expect(query.filter((c) => c.i === 'path')).toEqual([{ i: 'path', o: ABSOLUTE, v: '/' }]);
  });

  test('an absolute location is used as given, not read as its translation', async () => {
    // Listing across languages, a location in another language's folder is
    // what the editor chose.
    const query = await sent([NEWS, { i: 'Language', o: ANY_LANGUAGE }, { i: 'path', o: ABSOLUTE, v: '/en/news' }]);
    expect(query.filter((c) => c.i === 'path')).toEqual([{ i: 'path', o: ABSOLUTE, v: '/en/news' }]);
    expect(calls.some((c) => String(c.url).includes('@translations'))).toBe(false);
  });

  test("a navigation path is still read from the page's navigation root, as Plone reads it", async () => {
    const query = await sent([NEWS, { i: 'Language', o: ANY_LANGUAGE }, { i: 'path', o: NAVIGATION, v: '/news' }]);
    expect(query.filter((c) => c.i === 'path')).toEqual([{ i: 'path', o: ABSOLUTE, v: '/fr/news' }]);
  });

  test('a search facet on Language still narrows it', async () => {
    await ploneFetchItems({
      apiUrl: 'http://api',
      contextPath: '/fr/autres-langues',
      language: 'fr',
      navigationRoot: '/fr',
      extraCriteria: { criteria: [{ i: 'Language', o: ANY, v: ['vi'] }] },
    })(listing([NEWS, { i: 'Language', o: ANY_LANGUAGE }]), { start: 0, size: 10 });
    const query = calls.find((c) => c.method === 'POST').body.query;
    expect(query.filter((c) => c.i === 'Language')).toEqual([{ i: 'Language', o: ANY, v: ['vi'] }]);
  });
});

describe('withThisPageOperation: the admin offers "any language"', () => {
  const indexes = {
    Language: {
      title: 'Language',
      operations: [ANY],
      operators: { [ANY]: { title: 'Matches any of', widget: 'MultipleSelectionWidget' } },
    },
    Subject: {
      title: 'Tag',
      operations: [ANY],
      operators: { [ANY]: { title: 'Matches any of', widget: 'MultipleSelectionWidget' } },
    },
  };

  test('on the Language index, after "same as this page", with no value to enter', () => {
    const out = withThisPageOperation(indexes);
    expect(out.Language.operations).toEqual([ANY, THIS_PAGE, ANY_LANGUAGE]);
    expect(out.Language.operators[ANY_LANGUAGE]).toEqual({ title: 'Any language', widget: null });
  });

  test('on no other index', () => {
    const out = withThisPageOperation(indexes);
    expect(out.Subject.operations).toEqual([ANY, THIS_PAGE]);
  });
});
