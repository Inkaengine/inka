/**
 * /<path>/@navigation starts at the path's navigation root, at any depth.
 *
 * plone.app.multilingual makes each language root folder a navigation root,
 * and plone.restapi's @navigation lists the sections under the navigation root
 * of the path it is asked on: /fr/@navigation lists /fr's sections. The mock's
 * inline expansion (?expand=navigation) did so, and so did the route without a
 * depth. With ?expand.navigation.depth the route started at the site root
 * instead, listing the language folders themselves: a frontend building a
 * French menu from it got /en and /fr.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** /en and /fr, a page in each, and /shared at the root, in no language. */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-navigation-root-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'nr-root-0001', id: 'Plone', title: 'Site' });
  for (const [lang, title] of [['en', 'English'], ['fr', 'Français']]) {
    item(`lrf-${lang}`, {
      '@id': `/${lang}`, '@type': 'LRF', UID: `nr-lrf-${lang}-0001`, id: lang, title,
      language: lang, is_folderish: true, review_state: 'published',
    });
  }
  item('en-about', {
    '@id': '/en/about', '@type': 'Document', UID: 'nr-en-about-0001', id: 'about', title: 'About',
    language: 'en', review_state: 'published',
  });
  item('fr-a-propos', {
    '@id': '/fr/a-propos', '@type': 'Document', UID: 'nr-fr-apropos-0001', id: 'a-propos', title: 'À propos',
    language: 'fr', review_state: 'published',
  });
  item('shared', {
    '@id': '/shared', '@type': 'Document', UID: 'nr-shared-0001', id: 'shared', title: 'Shared',
    language: '', review_state: 'published',
  });
  return content;
}

/** The paths of each URL's navigation items, as the mock serves them. */
function navigation(urls) {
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
          const body = await res.json();
          const nav = body['@components']?.navigation ?? body;
          out[u] = (nav.items ?? []).map((i) => new URL(i['@id']).pathname);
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
        MOCK_SITE_LANGUAGES: 'en,fr',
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

describe('mock API: @navigation starts at the navigation root', () => {
  it("lists a language folder's sections at any depth, as the inline expansion does", () => {
    const got = navigation([
      '/fr/@navigation?expand.navigation.depth=1',
      '/fr/a-propos/@navigation?expand.navigation.depth=1',
      '/en/@navigation?expand.navigation.depth=1',
      '/fr/@navigation',
      '/fr?expand=navigation&expand.navigation.depth=1',
    ]);
    assert.deepEqual(got['/fr/@navigation?expand.navigation.depth=1'], ['/fr/a-propos']);
    assert.deepEqual(got['/fr/a-propos/@navigation?expand.navigation.depth=1'], ['/fr/a-propos']);
    assert.deepEqual(got['/en/@navigation?expand.navigation.depth=1'], ['/en/about']);
    assert.deepEqual(got['/fr/@navigation'], ['/fr/a-propos']);
    assert.deepEqual(got['/fr?expand=navigation&expand.navigation.depth=1'], ['/fr/a-propos']);
  });

  it('lists the site root\'s sections outside the language folders', () => {
    const got = navigation([
      '/@navigation?expand.navigation.depth=1',
      '/shared/@navigation?expand.navigation.depth=1',
    ]);
    for (const url of Object.keys(got)) {
      assert.ok(got[url].includes('/en') && got[url].includes('/fr'), `${url}: ${got[url]}`);
    }
  });
});
