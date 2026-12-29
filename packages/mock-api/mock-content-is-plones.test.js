/**
 * Creating, listing and editing content, as Plone answers it.
 *
 * Each of these is a place the mock answered differently from Plone, so a
 * client built against the mock could pass here and fail on a real site.
 * Every expectation was checked on a Plone 6.2 site (plone.restapi, a
 * Document created in a language folder; an Image uploaded as a 3×2 PNG).
 */
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { mintToken } from './mock-tokens.js';

process.env.SKIP_CONTENT_VALIDATION = 'true';
const { app, ready } = await import('./mock-plone-api.js');

let server, baseUrl;

const call = async (path, { method = 'GET', token, body, headers = {} } = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, text, data, headers: res.headers };
};

const pathOf = (url) => new URL(url).pathname;

/** A PNG of the given size, red, built here so the test says what it holds. */
function png(width, height) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([length, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from('ff0000'.repeat(width), 'hex')]);
  const pixels = zlib.deflateSync(Buffer.concat(Array.from({ length: height }, () => row)));
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const uploadImage = (token, filename, bytes) =>
  call('/en', {
    method: 'POST',
    token,
    body: {
      '@type': 'Image',
      title: 'An image',
      image: { filename, 'content-type': 'image/png', encoding: 'base64', data: bytes.toString('base64') },
    },
  });

before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('a page created with no title', () => {
  it('is refused, naming the field, and nothing is saved', async () => {
    const token = mintToken('admin');
    const res = await call('/en', {
      method: 'POST',
      token,
      body: { '@type': 'Document', id: 'no-title' },
    });
    assert.equal(res.status, 400);
    assert.equal(res.data?.type, 'BadRequest');
    assert.match(String(res.data?.message), /'message': 'Required input is missing\.'/);
    assert.match(String(res.data?.message), /'field': 'title'/);
    assert.equal((await call('/en/no-title', { token })).status, 404);
  });
});

describe('the id a create makes from a title', () => {
  it('is made unique in its folder with a number, as Plone does', async () => {
    const token = mintToken('admin');
    const ids = [];
    for (let i = 0; i < 2; i += 1) {
      const res = await call('/en', {
        method: 'POST',
        token,
        body: { '@type': 'Document', title: 'Same title' },
      });
      assert.equal(res.status, 201);
      ids.push(res.data.id);
    }
    assert.deepEqual(ids, ['same-title', 'same-title-1']);
  });
});

describe("a folder's items", () => {
  it('include what was added to the folder in this session', async () => {
    const token = mintToken('admin');
    const created = await call('/en', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Just added' },
    });
    assert.equal(created.status, 201);

    const folder = await call('/en', { token });
    const paths = folder.data.items.map((item) => pathOf(item['@id']));
    assert.ok(paths.includes(pathOf(created.data['@id'])), `listed in /en: ${paths}`);
  });
});

describe('what an edit answers', () => {
  it('answers 204 with no body, and saves the edit', async () => {
    const token = mintToken('admin');
    const res = await call('/en/about', {
      method: 'PATCH',
      token,
      body: { description: 'Edited' },
    });
    assert.equal(res.status, 204);
    assert.equal(res.text, '');
    assert.equal((await call('/en/about', { token })).data.description, 'Edited');
  });

  it('answers with the item when asked for it (Prefer: return=representation)', async () => {
    const token = mintToken('admin');
    const res = await call('/en/about', {
      method: 'PATCH',
      token,
      body: { description: 'Edited again' },
      headers: { Prefer: 'return=representation' },
    });
    assert.equal(res.status, 200);
    assert.equal(pathOf(res.data['@id']), '/en/about');
    assert.equal(res.data.description, 'Edited again');
  });
});

describe('an uploaded image', () => {
  it('has the width and height of its file', async () => {
    const token = mintToken('admin');
    const res = await uploadImage(token, 'three-by-two.png', png(3, 2));
    assert.equal(res.status, 201);
    assert.equal(res.data.image.width, 3);
    assert.equal(res.data.image.height, 2);
  });

  it('is downloaded from a scale URL of its full width, which serves it', async () => {
    const token = mintToken('admin');
    const res = await uploadImage(token, 'three-by-two.png', png(3, 2));
    assert.equal(res.status, 201);
    const download = pathOf(res.data.image.download);
    assert.match(download, /^\/en\/three-by-two\.png\/@@images\/image-3-[0-9a-f]{32}\.png$/);

    const served = await fetch(`${baseUrl}${download}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
  });
});

describe("a language's title", () => {
  // The language vocabulary names each language in that language
  // (plone.i18n's language list): checked for en-gb, it and ur.
  for (const [token, title] of [
    ['en-gb', 'English (United Kingdom)'],
    ['it', 'Italiano'],
    ['ur', 'اردو'],
  ]) {
    it(`is ${title} for ${token}`, async () => {
      const session = mintToken('admin');
      const created = await call('/en', {
        method: 'POST',
        token: session,
        body: { '@type': 'Document', title: `In ${token}`, language: token },
      });
      assert.equal(created.status, 201);
      const page = await call(pathOf(created.data['@id']), { token: session });
      assert.deepEqual(page.data.language, { token, title });
    });
  }
});

describe("a listing's date columns", () => {
  // The Contents view asks for the capitalised catalog names and prints each
  // as a date. The mock offered the columns -- they are in its catalog schema
  // and its sortable-index vocabulary -- and answered nothing for every one of
  // them, so every row read "None". A real site fills them from the item.
  it("are the item's own dates, under the catalog's names", async () => {
    const session = mintToken('admin');
    const listed = await call(
      '/en/@search?path=/en&metadata_fields=EffectiveDate&metadata_fields=ModificationDate',
      { token: session },
    );
    const item = listed.data.items.find((i) => i.title === 'About us');
    // What /en/about's own `effective` says.
    assert.equal(item.EffectiveDate, '2025-01-01T00:00:00');
    assert.ok(
      'ModificationDate' in item,
      'the column the listing asked for is answered, even when the item has never been edited',
    );
  });

  it("include `modified`, which the page answers with too", async () => {
    const session = mintToken('admin');
    const listed = await call('/en/@search?path=/en&metadata_fields=modified', {
      token: session,
    });
    const item = listed.data.items.find((i) => i.title === 'About us');
    const page = await call(new URL(item['@id']).pathname, { token: session });
    assert.ok(item.modified);
    assert.equal(item.modified, page.data.modified);
  });
});
