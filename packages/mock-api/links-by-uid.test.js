/**
 * A JSON export stores every link to an item in it by the item's uid, as
 * Plone stores a link an editor saves: plone.restapi's block deserializer
 * turns a path into `resolveuid/<uid>`, and plone.exportimport's import skips
 * it, so a path in an export stays a path. Stored by uid, a link follows the
 * item when it moves and can be switched to the item's translation.
 *
 * Every place plone.restapi does it: `url`, `href` and `preview_image`
 * strings at any depth, any `{"@id": …}` (a link or image picker's, a block's
 * `@template`), and `{"@type": "URL", "value": …}`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { linksByUid, linksByPath, linkByPath } from './links-by-uid.js';

const UIDS = { '/about': 'about-uid', '/files/report.pdf': 'report-uid', '/templates/layout': 'layout-uid' };
const uidOf = (path) => UIDS[path];
const stored = (blocks) => linksByUid(blocks, uidOf);

describe('linksByUid', () => {
  it('stores each place a link is by uid', () => {
    const blocks = stored({
      t: { '@type': 'teaser', href: [{ '@id': '/about', title: 'About' }] },
      b: { '@type': 'button', url: '/about' },
      c: { '@type': 'card', href: '/about', preview_image: '/about' },
      i: { '@type': 'image', url: '/files/report.pdf' },
      s: { '@type': 'slate', value: [{ type: 'p', children: [{ type: 'link', data: { url: '/about' }, children: [{ text: 'About' }] }] }] },
      l: { '@type': 'slate', '@template': { '@id': '/templates/layout', slot: 'main' } },
      u: { '@type': 'listing', target: { '@type': 'URL', value: '/about' } },
    });
    assert.deepEqual(blocks.t.href, [{ '@id': 'resolveuid/about-uid', title: 'About' }]);
    assert.equal(blocks.b.url, 'resolveuid/about-uid');
    assert.equal(blocks.c.href, 'resolveuid/about-uid');
    assert.equal(blocks.c.preview_image, 'resolveuid/about-uid');
    assert.equal(blocks.i.url, 'resolveuid/report-uid');
    assert.equal(blocks.s.value[0].children[0].data.url, 'resolveuid/about-uid');
    assert.deepEqual(blocks.l['@template'], { '@id': 'resolveuid/layout-uid', slot: 'main' });
    assert.deepEqual(blocks.u.target, { '@type': 'URL', value: 'resolveuid/about-uid' });
  });

  it('reaches nested blocks', () => {
    const blocks = stored({ g: { '@type': 'grid', blocks: { x: { '@type': 'card', href: '/about' } } } });
    assert.equal(blocks.g.blocks.x.href, 'resolveuid/about-uid');
  });

  it('keeps what follows the item', () => {
    const blocks = stored({
      a: { url: '/files/report.pdf/@@download/file' },
      b: { url: '/about#contact' },
      c: { url: '/about?x=1' },
      d: { url: '/files/report.pdf/view' },
      e: { url: '/about/' },
      f: { url: '/files/report%2Epdf' },
    });
    assert.deepEqual(Object.values(blocks).map((b) => b.url), [
      'resolveuid/report-uid/@@download/file',
      'resolveuid/about-uid#contact',
      'resolveuid/about-uid?x=1',
      'resolveuid/report-uid/view',
      'resolveuid/about-uid',
      'resolveuid/report-uid',
    ]);
  });

  it('leaves what is not a link to an item in the export', () => {
    const kept = [
      'https://example.org/about', 'mailto:someone@example.org', '#top', '/', '//example.org/x',
      'resolveuid/about-uid', '/missing', '/about/missing',
    ];
    const blocks = stored(Object.fromEntries(kept.map((url, i) => [i, { url }])));
    assert.deepEqual(Object.values(blocks).map((b) => b.url), kept);
  });

  it('leaves a field that is not a link, and an id that is not a path', () => {
    const blocks = stored({ f: { '@type': 'form', title: '/about', subblocks: [{ '@id': '8apm9-s0' }] } });
    assert.equal(blocks.f.title, '/about');
    assert.deepEqual(blocks.f.subblocks, [{ '@id': '8apm9-s0' }]);
  });

  it('leaves what it is given as it was', () => {
    const blocks = { b: { url: '/about' } };
    stored(blocks);
    assert.equal(blocks.b.url, '/about');
  });
});

/**
 * The reverse, for the one consumer that cannot read a uid: the Markdown
 * emitter writes a site path (`[About](../about)`), so a page served from a
 * Markdown mount — stored by uid like any other, because the mount is decoded
 * through the same export conversion — has to come back as paths before it is
 * written out. Round-tripping it is what keeps `--markdown` a no-op.
 */
describe('linksByPath', () => {
  const PATHS = Object.fromEntries(Object.entries(UIDS).map(([path, uid]) => [uid, path]));
  const pathOf = (uid) => PATHS[uid];

  it('puts back every link linksByUid stored', () => {
    const authored = {
      t: { '@type': 'teaser', href: [{ '@id': '/about', title: 'About' }] },
      b: { '@type': 'button', url: '/about' },
      c: { '@type': 'card', href: '/about', preview_image: '/about' },
      i: { '@type': 'image', url: '/files/report.pdf' },
      s: { '@type': 'slate', value: [{ type: 'p', children: [{ type: 'link', data: { url: '/about' }, children: [{ text: 'About' }] }] }] },
      l: { '@type': 'slate', '@template': { '@id': '/templates/layout', slot: 'main' } },
      u: { '@type': 'listing', target: { '@type': 'URL', value: '/about' } },
    };
    assert.deepEqual(linksByPath(linksByUid(authored, uidOf), pathOf), authored);
  });

  it('keeps what follows the item: a view, a fragment, a query', () => {
    assert.equal(linkByPath('resolveuid/report-uid/@@download/file', pathOf), '/files/report.pdf/@@download/file');
    assert.equal(linkByPath('resolveuid/about-uid#team', pathOf), '/about#team');
    assert.equal(linkByPath('resolveuid/about-uid?q=1', pathOf), '/about?q=1');
    assert.equal(linkByPath('resolveuid/report-uid/download', pathOf), '/files/report.pdf/download');
  });

  it('leaves a uid it does not know, and anything that is not one', () => {
    assert.equal(linkByPath('resolveuid/gone-uid', pathOf), 'resolveuid/gone-uid');
    assert.equal(linkByPath('/about', pathOf), '/about');
    assert.equal(linkByPath('https://example.org/about', pathOf), 'https://example.org/about');
  });
});
