import * as contentValidator from '@inka/content-validator';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';
import * as mockPloneApi from './mock-plone-api.js';
import { mintToken } from './mock-tokens.js';

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://localhost:${port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

// Helper: POST to @querystring-search
async function querystringSearch(contextPath, body) {
  const res = await fetch(`${baseUrl}${contextPath}/@querystring-search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    // `id` is not in the default summary set — a real backend sends it only
    // when asked. These tests read item.id, so they ask, as a frontend must.
    body: JSON.stringify({ metadata_fields: ['id'], ...body }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

// Helper: GET content. Expands navigation so tests can assert on
// @components.navigation — a plain GET returns it as an unexpanded
// {@id} stub (nav.items would be undefined).
async function getContent(contentPath) {
  const sep = contentPath.includes('?') ? '&' : '?';
  const res = await fetch(`${baseUrl}${contentPath}${sep}expand=navigation`, {
    headers: { Accept: 'application/json' },
  });
  assert.equal(res.status, 200);
  return res.json();
}

describe('@querystring-search', () => {
  it('relativePath "." returns children of context path', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      b_start: 0,
      b_size: 1000,
    });

    assert.ok(data.items_total > 0, 'should return items');
    // All items should be under /_test_data/
    for (const item of data.items) {
      const itemPath = new URL(item['@id']).pathname;
      assert.ok(
        itemPath.startsWith('/_test_data/'),
        `${itemPath} should be under /_test_data/`,
      );
    }
    // Should include known children
    const ids = data.items.map((i) => i.id);
    assert.ok(ids.includes('test-page'), 'should include test-page');
    assert.ok(ids.includes('another-page'), 'should include another-page');
  });

  it('getObjPositionInParent sort returns folder order (ascending)', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      sort_on: 'getObjPositionInParent',
      sort_order: 'ascending',
      b_start: 0,
      b_size: 1000,
    });

    // Filter to direct children only (not nested template items etc.)
    const directChildren = data.items.filter((item) => {
      const itemPath = new URL(item['@id']).pathname;
      const rel = itemPath.replace('/_test_data/', '');
      return rel.length > 0 && !rel.includes('/');
    });

    assert.ok(directChildren.length > 0, 'should have direct children');

    // Filesystem scan order is alphabetical by directory name
    const ids = directChildren.map((i) => i.id);
    for (let k = 1; k < ids.length; k++) {
      assert.ok(
        ids[k - 1] <= ids[k],
        `Expected ascending folder order: "${ids[k - 1]}" should be <= "${ids[k]}"`,
      );
    }
  });

  it('getObjPositionInParent descending reverses the order', async () => {
    const asc = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      sort_on: 'getObjPositionInParent',
      sort_order: 'ascending',
      b_start: 0,
      b_size: 1000,
    });
    const desc = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      sort_on: 'getObjPositionInParent',
      sort_order: 'descending',
      b_start: 0,
      b_size: 1000,
    });

    const ascIds = asc.items.map((i) => i.id);
    const descIds = desc.items.map((i) => i.id);
    assert.deepStrictEqual(descIds, ascIds.toReversed());
  });

  // Checked against a real Plone 6.2 (a live @querystring-search):
  //   `path` ("Navigation path") and `absolutePath` on the same value return
  //   THE SAME items -- 62 each for `/blog`, the folder itself among them, at
  //   any depth below it; `/blog::1` returns 34 under either, the folder NOT
  //   among them and nothing deeper.
  // The path index offers all three operations (@querystring): absolutePath,
  // path, relativePath. One site stores `string.path` in 9 of its 12 path
  // criteria, so a mock that knows only absolutePath leaves those listings
  // unfiltered.
  // A real Plone 6.2 has a Description index, and its @querystring gives it
  // exactly one operation: string.contains. It is a ZCTextIndex like Title, so
  // it matches whole words and takes a trailing * for a prefix.
  //
  // Until this branch existed the criterion was unapplied, which used to mean
  // "return the whole collection" and now means a 400 -- so a site with a
  // Description search (one does) could not be served at all.
  it('Description filters on whole words, and a prefix with *', async () => {
    const found = async (v) => {
      const data = await querystringSearch('/', {
        query: [{ i: 'Description', o: 'plone.app.querystring.operation.string.contains', v }],
        metadata_fields: ['id', 'description'],
        b_start: 0,
        b_size: 200,
      });
      return data.items.map((i) => i.id).sort();
    };
    const all = await querystringSearch('/', { query: [], metadata_fields: ['id', 'description'], b_start: 0, b_size: 200 });
    const everything = all.items.map((i) => i.id).sort();

    // Something in the fixture has a description; the filter narrows to it.
    const described = all.items.filter((i) => (i.description || '').trim());
    assert.ok(described.length > 0, 'the fixture has a described item to search for');
    const word = described[0].description.split(/\s+/).find((w) => /^[A-Za-z]{4,}$/.test(w));
    assert.ok(word, `a searchable word in ${JSON.stringify(described[0].description)}`);

    const hits = await found(word);
    assert.ok(hits.includes(described[0].id), `${word} finds the item whose description has it`);
    assert.notDeepStrictEqual(hits, everything, `${word} is a filter, not a pass-through`);

    // Whole words, as the index matches: half a word finds nothing, with * it does.
    const half = word.slice(0, Math.max(2, word.length - 2));
    assert.deepStrictEqual(await found(half), [], `${half} is not a whole word`);
    assert.ok((await found(`${half}*`)).includes(described[0].id), `${half}* is a prefix`);
  });

  // plone.restapi's @querystring-search leaves out the page it is asked from,
  // whatever the query (services/querystringsearch/get.py: "Exclude 'self'
  // content item"), except the site root. Checked on a live site: the same
  // absolutePath query sent from a page in that path lists every page but it.
  it('a query asked from a page leaves that page out, whatever its operation', async () => {
    const query = [{ i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/_test_data' }];
    const fromRoot = await querystringSearch('/', { query, b_start: 0, b_size: 200 });
    const page = fromRoot.items
      .map((i) => new URL(i['@id']).pathname)
      .find((p) => p.startsWith('/_test_data/'));
    assert.ok(page, 'the root lists a page under /_test_data');
    const fromPage = await querystringSearch(page, { query, b_start: 0, b_size: 200 });
    const paths = fromPage.items.map((i) => new URL(i['@id']).pathname);
    assert.ok(!paths.includes(page), `${page} is left out of its own results`);
    assert.equal(fromPage.items_total, fromRoot.items_total - 1);
  });

  // Measured on a live Plone (plone.restapi @querystring-search, 2026-11-20):
  // whether the folder a path search starts at is a result depends on the
  // depth -- `::0` the folder alone, `::1` its children WITHOUT it, any other
  // depth (`::2`, `::20`) or none WITH it. Relative paths are the same search.
  it('the folder of a path search is a result except at depth 1', async () => {
    const ABS = 'plone.app.querystring.operation.string.absolutePath';
    const REL = 'plone.app.querystring.operation.string.relativePath';
    const paths = async (contextPath, o, v) => {
      const data = await querystringSearch(contextPath, { query: [{ i: 'path', o, v }], b_start: 0, b_size: 500 });
      return data.items.map((i) => new URL(i['@id']).pathname);
    };
    const folder = '/_test_data';
    for (const [v, top] of [['', true], ['::0', true], ['::1', false], ['::2', true], ['::20', true]]) {
      assert.equal((await paths('/', ABS, `${folder}${v}`)).includes(folder), top, `absolutePath ${folder}${v}`);
    }
    assert.deepStrictEqual(await paths('/', ABS, `${folder}::0`), [folder]);
    // Relative to a page under it, `..` is the same search of the folder.
    const child = (await paths('/', ABS, `${folder}::1`))[0];
    assert.equal((await paths(child, REL, '..::2')).includes(folder), true, '..::2');
    assert.equal((await paths(child, REL, '..::1')).includes(folder), false, '..::1');
  });

  // Plone 6 catalogs its site root, and a search of `/` follows the same
  // rule as any folder (measured on a live site: `/::0` answers the root
  // alone, `/` 1228 items with the root among them, `/::1` 36 without it).
  it('the site root is a result of a search of /, except at depth 1', async () => {
    const ABS = 'plone.app.querystring.operation.string.absolutePath';
    const paths = async (v) => {
      const data = await querystringSearch('/', { query: [{ i: 'path', o: ABS, v }], b_start: 0, b_size: 2000 });
      return data.items.map((i) => new URL(i['@id']).pathname);
    };
    assert.deepStrictEqual(await paths('/::0'), ['/']);
    assert.ok((await paths('/')).includes('/'), '/ with no depth');
    assert.ok(!(await paths('/::1')).includes('/'), '/::1');
  });

  // Plone's _relativePath goes down only into a child that exists; a name the
  // folder has no child of leaves it where it is (measured: `../nonexistent::1`
  // from a page answers what `..::1` does).
  it('a relative step into no child stays where it is', async () => {
    const REL = 'plone.app.querystring.operation.string.relativePath';
    const ABS = 'plone.app.querystring.operation.string.absolutePath';
    const child = (await querystringSearch('/', { query: [{ i: 'path', o: ABS, v: '/_test_data::1' }], b_size: 1 }))
      .items.map((i) => new URL(i['@id']).pathname)[0];
    const ids = async (v) =>
      (await querystringSearch(child, { query: [{ i: 'path', o: REL, v }], b_start: 0, b_size: 500 })).items
        .map((i) => new URL(i['@id']).pathname)
        .sort();
    assert.deepStrictEqual(await ids('../no-such-child::1'), await ids('..::1'));
  });

  // The editor's Absolute path stores the folder picked by its UID. Plone takes
  // a UID there as the folder's path, depth rule and all, and an unknown UID as
  // the site root (measured on a live site: a folder's UID and its path answer
  // the same at every depth; an unknown UID answers what `/` does).
  it('an absolute path by UID is the folder with that UID; an unknown UID is the site root', async () => {
    const ABS = 'plone.app.querystring.operation.string.absolutePath';
    const paths = async (v) =>
      (await querystringSearch('/', { query: [{ i: 'path', o: ABS, v }], b_start: 0, b_size: 2000 })).items
        .map((i) => new URL(i['@id']).pathname)
        .sort();
    const folder = '/_test_data';
    const uid = (
      await querystringSearch('/', { query: [{ i: 'path', o: ABS, v: `${folder}::0` }], metadata_fields: ['UID'] })
    ).items[0].UID;
    assert.ok(uid, 'the folder has a UID');
    for (const depth of ['', '::0', '::1', '::2']) {
      assert.deepStrictEqual(await paths(`${uid}${depth}`), await paths(`${folder}${depth}`), `${uid}${depth}`);
    }
    assert.deepStrictEqual(await paths('no-such-uid::1'), await paths('/::1'));
  });

  // "UID is none of" is an ordinary criterion on a real Plone: it drops just
  // those items, and the total counts without them.
  it('UID selection.none leaves out those items', async () => {
    const query = [{ i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/_test_data' }];
    const all = await querystringSearch('/', { query, metadata_fields: ['UID'], b_start: 0, b_size: 500 });
    const top = all.items.find((i) => new URL(i['@id']).pathname === '/_test_data');
    assert.ok(top?.UID, 'the folder is a result, with its UID');
    const without = await querystringSearch('/', {
      query: [...query, { i: 'UID', o: 'plone.app.querystring.operation.selection.none', v: [top.UID] }],
      b_start: 0,
      b_size: 500,
    });
    assert.equal(without.items_total, all.items_total - 1);
    assert.ok(!without.items.some((i) => new URL(i['@id']).pathname === '/_test_data'));
  });

  it('string.path filters exactly as absolutePath does', async () => {
    const forOperation = async (o) => {
      const data = await querystringSearch('/', {
        query: [{ i: 'path', o, v: '/_test_data' }],
        b_start: 0,
        b_size: 200,
      });
      return data.items.map((i) => new URL(i['@id']).pathname).sort();
    };
    const byPath = await forOperation('plone.app.querystring.operation.string.path');
    const byAbsolute = await forOperation('plone.app.querystring.operation.string.absolutePath');
    assert.ok(byAbsolute.length > 1, 'the fixture has items under /_test_data');
    assert.deepStrictEqual(byPath, byAbsolute);
  });

  it('a path with no depth holds the folder itself, as Plone does', async () => {
    for (const o of [
      'plone.app.querystring.operation.string.path',
      'plone.app.querystring.operation.string.absolutePath',
    ]) {
      const data = await querystringSearch('/', {
        query: [{ i: 'path', o, v: '/_test_data' }],
        b_start: 0,
        b_size: 200,
      });
      const paths = data.items.map((i) => new URL(i['@id']).pathname);
      assert.ok(paths.includes('/_test_data'), `${o}: the folder itself is a result`);
    }
  });

  it('a path at depth 1 holds its children only, not the folder', async () => {
    for (const o of [
      'plone.app.querystring.operation.string.path',
      'plone.app.querystring.operation.string.absolutePath',
    ]) {
      const data = await querystringSearch('/', {
        query: [{ i: 'path', o, v: '/_test_data::1' }],
        b_start: 0,
        b_size: 200,
      });
      const paths = data.items.map((i) => new URL(i['@id']).pathname);
      assert.ok(paths.length > 1, `${o}: the fixture has children`);
      assert.ok(!paths.includes('/_test_data'), `${o}: the folder itself is not a result`);
      const deeper = paths.filter((p) => p.split('/').filter(Boolean).length > 2);
      assert.deepStrictEqual(deeper, [], `${o}: nothing below the children`);
    }
  });

  // An ignored criterion answers with the whole collection, which reads
  // exactly like a filter that matched everything -- the failure mode that
  // hid the missing Title branch. A criterion this mock cannot apply is
  // refused, as an operation the site does not have already is.
  it('refuses a criterion it cannot apply, rather than answering unfiltered', async () => {
    const res = await fetch(`${baseUrl}/@querystring-search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        query: [{ i: 'path', o: 'plone.app.querystring.operation.string.inventedPath', v: '/_test_data' }],
        b_size: 50,
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(JSON.stringify(body), /inventedPath|path/);
  });

  // Description is a ZCTextIndex, as Title is, and a criterion on it is passed
  // to the catalog un-munged: whole words, unless one ends in `*`. A listing
  // that filters on it was refused with a 400 once an unapplied criterion
  // stopped being a warning, and its page drew no blocks.
  it('a Description criterion finds the items whose description has that word', async () => {
    const descriptionContains = (v) =>
      querystringSearch('/', {
        query: [
          { i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/_test_data' },
          { i: 'Description', o: 'plone.app.querystring.operation.string.contains', v },
        ],
        metadata_fields: ['id', 'description'],
        b_size: 200,
      });
    const paths = (data) => data.items.map((i) => new URL(i['@id']).pathname);

    const found = await descriptionContains('accordion');
    assert.ok(paths(found).includes('/_test_data/accordion-test-page'), JSON.stringify(paths(found)));
    assert.ok(paths(found).includes('/_test_data/accordion-nested-page'), JSON.stringify(paths(found)));
    for (const item of found.items) {
      assert.match(item.description, /\baccordion\b/i, new URL(item['@id']).pathname);
    }

    assert.deepStrictEqual(paths(await descriptionContains('accordio')), [], 'a part of a word is not a word');
    assert.deepStrictEqual(paths(await descriptionContains('accordio*')).sort(), paths(found).sort());
  });

  it('absolutePath filter returns items under that path', async () => {
    const data = await querystringSearch('/', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.absolutePath',
          v: '/_test_data',
        },
      ],
      b_start: 0,
      b_size: 50,
    });

    assert.ok(data.items_total > 0, 'should return items');
    for (const item of data.items) {
      const itemPath = new URL(item['@id']).pathname;
      assert.ok(
        itemPath.startsWith('/_test_data'),
        `${itemPath} should start with /_test_data`,
      );
    }
  });

  it('empty query returns all content', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [],
      b_start: 0,
      b_size: 5,
    });

    assert.ok(data.items_total > 0, 'should return items with empty query');
    assert.equal(data.items.length, 5, 'b_size should limit results');
  });

  it('pagination works', async () => {
    const page1 = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      b_start: 0,
      b_size: 3,
    });
    const page2 = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
      ],
      b_start: 3,
      b_size: 3,
    });

    assert.equal(page1.items.length, 3);
    assert.equal(page2.items.length, 3);
    // Pages should not overlap
    const page1Ids = page1.items.map((i) => i.id);
    const page2Ids = page2.items.map((i) => i.id);
    for (const id of page1Ids) {
      assert.ok(!page2Ids.includes(id), `${id} should not appear in both pages`);
    }
  });
});

