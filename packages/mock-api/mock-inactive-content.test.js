// A page outside its publication dates is not in the catalog.
//
// Plone's effectiveRange index drops an item whose `effective` is in the
// future or whose `expires` has passed, for anyone without a role that may see
// inactive content. This mock had no notion of it: a page scheduled for next
// month answered every search the moment it was saved, which is the one thing
// scheduling is supposed to prevent, and the `show_inactive` criterion that
// turns the exclusion off had nothing to turn off.
//
// `_showInactive` is not a filter on items: it reads the authenticated user's
// roles, and the criterion's value is the list of roles that may see inactive
// content. A user holding one of them gets `show_inactive: True` and sees
// everything; anyone else gets False, whatever they asked for. So an anonymous
// visitor cannot ask their way into a future page.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString();

// Its own content, because the catalog reads what is on disk: four pages whose
// publication dates are the only thing that differs between them.
const PAGES = {
  future: { effective: iso(30) },
  expired: { effective: iso(-60), expires: iso(-30) },
  current: { effective: iso(-30), expires: iso(30) },
  undated: {},
};

function tree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-inactive-'));
  for (const [id, dates] of Object.entries(PAGES)) {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(
      path.join(dir, id, 'data.json'),
      JSON.stringify({
        '@type': 'Document',
        UID: `inactive-${id}-0001`,
        id,
        title: id,
        review_state: 'published',
        ...dates,
      }),
    );
  }
  return dir;
}

process.env.CONTENT_MOUNTS = `/:${tree()}`;
const { app } = await import('./mock-api-server.js');
const { mintToken } = await import('./mock-tokens.js');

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

/** The pages a search answers, by id. */
async function found(query, token) {
  const res = await fetch(`${baseUrl}/@querystring-search`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      query: query ?? [
        { i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/' },
      ],
      b_size: 200,
    }),
  });
  assert.equal(res.status, 200);
  const { items } = await res.json();
  return items.map((i) => i['@id'].split('/').pop()).sort();
}

describe('content outside its publication dates', () => {
  it('leaves out a page whose effective date has not arrived', async () => {
    assert.ok(!(await found()).includes('future'));
  });

  it('leaves out a page that has expired', async () => {
    assert.ok(!(await found()).includes('expired'));
  });

  it('keeps a page inside its dates, and one with no dates at all', async () => {
    assert.deepEqual(await found(), ['current', 'undated']);
  });
});

describe('the show_inactive criterion', () => {
  const asking = (roles) => [
    { i: 'path', o: 'plone.app.querystring.operation.string.absolutePath', v: '/' },
    { i: 'show_inactive', o: 'plone.app.querystring.operation.string.showInactive', v: roles },
  ];

  it('shows them to a reader holding one of the roles it names', async () => {
    assert.deepEqual(await found(asking(['Manager', 'Editor']), mintToken('admin')), [
      'current', 'expired', 'future', 'undated',
    ]);
  });

  it('grants an anonymous visitor nothing, and still answers them', async () => {
    assert.deepEqual(await found(asking(['Manager'])), ['current', 'undated']);
  });

  it('grants nothing when it names a role nobody has', async () => {
    assert.deepEqual(await found(asking(['NoSuchRole']), mintToken('admin')), [
      'current', 'undated',
    ]);
  });
});
