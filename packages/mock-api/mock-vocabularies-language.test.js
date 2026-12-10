/**
 * A vocabulary's titles are in the language Plone negotiates for the request,
 * as plone.restapi serves them (checked on classic.demo.plone.org, Plone 6,
 * with en, de, es and eu, 9 Dec 2026):
 *
 * - asked under a language root folder (`/de/@vocabularies/…`), the folder's
 *   language, whatever Accept-Language says;
 * - asked at the root, Accept-Language's, when it is one of the site's
 *   languages;
 * - otherwise the site's default language.
 *
 * So `/de/@vocabularies/plone.app.vocabularies.ReallyUserFriendlyTypes` titles
 * "Document" "Seite". A frontend that heads a group of pages with its type's
 * name asks under the page's language folder; a mock that served the
 * vocabulary at the root only, in English, could not tell it from one that
 * asked at the root.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');
const TYPES = 'plone.app.vocabularies.ReallyUserFriendlyTypes';

/** /en and /fr, the site's two language root folders. */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-vocabularies-language-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'vl-root-0001', id: 'Plone', title: 'Site' });
  for (const [lang, title] of [['en', 'English'], ['fr', 'Français']]) {
    item(`lrf-${lang}`, {
      '@id': `/${lang}`, '@type': 'LRF', UID: `vl-lrf-${lang}-0001`, id: lang, title,
      language: lang, is_folderish: true, review_state: 'published',
    });
  }
  item('fr-services', {
    '@id': '/fr/services', '@type': 'Document', UID: 'vl-fr-services-0001', id: 'services', title: 'Services',
    language: 'fr', review_state: 'published',
  });
  return content;
}

/**
 * The type vocabulary's titles by token for each request: `[path, language]`,
 * the path the vocabulary is asked under and the Accept-Language sent, if any.
 */
function typeTitles(requests) {
  const content = distribution();
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const base = 'http://localhost:' + srv.address().port;
        const out = [];
        for (const [where, language] of ${JSON.stringify(requests)}) {
          const headers = { Accept: 'application/json' };
          if (language) headers['Accept-Language'] = language;
          const res = await fetch(base + '/++api++' + where + '/@vocabularies/${TYPES}', { headers });
          const body = await res.json();
          out.push([res.status, Object.fromEntries((body.items ?? []).map((i) => [i.token, i.title]))]);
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
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `the mock answered nothing:\n${run.stderr}`);
  return JSON.parse(line.slice('RESULT '.length));
}

describe('@vocabularies in the negotiated language', () => {
  it("under a language root folder, titles the types in the folder's language", () => {
    const [[status, titles]] = typeTitles([['/fr', null]]);
    assert.equal(status, 200);
    assert.equal(titles['Document'], 'Page');
    assert.equal(titles['News Item'], 'Actualité');
  });

  it('under a page in that folder, the same', () => {
    const [[status, titles]] = typeTitles([['/fr/services', null]]);
    assert.equal(status, 200);
    assert.equal(titles['News Item'], 'Actualité');
  });

  it('the folder wins over Accept-Language', () => {
    const [[, titles]] = typeTitles([['/fr', 'en']]);
    assert.equal(titles['News Item'], 'Actualité');
  });

  it("at the root, Accept-Language's, when the site has that language", () => {
    const [[, titles]] = typeTitles([['', 'fr-FR,fr;q=0.9']]);
    assert.equal(titles['News Item'], 'Actualité');
  });

  it("at the root, the site's default for a language it doesn't have, or none asked", () => {
    const [[, other], [, none]] = typeTitles([['', 'de'], ['', null]]);
    assert.equal(other['News Item'], 'News Item');
    assert.equal(none['News Item'], 'News Item');
    assert.equal(none['Document'], 'Page');
  });
});