describe('@search', () => {
  // Volto's searchContent sends an array option as `name:list=` (Zope's
  // marshalling), e.g. several content types; a single one as `name=`.
  const search = async (qs) => (await fetch(`${baseUrl}/@search?${qs}`, {
    headers: { Accept: 'application/json' },
  })).json();

  it('reads a `:list` option as that option, as Zope does', async () => {
    const data = await search('SearchableText=Test*&portal_type:list=Event');
    assert.ok(data.items.length > 0, 'should find the test event');
    for (const item of data.items) assert.equal(item['@type'], 'Event', `${item['@id']} is not an Event`);
  });

  it('a `:list` option with several values keeps all of them', async () => {
    const data = await search('SearchableText=Test*&portal_type:list=Event&portal_type:list=Document');
    const types = new Set(data.items.map((i) => i['@type']));
    assert.deepEqual([...types].sort(), ['Document', 'Event']);
  });

  it('path.depth=0 at a page\'s @search is that page alone, as Plone answers it', async () => {
    // The admin looks a link target up this way (copy-from-target), b_size 1.
    const data = await (await fetch(`${baseUrl}/_test_data/test-page/@search?path.depth=0&metadata_fields=_all&b_size=1`, {
      headers: { Accept: 'application/json' },
    })).json();
    assert.equal(data.items_total, 1);
    assert.equal(new URL(data.items[0]['@id']).pathname, '/_test_data/test-page');
  });

  it('block_types finds the pages using a block type, nested ones included', async () => {
    // plone.volto's block_types index: every block's @type, containers' children too.
    const accordions = await search('block_types=accordion');
    const paths = accordions.items.map((i) => new URL(i['@id']).pathname);
    assert.ok(paths.includes('/_test_data/accordion-test-page'), 'a top-level accordion');
    for (const item of accordions.items) assert.notEqual(new URL(item['@id']).pathname, '/_test_data/another-page');
    const columns = await search('block_types=column');
    assert.ok(columns.items.some((i) => new URL(i['@id']).pathname === '/_test_data/container-test-page'), 'a column inside columns');
  });

  it('object_provides IBlocks finds the items that have blocks, whatever their type', async () => {
    // The volto.blocks behavior marks its items with IBlocks (a schema-only
    // behavior marks with what it provides), and the catalog indexes it as
    // object_provides: how a visitor asks for every page without naming types.
    const pages = await search('object_provides=plone.restapi.behaviors.IBlocks&b_size=9999');
    const everything = await search('b_size=9999');
    assert.ok(everything.items.some((i) => i['@type'] === 'Image'), 'the fixtures hold an Image to leave out');
    assert.ok(pages.items.some((i) => new URL(i['@id']).pathname === '/_test_data/accordion-test-page'), 'a page');
    for (const item of pages.items) {
      const page = await getContent(new URL(item['@id']).pathname);
      assert.ok(page.blocks_layout, `${item['@id']} (${item['@type']}) has no blocks`);
    }
  });

  it('refuses object_provides for an interface it does not model', async () => {
    // Answering with nothing would read as "no item provides it".
    const res = await fetch(`${baseUrl}/@search?object_provides=plone.app.contenttypes.interfaces.IImage`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 400);
  });

  it('pages a listing by b_start / b_size, items_total staying the whole', async () => {
    const all = await search('path.depth=1&path.query=/_test_data');
    const page1 = await search('path.depth=1&path.query=/_test_data&b_size=5');
    const page2 = await search('path.depth=1&path.query=/_test_data&b_size=5&b_start=5');
    assert.ok(all.items.length > 10, 'the fixture folder has more than two pages');
    assert.equal(page1.items_total, all.items.length);
    assert.deepEqual(page1.items.map((i) => i['@id']), all.items.slice(0, 5).map((i) => i['@id']));
    assert.deepEqual(page2.items.map((i) => i['@id']), all.items.slice(5, 10).map((i) => i['@id']));
  });
});

