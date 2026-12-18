/**
 * A page in no language is served with none, on any multilingual site.
 *
 * plone.app.multilingual leaves what stays at the site root, beside the
 * language root folders, in no language (''), and plone.restapi serves it
 * that way. The mock does too, on a site a session made multilingual
 * (/@mock-site-features). But a site configured with more than one language
 * (MOCK_SITE_LANGUAGES), which its @site reported as multilingual, served the
 * same page in the default language: a frontend's language switch then marked
 * English as the language of a page in none.
 *
 * A site is multilingual when plone.app.multilingual is installed, which a
 * whole site says with MOCK_SITE_MULTILINGUAL=1. Listing languages doesn't
 * make it so: a single-language site lists them for a translation widget.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { mintToken } from './mock-tokens.js';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** /en and /de, a page in each, and /shared at the root, in no language. */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-language-neutral-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'ln-root-0001', id: 'Plone', title: 'Site' });
  for (const [lang, title] of [['en', 'English'], ['de', 'Deutsch']]) {
    item(`lrf-${lang}`, {
      '@id': `/${lang}`, '@type': 'LRF', UID: `ln-lrf-${lang}-0001`, id: lang, title,
      language: lang, is_folderish: true, review_state: 'published',
    });
  }
  item('en-about', {
    '@id': '/en/about', '@type': 'Document', UID: 'ln-en-about-0001', id: 'about', title: 'About',
    language: 'en', review_state: 'published',
  });
  // Set to no language inside a language folder, as an editor can (and as
  // #670's language-neutral PDFs are), and one given no language at all.
  item('en-fact-sheet', {
    '@id': '/en/fact-sheet', '@type': 'Document', UID: 'ln-en-fact-0001', id: 'fact-sheet', title: 'Fact sheet',
    language: '', review_state: 'published',
  });
  item('en-unset', {
    '@id': '/en/unset', '@type': 'Document', UID: 'ln-en-unset-0001', id: 'unset', title: 'Unset',
    review_state: 'published',
  });
  item('shared', {
    '@id': '/shared', '@type': 'Document', UID: 'ln-shared-0001', id: 'shared', title: 'Shared',
    language: '', review_state: 'published',
  });
  return content;
}

/**
 * The `language` of each of `paths`, as the mock serves it. `optIn` makes the
 * site multilingual for the reader's session first, as a test does.
 */
function languages(paths, { env = {}, optIn = false, searches = [] } = {}) {
  const content = distribution();
  const token = mintToken('editor');
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const base = 'http://localhost:' + srv.address().port;
        const headers = { Accept: 'application/json', Authorization: 'Bearer ${token}' };
        if (${optIn}) {
          await fetch(base + '/@mock-site-features', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ multilingual: true, languages: ['en', 'de'] }),
          });
        }
        const out = {};
        for (const p of ${JSON.stringify(paths)}) {
          const res = await fetch(base + '/++api++' + p, { headers });
          out[p] = (await res.json()).language;
        }
        for (const q of ${JSON.stringify(searches)}) {
          const found = await (await fetch(base + '/++api++/@search?' + q, { headers })).json();
          out['@search?' + q] = (found.items || []).map((i) => new URL(i['@id']).pathname).sort();
        }
        const site = await (await fetch(base + '/++api++/@site', { headers })).json();
        out['@site multilingual'] = site.features?.multilingual;
        console.log('RESULT ' + JSON.stringify(out));
        process.exit(0);
      });`],
    {
      env: { ...process.env, CONTENT_MOUNTS: `/:${content}`, PORT: '0', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000));
  return JSON.parse(line.slice(7));
}

const token = (language) => (language && typeof language === 'object' ? language.token : language);

describe('mock API: a page in no language on a multilingual site', () => {
  it('has none on a site a session made multilingual', () => {
    const got = languages(['/shared', '/en/about'], { optIn: true });
    assert.equal(got['@site multilingual'], true);
    assert.equal(token(got['/shared']), '');
    assert.equal(token(got['/en/about']), 'en');
  });

  it('has none on a site with plone.app.multilingual installed', () => {
    const got = languages(['/shared', '/en/about'], {
      env: { MOCK_SITE_MULTILINGUAL: '1', MOCK_SITE_LANGUAGES: 'en,de', MOCK_SITE_DEFAULT_LANGUAGE: 'en' },
    });
    assert.equal(got['@site multilingual'], true);
    assert.equal(token(got['/shared']), '');
    assert.equal(token(got['/en/about']), 'en');
  });
});

/**
 * Inside a language folder, plone.app.multilingual gives a new item the
 * folder's language, but an item set to no language keeps none: plone.restapi
 * serves it with none and the catalog indexes it as '', so a search in any
 * language that asks for `Language: [lang, '']` finds it. The mock gave it
 * the folder's language whenever its own was empty.
 */
describe('mock API: an item in no language inside a language folder', () => {
  const MULTILINGUAL = { MOCK_SITE_MULTILINGUAL: '1', MOCK_SITE_LANGUAGES: 'en,de', MOCK_SITE_DEFAULT_LANGUAGE: 'en' };

  it('is served with none', () => {
    const got = languages(['/en/fact-sheet', '/en/unset'], { env: MULTILINGUAL });
    assert.equal(token(got['/en/fact-sheet']), '');
    // Given no language at all, it takes its folder's.
    assert.equal(token(got['/en/unset']), 'en');
  });

  it('is served with none on a site a session made multilingual', () => {
    const got = languages(['/en/fact-sheet'], { optIn: true });
    assert.equal(token(got['/en/fact-sheet']), '');
  });

  it("is found by another language's search for its own items and the neutral ones", () => {
    const query = 'Language=de&Language=';
    const found = languages([], { env: MULTILINGUAL, searches: [query] })[`@search?${query}`];
    assert.ok(found.includes('/en/fact-sheet'), found.join(', '));
    assert.ok(found.includes('/shared'), found.join(', '));
    assert.ok(!found.includes('/en/about'), found.join(', '));
  });

  it("is not found by a search for its folder's language alone", () => {
    const query = 'Language=en';
    const found = languages([], { env: MULTILINGUAL, searches: [query] })[`@search?${query}`];
    assert.ok(found.includes('/en/about'), found.join(', '));
    assert.ok(found.includes('/en/unset'), found.join(', '));
    assert.ok(!found.includes('/en/fact-sheet'), found.join(', '));
  });
});

describe('mock API: a site that only lists several languages', () => {
  it('is not multilingual', () => {
    const got = languages(['/en/about'], {
      env: { MOCK_SITE_LANGUAGES: 'en,ar', MOCK_SITE_DEFAULT_LANGUAGE: 'en' },
    });
    assert.equal(got['@site multilingual'], false);
    assert.equal(token(got['/en/about']), 'en');
  });
});
