/**
 * A JSON export of a Markdown site ships its links as the content gives them,
 * stored by the target's uid as Plone stores a link (links-by-uid.js).
 *
 * A link's summary of its target (a text link's `data.item`, a link field's
 * title and the rest) is the editor's snapshot: Markdown leaves it out, and the
 * mock puts one back as it loads the page, built from its own catalogue, so the
 * frontend reads what an editor's save would have written. That fill-in is the
 * mock's, with mock values in it (a size of "0 KB", no created date); shipped,
 * a backend would store it on every link of a deployed site. So the export
 * leaves out each summary loading put back. One the content gives itself, a
 * snapshot that differs from its target's, is the content's and is kept.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** A markdown site: a page linking to another, in text and in a teaser's link field. */
function markdownMount() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-md-links-'));
  const page = (rel, front, body) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), ['---', ...front, '---', '', ...body, ''].join('\n'));
  };
  page('index.md', [
    '"@type": Document', 'id: site', 'UID: md-links-root-0001', 'title: Site',
    'order:', '  - another', '  - other',
    'blocks-matched: |', '  <block is="slate" value="${p,a/slate}" />',
    'blocks-tagged: |', '  <block is="teaser" href="${a/link}" />',
  ], [
    'See [the other page](./other/index.md), or [the cookie settings](#cookie-settings).',
    '',
    '<block is="teaser">',
    '',
    '[Other](./other/index.md)',
    '',
    '</block>',
    '',
    '<block is="teaser" :href=\'[{"@id":"/other","title":"An older title"}]\' />',
  ]);
  // A sibling the folder's order puts first, so the linked page sits at 1.
  page('another/index.md', [
    '"@type": Document', 'id: another', 'UID: md-links-another-0001', 'title: Another page',
    'blocks-matched: |', '  <block is="slate" value="${p/slate}" />',
  ], ['Text.']);
  page('other/index.md', [
    '"@type": Document', 'id: other', 'UID: md-links-other-0001', 'title: Other page',
    'blocks-matched: |', '  <block is="slate" value="${p/slate}" />',
  ], ['Text.']);
  return dir;
}

function schemasFile() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'md-links-schemas-')), 'schemas.json');
  fs.writeFileSync(file, JSON.stringify({
    slate: { blockSchema: { properties: { value: { widget: 'slate' } } } },
    teaser: { blockSchema: { properties: { href: { widget: 'object_browser', mode: 'link' } } } },
  }));
  return file;
}

/** POST /@export (json); the site root's data.json, and the page as the mock serves it. */
function exportRoot(env) {
  const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'md-links-export-')), 'export.zip');
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const base = 'http://localhost:' + srv.address().port;
        const served = await (await fetch(base + '/++api++/')).json();
        const res = await fetch(base + '/@export', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"format":"json"}',
        });
        if (!res.ok) { console.log('RESULT ' + JSON.stringify({ status: res.status, body: await res.text() })); process.exit(0); }
        require('fs').writeFileSync(${JSON.stringify(zip)}, Buffer.from(await res.arrayBuffer()));
        const out = require('child_process').execFileSync('unzip', ['-p', ${JSON.stringify(zip)}, 'content/plone_site_root/data.json']);
        console.log('RESULT ' + JSON.stringify({ exported: JSON.parse(out), served }));
        process.exit(0);
      });`],
    { env: { ...process.env, PORT: '0', ...env }, encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000) + run.stderr.slice(-2000));
  return JSON.parse(line.slice('RESULT '.length));
}

const ordered = (page) => page.blocks_layout.items.map((uid) => page.blocks[uid]);
const textLinks = (page) => ordered(page)[0].value[0].children.filter((n) => n.type === 'link');
const textLink = (page) => textLinks(page)[0];

describe('@export (json) of markdown ships links as the content gives them', () => {
  const { exported, served } = exportRoot({ CONTENT_MOUNTS: `/:${markdownMount()}`, CONTENT_SCHEMAS: schemasFile() });

  it('the mock serves each link with its summary filled in', () => {
    assert.equal(textLink(served).data.item?.title, 'Other page');
    // As the object browser's search returns the page (metadata_fields: '_all'):
    // its catalog columns, and so not its place in its folder, which is not one.
    assert.equal(textLink(served).data.item?.getObjSize, '0 KB');
    assert.equal('getObjPositionInParent' in textLink(served).data.item, false);
    // `${a/link}` stores ONE reference, so the summary is filled in on it.
    assert.equal(ordered(served)[1].href.title, 'Other page');
  });

  it('a text link is exported without the summary loading put back, by uid', () => {
    assert.deepEqual(textLink(exported).data, { url: 'resolveuid/md-links-other-0001' });
  });

  it('a link to a place on the same page links to no item, so has no summary', () => {
    assert.deepEqual(textLinks(served)[1].data, { url: '#cookie-settings' });
    assert.deepEqual(textLinks(exported)[1].data, { url: '#cookie-settings' });
  });

  it("a link field is exported as the bare link it was written as, by uid", () => {
    assert.deepEqual(ordered(exported)[1].href, { '@id': 'resolveuid/md-links-other-0001' });
  });

  it('a summary the content gives itself is kept', () => {
    assert.deepEqual(ordered(exported)[2].href, [{ '@id': 'resolveuid/md-links-other-0001', title: 'An older title' }]);
  });
});