describe('navigation', () => {
  it('returns children in folder order', async () => {
    const data = await getContent('/_test_data');

    const nav = data['@components']?.navigation;
    assert.ok(nav, 'should have navigation component');

    // _test_data itself should be in the nav tree
    const testDataNav = nav.items?.find(
      (i) => new URL(i['@id']).pathname === '/_test_data',
    );
    assert.ok(testDataNav, 'should have _test_data in navigation');
    assert.ok(testDataNav.items?.length > 0, 'should have children');

    // Children should be in alphabetical directory order
    const childIds = testDataNav.items.map(
      (i) => new URL(i['@id']).pathname.split('/').pop(),
    );
    for (let k = 1; k < childIds.length; k++) {
      assert.ok(
        childIds[k - 1] <= childIds[k],
        `Expected folder order: "${childIds[k - 1]}" should be <= "${childIds[k]}"`,
      );
    }
  });

  it('excludes Image type items from navigation', async () => {
    const data = await getContent('/_test_data');

    const nav = data['@components']?.navigation;
    const testDataNav = nav.items?.find(
      (i) => new URL(i['@id']).pathname === '/_test_data',
    );

    // _test_data contains test-image-1 and test-image-2 (type: Image)
    // These should be excluded from navigation
    const childIds = testDataNav.items.map(
      (i) => new URL(i['@id']).pathname.split('/').pop(),
    );
    assert.ok(!childIds.includes('test-image-1'), 'should exclude Image items');
    assert.ok(!childIds.includes('test-image-2'), 'should exclude Image items');
  });

  it('portal_type selection.none excludes the listed types', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
        {
          i: 'portal_type',
          o: 'plone.app.querystring.operation.selection.none',
          v: ['Image', 'File'],
        },
      ],
      b_start: 0,
      b_size: 50,
    });

    const ids = data.items.map((i) => i.id);
    assert.ok(ids.length > 0, 'should still return non-Image items');
    assert.ok(!ids.includes('test-image-1'), 'selection.none must drop Images');
    assert.ok(!ids.includes('test-image-2'), 'selection.none must drop Images');
    for (const item of data.items) {
      assert.notEqual(item['@type'], 'Image', `${item.id} should not be an Image`);
    }
  });

  it('portal_type selection.any keeps only the listed types', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [
        {
          i: 'path',
          o: 'plone.app.querystring.operation.string.relativePath',
          v: '.',
        },
        {
          i: 'portal_type',
          o: 'plone.app.querystring.operation.selection.any',
          v: ['Image'],
        },
      ],
      b_start: 0,
      b_size: 50,
    });

    const ids = data.items.map((i) => i.id);
    assert.ok(ids.includes('test-image-1'), 'selection.any must keep Images');
    for (const item of data.items) {
      assert.equal(item['@type'], 'Image', `${item.id} should be an Image`);
    }
  });
});

