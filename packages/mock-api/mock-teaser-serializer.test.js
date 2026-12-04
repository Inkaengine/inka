/**
 * A teaser is served the way plone.restapi's TeaserBlockSerializer serves it
 * (serializer/blocks.py, TeaserBlockSerializerBase), unlike every other block's
 * link, which is served as stored:
 *
 * - its `href` is read as a list, href[0] being the target; a plain string is
 *   wrapped into one. ONE reference object fails there in Plone (KeyError 0,
 *   a 503), so the mock fails too, rather than serving content Plone can't.
 * - the target's current summary is merged into href[0], and, unless the
 *   editor ticked "Customize teaser content" (overwrite), its title,
 *   description and head_title replace the block's own.
 * - a teaser with no `overwrite` key at all is an old one: served as stored,
 *   with overwrite: true.
 * - a link to a page this site doesn't have is cleared (href: []), unless it
 *   is an absolute http(s) URL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const PAGE_UID = 'c1000000000000000000000000000001';
const TARGET_UID = 'c1000000000000000000000000000002';
const BROKEN_UID = 'c1000000000000000000000000000003';
const DOOMED_UID = 'c1000000000000000000000000000004';

function item(content, dir, data) {
  fs.mkdirSync(path.join(content, dir), { recursive: true });
  fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
}

function layout() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-teaser-'));
  const content = path.join(root, 'content');
  const stale = { '@id': '/target', title: 'A stale title', description: 'A stale description' };
  item(content, PAGE_UID, {
    '@id': '/page', '@type': 'Document', UID: PAGE_UID, id: 'page', title: 'A page',
    blocks: {
      follows: { '@type': 'teaser', overwrite: false, title: 'Old', description: 'Old', href: [stale] },
      customized: { '@type': 'teaser', overwrite: true, title: 'Mine', description: 'Mine too', href: [stale] },
      old: { '@type': 'teaser', title: 'Kept', href: [stale] },
      plain: { '@type': 'teaser', overwrite: false, href: '/target' },
      gone: { '@type': 'teaser', overwrite: false, title: 'Gone', href: [{ '@id': '/doomed' }] },
      away: { '@type': 'teaser', overwrite: false, title: 'Away', href: [{ '@id': 'https://example.com/x' }] },
    },
    blocks_layout: { items: ['follows', 'customized', 'old', 'plain', 'gone', 'away'] },
  });
  item(content, TARGET_UID, {
    '@id': '/target', '@type': 'Document', UID: TARGET_UID, id: 'target',
    title: 'The target', description: 'What the target says now',
  });
  item(content, DOOMED_UID, {
    '@id': '/doomed', '@type': 'Document', UID: DOOMED_UID, id: 'doomed', title: 'Doomed',
  });
  item(content, BROKEN_UID, {
    '@id': '/broken', '@type': 'Document', UID: BROKEN_UID, id: 'broken', title: 'Broken',
    blocks: { one: { '@type': 'teaser', overwrite: false, href: { '@id': '/target' } } },
    blocks_layout: { items: ['one'] },
  });
  fs.writeFileSync(path.join(content, '__metadata__.json'), JSON.stringify({
    _data_files_: [`${PAGE_UID}/data.json`, `${TARGET_UID}/data.json`, `${DOOMED_UID}/data.json`, `${BROKEN_UID}/data.json`],
    _blob_files_: [],
  }));
  for (const [name, empty] of [
    ['discussions.json', {}], ['portlets.json', []], ['principals.json', { groups: [], users: [] }],
    ['redirects.json', {}], ['translations.json', []], ['relations.json', []],
  ]) {
    fs.writeFileSync(path.join(root, name), JSON.stringify(empty));
  }
  return content;
}

process.env.CONTENT_MOUNTS = `/:${layout()}`;
const { app } = await import('./mock-api-server.js');

let server;
let baseUrl;
const get = (p, init = {}) =>
  fetch(`${baseUrl}${p}`, { ...init, headers: { Accept: 'application/json', ...init.headers } });

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('a teaser, as plone.restapi serves it', () => {
  let blocks;
  before(async () => {
    const res = await get('/page');
    assert.equal(res.status, 200);
    ({ blocks } = await res.json());
  });

  it("follows its target: the target's summary, title and description", () => {
    const { follows } = blocks;
    assert.equal(follows.title, 'The target');
    assert.equal(follows.description, 'What the target says now');
    assert.equal(follows.href.length, 1);
    assert.equal(follows.href[0].title, 'The target');
    assert.equal(follows.href[0].description, 'What the target says now');
  });

  it("keeps the editor's own text when customized, but refreshes the link", () => {
    const { customized } = blocks;
    assert.equal(customized.title, 'Mine');
    assert.equal(customized.description, 'Mine too');
    assert.equal(customized.href[0].title, 'The target');
  });

  it('serves an old teaser (no overwrite key) as stored, marked overwrite', () => {
    const { old } = blocks;
    assert.equal(old.overwrite, true);
    assert.equal(old.title, 'Kept');
    assert.equal(old.href[0].title, 'A stale title');
  });

  it('wraps a plain string href into the list', () => {
    const { plain } = blocks;
    assert.ok(Array.isArray(plain.href));
    assert.equal(plain.href[0].title, 'The target');
  });


  it('leaves a link to another site alone', () => {
    assert.deepEqual(blocks.away.href, [{ '@id': 'https://example.com/x' }]);
  });
});

it("refuses a teaser whose href is one reference, as Plone's serializer does", async () => {
  const res = await get('/broken');
  assert.notEqual(res.status, 200);
  assert.match(await res.text(), /teaser.*href/i);
});

it("clears a teaser's link once its target is deleted", async () => {
  const auth = { Authorization: 'Bearer teaser-delete' };
  const del = await get('/doomed', { method: 'DELETE', headers: auth });
  assert.equal(del.status, 204);
  const res = await get('/page', { headers: auth });
  assert.equal(res.status, 200);
  const { blocks } = await res.json();
  assert.deepEqual(blocks.gone.href, []);
});
