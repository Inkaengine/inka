/**
 * HTML search text (SEARCHABLE_TEXT_FORMAT=html) on a multilingual site: the
 * same page in each language root folder and one outside them, each saved
 * through the editor's own function. A search with `Language` finds the
 * words only in that language's page (and '' only the language-neutral one),
 * a search without it finds every one, and the markup finds none. Each page
 * holds the shared case real Plone is held to (search-text-cases.json).
 */
import { searchTextOptions, withSearchableText } from '@volto-hydra/helpers/searchableText.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const CASES = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../tests-playwright/fixtures/search-text-cases.json'), 'utf8'));
// What the HTML holds besides words: its tags, and the attributes that mark each field.
const MARKUP = ['div', 'data', 'field', 'format', 'slate', 'translate', 'span'];
const LANGUAGES = ['en', 'de'];
const PAGES = ['/en/searched', '/de/searched', '/searched'];

function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-searchable-html-multilingual-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'searchhtmlml-root-0001', id: 'Plone', title: 'Site' });
  const options = searchTextOptions(CASES.schemas, { formatMessage: (m) => m?.defaultMessage || '' }, CASES.page, { format: 'html' });
  PAGES.forEach((pagePath, n) => {
    const language = pagePath.split('/')[1] === 'searched' ? '' : pagePath.split('/')[1];
    if (language) {
      item(language, {
        '@id': `/${language}`, '@type': 'LRF', UID: `searchhtmlml-lrf-${language}`, id: language,
        title: language, language, review_state: 'published',
      });
    }
    item(pagePath.slice(1), withSearchableText(
      { ...CASES.page, '@id': pagePath, UID: `searchhtmlml-page-000${n}`, language, review_state: 'published' },
      options,
    ));
  });
  return content;
}

process.env.CONTENT_MOUNTS = `/:${distribution()}`;
process.env.SEARCHABLE_TEXT_FORMAT = 'html';
const { app, ready } = await import('./mock-plone-api.js');

let server;
let baseUrl;
let token;
before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
  const login = await fetch(`${baseUrl}/@login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'admin' }),
  });
  ({ token } = await login.json());
  const features = await fetch(`${baseUrl}/@mock-site-features`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ multilingual: true, languages: LANGUAGES }),
  });
  assert.equal(features.status, 200);
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

/** The paths a search finds; `language` undefined leaves `Language` out. */
async function found(text, language) {
  const query = new URLSearchParams({ SearchableText: text });
  if (language !== undefined) query.set('Language', language);
  const res = await fetch(`${baseUrl}/@search?${query}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()).items.map((i) => new URL(i['@id']).pathname).sort();
}

describe('SearchableText written as HTML, on a multilingual site', () => {
  it('finds the words in every language when the search names none', async () => {
    for (const word of CASES.found) assert.deepEqual(await found(word), [...PAGES].sort(), word);
  });

  it("finds them only in the language's own page when the search names one", async () => {
    for (const language of LANGUAGES) {
      for (const word of CASES.found) assert.deepEqual(await found(word, language), [`/${language}/searched`], `${word} in ${language}`);
    }
    for (const word of CASES.found) assert.deepEqual(await found(word, ''), ['/searched'], `${word}, language neutral`);
  });

  it('does not find what real Plone does not, nor the markup, in any language', async () => {
    for (const language of [undefined, ...LANGUAGES, '']) {
      for (const word of [...CASES.notFound, ...MARKUP]) assert.deepEqual(await found(word, language), [], `${word} in ${language ?? 'all'}`);
    }
  });
});
