import { slotOf } from '@volto-hydra/helpers/templateMembership.js';
/**
 * A slot id is the author's name for a place content goes. The mock serves a
 * Markdown page's template blocks with the slots the Markdown gives them, and
 * its Markdown export writes them as they are: it makes none up from a region
 * when it loads, and leaves none out when it exports.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

function mount({ secondSlot }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-slots-'));
  const group = (instance, second) => [
    `<block is="group" templateId="/t" ${instance}slotId="example" :fixed="true" :readOnly="true">`,
    '', `<block is="slate" templateId="/t" ${instance}slotId="body" :fixed="false">`, '', 'First.', '', '</block>',
    '', `<block is="slate" templateId="/t" ${instance}${second} :fixed="false">`, '', 'Second.', '', '</block>',
    '', '</block>', '',
  ];
  const front = (id, uid, title) => ['---', '"@type": Document', `id: ${id}`, `UID: ${uid}`, `title: ${title}`,
    'blocks-matched: |', '  <block is="slate" value="${p/slate}" />',
    'blocks-tagged: |', '  <block is="group">', '    <region name="items" widget="blocks_layout">',
    '      <block is="slate" value="${p/slate}" />', '    </region>', '  </block>', '---', ''];
  fs.writeFileSync(path.join(dir, 'index.md'), [
    ...front('site', 'md-slots-root-00001', 'Site'),
    ...group('templateInstanceId="i1" ', secondSlot ? `slotId="${secondSlot}"` : ''),
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 't.md'), [
    ...front('t', 'md-slots-tmpl-00001', 'T'),
    ...group('', 'slotId="body"'),
  ].join('\n'));
  return dir;
}

function schemas() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'md-slots-schemas-')), 'schemas.json');
  fs.writeFileSync(file, JSON.stringify({
    group: { blockSchema: { properties: { items: { widget: 'blocks_layout' } } } },
    slate: { blockSchema: { properties: { value: { widget: 'slate' } } } },
  }));
  return file;
}

function start(env) {
  return spawnSync(process.execPath, ['-e', `const m = require(${JSON.stringify(MODULE)});
    m.ready.then(async () => {
      const srv = m.app.listen(0);
      await require('events').once(srv, 'listening');
      const page = await (await fetch('http://localhost:' + srv.address().port + '/++api++/')).json();
      console.log('RESULT ' + JSON.stringify(page));
      process.exit(0);
    }, (e) => { console.error('REFUSED ' + e.message); process.exit(3); });`],
  { env: { ...process.env, PORT: '0', ...env }, encoding: 'utf8', timeout: 60_000 });
}

function served(env) {
  const run = start(env);
  assert.equal(run.status, 0, run.stderr.slice(-3000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000) + run.stderr.slice(-2000));
  return JSON.parse(line.slice('RESULT '.length));
}

describe("a Markdown page's template slots are the Markdown's", () => {
  it('the slots the Markdown gives are served as they are, side by side included', () => {
    const page = served({ CONTENT_MOUNTS: `/:${mount({ secondSlot: 'body' })}`, CONTENT_SCHEMAS: schemas() });
    const group = Object.values(page.blocks).find((b) => b['@type'] === 'group');
    assert.equal(slotOf(group), 'example');
    assert.deepEqual(group.blocks_layout.items.map((id) => slotOf(group.blocks[id])), ['body', 'body']);
  });

  it('a template block the Markdown gives no slot is refused, not given one', () => {
    const run = start({ CONTENT_MOUNTS: `/:${mount({ secondSlot: null })}`, CONTENT_SCHEMAS: schemas() });
    assert.notEqual(run.status, 0, 'the mock served a template block with no slot');
    assert.match(run.stderr, /missing @template slot|names no slot/, run.stderr.slice(-2000));
  });
});
