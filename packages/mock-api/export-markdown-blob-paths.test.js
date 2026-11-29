/**
 * A Markdown export of a Markdown tree writes each file where the tree has it.
 *
 * A folder's `blobs:` names each file by its path (`cards/adding.mp4`), which
 * may be where something else writes it: the docs' demo clips are recorded to
 * `videos/<component>/<name>.mp4`. The export named every file afresh, beside
 * its folder's index.md or in a folder of its item's id, so exporting the docs
 * again moved every clip out of the place it is recorded to.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

const site = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-md-blob-paths-'));
fs.writeFileSync(path.join(site, 'index.md'), '---\n"@type": Plone Site\nUID: plone_site_root\nid: site\ntitle: Site\n---\n');
fs.mkdirSync(path.join(site, 'videos', 'cards'), { recursive: true });
fs.mkdirSync(path.join(site, 'videos', 'tabs'), { recursive: true });
const VIDEOS = `---
"@type": Document
UID: videos-0001
id: videos
title: Videos
review_state: published
blobs:
  - file: cards/adding.mp4
    uid: video-cards-0001
    id: cards-adding.mp4
  - file: tabs/adding.mp4
    uid: video-tabs-0001
    id: tabs-adding.mp4
  - file: intro.mp4
    uid: video-intro-0001
---
`;
fs.writeFileSync(path.join(site, 'videos', 'index.md'), VIDEOS);
const MP4 = { 'cards/adding.mp4': 'cards clip', 'tabs/adding.mp4': 'tabs clip', 'intro.mp4': 'intro clip' };
for (const [file, bytes] of Object.entries(MP4)) fs.writeFileSync(path.join(site, 'videos', file), bytes);

process.env.CONTENT_MOUNTS = `/:${site}`;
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
  fs.rmSync(site, { recursive: true, force: true });
});

describe('a Markdown export of a Markdown tree', () => {
  it('writes each file at the path its folder names it by', async () => {
    const res = await fetch(`${baseUrl}/@export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'markdown' }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-md-blob-paths-out-'));
    try {
      fs.writeFileSync(path.join(out, 'e.zip'), Buffer.from(await res.arrayBuffer()));
      execFileSync('unzip', ['-q', '-o', 'e.zip'], { cwd: out });
      const videos = fs.readFileSync(path.join(out, 'videos', 'index.md'), 'utf8');
      for (const [file, bytes] of Object.entries(MP4)) {
        assert.match(videos, new RegExp(`\\n {2}- file: ${file.replace('.', '\\.')}\\n`));
        assert.equal(fs.readFileSync(path.join(out, 'videos', file), 'utf8'), bytes);
      }
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });
});
