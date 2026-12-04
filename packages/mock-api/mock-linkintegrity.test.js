// @linkintegrity as plone.restapi answers it: for each item about to be
// deleted (by UID), the pages outside it that link to it or to anything in it
// ("breaches"), and how many items it holds ("items_total"). The editor's
// delete dialog shows these, and so must anything else that deletes.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';
import { mintToken } from './mock-tokens.js';

let server;
let baseUrl;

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

async function call(method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

const pathOf = (url) => new URL(url).pathname;
const sourcesOf = (result) => result.breaches.map((b) => pathOf(b['@id'])).sort();

describe('@linkintegrity', () => {
  it('names the pages that link to an item, not the item itself', async () => {
    const token = mintToken('admin');
    const { status, body } = await call('GET', '/@linkintegrity?uids=target-page-uid-0001', token);
    assert.equal(status, 200);
    assert.equal(body.length, 1);
    assert.equal(pathOf(body[0]['@id']), '/_test_data/target-page');
    assert.equal(body[0].title, 'Target Page');
    assert.equal(body[0].items_total, 0);
    assert.deepEqual(sourcesOf(body[0]), [
      '/_test_data/field-rules-page', '/_test_data/optional-fields-page', '/_test_data/test-page',
    ]);
    for (const breach of body[0].breaches) {
      assert.equal(typeof breach.title, 'string');
      assert.equal(typeof breach.uid, 'string');
    }
  });

  it('counts a link by UID (resolveuid) as well as by URL', async () => {
    const token = mintToken('admin');
    const target = (await call('POST', '/_test_data', token, { '@type': 'Document', id: 'li-both', title: 'Both' })).body;
    await call('POST', '/_test_data', token, {
      '@type': 'Document', id: 'li-by-uid', title: 'By UID',
      blocks: { a: { '@type': 'teaser', href: [{ '@id': `../resolveuid/${target.UID}` }] } }, blocks_layout: { items: ['a'] },
    });
    await call('POST', '/_test_data', token, {
      '@type': 'Document', id: 'li-by-url', title: 'By URL',
      blocks: { a: { '@type': 'teaser', href: [{ '@id': `${baseUrl}/_test_data/li-both` }] } }, blocks_layout: { items: ['a'] },
    });
    const { body } = await call('GET', `/@linkintegrity?uids=${target.UID}`, token);
    assert.deepEqual(sourcesOf(body[0]), ['/_test_data/li-by-uid', '/_test_data/li-by-url']);
  });

  // Deleting a folder deletes what is in it, so a page linking to a CHILD does
  // lose its link — but it is the CHILD's breach, not the folder's, and Plone
  // reports it as such. get_breaches walks `catalog(path=folder)`, so every
  // item in the subtree is checked; restapi's LinkIntegrityGet then sees a
  // breach whose target is not the uid it asked about, appends that target to
  // the uids it is iterating, and gives it its OWN result entry.
  //
  // Lumping those sources into the folder's entry — which is what this mock
  // did — tells the delete dialog three pages link to the folder when none
  // does, and leaves the editor no way to see WHICH of the thirty things
  // inside it is the one being pointed at.
  describe('a link to something inside the item', () => {
    let folder;
    let child;
    let body;

    let token;

    before(async () => {
      // ONE token: a token is a session, and the content posted here only
      // exists in the session that posted it.
      token = mintToken('admin');
      folder = (await call('POST', '/_test_data', token, { '@type': 'Document', id: 'li-folder', title: 'Folder' })).body;
      child = (await call('POST', '/_test_data/li-folder', token, { '@type': 'Document', id: 'child', title: 'Child' })).body;
      // One page links to the CHILD, another to the FOLDER itself, so the two
      // entries cannot be confused for each other.
      await call('POST', '/_test_data', token, {
        '@type': 'Document', id: 'li-to-child', title: 'To Child',
        blocks: { a: { '@type': 'teaser', href: [{ '@id': `${baseUrl}/_test_data/li-folder/child` }] } }, blocks_layout: { items: ['a'] },
      });
      await call('POST', '/_test_data', token, {
        '@type': 'Document', id: 'li-to-folder', title: 'To Folder',
        blocks: { a: { '@type': 'teaser', href: [{ '@id': `../resolveuid/${folder.UID}` }] } }, blocks_layout: { items: ['a'] },
      });
      body = (await call('GET', `/@linkintegrity?uids=${folder.UID}`, token)).body;
    });

    it('answers for the child as well as the folder asked about', async () => {
      assert.deepEqual(
        body.map((entry) => pathOf(entry['@id'])),
        ['/_test_data/li-folder', '/_test_data/li-folder/child'],
      );
    });

    it("keeps the folder's own entry to what links to the FOLDER", async () => {
      assert.deepEqual(sourcesOf(body[0]), ['/_test_data/li-to-folder']);
    });

    it('gives the child the page that links to the child', async () => {
      assert.deepEqual(sourcesOf(body[1]), ['/_test_data/li-to-child']);
    });

    it('counts what each one holds', async () => {
      assert.equal(body[0].items_total, 1);
      assert.equal(body[1].items_total, 0);
    });

    it('does not count a link from inside the subtree, which goes too', async () => {
      const token = mintToken('admin');
      const inner = (await call('POST', '/_test_data', token, { '@type': 'Document', id: 'li-inner-folder', title: 'Inner Folder' })).body;
      await call('POST', '/_test_data/li-inner-folder', token, { '@type': 'Document', id: 'a', title: 'A' });
      await call('POST', '/_test_data/li-inner-folder', token, {
        '@type': 'Document', id: 'b', title: 'B',
        blocks: { x: { '@type': 'teaser', href: [{ '@id': `${baseUrl}/_test_data/li-inner-folder/a` }] } }, blocks_layout: { items: ['x'] },
      });
      const { body: inside } = await call('GET', `/@linkintegrity?uids=${inner.UID}`, token);
      assert.deepEqual(inside.map((e) => sourcesOf(e)).flat(), []);
    });
  });

  it('has nothing to say of an item nothing links to', async () => {
    const token = mintToken('admin');
    const lonely = (await call('POST', '/_test_data', token, { '@type': 'Document', id: 'li-lonely', title: 'Lonely' })).body;
    const { body } = await call('GET', `/@linkintegrity?uids=${lonely.UID}`, token);
    assert.deepEqual(body[0].breaches, []);
  });
});
