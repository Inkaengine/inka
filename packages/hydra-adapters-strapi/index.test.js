import { afterEach, describe, it, expect, vi } from 'vitest';
import { StrapiAdapter } from './index.js';

afterEach(() => vi.unstubAllGlobals());

const TAG = { type: 'relation', relation: 'manyToMany', target: 'api::tag.tag' };
const page = {
  title: { type: 'string' },
  parent: { type: 'relation', relation: 'manyToOne', target: 'api::page.page', inversedBy: 'children' },
};

/** A Strapi holding /news, whose content types the test gives. */
const site = ({ published = false, attributes = {}, held = {}, types = {} } = {}) => {
  const writes = [];
  const entry = { documentId: 'n1', title: 'News', slug: 'news', publishedAt: null };
  const schemas = {
    page: { info: { pluralName: 'pages' }, attributes: { ...page, ...attributes } },
    tag: { info: { pluralName: 'tags' }, attributes: { title: { type: 'string' } } },
    ...types,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, { method = 'GET', body } = {}) => {
      const { pathname, searchParams } = new URL(url);
      const status = searchParams.get('status');
      if (method !== 'GET') {
        writes.push([method, pathname, status, body && JSON.parse(body).data]);
        return Response.json({ data: { ...entry, documentId: 'new' } });
      }
      const name = pathname.split('/api/hydra/schema/')[1];
      if (name) return Response.json(schemas[name]);
      if (pathname === '/api/pages/n1') return Response.json({ data: { ...entry, ...held } });
      if (status === 'published') {
        return Response.json({ data: published ? [{ documentId: 'n1', publishedAt: '2026-01-01' }] : [] });
      }
      return Response.json({ data: searchParams.get('filters[slug][$eq]') === 'copy' ? [] : [entry] });
    }),
  );
  const adapter = new StrapiAdapter({ cmsBaseUrl: 'https://cms.example', token: 't' });
  return { ask: (intent, args) => adapter.dispatch(intent, { path: '/news', ...args }), writes };
};

/** Strapi publishes on any write that does not say otherwise. */
describe('a write says which state it leaves', () => {
  const statuses = async (published) => {
    const { ask, writes } = site({ published });
    await ask('content.update', { data: { title: 'Newer' } });
    await ask('content.order', { targetIndex: 0 });
    await ask('content.move', { targetParentPath: '/' });
    return writes.map(([, , status]) => status);
  };

  it('a draft stays a draft', async () => {
    expect(await statuses(false)).toEqual(['draft', 'draft', 'draft']);
  });

  it('a published page stays published', async () => {
    expect(await statuses(true)).toEqual(['published', 'published', 'published']);
  });

  it('a new page is a draft', async () => {
    const { ask, writes } = site();
    await ask('content.create', { parentPath: '/', data: { title: 'New', id: 'new' } });
    expect(writes[0].slice(0, 3)).toEqual(['POST', '/api/pages', 'draft']);
  });
});

describe('terms, with the state', () => {
  const roads = { documentId: 't1', title: 'Roads' };

  it("asks for each of the site's lists of terms", async () => {
    const { ask } = site({
      attributes: { tags: TAG, topic: { ...TAG, relation: 'manyToOne' } },
      held: { tags: [roads], topic: null },
    });
    const { publish, update } = await ask('state.getForms');
    expect(update.schema.properties).toEqual({
      tags: { title: 'tags', type: 'array', vocabulary: 'tags', choices: [['t1', 'Roads']] },
      topic: { title: 'topic', type: 'string', vocabulary: 'tags', choices: [] },
    });
    expect(update.data).toEqual({ tags: ['t1'], topic: null });
    expect(publish).toEqual(update);
  });

  it('leaves out relations that are not lists of terms', async () => {
    const { ask } = site({
      attributes: {
        related: { ...TAG, target: 'api::page.page' },
        owner: { ...TAG, target: 'admin::user' },
        // Setting this would take the tag from another page.
        mine: { ...TAG, relation: 'oneToMany', mappedBy: 'page' },
        untitled: { ...TAG, target: 'api::colour.colour' },
      },
      types: { colour: { info: { pluralName: 'colours' }, attributes: { hex: { type: 'string' } } } },
    });
    const forms = await ask('state.getForms');
    expect(Object.keys(forms)).toEqual(['publish']);
    expect(forms.publish.schema.properties).toEqual({});
  });

  it('sets them in place, or in the write that publishes', async () => {
    const { ask, writes } = site({ attributes: { tags: TAG }, held: { tags: [] } });
    await ask('state.transition', { id: 'update', data: { tags: ['t1'] } });
    await ask('state.transition', { id: 'publish', data: { tags: ['t1'] } });
    expect(writes).toEqual([
      ['PUT', '/api/pages/n1', 'draft', { tags: ['t1'] }],
      ['PUT', '/api/pages/n1', 'published', { tags: ['t1'] }],
    ]);
  });
});
