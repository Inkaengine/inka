import { describe, it, expect, afterEach, vi } from 'vitest';

// agentApi reads a block's pull destinations (copyFromTargetMapping → blockSync
// → ../context), and HydraSchemaContext.js is JSX inside a .js file, which
// vitest/vite can't transform. Stub it — the same convention as blockSync.test.js
// and copyFromTarget.test.js.
vi.mock('../../context', () => ({
  getHydraSchemaContext: () => ({}),
  setHydraSchemaContext: () => {},
  getLiveBlockData: () => null,
  HydraSchemaProvider: ({ children }) => children,
  useHydraSchemaContext: () => ({}),
}));

// What the CMS answers, through whichever adapter.
const cms = vi.hoisted(() => ({}));
vi.mock('@plone/volto/helpers/Api/Api', () => ({
  default: class {
    get = (path) => cms.get(path);
  },
}));

import config from '@plone/volto/registry';
import { registerAgentApi } from './agentApi';
import { heldImage, releaseImages } from '../../utils/pendingImages';
import { toStoredBlock } from '../../../../inka-mcp/pageFormat.mjs';

describe('agent API before the editor has its page', () => {
  let unregister;
  afterEach(() => unregister?.());

  it('says it has no page yet, and reading the page says why, not a TypeError', () => {
    const live = { current: { properties: null, blockPathMap: {} } };
    unregister = registerAgentApi(live);
    expect(window.__inkaAgent.loaded()).toBe(false);
    expect(() => window.__inkaAgent.getPage()).toThrow(/no page loaded yet/);

    live.current = { properties: { '@type': 'Document', modified: '2026-10-30T00:00:00' }, blockPathMap: {} };
    expect(window.__inkaAgent.loaded()).toBe(true);
    expect(window.__inkaAgent.getPage().version).toBe('2026-10-30T00:00:00');
  });
});

describe('the editor on one page still holding another', () => {
  let unregister;
  afterEach(() => {
    unregister?.();
    window.history.pushState({}, '', '/');
  });

  it('is not loaded until the content it holds IS the page the route names', () => {
    // The route changes first and the content follows. In between, the form
    // still holds the page the admin was on — and `loaded()` meant "there is
    // some content", so every caller that then asked got the OTHER page.
    //
    // view_page rendered the site root for /_test_data/test-page exactly this
    // way: the MCP waited for `loaded()` and `getPage().path === target`, and
    // both were true — the path comes from the URL, the content from the form —
    // so the screenshot was of the root, under the right path, with no error
    // anywhere.
    window.history.pushState({}, '', '/_test_data/test-page/edit');
    const live = {
      current: {
        properties: { '@id': 'http://cms', '@type': 'Plone Site', title: 'Inka' },
        blockPathMap: {},
      },
    };
    unregister = registerAgentApi(live);
    expect(window.__inkaAgent.loaded()).toBe(false);
    expect(() => window.__inkaAgent.getPage()).toThrow(/\/_test_data\/test-page/);

    live.current = {
      properties: {
        '@id': 'http://cms/_test_data/test-page',
        '@type': 'Document',
        title: 'Test Page',
      },
      blockPathMap: {},
    };
    expect(window.__inkaAgent.loaded()).toBe(true);
    expect(window.__inkaAgent.getPage().formData.title).toBe('Test Page');
  });

  it('takes an app-relative @id, which is how the admin stores one', () => {
    window.history.pushState({}, '', '/news/first/edit');
    unregister = registerAgentApi({
      current: { properties: { '@id': '/news/first', '@type': 'Document' }, blockPathMap: {} },
    });
    expect(window.__inkaAgent.loaded()).toBe(true);
  });

  it('is loaded for a page being added, which has no @id yet', () => {
    // Not a fallback: an unsaved page HAS no identity to compare, and its
    // editor is correctly loaded. withNewPage is the caller.
    window.history.pushState({}, '', '/news/add?type=Document');
    unregister = registerAgentApi({
      current: { properties: { '@type': 'Document', title: 'Untitled' }, blockPathMap: {} },
    });
    expect(window.__inkaAgent.loaded()).toBe(true);
  });
});