describe('@site', () => {
  it('returns plone.default_language so Volto 19 SSR can resolve initialLang', async () => {
    // Volto 19's server.jsx reads
    // `state.site.data['plone.default_language']` as the middle fallback in
    // its language-resolution chain. If our mock omits this key, the
    // SSR's `toReactIntlLang(undefined)` crashes with a 500.
    // (Volto 18 used `config.settings.defaultLanguage` here instead — the
    // contract moved from frontend config to backend response.)
    const res = await fetch(`${baseUrl}/@site`, { headers: { Accept: 'application/json' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(typeof data['plone.default_language'], 'string', '@site must include plone.default_language as a string');
    assert.ok(Array.isArray(data['plone.available_languages']), '@site must include plone.available_languages as an array (read by ManageTranslations)');
  });
});

describe('preview_image_link (volto.preview_image_link behaviour)', () => {
  // Plone's RelationChoiceFieldSerializer returns ISerializeToJsonSummary of the
  // LINKED object (plone.restapi serializer/relationfield.py:23), and plone.volto
  // registers a JSONSummarySerializerMetadata utility that adds image_field and
  // image_scales to every summary (plone.volto/src/plone/volto/summary.py).
  // So the field arrives as a summary of the Image, not a bare url string.
  it('serialises preview_image_link as a summary of the linked Image', async () => {
    const res = await fetch(`${baseUrl}/_test_data/preview-image-link`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    const pil = data.preview_image_link;

    assert.equal(typeof pil, 'object', 'preview_image_link must be a summary object, not a string');
    assert.ok(pil['@id'].endsWith('/_test_data/images/test-image-1'), `got ${pil['@id']}`);
    assert.equal(pil['@type'], 'Image');
    // image_field is NULL on a relation summary — verified against real Plone
    // 6.1.5 (restapi 9.15.6) and 6.2.1 (10.0.2). The catalog BRAIN has 'image',
    // the relation summary does not. Consumers must key off image_scales.
    assert.equal(pil.image_field, null, 'real Plone leaves image_field null here');
    assert.ok(pil.image_scales, 'summary must carry image_scales');
    assert.deepEqual(Object.keys(pil.image_scales), ['image']);
    assert.equal(pil.image_scales.image[0].width, 400);
    assert.equal(pil.image_scales.image[0].height, 300);
    assert.equal(pil.image_scales.image[0].download, '@@images/image');
  });
});

describe('image_scales ladder', () => {
  // An Image's synthesised summary must offer the SAME rungs real Plone does,
  // `plone.allowed_sizes`: every box smaller than the source, scaled to fit.
  //
  // It used to offer two, `preview` and `large`, each `Math.min`-ed against the
  // source -- so for anything narrower than 400px BOTH came back at the
  // original width, and the summary advertised three names for one size. A
  // 149px logo painted into a 45px carousel box had no finer rung to pick, and
  // block-sanity's over-download check reported exactly that: "no offered scale
  // is finer: the smallest is 149px". The ladder was the defect, not the site's
  // configuration. Two sibling generators in the same file (getLeadImageScales,
  // generateScalesForField) already built it correctly.
  //
  // Asserted as the EXACT rung set, not "more than none": the old
  // `Object.keys(scales).length > 0` passed on the two-rung version, which is
  // how this survived.
  it('offers every allowed_sizes rung below the source, scaled to fit', async () => {
    const res = await fetch(`${baseUrl}/_test_data/preview-image-link`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const meta = (await res.json()).preview_image_link.image_scales.image[0];

    // The source is 400x300, so `preview` (400) and everything above it is NOT
    // smaller than the source and is left out, exactly as Plone leaves it out.
    assert.deepEqual(Object.keys(meta.scales).sort(), ['icon', 'mini', 'thumb', 'tile']);
    assert.deepEqual(
      Object.fromEntries(Object.entries(meta.scales).map(([n, s]) => [n, [s.width, s.height]])),
      { icon: [32, 24], tile: [64, 48], thumb: [128, 96], mini: [200, 150] },
      'each rung fits the box and keeps the 4:3 aspect',
    );
    for (const [name, scale] of Object.entries(meta.scales)) {
      assert.equal(scale.download, `@@images/image/${name}`, `${name} download is relative`);
    }
  });

  // The summary used to hardcode `image/jpeg` and `<id>.jpg` whatever the file
  // was, so a PNG logo was advertised as a JPEG under a filename that does not
  // exist. A consumer picking a format from the summary was told a fiction.
  it('reports the image file it actually has, not a hardcoded jpeg', async () => {
    const res = await fetch(`${baseUrl}/_test_data/preview-image-link`, {
      headers: { Accept: 'application/json' },
    });
    const meta = (await res.json()).preview_image_link.image_scales.image[0];
    assert.equal(meta['content-type'], 'image/svg+xml');
    assert.equal(meta.filename, 'test-image-1.svg');
  });
});

describe('picture blocks', () => {
  // Real Plone's serializer gives an object inside the content the scales of
  // the item its `@id` names. Our content export stores only the resolveuid
  // reference, so the mock must synthesise the scales the same way — otherwise
  // frontends building a srcset from the value see nothing, and fixtures have
  // to hand-embed the shape.
  //
  // The scales are keyed under `image` and `download` is RELATIVE to the image
  // object.
  it("puts the referenced Image's image_scales inside the url reference", async () => {
    const res = await fetch(`${baseUrl}/_test_data/image-block-resolveuid`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    const { url } = data.blocks['image-1'];

    assert.ok(
      url['@id'].endsWith('/_test_data/images/test-image-1'),
      `resolveuid should resolve to the image object, got ${url['@id']}`,
    );
    assert.ok(url.image_scales, 'the reference must carry image_scales');
    assert.equal(data.blocks['image-1'].image_scales, undefined, 'not beside it on the block');

    const meta = url.image_scales.image[0];
    assert.equal(meta.width, 400, 'width comes from the referenced Image');
    assert.equal(meta.height, 300, 'height comes from the referenced Image');
    assert.equal(meta.download, '@@images/image', 'download is relative to the image object');
    assert.ok(meta.scales && Object.keys(meta.scales).length > 0, 'expected nested scales');
  });

  it('gives no scales to a block that names no image', async () => {
    const res = await fetch(`${baseUrl}/_test_data/image-block-resolveuid`, {
      headers: { Accept: 'application/json' },
    });
    const data = await res.json();
    // the title block must not sprout image_scales
    assert.equal(data.blocks['title-1'].image_scales, undefined);
  });
});

// A deployable export must bundle every referenced blob's bytes; the docs mount
// declares the generated screenshots/video (git-ignored, produced by
// record-doc-assets / cache-restore). On a fresh checkout / cache miss they are
// absent, so a full export legitimately fails on the missing bytes — skip then,
// like export-markdown-mount. This runs where the assets exist (locally, and the
// record job after `pnpm docs:assets`); the media gate is the presence check.
const HAVE_ASSETS = fs.existsSync(path.resolve(import.meta.dirname, '../../docs/images/accordion-edit.png'))
  && fs.existsSync(path.resolve(import.meta.dirname, '../../docs/static/hydra-demo.mp4'));

describe('/@export (tree export, json | markdown)', { skip: HAVE_ASSETS ? false : 'generated doc assets absent — run `pnpm docs:assets` first' }, () => {
  it('exports json as a zip distribution that validates clean', async () => {
    const res = await fetch(`${baseUrl}/@export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'json' }),
    });
    assert.equal(res.status, 200, 'export succeeded');
    // Same wire format as real plone.exportimport @export: a ZIP.
    assert.equal(res.headers.get('content-type'), 'application/zip');
    const buf = Buffer.from(await res.arrayBuffer());
    assert.equal(buf[0], 0x50); assert.equal(buf[1], 0x4b); // zip magic "PK"

    // Extract it and confirm it's a real, importable distribution.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-test-'));
    try {
      fs.writeFileSync(path.join(dir, 'export.zip'), buf);
      execFileSync('unzip', ['-q', '-o', 'export.zip'], { cwd: dir });
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'content/__metadata__.json'), 'utf8'));
      assert.ok(meta._data_files_.length > 0, 'distribution lists data files');
      assert.ok(fs.existsSync(path.join(dir, 'content', meta._data_files_[0])), 'first data file present');
      // Blob files referenced by the tree must actually be in the tar.
      for (const blob of meta._blob_files_) {
        assert.ok(fs.existsSync(path.join(dir, 'content', blob)), `blob present: ${blob}`);
      }
      // And it passes the same validator the mounts are checked with.
      const { validate, checkIntegrity } = contentValidator;
      const contentDir = path.join(dir, 'content');
      assert.deepEqual(validate(contentDir).errors, [], 'validate: no errors');
      assert.deepEqual(checkIntegrity(contentDir).errors, [], 'checkIntegrity: no errors');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports markdown using the prototypes passed in the body (mock API needs no config)', async () => {
    const res = await fetch(`${baseUrl}/@export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'markdown',
        prototypes: { matched: '<block is="slate" value="${p,h*,ul,ol,blockquote,strong,em/slate}" />' },
      }),
    });
    assert.equal(res.status, 200);
    // Our markdown extension returns the same ZIP container as real Plone's
    // @export, holding the emitted markdown trees instead of exportimport JSON.
    assert.equal(res.headers.get('content-type'), 'application/zip');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-md-test-'));
    try {
      fs.writeFileSync(path.join(dir, 'e.zip'), Buffer.from(await res.arrayBuffer()));
      execFileSync('unzip', ['-q', '-o', 'e.zip'], { cwd: dir });
      const mdFiles = [];
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (e.name.endsWith('.md')) mdFiles.push(p);
      });
      walk(dir);
      assert.ok(mdFiles.length > 0, 'zip contains markdown files');
      assert.ok(fs.readFileSync(mdFiles[0], 'utf8').length > 0, 'markdown file has content');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects an unknown format', async () => {
    const res = await fetch(`${baseUrl}/@export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'yaml' }),
    });
    assert.equal(res.status, 400);
  });
});

describe('@types schemas', () => {
  it('gives every type its layouts, which the admin reads without asking', async () => {
    // Volto's display menu does `schema.layouts.filter(...)` with no guard —
    // real Plone sends `layouts` for every type, so it has never had to. A
    // schema without it throws inside the toolbar's More menu and takes the
    // whole menu down with it: no Manage Translations, no rename, no workflow,
    // and nothing on screen to say why.
    const types = ['Document', 'Folder', 'Event', 'News Item'];
    for (const type of types) {
      // A type's schema is for a signed-in user, as in Plone.
      const res = await fetch(`${baseUrl}/@types/${encodeURIComponent(type)}`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${mintToken('admin')}` },
      });
      assert.equal(res.status, 200, `${type} has a schema`);
      const schema = await res.json();
      assert.ok(
        Array.isArray(schema.layouts) && schema.layouts.length > 0,
        `${type} must say which layouts it has, got ${JSON.stringify(schema.layouts)}`,
      );
    }
  });
});

