/**
 * A frontend that finds its templates by search can't list them by path in
 * its schemas: it names them by content type instead, as a query in
 * `allowedLayouts` / `allowedTemplates` ({ portal_type: [...] }). The editor is
 * sent the paths the frontend found; the validator finds the same documents in
 * the content it is given, and every check sees paths, as the editor does.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { resolveTemplateQueries, checkContent } = require('./plone-content-validator.js');

const doc = (path, type, extra = {}) => ({
  rel: path,
  data: { '@id': `http://site.example${path}`, '@type': type, id: path.split('/').pop(), UID: `${path}-uid`, ...extra },
});

describe('resolveTemplateQueries', () => {
  const documents = [
    doc('/templates/our-reports', 'Layout'),
    doc('/templates/a-snippet', 'Snippet'),
    doc('/fr/templates/un-snippet', 'Snippet'),
    doc('/templates/site-footer', 'Template'),
    doc('/page', 'Document'),
  ];

  it("replaces a query with the paths of the documents of its types, where the query was", () => {
    const schemas = {
      _page: {
        blockSchema: {
          properties: {
            items: { widget: 'blocks_layout', allowedLayouts: ['/templates/built-in', { portal_type: ['Layout'] }] },
            footer: { widget: 'blocks_layout', allowedLayouts: ['/templates/site-footer'] },
          },
        },
      },
      section: {
        blockSchema: { properties: { blocks: { widget: 'blocks_layout', allowedTemplates: [{ portal_type: ['Snippet'] }] } } },
      },
    };
    const resolved = resolveTemplateQueries(schemas, documents);
    assert.deepEqual(resolved._page.blockSchema.properties.items.allowedLayouts, ['/templates/built-in', '/templates/our-reports']);
    assert.deepEqual(resolved._page.blockSchema.properties.footer.allowedLayouts, ['/templates/site-footer']);
    assert.deepEqual(resolved.section.blockSchema.properties.blocks.allowedTemplates, [
      '/fr/templates/un-snippet',
      '/templates/a-snippet',
    ]);
    // The schemas given are left as they were.
    assert.deepEqual(schemas._page.blockSchema.properties.items.allowedLayouts[1], { portal_type: ['Layout'] });
  });

  it("resolves a block's own allowedLayouts too", () => {
    const resolved = resolveTemplateQueries({ frame: { allowedLayouts: [{ portal_type: ['Layout'] }] } }, documents);
    assert.deepEqual(resolved.frame.allowedLayouts, ['/templates/our-reports']);
  });

  it('refuses an entry that is neither a path, null nor a portal_type query', () => {
    for (const bad of [{ path: '/templates' }, { portal_type: 'Layout' }, { portal_type: [] }, 3]) {
      assert.throws(
        () => resolveTemplateQueries({ _page: { blockSchema: { properties: { items: { allowedLayouts: [bad] } } } } }, documents),
        /allowedLayouts/,
        JSON.stringify(bad),
      );
    }
  });

  it('leaves no schemas as none', () => {
    assert.equal(resolveTemplateQueries(null, documents), null);
  });
});

describe('checkContent with templates named by type', () => {
  // A snippet a site made: its blocks hold slots and name no template. No page
  // uses it yet; the site offers it, by its type.
  const snippet = doc('/templates/a-snippet', 'Snippet', {
    blocks: { s: { '@type': 'slate', '@template': { slot: 'default' } } },
    blocks_layout: { items: ['s'] },
  });
  const schemas = (allowedTemplates) => ({
    _page: { blockSchema: { properties: { items: { widget: 'blocks_layout', allowedTemplates } } } },
  });
  const unused = (r) => r.errors.filter((e) => e.includes('nothing uses it as a template'));

  it('is not reported as unused when the site offers its type', () => {
    assert.deepEqual(unused(checkContent([snippet], { schemas: schemas([{ portal_type: ['Snippet'] }]) })), []);
  });

  it('is reported when the site offers another type', () => {
    assert.equal(unused(checkContent([snippet], { schemas: schemas([{ portal_type: ['Layout'] }]) })).length, 1);
  });
});