describe('what a block says about rules that depend on the data', () => {
  let unregister;
  afterEach(() => unregister?.());

  const schemas = (blocksConfig) => {
    const live = {
      current: {
        properties: { '@type': 'Document', blocks: {}, blocks_layout: { items: [] } },
        blockPathMap: {},
        blocksConfig,
        intl: { formatMessage: (m) => m?.defaultMessage ?? '' },
        contentTypeSchema: { title: 'Page', properties: {}, fieldsets: [] },
      },
    };
    unregister = registerAgentApi(live);
    return window.__inkaAgent.getBlockSchemas();
  };

  it('tells an agent about a field it cannot otherwise see, and one that will be refused', () => {
    // The schema an agent reads is resolved once, against no data: `advanced`
    // is absent from it, so without this an agent has no way to learn the
    // field exists at all.
    const enhancer = (args) => args.schema;
    enhancer.config = {
      enhancerType: 'fieldRules',
      fieldRules: {
        advanced: { when: { mode: 'advanced' }, else: false },
        maxItems: { when: { maxItems: { lt: 1 } }, error: 'Too few.' },
        image: { when: { image: { regex: '\\.png$' } }, warning: 'Prefer an SVG.' },
        legacy: false,
      },
    };
    const { types } = schemas({
      hero: {
        id: 'hero',
        title: 'Hero',
        blockSchema: { properties: { mode: { title: 'Mode' } }, fieldsets: [] },
        schemaEnhancer: enhancer,
      },
    });

    expect(types.hero.fieldRules).toEqual({
      advanced: { shownWhen: [{ mode: 'advanced' }] },
      maxItems: { errors: [{ when: { maxItems: { lt: 1 } }, message: 'Too few.' }] },
      image: {
        warnings: [{ when: { image: { regex: '\\.png$' } }, message: 'Prefer an SVG.' }],
      },
    });
    // `legacy: false` is unconditional, so the field is simply not in the
    // schema and there is nothing to say about it.
    expect(types.hero.fieldRules.legacy).toBeUndefined();
  });

  it('says nothing about a block whose rules are all unconditional', () => {
    const enhancer = (args) => args.schema;
    enhancer.config = { enhancerType: 'fieldRules', fieldRules: { b_size: false } };
    const { types } = schemas({
      plain: {
        id: 'plain',
        title: 'Plain',
        blockSchema: { properties: {}, fieldsets: [] },
        schemaEnhancer: enhancer,
      },
    });
    expect(types.plain.fieldRules).toBeUndefined();
  });

  // Plone says a field holds a file by its factory (a lead image's is
  // "Image"): an agent putting a staged file there gives the file itself, not
  // the URL an image block takes.
  it("says which fields hold a file, by the field's factory", () => {
    const { types } = schemas({
      teaser: {
        id: 'teaser',
        title: 'Teaser',
        blockSchema: { properties: { lead: { title: 'Lead', type: 'object', factory: 'Image' }, url: { title: 'URL', widget: 'url' } }, fieldsets: [] },
      },
    });
    expect(types.teaser.blockSchema.properties.lead).toEqual({ title: 'Lead', type: 'object', factory: 'Image' });
    expect(types.teaser.blockSchema.properties.url.factory).toBeUndefined();
  });

  it("says which field a list's items are keyed by, and which lists are plain", () => {
    // A form's fields are keyed by `field_id`, not `@id`. An agent told only
    // that `subblocks` is an object_list read and wrote every field's id as
    // `@id`; the MCP page format now refuses a list region that names none.
    const { types } = schemas({
      form: {
        id: 'form',
        title: 'Form',
        blockSchema: {
          properties: {
            subblocks: { title: 'Fields', widget: 'object_list', idField: 'field_id', allowedBlocks: ['text'], typeField: 'field_type' },
            options: { title: 'Options', widget: 'object_list', subBlocks: false },
          },
          fieldsets: [],
        },
      },
      text: { id: 'text', title: 'Text', blockSchema: { properties: { label: { title: 'Label' } }, fieldsets: [] } },
    });
    expect(types.form.blockSchema.properties.subblocks.idField).toBe('field_id');
    expect(types.form.blockSchema.properties.options.subBlocks).toBe(false);

    // What the MCP server does with those facts: a new field gets its id in
    // `field_id`, and the plain list is stored as it is.
    const stored = toStoredBlock(
      { '@type': 'form', subblocks: [{ field_type: 'text', label: 'Name' }], options: [{ value: 'a' }] },
      { blocksConfig: types, mintId: () => 'f-1' },
    );
    expect(stored.subblocks).toEqual([{ field_type: 'text', label: 'Name', field_id: 'f-1' }]);
    expect(stored.options).toEqual([{ value: 'a' }]);
  });

  it('says nothing about a block with no rules at all', () => {
    const { types } = schemas({
      bare: { id: 'bare', title: 'Bare', blockSchema: { properties: {}, fieldsets: [] } },
    });
    expect(types.bare.fieldRules).toBeUndefined();
  });
});