// Which SearchableText operations the backend has — and the mock must be
// honest about it. `string.search` (raw, un-munged terms for elastic) is NOT
// core Plone: it comes from a plone.app.querystring fork that some production
// sites run. Stock Plone 6.2 (plone.app.querystring 3.0.0,
// demo.plone.org) offers only `contains` and answers anything else with
// 400 "Invalid query.". The mock used to accept `string.search` while
// advertising only `contains`, so a frontend that sent it passed every test
// here and returned nothing on a real 6.2 site.
//
// Stock is the default. MOCK_QUERYSTRING_SEARCH=1 is the fork; it is read per
// request so both can be tested in one process.
const CONTAINS = 'plone.app.querystring.operation.string.contains';
const SEARCH = 'plone.app.querystring.operation.string.search';

async function textOperations() {
  const res = await fetch(`${baseUrl}/@querystring`, {
    headers: { Accept: 'application/json' },
  });
  return (await res.json()).indexes.SearchableText.operations;
}

async function textSearch(op, term) {
  return fetch(`${baseUrl}/@querystring-search`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      query: [{ i: 'SearchableText', o: op, v: term }],
      b_size: 1000,
    }),
  });
}

const ids = (data) => data.items.map((i) => i['@id']).sort();

describe('SearchableText operations: stock Plone 6.2 (default)', () => {
  it('advertises only contains', async () => {
    assert.deepEqual(await textOperations(), [CONTAINS]);
  });

  it('rejects string.search the way Plone does', async () => {
    const res = await textSearch(SEARCH, 'accordion');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).message, 'Invalid query.');
  });
});

describe('SearchableText operations: the querystring fork (MOCK_QUERYSTRING_SEARCH=1)', () => {
  before(() => {
    process.env.MOCK_QUERYSTRING_SEARCH = '1';
  });
  after(() => {
    delete process.env.MOCK_QUERYSTRING_SEARCH;
  });

  it('advertises contains and search, as a site running the fork does', async () => {
    assert.deepEqual(await textOperations(), [CONTAINS, SEARCH]);
  });

  it('search passes OR through: the union of both terms', async () => {
    // Each side through the SAME raw operation: `contains` would also match
    // "accordions"/"tables" by its automatic prefix, which raw search only
    // does when the reader types `*`.
    const a = ids(await (await textSearch(SEARCH, 'accordion')).json());
    const b = ids(await (await textSearch(SEARCH, 'table')).json());
    assert.ok(a.length && b.length, 'fixture must hold both terms');
    const union = [...new Set([...a, ...b])].sort();
    assert.ok(union.length > a.length && union.length > b.length);

    const res = await textSearch(SEARCH, 'accordion OR table');
    assert.equal(res.status, 200);
    assert.deepEqual(ids(await res.json()), union);
  });

  it('search prefixes only where the reader typed *', async () => {
    const exact = ids(await (await textSearch(SEARCH, 'accord')).json());
    const prefixed = ids(await (await textSearch(SEARCH, 'accord*')).json());
    assert.ok(prefixed.length > exact.length);
  });

  it('contains still munges: OR is not an operator there', async () => {
    const union = [
      ...new Set([
        ...ids(await (await textSearch(CONTAINS, 'accordion')).json()),
        ...ids(await (await textSearch(CONTAINS, 'table')).json()),
      ]),
    ].sort();
    const res = await textSearch(CONTAINS, 'accordion OR table');
    assert.notDeepEqual(ids(await res.json()), union);
  });
});

// Content mounted under a prefix (`/_test_data`) keeps its internal path
// references as authored — `/image-scales-test/test-image.png` — which name
// nothing on this site: the item is at `/_test_data/image-scales-test/...`. A
// real site has one root, so its references resolve; the mount has to give
// them the prefix its items got. Only a reference that does NOT resolve as
// written and DOES under the mount is changed, so nothing that works today
// moves. (A frontend mounting its fixtures at /_test_data inside a larger site
// hit this: a content block whose pictogram is fetched server-side 500'd.)
describe('internal references under a prefix mount', () => {
  const get = async (p) =>
    (await fetch(`${baseUrl}${p}`, { headers: { Accept: 'application/json' } })).text();

  it('a reference to another mounted item gets the mount prefix', async () => {
    // showcase-page links `/another-page`, which exists only as
    // /_test_data/another-page.
    const text = await get('/_test_data/showcase-page');
    assert.ok(text.includes('"/_test_data/another-page"'), 'the link should resolve under the mount');
    assert.ok(!text.includes('"/another-page"'), 'the unmounted path should be gone');
  });

  it('a link held as [{"@id": path}] gets the prefix too, the item\'s own @id does not move', async () => {
    // container-test-page's teasers link `href: [{"@id": "/test-page"}]` — the
    // shape Plone stores a link widget in. Only the ITEM's @id is its identity;
    // an @id inside a field is a reference like any other.
    const page = JSON.parse(await get('/_test_data/container-test-page'));
    const hrefs = Object.values(page.blocks)
      .flatMap((b) => Object.values(b.blocks || {}))
      .filter((b) => b['@type'] === 'teaser')
      .map((b) => b.href[0]['@id']);
    assert.ok(hrefs.length > 0, 'fixture has teasers');
    for (const href of hrefs) assert.match(href, /^\/_test_data\//, `unmounted teaser link ${href}`);
    assert.equal(page['@id'].replace(/^http:\/\/[^/]+/, ''), '/_test_data/container-test-page');
  });

  it('a reference that names nothing under the mount either is left alone', () => {
    // Content that names nothing anywhere can't be committed — the mock refuses
    // to serve it — so it is made here, and handed to the rewrite directly:
    // there is no right answer to give it, so it stays as authored.
    const { mountInternalRefs } = mockPloneApi;
    const content = {
      '@id': '/_test_data/showcase-page',
      blocks: { a: { '@type': 'teaser', href: [{ '@id': '/no-such-page-anywhere' }] } },
    };
    const out = mountInternalRefs(content, '/_test_data/showcase-page');
    assert.equal(out.blocks.a.href[0]['@id'], '/no-such-page-anywhere');
  });
});

// An exportimport mount's redirects.json, beside its content dir. A key may be
// physical ("/Plone/old"), as plone.exportimport round-trips it, or site-relative
// ("/old"), as a converted tree stores it (a site that converts its export does, and prefixes on
// import). Both must serve. The site-relative form used to THROW while the mount
// was parsed, so every 404 on that mount went through the lookup and became a 500.
describe('redirects.json of an exportimport mount', () => {
  const mock = mockPloneApi;
  const MOUNT = '/_redirects_test';
  let root;
  let mount;

  const writeRedirects = (map) =>
    fs.writeFileSync(path.join(root, 'redirects.json'), JSON.stringify(map));
  const get = (p) =>
    fetch(`${baseUrl}/++api++${MOUNT}${p}`, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
    });
  const assertRedirectsTo = async (from, to) => {
    const res = await get(from);
    assert.equal(res.status, 302);
    const location = res.headers.get('location');
    assert.ok(location.endsWith(`/++api++${MOUNT}${to}`), location);
  };

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-redirects-'));
    const site = path.join(root, 'content', 'plone_site_root');
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, 'data.json'), JSON.stringify({ '@id': '/Plone', '@type': 'Plone Site' }));
    mount = { mountPath: MOUNT, dirPath: path.join(root, 'content') };
    mock.CONTENT_MOUNTS.unshift(mount);
  });
  after(() => {
    mock.CONTENT_MOUNTS.splice(mock.CONTENT_MOUNTS.indexOf(mount), 1);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('physical keys, as plone.exportimport writes them, redirect', async () => {
    writeRedirects({ '/Plone/old': '/Plone/new' });
    await assertRedirectsTo('/old', '/new');
  });

  it('site-relative keys, as a converted tree stores them, redirect', async () => {
    writeRedirects({ '/old': '/new' });
    await assertRedirectsTo('/old', '/new');
  });

  it('a path with no redirect is a 404, not a 500, whichever form the file uses', async () => {
    writeRedirects({ '/old': '/new' });
    assert.equal((await get('/no-such-page')).status, 404);
    writeRedirects({ '/Plone/old': '/Plone/new' });
    assert.equal((await get('/no-such-page')).status, 404);
  });

  it('a key that is not a path is refused, naming both accepted forms', () => {
    writeRedirects({ 'old': '/new' });
    assert.throws(() => mock.getRedirectTarget(`${MOUNT}/old`), /is not a path/);
  });
});

