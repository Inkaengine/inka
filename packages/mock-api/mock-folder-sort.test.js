// Sorting a whole folder: PATCH the CONTAINER with `sort`.
//
// plone.restapi's OrderingMixin.handle_ordering reads two keys, and this mock
// only ever read one. `ordering` ({obj_id, delta, subset_ids}) moves a single
// child, which is a drag; `sort` ({on, order}) re-sorts every child, which is
// the contents view's Rearrange menu (Volto's `sortContent` sends exactly
// `{sort: {on, order}}`). The second was silently ignored: the PATCH answered
// 200 and the folder came back in its old order, so every caller read "sorted"
// and nothing moved.
//
// resortAllItemsInContext is the behaviour copied here: catalog the children at
// depth 1 sorted by `sort_on` with show_inactive, reverse the WHOLE sequence
// for "descending"/"reverse", then write each one's position. Reversing the
// sequence rather than inverting the comparison is why descending is ascending
// backwards even where the key ties — every child sharing one `created` still
// comes back in the opposite order.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';
import { ready } from './mock-plone-api.js';
import { mintToken } from './mock-tokens.js';

let server;
let baseUrl;
const token = mintToken('admin');

// A folder whose children sort differently by title than they were added in,
// so an unsorted answer and a sorted one cannot be confused.
const FOLDER = '/_test_data/sortable-folder';
const ADDED = ['charlie', 'alpha', 'bravo'];

before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
  await call('POST', '/_test_data', {
    '@type': 'Document', id: 'sortable-folder', title: 'Sortable Folder',
  });
  for (const id of ADDED) {
    await call('POST', FOLDER, {
      '@type': 'Document', id, title: id[0].toUpperCase() + id.slice(1),
    });
  }
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}

/** The folder's children in the order the folder holds them. */
async function childIds(folder) {
  const { body } = await call('GET', `${folder}/@search?path.depth=1&sort_on=getObjPositionInParent`);
  return body.items.map((i) => i['@id'].split('/').pop());
}

describe('PATCH a folder with `sort`', () => {
  it('starts in the order the children were added', async () => {
    assert.deepEqual(await childIds(FOLDER), ADDED);
  });

  it('sorts every child by an index, not just the one named', async () => {
    const { status } = await call('PATCH', FOLDER, {
      sort: { on: 'sortable_title', order: 'ascending' },
    });
    assert.equal(status, 204);
    assert.deepEqual(await childIds(FOLDER), ['alpha', 'bravo', 'charlie']);
  });

  it('writes the order, so a later read without a sort sees it', async () => {
    const { body } = await call('GET', FOLDER);
    assert.deepEqual(body.items.map((i) => i['@id'].split('/').pop()), [
      'alpha', 'bravo', 'charlie',
    ]);
  });

  it('descending is ascending backwards', async () => {
    await call('PATCH', FOLDER, { sort: { on: 'sortable_title', order: 'ascending' } });
    const ascending = await childIds(FOLDER);
    await call('PATCH', FOLDER, { sort: { on: 'sortable_title', order: 'descending' } });
    assert.deepEqual(await childIds(FOLDER), [...ascending].reverse());
  });

  it('reverses even a key every child shares', async () => {
    // Plone reverses the sequence, it does not invert a comparison, so a key
    // that cannot discriminate still comes back the other way round. The
    // contract suite asserts this of every sortable key it is given.
    await call('PATCH', FOLDER, { sort: { on: 'created', order: 'ascending' } });
    const ascending = await childIds(FOLDER);
    await call('PATCH', FOLDER, { sort: { on: 'created', order: 'descending' } });
    assert.deepEqual(await childIds(FOLDER), [...ascending].reverse());
  });

  it('refuses a key the catalog has no index for', async () => {
    // ZCatalog's _getSortIndex raises CatalogError('Unknown sort_on index')
    // rather than returning the results unsorted, and nothing in restapi
    // catches it, so a real Plone answers 500. Answering 200 and leaving the
    // order alone is the one thing it does not do — that is this whole change.
    const { status, body } = await call('PATCH', FOLDER, {
      sort: { on: 'not_an_index', order: 'ascending' },
    });
    assert.equal(status, 500);
    assert.equal(body.error.type, 'CatalogError');
  });
});
