/**
 * The mock lists only the translations the reader may see, as Plone does.
 *
 * plone.restapi's `@translations` (and the `translations` expander on a
 * content GET) lists a page's translations through plone.app.multilingual's
 * get_restricted_translations: the ones the requester has View on. So an
 * anonymous reader is not told about a private translation, while an editor
 * is. Checked against Plone 6.2 with plone.app.multilingual: an anonymous
 * `?expand=translations` on an English page leaves out its private French
 * translation, which answers 401.
 *
 * The mock listed every member of the translation group to everyone, so a
 * frontend's language switch, built from those translations, linked a visitor
 * to a page that answered 401 on a real site and passed every test here.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { mintToken } from './mock-tokens.js';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/**
 * A two-language distribution: /en and /de, and two English pages, each
 * translated into German: /en/about by a published page, /en/members by a
 * private one.
 */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-translations-private-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'tp-root-0001', id: 'Plone', title: 'Site' });
  for (const [lang, title] of [['en', 'English'], ['de', 'Deutsch']]) {
    item(`lrf-${lang}`, {
      '@id': `/${lang}`, '@type': 'LRF', UID: `tp-lrf-${lang}-0001`, id: lang, title,
      language: lang, is_folderish: true, review_state: 'published',
    });
  }
  const page = (dir, id, language, group, state) =>
    item(dir, {
      '@id': id, '@type': 'Document', UID: `tp-${dir}-0001`, id: id.split('/').pop(), title: id,
      language, review_state: state, 'translation-group': group,
    });
  page('en-about', '/en/about', 'en', 'about', 'published');
  page('de-about', '/de/ueber-uns', 'de', 'about', 'published');
  page('en-members', '/en/members', 'en', 'members', 'published');
  page('de-members', '/de/mitglieder', 'de', 'members', 'private');
  return content;
}

/** GET each of `paths` from the mock, with `headers`: each one's status and body. */
function responses(paths, headers) {
  const content = distribution();
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const port = srv.address().port;
        const out = {};
        for (const p of ${JSON.stringify(paths)}) {
          const res = await fetch('http://localhost:' + port + '/++api++' + p, {
            headers: { Accept: 'application/json', ...${JSON.stringify(headers)} },
          });
          out[p] = { status: res.status, body: await res.json().catch(() => null) };
        }
        console.log('RESULT ' + JSON.stringify(out));
        process.exit(0);
      });`],
    {
      env: { ...process.env, CONTENT_MOUNTS: `/:${content}`, PORT: '0' },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000));
  return JSON.parse(line.slice(7));
}

/** The languages a response lists: from `@translations`, or the expanded component. */
const listed = ({ status, body }) => {
  assert.equal(status, 200);
  // A content GET has `items` of its own (its children): read the component.
  const items = body['@components'] ? body['@components'].translations?.items : body.items;
  assert.ok(Array.isArray(items), JSON.stringify(body).slice(0, 500));
  return items.map((i) => i.language);
};

const PATHS = [
  '/en/about?expand=translations',
  '/en/about/@translations',
  '/en/members?expand=translations',
  '/en/members/@translations',
  '/de/mitglieder',
];

describe('mock API: a translation the reader may not see is not listed', () => {
  it('lists a published translation to an anonymous reader', () => {
    const got = responses(PATHS, {});
    assert.deepEqual(listed(got['/en/about?expand=translations']), ['de']);
    assert.deepEqual(listed(got['/en/about/@translations']), ['de']);
  });

  it('leaves a private translation out for an anonymous reader, who could not open it', () => {
    const got = responses(PATHS, {});
    assert.equal(got['/de/mitglieder'].status, 401);
    assert.deepEqual(listed(got['/en/members?expand=translations']), []);
    assert.deepEqual(listed(got['/en/members/@translations']), []);
  });

  it('lists a private translation to a logged-in reader', () => {
    const got = responses(PATHS, { Authorization: `Bearer ${mintToken('editor')}` });
    assert.equal(got['/de/mitglieder'].status, 200);
    assert.deepEqual(listed(got['/en/members?expand=translations']), ['de']);
    assert.deepEqual(listed(got['/en/members/@translations']), ['de']);
  });
});