/**
 * Where this mock must FAIL.
 *
 * Twice now a real-Plone bug has hidden behind this file being more forgiving
 * than Plone: an invented @order endpoint our adapter was written against, and a
 * @copy that overwrote where Plone renames. A mock that accepts what the CMS
 * rejects does not make tests pass, it makes them meaningless — so each of these
 * pins a refusal, with Plone's own status and wording.
 */
describe('refusals, as Plone refuses', () => {
  const token = 'strictness-suite';
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };

  it('has no @order endpoint', async () => {
    // plone.restapi orders via PATCH on the container. This route existed here
    // and nowhere else, so the adapter that used it 404'd against every real
    // Plone while the contract suite stayed green.
    const res = await fetch(`${baseUrl}/_test_data/@order`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ obj_id: 'anything', delta: 'top' }),
    });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.match(body.error.message, /PATCH on the container/);
  });

  it('refuses to order something that holds no children', async () => {
    // another-page is authored is_folderish: false — it holds nothing, so there
    // is no order to set.
    const res = await fetch(`${baseUrl}/_test_data/another-page`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ ordering: { obj_id: 'x', delta: 'top' } }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /ordering is not supported/);
  });

  it('refuses a reorder computed against an order it does not share', async () => {
    // Plone's own check: if the client's subset is not in the server's order,
    // the client is looking at a stale table and the move would hit the wrong
    // row.
    const res = await fetch(`${baseUrl}/_test_data`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        ordering: {
          obj_id: 'accordion-test-page',
          delta: 'top',
          subset_ids: ['this-one-does-not-exist', 'nor-this'],
        },
      }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /ordering mismatch/);
  });

  it('refuses to create a type it does not have', async () => {
    const res = await fetch(`${baseUrl}/_test_data`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ '@type': 'Documnet', title: 'Typo' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error.message, /Invalid type/);
  });

  it('creates the Template the admin\'s "Make Template" posts', async () => {
    // Inka's backend copies Document's type for Template, and the admin posts
    // one whenever an author turns a page into a template
    // (RAZZLE_TEMPLATE_TYPE=Template). The create path here has always known
    // it — `contentType === 'Document' || contentType === 'Template'` — but
    // the type guard above did not, so every Make Template save was refused
    // with "Invalid type: Template" and four template specs timed out waiting
    // for a save that could never land.
    const res = await fetch(`${baseUrl}/_test_data`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ '@type': 'Template', title: 'A layout' }),
    });
    const created = await res.json();
    assert.equal(res.status, 201, JSON.stringify(created));
    assert.equal(created['@type'], 'Template');
  });

  it('does not offer Template in the add menu', async () => {
    // Known, not addable: a template is made from a page with "Make Template",
    // never chosen from the list of things an author may add here.
    // @types verifies a real token, unlike the content routes this suite's
    // `headers` were written for.
    const types = await (
      await fetch(`${baseUrl}/@types`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${mintToken('admin')}` },
      })
    ).json();
    const template = types.find((t) => t.id === 'Template');
    assert.ok(template, '@types lists Template');
    assert.equal(template.addable, false);
    assert.equal(template.immediately_addable, false);
  });

  it('still creates the types it declares, and the File it serves uploads for', async () => {
    // The point is not to refuse everything: what this mock CREATES and what it
    // DECLARES in @types have to be the same set, or the refusal above is just a
    // different way to be wrong.
    //
    // Each with the field its FTI makes required (REQUIRED_ON_CREATE, which is
    // Plone's own: a File without `file` is a ValidationError there too). The
    // check is "the declared set is creatable", not "a bare POST is accepted".
    const required = {
      File: {
        file: {
          filename: 'report.pdf',
          'content-type': 'application/pdf',
          encoding: 'base64',
          data: Buffer.from('a report').toString('base64'),
        },
      },
    };
    for (const type of ['Document', 'Folder', 'File']) {
      const res = await fetch(`${baseUrl}/_test_data`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ '@type': type, title: `A ${type}`, ...(required[type] || {}) }),
      });
      assert.equal(res.status, 201, `${type} should be creatable`);
    }
  });
});

/**
 * Locking and users, which the admin has always half-used.
 *
 * Volto's Edit route locks a document whenever the content carries a `lock` key
 * — this mock has always sent one — and then sends `content.lock.token` as a
 * Lock-Token header on every write. The lock routes here answered a fixed object
 * with no token, had no GET at all, and content always reported {locked:false},
 * so the whole round trip was write-only: a lock could not be read back, the
 * token never travelled, and the unlock on leaving the editor never fired.
 */
describe('locking', () => {
  const headers = (user) => ({
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${tokenFor(user)}`,
  });
  // The mock's OWN minter, not a hand-rolled copy. These tokens used to be
  // built here with the literal signature "fake-signature", which the mock
  // accepted when it never checked one. It verifies now, so every lock request
  // came back 401 — and two of these tests passed anyway, because comparing
  // one absent token to another absent token succeeds. Minting the real thing
  // is what makes them mean something.
  const tokenFor = (user) => mintToken(user);

  const PATH = '/_test_data/test-page';

  it('reports nobody holding it, in two keys', async () => {
    // Read from the CONTENT, which is where Volto reads it: `content.lock` is
    // what its Edit route consults to decide whether locking exists at all and
    // whether to unlock on the way out. There is no GET @lock — nothing asks
    // for one (the adapter POSTs and DELETEs), and plone.restapi's unlocked
    // shape is exactly these two keys.
    const content = await (
      await fetch(`${baseUrl}${PATH}`, { headers: headers('nobody') })
    ).json();
    assert.deepEqual(content.lock, { locked: false, stealable: true });
  });

  it('takes a lock, with a token, and reads it back', async () => {
    const taken = await (
      await fetch(`${baseUrl}${PATH}/@lock`, { method: 'POST', headers: headers('admin') })
    ).json();
    assert.equal(taken.locked, true);
    assert.equal(taken.creator, 'admin', 'the lock belongs to whoever asked');
    assert.ok(taken.token, 'a lock without a token protects nothing');

    // And the CONTENT says so, which is what Volto reads to decide whether to
    // unlock when the editor closes — and is how the lock is read back.
    const content = await (
      await fetch(`${baseUrl}${PATH}`, { headers: headers('admin') })
    ).json();
    assert.equal(content.lock.locked, true);
    assert.equal(content.lock.token, taken.token);
  });

  it('keeps the same token when the holder locks again', async () => {
    // Volto locks on every entry into edit. A new token each time would
    // invalidate the header the open editor is still sending.
    const first = await (
      await fetch(`${baseUrl}${PATH}/@lock`, { method: 'POST', headers: headers('admin') })
    ).json();
    const second = await (
      await fetch(`${baseUrl}${PATH}/@lock`, { method: 'POST', headers: headers('admin') })
    ).json();
    assert.equal(second.token, first.token);
  });

  it('refuses to refresh a lock nobody holds', async () => {
    const res = await fetch(`${baseUrl}/_test_data/another-page/@lock`, {
      method: 'PATCH',
      headers: headers('admin'),
    });
    assert.equal(res.status, 404, 'a refresh must not invent a lock');
  });

  it('releases it, and says so in lock_info', async () => {
    await fetch(`${baseUrl}${PATH}/@lock`, { method: 'POST', headers: headers('admin') });
    const released = await (
      await fetch(`${baseUrl}${PATH}/@lock`, { method: 'DELETE', headers: headers('admin') })
    ).json();
    assert.deepEqual(released, { locked: false, stealable: true });
  });

  it("is the page's, so another editor sees it and can take it over", async () => {
    // Content in this mock is per session; a lock is NOT, because in Plone a
    // lock belongs to the object and every user sees it — that is the whole
    // point of one. An editor who finds a page locked is told who holds it, and
    // Volto's "unlock" sends force to take it over.
    await fetch(`${baseUrl}${PATH}/@lock`, { method: 'POST', headers: headers('admin') });

    const seen = await (
      await fetch(`${baseUrl}${PATH}`, { headers: headers('editor') })
    ).json();
    assert.equal(seen.lock.locked, true, 'the other editor sees the lock');
    assert.equal(seen.lock.creator, 'admin', 'and who is holding it');

    const freed = await (
      await fetch(`${baseUrl}${PATH}/@lock`, {
        method: 'DELETE',
        headers: headers('editor'),
        body: JSON.stringify({ force: true }),
      })
    ).json();
    assert.deepEqual(freed, { locked: false, stealable: true }, 'force takes it over');
  });
});

