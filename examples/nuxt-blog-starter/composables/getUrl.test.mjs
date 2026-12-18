/**
 * The address a link holds, as the page is drawn.
 *
 * Plone answers with its own address in every link it resolves (a stored
 * `resolveuid/<uid>` comes back as `https://<backend>/path`), so a frontend
 * served somewhere else — every frontend — has to take that off, or a visitor
 * clicking a link leaves the site for the backend.
 */
import { afterEach, describe, expect, it } from 'vitest';

import getUrl from './getUrl.js';

const BACKEND = 'https://api.example.org';
globalThis.useRuntimeConfig = () => ({ public: { backendBaseUrl: BACKEND } });
afterEach(() => { globalThis.useRuntimeConfig = () => ({ public: { backendBaseUrl: BACKEND } }); });

describe('getUrl', () => {
  it('takes the backend off a link to a page on the site', () => {
    expect(getUrl(`${BACKEND}/features`)).toBe('/features');
    expect(getUrl({ '@id': `${BACKEND}/features` })).toBe('/features');
    // What a slate link stores, and what the editor writes into one. Left
    // whole, every link in a page's text led to the backend (inka.sh, 2026-12-11).
    expect(getUrl({ url: `${BACKEND}/features` })).toBe('/features');
    expect(getUrl([{ url: `${BACKEND}/features` }])).toBe('/features');
  });

  it('leaves an address that is not the backend alone', () => {
    for (const link of ['https://plone.org/', '/features', 'mailto:someone@example.org', '#section']) {
      expect(getUrl(link)).toBe(link);
      expect(getUrl({ url: link })).toBe(link);
      expect(getUrl({ '@id': link })).toBe(link);
    }
  });

  it('is no link at all when there is nothing to link to', () => {
    expect(getUrl(undefined)).toBe('#');
    expect(getUrl('')).toBe('#');
  });
});
