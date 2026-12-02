/**
 * Full-text search when the frontend writes search text as HTML
 * (`searchableTextFormat: 'html'`, SEARCHABLE_TEXT_FORMAT=html for the mock): a
 * page is found by the same words as with plain text, and not by the markup that
 * marks each field. The page is the shared case real Plone is held to
 * (search-text-cases.json), saved through the editor's own function.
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

function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-searchable-html-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'searchhtml-root-0001', id: 'Plone', title: 'Site' });
  const page = withSearchableText(
    { ...CASES.page, '@id': '/searched', UID: 'searchhtml-case-0001', review_state: 'published' },
    searchTextOptions(CASES.schemas, { formatMessage: (m) => m?.defaultMessage || '' }, CASES.page, { format: 'html' }),
  );
  item('searched', page);
  return { content, page };
}

const { content, page } = distribution();
process.env.CONTENT_MOUNTS = `/:${content}`;
process.env.SEARCHABLE_TEXT_FORMAT = 'html';
const { app, ready } = await import('./mock-plone-api.js');

let server;
let baseUrl;
before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function found(text) {
  const login = await fetch(`${baseUrl}/@login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ login: 'admin', password: 'admin' }),
  });
  const { token } = await login.json();
  const res = await fetch(`${baseUrl}/@search?SearchableText=${encodeURIComponent(text)}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  assert.equal(res.status, 200);
  return (await res.json()).items.map((i) => new URL(i['@id']).pathname).sort();
}

describe('SearchableText written as HTML', () => {
  it('the case page holds HTML search text', () => {
    const texts = JSON.stringify(page.blocks);
    assert.match(texts, /data-field=/);
  });

  it('finds what real Plone finds, and not what it does not', async () => {
    for (const word of CASES.found) assert.deepEqual(await found(word), ['/searched'], word);
    for (const word of CASES.notFound) assert.deepEqual(await found(word), [], word);
  });

  it('is not found by its markup', async () => {
    for (const word of MARKUP) assert.deepEqual(await found(word), [], word);
  });
});