describe('@users', () => {
  const headers = { Accept: 'application/json' };

  it('lists users in an envelope', async () => {
    const res = await fetch(`${baseUrl}/@users`, { headers });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.items));
    assert.equal(typeof body.items_total, 'number');
    assert.ok(body['@id'].endsWith('/@users'));
    // The member shape plone.restapi answers with.
    for (const key of ['@id', 'id', 'username', 'fullname', 'email', 'roles', 'groups']) {
      assert.ok(key in body.items[0], `a user record has ${key}`);
    }
  });

  it('searches, so a picker has something to narrow', async () => {
    // Against the seeded directory in mock-principals-and-rules.cjs, which is
    // where users live. This asked for `edith` — a name from a SECOND user
    // list that used to sit in mock-plone-api.cjs, where the same account was
    // called Edith Editor. The module calls them Ed Editor, so the search
    // matched nothing the moment the module started answering.
    const body = await (
      await fetch(`${baseUrl}/@users?query=editor`, { headers })
    ).json();
    assert.equal(body.items_total, 1);
    assert.equal(body.items[0].id, 'editor');
  });

  it('404s an id it does not have, rather than inventing the user', async () => {
    // The adapter identifies its session by asking for its own id. Synthesising
    // an answer would make that succeed against a CMS with no such account.
    const res = await fetch(`${baseUrl}/@users/nobody-here`, { headers });
    assert.equal(res.status, 404);
  });

  it('knows the account a session signed in as', async () => {
    // Login accepts any credentials here by design, and a login that succeeds
    // means the account exists — so the two endpoints have to agree. That is
    // what the adapter depends on: it identifies its session by asking for its
    // own id straight after signing in.
    //
    // WITH THE TOKEN, which is the flow being protected. The account is known
    // to the session that signed in, not to the world: an anonymous reader
    // asking after someone else's account gets the same 404 as above, which is
    // what Plone does too. This asserted the anonymous case until the users
    // endpoint moved into mock-principals-and-rules.cjs, where a user belongs
    // to a session — and then nothing served it.
    const login = await fetch(`${baseUrl}/@login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ login: 'newcomer', password: 'secret' }),
    });
    const { token } = await login.json();
    const res = await fetch(`${baseUrl}/@users/newcomer`, {
      headers: { ...headers, Authorization: `Bearer ${token}` },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).id, 'newcomer');
  });
});

// Plone batches a folder's `items` (plone.restapi's HypermediaBatch): 25 by
// default, from `b_start` / `b_size`, with `items_total` the whole folder.
// ploneFetchItems now answers a folder-contents listing from here, so a mock
// that returned every child on every page would page nothing.
describe('folder items batching', () => {
  const items = async (query) => {
    const res = await fetch(`${baseUrl}/_test_data${query}`, { headers: { Accept: 'application/json' } });
    assert.equal(res.status, 200);
    return res.json();
  };

  it('pages the children by b_start / b_size', async () => {
    const all = await items('?b_size=100');
    assert.ok(all.items_total > 3, 'the fixture folder needs more than 3 children');
    const first = await items('?b_start=0&b_size=2');
    const second = await items('?b_start=2&b_size=2');
    assert.equal(first.items.length, 2);
    assert.equal(first.items_total, all.items_total);
    assert.deepEqual(
      [...first.items, ...second.items].map((i) => i['@id']),
      all.items.slice(0, 4).map((i) => i['@id']),
    );
  });

  it('gives the first 25 when not asked', async () => {
    const data = await items('');
    assert.equal(data.items.length, Math.min(25, data.items_total));
  });
});

// A Volto site's summaries carry each item's image (plone.volto adds
// image_field + image_scales to the default metadata), and a folder's `items`
// are summaries like search results are. Checked against demo.plone.org: an
// Image child has image_field "image" and a scale ladder, a page with no image
// has image_field "" and image_scales null. The mock gave folder items neither,
// so a folder view could not show a child's preview.
describe('folder items carry the image fields', () => {
  const child = async (folder, id) => {
    const res = await fetch(`${baseUrl}${folder}?b_size=100`, { headers: { Accept: 'application/json' } });
    assert.equal(res.status, 200);
    const data = await res.json();
    const item = data.items.find((i) => i['@id'].endsWith(`${folder}/${id}`));
    assert.ok(item, `${folder} should list ${id}`);
    return item;
  };

  it('an Image child names its field and carries its scale ladder', async () => {
    const image = await child('/_test_data/images', 'test-image-1');
    assert.equal(image.image_field, 'image');
    const [original] = image.image_scales.image;
    assert.equal(original.width, 400);
    assert.equal(original.height, 300);
    // `thumb` (128), not `preview` (400): the source IS 400 wide, and real Plone
    // leaves out every rung at or above the source rather than listing it at the
    // original size. Checked on demo.plone.org: a 36x36 SVG carries ONE rung
    // (icon 32), a 1126x633 image carries eight and stops below great (1200).
    // This line asked for `preview` and passed only because the generator used
    // to emit `preview` and `large` unconditionally, whatever the source.
    assert.ok(original.scales.thumb.download, 'a small scale to show in a listing');
    assert.equal(original.scales.preview, undefined, 'no rung at or above the source');
  });

  it('a page with no image has an empty field and no scales', async () => {
    const page = await child('/_test_data', 'another-page-2');
    assert.equal(page.image_field, '');
    assert.equal(page.image_scales, null);
  });

  it('matches what a search returns for the same item', async () => {
    const image = await child('/_test_data/images', 'test-image-1');
    const found = await querystringSearch('/_test_data', {
      query: [{ i: 'portal_type', o: 'plone.app.querystring.operation.selection.any', v: ['Image'] }],
      b_size: 100,
    });
    const searched = found.items.find((i) => i['@id'].endsWith('/_test_data/images/test-image-1'));
    assert.ok(searched, 'the search should find test-image-1');
    assert.equal(image.image_field, searched.image_field);
    assert.deepEqual(image.image_scales, searched.image_scales);
  });
});

describe('@breadcrumbs', () => {
  // plone.restapi's breadcrumbs list the page's ancestors and the page — NOT
  // the site root, which comes separately as `root`. The mock used to put a
  // {title: 'Home'} first, so a frontend that renders `items` as given passed
  // every test here and lost its Home crumb against a real Plone.
  // (Compared by path: the mock builds its urls from its configured PORT.)
  const paths = (items) => items.map((i) => new URL(i['@id']).pathname);
  const pathOf = (url) => new URL(url).pathname;

  it('lists the ancestors and the page, not the site root', async () => {
    const res = await fetch(`${baseUrl}/_test_data/@breadcrumbs`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(paths(data.items), ['/_test_data']);
    assert.equal(pathOf(data.root), '/');
  });

  it('the site root has no crumbs', async () => {
    const res = await fetch(`${baseUrl}/@breadcrumbs`, { headers: { Accept: 'application/json' } });
    const data = await res.json();
    assert.deepEqual(data.items, []);
    assert.equal(pathOf(data.root), '/');
  });

  it('the expanded component matches the endpoint', async () => {
    const page = await getContent('/_test_data?expand=breadcrumbs');
    assert.deepEqual(paths(page['@components'].breadcrumbs.items), ['/_test_data']);
  });
});

describe('@querystring-search: date operations', () => {
  // The mock advertises date.largerThan / date.lessThan for its date indexes
  // (/@querystring); a date-range filter sends them. Plone matches an item
  // whose date is after (or before) the value, and never one with no date.
  const AFTER = 'plone.app.querystring.operation.date.largerThan';
  const BEFORE = 'plone.app.querystring.operation.date.lessThan';
  const paths = (data) => data.items.map((i) => new URL(i['@id']).pathname);
  const search = (o, v) =>
    querystringSearch('/_test_data', {
      query: [
        { i: 'path', o: 'plone.app.querystring.operation.string.relativePath', v: '.' },
        { i: 'effective', o, v },
      ],
      b_size: 1000,
    });

  it('largerThan keeps items dated after the value, and none without a date', async () => {
    const found = paths(await search(AFTER, '2024-06-01'));
    assert.ok(found.includes('/_test_data/news'), `news (2024-11-01) should match: ${found}`);
    assert.ok(!found.includes('/_test_data/news-test-page'), 'news-test-page (2023-01-15) should not match');
  });

  it('lessThan keeps items dated before the value', async () => {
    const found = paths(await search(BEFORE, '2024-06-01'));
    assert.ok(found.includes('/_test_data/news-test-page'), `news-test-page should match: ${found}`);
    assert.ok(!found.includes('/_test_data/news'), 'news (2024-11-01) should not match');
  });

  it('an undated item matches neither', async () => {
    const after = paths(await search(AFTER, '1900-01-01'));
    const all = paths(
      await querystringSearch('/_test_data', {
        query: [{ i: 'path', o: 'plone.app.querystring.operation.string.relativePath', v: '.' }],
        b_size: 1000,
      }),
    );
    assert.ok(after.length > 0 && after.length < all.length, `${after.length} dated of ${all.length}`);
  });
});

describe('@querystring-search: sort_on sortable_title', () => {
  // sortable_title is a catalog index made from the title (case folded); items
  // carry no field of that name, so sorting on it must read the title.
  it('orders results by title, A to Z', async () => {
    const data = await querystringSearch('/_test_data', {
      query: [{ i: 'path', o: 'plone.app.querystring.operation.string.relativePath', v: '.' }],
      sort_on: 'sortable_title',
      b_size: 1000,
    });
    const titles = data.items.map((i) => String(i.title ?? '').toLowerCase());
    assert.ok(titles.length > 2);
    assert.deepEqual(titles, [...titles].sort());
  });
});

describe('@search: catalog metadata of a file', () => {
  // Plone's catalog keeps a file's type, its size (as getObjSize formats it) and
  // who made it; a search with metadata_fields=_all returns them.
  it('returns mime_type, getObjSize, portal_type and the creators', async () => {
    const res = await fetch(
      `${baseUrl}/_test_data/@search?path.query=/_test_data/annual-report&path.depth=0&metadata_fields=_all`,
      { headers: { Accept: 'application/json' } },
    );
    assert.equal(res.status, 200);
    const [item] = (await res.json()).items;
    assert.equal(item.title, 'Annual report');
    assert.equal(item.portal_type, 'File');
    assert.equal(item.mime_type, 'application/pdf');
    assert.equal(item.getObjSize, '19.5 KB');
    assert.equal(item.Creator, 'jane.author');
    assert.deepEqual(item.listCreators, ['jane.author']);
  });
});

describe('GET @search sorted by folder order', () => {
  // The Contents view lists a folder's children with
  // sort_on=getObjPositionInParent. Markdown content has no exportimport
  // ordering to arrive in: its order is the folder's `order:` frontmatter
  // (docs/index.md here), so the search has to sort on the position.
  const ORDER = [
    'architecture', 'deploy-and-secure', 'frontend-guide', 'editor-guide',
    'compliance', 'adapters', 'testing', 'examples',
  ];

  async function childIds(query) {
    await mockPloneApi.ready;
    const res = await fetch(`${baseUrl}/docs/@search?path.depth=1&${query}`, {
      headers: { Accept: 'application/json' },
    });
    assert.equal(res.status, 200);
    const { items } = await res.json();
    return items.map((i) => i['@id'].split('/').pop()).filter((id) => ORDER.includes(id));
  }

  it('lists a markdown folder in its `order:`', async () => {
    assert.deepEqual(await childIds('sort_on=getObjPositionInParent'), ORDER);
  });

  it('descending reverses it', async () => {
    assert.deepEqual(
      await childIds('sort_on=getObjPositionInParent&sort_order=descending'),
      [...ORDER].reverse(),
    );
  });
});

/**
 * metadata_fields decides what a summary carries — the mock ignored it.
 *
 * Verified against a real Plone 6.2 + plone.volto backend rather than guessed:
 *
 *   no metadata_fields  16 fields: @id @type description effective end
 *                       getObjSize getRemoteUrl head_title image_field
 *                       image_scales mime_type nav_title review_state start
 *                       title type_title
 *   _all                44 fields — the catalog schema (UID, Subject, id,
 *                       is_folderish, created, portal_type, …)
 *
 * plone.volto widens restapi's own small default set, which is why a listing
 * gets image_scales without asking. What it does NOT get without asking is
 * UID, id, Subject or is_folderish.
 *
 * The mock served its whole brain to every query, so a frontend reading a
 * field the real default set omits stayed green here and lost the value
 * against a real backend — silently, since 10.0.4 logs a rejected field at
 * DEBUG and drops it.
 */
describe('@search: metadata_fields decides what is serialized', () => {
  const search = (qs) =>
    fetch(
      `${baseUrl}/_test_data/@search?path.query=/_test_data/annual-report&path.depth=0${qs}`,
      { headers: { Accept: 'application/json' } },
    );

  it('serves the default set when nothing is asked for', async () => {
    const res = await search('');
    assert.equal(res.status, 200);
    const [item] = (await res.json()).items;
    // In the real default set, so a listing may rely on them.
    assert.equal(item.mime_type, 'application/pdf');
    assert.equal(item.getObjSize, '19.5 KB');
    // NOT in it. A frontend reading these without asking breaks in production.
    for (const field of ['UID', 'id', 'Subject', 'is_folderish']) {
      assert.ok(
        !(field in item),
        `${field} is not in the default set — asking for it must be required`,
      );
    }
  });

  it('adds a catalog column that was asked for', async () => {
    const res = await search('&metadata_fields=UID');
    assert.equal(res.status, 200);
    const [item] = (await res.json()).items;
    assert.ok(item.UID, 'the requested column arrives');
    assert.equal(item.mime_type, 'application/pdf', 'the default set stays');
    assert.ok(!('Subject' in item), 'and nothing else comes with it');
  });

  it('drops an attribute that is not a catalog column', async () => {
    const res = await search('&metadata_fields=getObjPositionInParent');
    assert.equal(res.status, 200);
    const [item] = (await res.json()).items;
    assert.ok(
      !('getObjPositionInParent' in item),
      'a non-column attribute must not be serialized, as 10.0.4 drops it',
    );
  });

  it('_all carries the catalog schema', async () => {
    const res = await search('&metadata_fields=_all');
    assert.equal(res.status, 200);
    const [item] = (await res.json()).items;
    assert.ok(item.UID, '_all reaches beyond the default set');
    assert.equal(item.portal_type, 'File');
  });
});

describe('@@download', () => {
  // @@download serves the field's file as it was uploaded: a download URL names
  // no scale (that is @@images'), so there is nothing to scale it to.
  it("serves an image's original bytes", async () => {
    const original = fs.readFileSync(
      path.join(import.meta.dirname, '../../tests-playwright/fixtures/content', 'penguin1.jpg', 'image', 'penguin1.jpg'),
    );
    const res = await fetch(`${baseUrl}/_test_data/images/penguin1.jpg/@@download/image`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), original);
  });
});