describe('holding a file an agent adds, until the page is saved', () => {
  let unregister;
  afterEach(() => {
    unregister?.();
    releaseImages();
    delete config.settings.deferImageUploads;
    window.history.pushState({}, '', '/');
  });

  /** The editor of `path`, a page that is folderish or not, in a folder whose @types are `addable`. */
  const editing = (path, { isFolderish, addable }) => {
    window.history.pushState({}, '', `${path}/edit`);
    const asked = [];
    cms.get = async (path) => {
      asked.push(path);
      return Object.entries(addable).map(([id, ok]) => ({ id, addable: ok }));
    };
    unregister = registerAgentApi({
      current: { properties: { '@type': 'Document', is_folderish: isFolderish }, blockPathMap: {} },
    });
    return asked;
  };
  const PNG_BASE64 = btoa(String.fromCharCode(137, 80, 78, 71));

  it("is refused when the site's front end doesn't take held images", async () => {
    editing('/news/page', { isFolderish: false, addable: { Image: true } });
    await expect(window.__inkaAgent.holdFile({ name: 'a.png', type: 'image/png', data: PNG_BASE64 }))
      .rejects.toThrow(/front end .*deferImageUploads/);
  });

  it('holds the file where the image widget would upload it, and returns the reference the page names it by', async () => {
    config.settings.deferImageUploads = true;
    const asked = editing('/news/page', { isFolderish: false, addable: { Image: true } });
    const ref = await window.__inkaAgent.holdFile({ name: 'a.png', type: 'image/png', data: PNG_BASE64 });
    expect(ref).toMatch(/^inka-pending:/);
    const held = heldImage(ref);
    // Beside a page that holds no items, as ImageWidget uploads.
    expect(held.folder).toBe('/news');
    expect(asked).toEqual(['/news/@types']);
    expect(held.file.name).toBe('a.png');
    expect(held.file.type).toBe('image/png');
    expect([...new Uint8Array(await held.file.arrayBuffer())]).toEqual([137, 80, 78, 71]);
  });

  it('holds it inside a page that holds items', async () => {
    config.settings.deferImageUploads = true;
    editing('/news/page', { isFolderish: true, addable: { File: true } });
    const ref = await window.__inkaAgent.holdFile({ name: 'r.pdf', type: 'application/pdf', data: btoa('%PDF') });
    expect(heldImage(ref).folder).toBe('/news/page');
  });

  it("holds it in the site's root when editing the home page", async () => {
    config.settings.deferImageUploads = true;
    window.history.pushState({}, '', '/edit');
    const asked = [];
    cms.get = async (path) => {
      asked.push(path);
      return [{ id: 'Image', addable: true }];
    };
    unregister = registerAgentApi({ current: { properties: { '@type': 'Plone Site', is_folderish: true }, blockPathMap: {} } });
    const ref = await window.__inkaAgent.holdFile({ name: 'a.png', type: 'image/png', data: PNG_BASE64 });
    expect(heldImage(ref).folder).toBe('/');
    expect(asked).toEqual(['/@types']);
  });

  it("is refused when the folder doesn't take that kind of file from this user", async () => {
    config.settings.deferImageUploads = true;
    editing('/news/page', { isFolderish: false, addable: { Image: true, File: false } });
    await expect(window.__inkaAgent.holdFile({ name: 'r.pdf', type: 'application/pdf', data: btoa('%PDF') }))
      .rejects.toThrow('You can’t add files to /news, so this one can’t be saved there.');
  });
});
