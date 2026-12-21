/**
 * A language root folder plone.app.multilingual doesn't name by its code.
 *
 * No folder can be called `id` (every object keeps its own id under that
 * name), so plone.app.multilingual's setUpLanguage makes Indonesian's folder
 * `id-id`. It is Indonesian's all the same: its language is `id`, and it is a
 * navigation root (INavigationRoot), which is all Plone asks of a language
 * folder. plone.base's get_navigation_root_object stops at the marker, never
 * at an id, and plone.restapi's translations component (pam.py) keys `items`
 * and `root` by language. So under /id-id, as under /fr: the translations
 * with their root, navigation and breadcrumbs from /id-id, and an item with no
 * language of its own in the folder's language, `id`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** /en and /id-id, a page in each linked as translations, and an item in
 *  /id-id with no language of its own. */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-language-folder-id-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'li-root-0001', id: 'Plone', title: 'Site' });
  item('lrf-en', {
    '@id': '/en', '@type': 'LRF', UID: 'li-lrf-en-0001', id: 'en', title: 'English',
    language: 'en', is_folderish: true, review_state: 'published',
  });
  item('lrf-id', {
    '@id': '/id-id', '@type': 'LRF', UID: 'li-lrf-id-0001', id: 'id-id', title: 'Bahasa Indonesia',
    language: 'id', is_folderish: true, review_state: 'published',
  });
  item('en-about', {
    '@id': '/en/about', '@type': 'Document', UID: 'li-en-about-0001', id: 'about', title: 'About',
    language: 'en', review_state: 'published', 'translation-group': 'about',
  });
  item('id-tentang', {
    '@id': '/id-id/tentang', '@type': 'Document', UID: 'li-id-tentang-0001', id: 'tentang', title: 'Tentang',
    language: 'id', review_state: 'published', 'translation-group': 'about',
  });
  item('id-lembar', {
    '@id': '/id-id/lembar-fakta', '@type': 'Document', UID: 'li-id-lembar-0001', id: 'lembar-fakta',
    title: 'Lembar fakta', review_state: 'published',
  });
  return content;
}

/** Each URL's JSON body, as the mock serves it, with its URLs made paths. */
function fetchAll(urls) {
  const content = distribution();
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const base = 'http://localhost:' + srv.address().port;
        const out = {};
        for (const u of ${JSON.stringify(urls)}) {
          const res = await fetch(base + '/++api++' + u, { headers: { Accept: 'application/json' } });
          out[u] = JSON.parse((await res.text()).split(base).join(''));
        }
        console.log('RESULT ' + JSON.stringify(out));
        process.exit(0);
      });`],
    {
      env: {
        ...process.env,
        CONTENT_MOUNTS: `/:${content}`,
        PORT: '0',
        MOCK_SITE_MULTILINGUAL: '1',
        MOCK_SITE_LANGUAGES: 'en,id',
        MOCK_SITE_DEFAULT_LANGUAGE: 'en',
      },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000));
  return JSON.parse(line.slice(7));
}

/** The paths of a body's items (or a component's). */
const paths = (items) => (items ?? []).map((i) => new URL(i['@id'], 'http://x').pathname.replace(/^\/\+\+api\+\+/, ''));

describe("mock API: a language folder plone.app.multilingual doesn't name by its code (Indonesian's /id-id)", () => {
  const got = fetchAll([
    '/id-id/tentang?expand=translations',
    '/en/about?expand=translations',
    '/id-id/@navigation?expand.navigation.depth=1',
    '/id-id/tentang?expand=breadcrumbs',
    '/@search?Language=id',
  ]);

  it("gives a page in it its translations, and every language's root keyed by language", () => {
    const { translations } = got['/id-id/tentang?expand=translations']['@components'];
    assert.deepEqual(
      (translations.items ?? []).map((t) => [t.language, paths([t])[0]]),
      [['en', '/en/about']],
    );
    assert.deepEqual(
      Object.fromEntries(Object.entries(translations.root ?? {}).map(([l, u]) => [l, paths([{ '@id': u }])[0]])),
      { en: '/en', id: '/id-id' },
    );
  });

  it('lists the Indonesian translation, under /id-id, from the English page', () => {
    const { translations } = got['/en/about?expand=translations']['@components'];
    assert.deepEqual(
      (translations.items ?? []).map((t) => [t.language, paths([t])[0]]),
      [['id', '/id-id/tentang']],
    );
    assert.equal(paths([{ '@id': translations.root?.id ?? '' }])[0], '/id-id');
  });

  it("roots navigation at /id-id: its own items, not the site's folders", () => {
    const nav = got['/id-id/@navigation?expand.navigation.depth=1'];
    assert.deepEqual(paths(nav.items).sort(), ['/id-id/lembar-fakta', '/id-id/tentang']);
  });

  it('starts the breadcrumbs at /id-id, as at any language folder', () => {
    const { breadcrumbs } = got['/id-id/tentang?expand=breadcrumbs']['@components'];
    assert.deepEqual(paths(breadcrumbs.items), ['/id-id/tentang']);
    assert.equal(paths([{ '@id': breadcrumbs.root }])[0], '/id-id');
  });

  it("finds an item with no language of its own in /id-id under the folder's language, id", () => {
    assert.deepEqual(paths(got['/@search?Language=id'].items).sort(), [
      '/id-id',
      '/id-id/lembar-fakta',
      '/id-id/tentang',
    ]);
  });
});
