/**
 * A fetch can be cancelled: the `signal` given with a call reaches every
 * request that call makes, so a lookup someone has typed over, or a listing
 * page left behind, stops on the network rather than being answered and
 * thrown away.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

import { THIS_PAGE, ploneFetchItems } from './index.js';

const ANY = 'plone.app.querystring.operation.selection.any';
const ABSOLUTE = 'plone.app.querystring.operation.string.absolutePath';
const RELATIVE = 'plone.app.querystring.operation.string.relativePath';

let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), signal: init.signal });
    const json = (body) => ({ ok: true, status: 200, json: async () => body });
    if (String(url).includes('@translations')) {
      return json({ items: [{ '@id': 'http://api/fr/actualites', language: 'fr' }] });
    }
    if (String(url).endsWith('@querystring-search')) {
      return json({ items: [{ '@id': 'http://api/fr/x', UID: 'folder-uid' }], items_total: 1 });
    }
    return json({ '@id': 'http://api/fr/page', UID: 'page-uid', subjects: ['budget'], items: [], items_total: 0 });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const fetchWith = (query, signal, options = {}) =>
  ploneFetchItems({ apiUrl: 'http://api', contextPath: '/fr/page', language: 'fr', navigationRoot: '/fr', ...options })(
    { querystring: { query, sort_on: 'effective' } },
    { start: 0, size: 10, signal },
  );

describe('ploneFetchItems: a signal given with the call', () => {
  test('reaches the search', async () => {
    const { signal } = new AbortController();
    await fetchWith([{ i: 'portal_type', o: ANY, v: ['News Item'] }], signal);
    expect(calls).toHaveLength(1);
    expect(calls[0].signal).toBe(signal);
  });

  test("reaches every request: a location's translation, the page read, the folder left out", async () => {
    const { signal } = new AbortController();
    await fetchWith(
      [
        { i: 'Subject', o: THIS_PAGE },
        { i: 'path', o: ABSOLUTE, v: '/en/news' },
        { i: 'path', o: RELATIVE, v: '.' },
      ],
      signal,
    );
    expect(calls.length).toBeGreaterThan(2);
    for (const call of calls) expect(call.signal, call.url).toBe(signal);
  });

  test("reaches a folder's contents, read from the content endpoint", async () => {
    const { signal } = new AbortController();
    await ploneFetchItems({ apiUrl: 'http://api', contextPath: '/fr/page' })(
      { querystring: { query: [], sort_on: 'getObjPositionInParent', sort_order: 'ascending' } },
      { start: 0, size: 10, signal },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].signal).toBe(signal);
  });

  test('a cancelled call rejects with the AbortError, as fetch does', async () => {
    const controller = new AbortController();
    globalThis.fetch = vi.fn(async (_url, init = {}) => {
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      return { ok: true, status: 200, json: async () => ({ items: [], items_total: 0 }) };
    });
    controller.abort();
    await expect(fetchWith([{ i: 'portal_type', o: ANY, v: ['News Item'] }], controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test('without one, no signal is passed', async () => {
    await fetchWith([{ i: 'portal_type', o: ANY, v: ['News Item'] }], undefined);
    expect(calls[0].signal).toBeUndefined();
  });
});
