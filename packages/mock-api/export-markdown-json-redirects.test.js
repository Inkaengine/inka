/**
 * A Markdown export of an exportimport (JSON) tree writes its redirects
 * site-relative, as a Markdown tree keeps them: Markdown has no physical path.
 *
 * An exportimport tree's redirects.json holds PHYSICAL paths ("/Plone/old"),
 * which the export copied as they were. Read back as a Markdown tree's, every
 * one named a page under a /Plone folder the site doesn't have, so converting a
 * site to Markdown silently broke all its redirects.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-md-json-redirects-'));
const content = path.join(dist, 'content');
const item = (dir, data) => {
  fs.mkdirSync(path.join(content, dir), { recursive: true });
  fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
};
item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'json-redirects-root-0001', id: 'Plone', title: 'Site' });
item('new', { '@id': '/new', '@type': 'Document', UID: 'json-redirects-new-0001', id: 'new', title: 'New', review_state: 'published' });
fs.writeFileSync(path.join(content, '__metadata__.json'), JSON.stringify({
  _data_files_: ['plone_site_root/data.json', 'new/data.json'], _blob_files_: [], ordering: {},
}));
for (const sibling of ['discussions', 'portlets', 'principals']) {
  fs.writeFileSync(path.join(dist, `${sibling}.json`), sibling === 'principals' ? '{"members":[],"groups":[]}' : '{}');
}
fs.writeFileSync(path.join(dist, 'redirects.json'), JSON.stringify({ '/Plone/old': '/Plone/new' }));

process.env.CONTENT_MOUNTS = `/:${content}`;
const { app, ready } = await import('./mock-plone-api.js');

let server;
let baseUrl;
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
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dist, { recursive: true, force: true });
});

describe('a Markdown export of a JSON tree', () => {
  it('writes its redirects site-relative', async () => {
    const res = await fetch(`${baseUrl}/@export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'markdown' }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-md-json-redirects-out-'));
    try {
      fs.writeFileSync(path.join(out, 'e.zip'), Buffer.from(await res.arrayBuffer()));
      execFileSync('unzip', ['-q', '-o', 'e.zip'], { cwd: out });
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'redirects.json'), 'utf8')), { '/old': '/new' });
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
