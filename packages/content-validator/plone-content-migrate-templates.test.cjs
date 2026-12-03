// `plone-content migrate-templates`: content stored before #895 keeps a block's
// template membership in five fields beside its own; the command moves it into
// the block's @template object, for a site taking this version.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, 'plone-content.cjs');

function site(pages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-templates-'));
  for (const [name, page] of Object.entries(pages)) {
    fs.mkdirSync(path.join(dir, 'content', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'content', name, 'data.json'), JSON.stringify(page, null, 2) + '\n');
  }
  return dir;
}
const read = (dir, name) => fs.readFileSync(path.join(dir, 'content', name, 'data.json'), 'utf8');

describe('plone-content migrate-templates', () => {
  it("moves each block's membership into @template, as written, and leaves the rest", () => {
    const dir = site({
      page: {
        '@id': '/page',
        '@type': 'Document',
        blocks: {
          a: { '@type': 'slate', value: [], templateId: '/templates/t', templateInstanceId: 'i', slotId: 'default', fixed: false, readOnly: false },
          b: { '@type': 'slateTable', table: { fixed: true } },
        },
        blocks_layout: { items: ['a', 'b'] },
      },
      plain: { '@id': '/plain', '@type': 'Document', blocks: { c: { '@type': 'slate', value: [] } }, blocks_layout: { items: ['c'] } },
    });
    const plainBefore = read(dir, 'plain');
    const out = execFileSync('node', [CLI, 'migrate-templates', path.join(dir, 'content')], { encoding: 'utf8' });
    assert.match(out, /migrate-templates: 1 page\(s\) written/);
    const page = JSON.parse(read(dir, 'page'));
    assert.deepEqual(page.blocks.a, {
      '@type': 'slate',
      value: [],
      '@template': { '@id': '/templates/t', instance: 'i', slot: 'default', fixed: false, readOnly: false },
    });
    assert.deepEqual(page.blocks.b, { '@type': 'slateTable', table: { fixed: true } });
    assert.ok(read(dir, 'page').startsWith('{\n  "'), 'keeps the indent');
    assert.equal(read(dir, 'plain'), plainBefore, 'a page with nothing to move is not written');
  });

  it('a second run changes nothing', () => {
    const dir = site({ p: { '@id': '/p', blocks: { a: { '@type': 'slate', slotId: 's' } }, blocks_layout: { items: ['a'] } } });
    execFileSync('node', [CLI, 'migrate-templates', path.join(dir, 'content')]);
    const out = execFileSync('node', [CLI, 'migrate-templates', path.join(dir, 'content')], { encoding: 'utf8' });
    assert.match(out, /migrate-templates: 0 page\(s\) written/);
  });
});
