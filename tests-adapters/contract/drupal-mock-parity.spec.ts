import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PORTS } from '../../tests-playwright/ports';

/**
 * Our Drupal mock, held to a real Drupal, request by request.
 *
 * The browser journey runs on the mock, so whatever it gets wrong the journey
 * proves nothing about. Each scenario here is asked of both, and what comes back
 * has to be the same: status, fields, values, order, and the words of a refusal.
 *
 * Teaching the adapter a new request? Ask it here first.
 */

/** One request and what came of it, with what differs between any two sites taken out. */
interface Exchange {
  asked: string;
  status: number;
  answer: unknown;
}

type Ask = (
  who: string | null,
  method: string,
  at: string,
  body?: unknown,
  headers?: Record<string, string>,
  /** The one part of the answer that is compared. */
  only?: string,
) => Promise<any>;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Ids become the order they turned up in, and times of this run become "now". */
function normaliser(base: string) {
  const ids = new Map<string, string>();
  const text = (value: string) => {
    const at = Date.parse(value);
    if (
      /^\d{4}-\d\d-\d\dT/.test(value) &&
      Math.abs(Date.now() - at) < 86_400_000
    ) {
      return '(now)';
    }
    return value.replaceAll(base, '').replace(UUID, (id) => {
      if (!ids.has(id)) ids.set(id, `(id ${ids.size + 1})`);
      return ids.get(id)!;
    });
  };
  const walk = (value: any, top = false): any => {
    if (typeof value === 'string') return text(value);
    if (Array.isArray(value)) return value.map((each) => walk(each));
    if (value === null || typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      if (key === 'jsonapi') continue;
      // Where each thing is, over and over. Which pages of a listing there are
      // is told.
      if (key === 'links' && !Array.isArray(value.links)) {
        if (top) out.links = Object.keys(value.links).sort();
        continue;
      }
      // Where in Drupal's own code a refusal came from.
      if (value.detail !== undefined && ['via', 'source', 'code'].includes(key))
        continue;
      // Kept as text, which PHP and Node do not write alike.
      out[key] =
        key === 'field_hydra_blocks' && value[key]
          ? walk(JSON.parse(value[key]))
          : walk(value[key]);
    }
    return out;
  };
  return { text, walk };
}

async function transcript(
  base: string,
  scenario: (ask: Ask) => Promise<void>,
): Promise<Exchange[]> {
  const { text, walk } = normaliser(base);
  const said: Exchange[] = [];
  await scenario(async (who, method, at, body, headers = {}, only) => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(`${base}${at}`, {
      method,
      headers: {
        Accept: 'application/vnd.api+json',
        ...(who
          ? {
              Authorization: `Basic ${btoa(who.includes(':') ? who : `${who}:${who}`)}`,
            }
          : {}),
        ...(body !== undefined && !raw
          ? { 'Content-Type': 'application/vnd.api+json' }
          : {}),
        ...headers,
      },
      body: raw
        ? (body as any)
        : body === undefined
          ? undefined
          : JSON.stringify(body),
    });
    const type = res.headers.get('content-type') ?? '';
    const bytes = Buffer.from(await res.arrayBuffer());
    const answer = type.includes('json')
      ? JSON.parse(bytes.toString())
      : // How Drupal draws a page for people is its theme's business.
        {
          type: type.split(';')[0],
          ...(type.includes('html') ? {} : { bytes: bytes.length }),
        };
    said.push({
      asked: `${who ?? 'visitor'} ${method} ${text(decodeURIComponent(at))}`,
      status: res.status,
      answer: walk(only ? answer[only] : answer, true),
    });
    return answer;
  });
  return said;
}

const NODES = '/jsonapi/node/page';
const LINKS = '/jsonapi/menu_link_content/menu_link_content';
/** Drupal's files outlive its database, and a name already taken is changed. */
const RUN = Date.now();
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const filed = (name: string) => ({
  'Content-Type': 'application/octet-stream',
  'Content-Disposition': `file; filename="${name}"`,
});
const q = (params: Record<string, string | string[]>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const each of [value].flat()) search.append(key, each);
  }
  return `?${search}`;
};
const at = (path: string) => `/hydra/node${q({ path })}`;

const PLAIN: Record<string, (ask: Ask) => Promise<void>> = {
  'what the site is': async (ask) => {
    for (const who of ['admin', null, 'admin:wrong']) {
      await ask(who, 'GET', '/hydra');
      await ask(who, 'GET', '/hydra/type');
      await ask(who, 'GET', '/hydra/type/page/fields');
      await ask(who, 'GET', '/hydra/menu/main');
    }
    await ask('admin', 'GET', '/hydra/type/article/fields');
    await ask('admin', 'GET', '/hydra/type/nonsense/fields');
    await ask('admin', 'GET', '/hydra/menu/footer');
    await ask('admin', 'GET', '/hydra/menu/nonsense');
  },

  'who is signed in': async (ask) => {
    for (const who of [null, 'admin:wrong']) {
      await ask(who, 'GET', '/jsonapi', undefined, {}, 'meta');
    }
    const { meta } = await ask(
      'admin',
      'GET',
      '/jsonapi',
      undefined,
      {},
      'meta',
    );
    const { id } = meta.links.me.meta;
    await ask('admin', 'GET', '/jsonapi/user/user');
    await ask('admin', 'GET', `/jsonapi/user/user/${id}`);
    await ask(null, 'GET', '/jsonapi/user/user');
    await ask(null, 'GET', `/jsonapi/user/user/${id}`);
  },

  'finding and reading a page': async (ask) => {
    for (const who of ['admin', null]) {
      for (const path of [
        '/about',
        '/news/draft-post',
        '/node/1',
        '/nowhere',
        '/',
      ]) {
        await ask(who, 'GET', at(path));
      }
    }
    await ask('admin:wrong', 'GET', at('/about'));
    const about = await ask('admin', 'GET', at('/about'));
    const draft = await ask('admin', 'GET', at('/news/draft-post'));
    for (const who of ['admin', null, 'admin:wrong']) {
      for (const { id } of [about, draft]) {
        await ask(who, 'GET', `${NODES}/${id}`);
        await ask(who, 'GET', `/hydra/node/${id}/state`);
      }
    }
    const nobody = '00000000-0000-4000-8000-000000000000';
    await ask('admin', 'GET', `${NODES}/${nobody}`);
    await ask('admin', 'GET', `/hydra/node/${nobody}/state`);
    await ask('admin', 'PATCH', `/hydra/node/${nobody}`, {
      fields: { title: 'x' },
    });
    await ask('admin', 'DELETE', `${NODES}/${nobody}`);
  },

  'too many wrong passwords': async (ask) => {
    // Drupal locks an account after five, to the right password too.
    for (let i = 0; i < 4; i++) await ask('admin:wrong', 'GET', at('/about'));
    await ask('admin', 'GET', at('/about'));
    for (let i = 0; i < 5; i++) await ask('admin:wrong', 'GET', at('/about'));
    await ask('admin', 'GET', at('/about'));
    await ask('admin', 'GET', NODES);
    await ask(null, 'GET', at('/about'));
  },

  'listing pages': async (ask) => {
    for (const who of ['admin', null]) {
      await ask(who, 'GET', NODES);
      await ask(who, 'GET', `${NODES}${q({ 'page[limit]': '2' })}`);
      await ask(
        who,
        'GET',
        `${NODES}${q({ 'page[limit]': '2', 'page[offset]': '6' })}`,
      );
      for (const sort of [
        'title',
        '-title',
        'created',
        '-changed',
        'drupal_internal__nid',
        'nonsense',
        'path.alias',
      ]) {
        await ask(who, 'GET', `${NODES}${q({ sort })}`);
      }
      for (const filter of [
        { 'filter[status]': '1' },
        { 'filter[status]': '0' },
        { 'filter[title]': 'About' },
        { 'filter[title]': 'Abo' },
        { 'filter[title]': 'about' },
        {
          'filter[title][operator]': 'CONTAINS',
          'filter[title][value]': 'post',
        },
        {
          'filter[title][operator]': 'STARTS_WITH',
          'filter[title][value]': 'First',
        },
        { 'filter[title][operator]': 'BOGUS', 'filter[title][value]': 'First' },
        {
          'filter[changed][operator]': '>',
          'filter[changed][value]': '1767225780',
        },
        {
          'filter[changed][operator]': '<',
          'filter[changed][value]': '1767225780',
        },
        {
          'filter[drupal_internal__nid][operator]': 'NOT IN',
          'filter[drupal_internal__nid][value][]': ['1', '3'],
        },
        { 'filter[field_rating]': '3' },
        {
          'filter[field_summary][operator]': 'CONTAINS',
          'filter[field_summary][value]': 'a',
        },
        { 'filter[path.alias]': '/about' },
        { 'filter[field_topic]': 'x' },
        { 'filter[node_type]': 'page' },
        { 'filter[nonsense]': 'x' },
        {
          'filter[type][condition][path]':
            'node_type.meta.drupal_internal__target_id',
          'filter[type][condition][operator]': 'IN',
          'filter[type][condition][value][]': ['page', 'article'],
        },
        {
          'filter[any][group][conjunction]': 'OR',
          'filter[t][condition][path]': 'title',
          'filter[t][condition][operator]': 'CONTAINS',
          'filter[t][condition][value]': 'About',
          'filter[t][condition][memberOf]': 'any',
          'filter[b][condition][path]': 'field_hydra_blocks',
          'filter[b][condition][operator]': 'CONTAINS',
          'filter[b][condition][value]': 'listing',
          'filter[b][condition][memberOf]': 'any',
        },
      ] as Record<string, string | string[]>[]) {
        await ask(who, 'GET', `${NODES}${q(filter)}`);
      }
      await ask(who, 'GET', '/jsonapi/node/article');
      await ask(who, 'GET', '/jsonapi/node/nonsense');
    }
  },

  tags: async (ask) => {
    const all = '/jsonapi/taxonomy_term/categories';
    for (const who of ['admin', null]) {
      await ask(who, 'GET', `${all}${q({ 'page[limit]': '3' })}`);
      await ask(who, 'GET', `${all}${q({ sort: 'name', 'page[limit]': '5' })}`);
      await ask(
        who,
        'GET',
        `${all}${q({ sort: 'name', 'page[limit]': '500' })}`,
      );
      await ask(
        who,
        'GET',
        `${all}${q({ 'filter[name][operator]': 'CONTAINS', 'filter[name][value]': 'category 19' })}`,
      );
      await ask(who, 'GET', `${all}${q({ 'filter[name]': 'Category 7' })}`);
    }
    await ask('admin', 'GET', '/jsonapi/taxonomy_term/nonsense');
    const { data } = await ask(
      'admin',
      'GET',
      `${all}${q({ 'page[limit]': '2' })}`,
    );
    const ids = data.map((term: any) => term.id);
    const { id } = await ask('admin', 'GET', at('/about'));
    await ask('admin', 'PATCH', `/hydra/node/${id}`, {
      fields: { field_topic: ids },
    });
    await ask('admin', 'GET', `/hydra/node/${id}/state`);
    await ask('admin', 'GET', `${NODES}/${id}`);
    for (const operator of ['IN', 'NOT IN']) {
      await ask(
        'admin',
        'GET',
        `${NODES}${q({ 'filter[field_topic.id][operator]': operator, 'filter[field_topic.id][value][]': [ids[0]] })}`,
      );
    }
    await ask('admin', 'PATCH', `/hydra/node/${id}`, {
      fields: { field_topic: ['00000000-0000-4000-8000-000000000000'] },
    });
  },

  'adding, changing and deleting a page': async (ask) => {
    const add = (who: string | null, fields: object, type = 'page') =>
      ask(who, 'POST', '/hydra/node', { type, fields });
    const made = await add('admin', { title: 'New', path: { alias: '/new' } });
    await ask('admin', 'GET', `${NODES}/${made.id}`);
    await ask(null, 'GET', at('/new'));
    await add('admin', { title: 'Same address', path: { alias: '/new' } });
    await add('admin', { title: 'No address' });
    await add('admin', {});
    await add('admin', { title: '' });
    await add('admin', { title: 'x'.repeat(256) });
    await add('admin', { title: 'Odd', nonsense: 1 });
    await add('admin', { title: 'Odd', path: { alias: 'no-slash' } });
    await add('admin', { title: 'Odd', field_rating: 'many' });
    await add('admin', {
      title: 'Typed',
      field_rating: 4,
      field_summary: 'Short',
    });
    await add('admin', { title: 'Nonsense' }, 'nonsense');
    const article = await add('admin', { title: 'An article' }, 'article');
    await ask('admin', 'GET', `/jsonapi/node/article/${article.id}`);
    await add(null, { title: 'Visitor' });
    await add('admin:wrong', { title: 'Nobody' });

    const patch = (who: string | null, fields: object) =>
      ask(who, 'PATCH', `/hydra/node/${made.id}`, { fields });
    await patch('admin', {
      title: 'Newer',
      status: true,
      revision_log: 'Because',
    });
    await ask('admin', 'GET', `${NODES}/${made.id}`);
    await ask(null, 'GET', `${NODES}/${made.id}`);
    await patch('admin', { path: { alias: '/newer' } });
    await ask('admin', 'GET', at('/new'));
    await ask('admin', 'GET', at('/newer'));
    await patch('admin', { path: { alias: '/about' } });
    await patch('admin', { title: '' });
    await patch('admin', { nonsense: 1 });
    await patch('admin', {});
    await ask('admin', 'GET', `${NODES}/${made.id}`);
    await patch(null, { title: 'Visitor' });
    await patch('admin:wrong', { title: 'Nobody' });
    await ask(null, 'DELETE', `${NODES}/${made.id}`);
    await ask('admin:wrong', 'DELETE', `${NODES}/${made.id}`);
    await ask('admin', 'DELETE', `${NODES}/${made.id}`);
    await ask('admin', 'GET', `${NODES}/${made.id}`);
    await ask('admin', 'GET', at('/newer'));
  },

  'the menu': async (ask) => {
    const link = (attributes: object, id?: string) => ({
      data: {
        type: 'menu_link_content--menu_link_content',
        ...(id ? { id } : {}),
        attributes,
      },
    });
    const made = await ask('admin', 'POST', '/hydra/node', {
      type: 'page',
      fields: { title: 'Placed', path: { alias: '/placed' } },
    });
    const { links } = await ask('admin', 'GET', '/hydra/menu/main');
    const news = links.find((each: any) => each.title === 'News').id;
    const about = links.find((each: any) => each.title === 'About').id;
    const placed = await ask(
      'admin',
      'POST',
      LINKS,
      link({
        title: 'Placed',
        menu_name: 'main',
        link: { uri: `entity:node/${made.nid}` },
        parent: `menu_link_content:${news}`,
        weight: 3,
      }),
    );
    await ask(null, 'GET', '/hydra/menu/main');
    await ask('admin', 'GET', '/hydra/menu/main');
    const move = (who: string | null, attributes: object) =>
      ask(
        who,
        'PATCH',
        `${LINKS}/${placed.data.id}`,
        link(attributes, placed.data.id),
      );
    await move('admin', { parent: null, weight: -1 });
    await move('admin', { enabled: false });
    await ask('admin', 'GET', '/hydra/menu/main');
    await ask(
      'admin',
      'PATCH',
      `${LINKS}/${about}`,
      link({ enabled: false }, about),
    );
    await ask(null, 'GET', '/hydra/menu/main');
    await ask(
      'admin',
      'POST',
      LINKS,
      link({
        title: 'Away',
        menu_name: 'main',
        link: { uri: 'https://example.com/' },
      }),
    );
    await ask(
      'admin',
      'POST',
      LINKS,
      link({ menu_name: 'main', link: { uri: 'https://example.com/' } }),
    );
    await ask(
      'admin',
      'POST',
      LINKS,
      link({ title: 'Nowhere', menu_name: 'main' }),
    );
    await ask('admin', 'POST', LINKS, {
      data: {
        ...link({
          title: 'Related',
          menu_name: 'main',
          link: { uri: 'https://example.com/' },
        }).data,
        relationships: { node: { data: { type: 'node--page', id: made.id } } },
      },
    });
    await ask('admin', 'GET', '/hydra/menu/main');
    await move(null, { weight: 9 });
    await move('admin:wrong', { weight: 9 });
    await ask(
      null,
      'POST',
      LINKS,
      link({
        title: 'x',
        menu_name: 'main',
        link: { uri: 'https://example.com/' },
      }),
    );
    // A page takes its links with it.
    await ask('admin', 'DELETE', `${NODES}/${made.id}`);
    await ask('admin', 'GET', '/hydra/menu/main');
    // And a folder leaves what was in it.
    const folder = await ask('admin', 'GET', at('/news'));
    await ask('admin', 'DELETE', `${NODES}/${folder.id}`);
    await ask('admin', 'GET', '/hydra/menu/main');
  },

  images: async (ask) => {
    const upload = '/jsonapi/media/image/field_media_image';
    const file = await ask(
      'admin',
      'POST',
      upload,
      PNG,
      filed(`dot-${RUN}.png`),
    );
    await ask('admin', 'POST', upload, PNG, filed(`dot-${RUN}.png`));
    await ask('admin', 'POST', upload, PNG, {
      ...filed('dot.png'),
      'Content-Type': 'image/png',
    });
    await ask('admin', 'POST', upload, PNG, filed('dot.exe'));
    await ask('admin', 'POST', upload, PNG, {
      'Content-Type': 'application/octet-stream',
    });
    await ask(null, 'POST', upload, PNG, filed('dot.png'));
    await ask(null, 'GET', file.data.attributes.uri.url);
    const media = (relationships: object, attributes: object) => ({
      data: { type: 'media--image', attributes, relationships },
    });
    const held = {
      field_media_image: { data: { type: 'file--file', id: file.data.id } },
    };
    await ask(
      'admin',
      'POST',
      '/jsonapi/media/image',
      media(held, { name: 'dot.png', status: true }),
    );
    await ask(
      'admin',
      'POST',
      '/jsonapi/media/image',
      media({}, { name: 'none', status: true }),
    );
    await ask(
      null,
      'POST',
      '/jsonapi/media/image',
      media(held, { name: 'x', status: true }),
    );
  },
};

const EDITORIAL: Record<string, (ask: Ask) => Promise<void>> = {
  'who may do what': async (ask) => {
    for (const who of ['admin', 'editor', 'writer', null]) {
      const { meta } = await ask(who, 'GET', '/jsonapi', undefined, {}, 'meta');
      if (meta)
        await ask(who, 'GET', `/jsonapi/user/user/${meta.links.me.meta.id}`);
      await ask(who, 'GET', '/hydra/type');
      await ask(who, 'GET', '/hydra/menu/main');
      await ask(who, 'GET', NODES);
      await ask(who, 'GET', `${NODES}${q({ 'filter[status]': '0' })}`);
      for (const path of ['/about', '/news/draft-post']) {
        const { id } = await ask(who, 'GET', at(path));
        if (id) await ask(who, 'GET', `/hydra/node/${id}/state`);
        if (id) await ask(who, 'GET', `${NODES}/${id}`);
      }
    }
  },

  'a draft of a live page': async (ask) => {
    const { id } = await ask('writer', 'GET', at('/about'));
    const page = `/hydra/node/${id}`;
    const save = (who: string, fields: object) =>
      ask(who, 'PATCH', page, { fields });
    const look = async () => {
      for (const who of ['admin', 'editor', 'writer', null]) {
        await ask(who, 'GET', at('/about'));
        await ask(who, 'GET', `${page}/state`);
        await ask(who, 'GET', `${NODES}/${id}`);
        await ask(
          who,
          'GET',
          `${NODES}/${id}?resourceVersion=rel:working-copy`,
        );
      }
      await ask(
        'editor',
        'GET',
        `${NODES}${q({ 'filter[title][operator]': 'CONTAINS', 'filter[title][value]': 'About' })}`,
      );
    };
    await save('writer', { title: 'Sneaky' });
    await save('writer', { title: 'Sneaky', moderation_state: 'published' });
    await save('writer', { title: 'Sneaky', moderation_state: 'nonsense' });
    await look();
    await save('writer', {
      title: 'About, redrafted',
      moderation_state: 'draft',
      revision_log: 'Mine',
    });
    await look();
    await save('writer', { title: 'About, again' });
    await save('writer', { path: { alias: '/elsewhere' } });
    await save('editor', { moderation_state: 'archived' });
    await save('editor', { status: false });
    await look();
    await save('editor', { moderation_state: 'published' });
    await look();
    await save('editor', { moderation_state: 'archived' });
    await look();
    await save('writer', { moderation_state: 'draft' });
    await save('editor', { moderation_state: 'draft' });
    await look();
  },

  'new pages': async (ask) => {
    const add = (who: string, fields: object, type = 'page') =>
      ask(who, 'POST', '/hydra/node', { type, fields });
    for (const [who, state] of [
      ['writer', undefined],
      ['writer', 'published'],
      ['editor', 'published'],
      ['editor', 'archived'],
    ]) {
      const path = `/new-${who}-${state}`;
      const { id } = await add(who!, {
        title: path,
        path: { alias: path },
        ...(state ? { moderation_state: state } : {}),
      });
      if (id) await ask(who!, 'GET', `/hydra/node/${id}/state`);
      if (id) await ask(who!, 'GET', `${NODES}/${id}`);
      await ask(null, 'GET', at(path));
    }
    await add('writer', { title: 'An article' }, 'article');
    const { id } = await add('writer', {
      title: 'Mine',
      path: { alias: '/mine' },
    });
    await ask('writer', 'DELETE', `${NODES}/${id}`);
    await ask('writer', 'POST', LINKS, {
      data: {
        type: 'menu_link_content--menu_link_content',
        attributes: {
          title: 'x',
          menu_name: 'main',
          link: { uri: 'https://example.com/' },
        },
      },
    });
    await ask(
      'writer',
      'POST',
      '/jsonapi/media/image/field_media_image',
      PNG,
      filed('w.png'),
    );
    await ask('writer', 'POST', '/jsonapi/media/image', {
      data: { type: 'media--image', attributes: { name: 'x', status: true } },
    });
    await ask('editor', 'DELETE', `${NODES}/${id}`);
  },
};

describe.skipIf(process.env.TARGET !== 'drupal-real')('the Drupal mock', () => {
  const MOCK = `http://127.0.0.1:${PORTS.mockDrupal}`;
  const REAL = `http://127.0.0.1:${PORTS.contractDrupal}`;
  let site: any;
  let mock: ChildProcess;

  beforeAll(async () => {
    site = await import('../targets/drupal-real');
    await site.default.start();
    mock = spawn('node', ['tests-adapters/fixtures/mock-drupal-api.mjs'], {
      env: { ...process.env, PORT: String(PORTS.mockDrupal), TERMS: '200' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    // It says so once it is listening.
    await new Promise((ready, dead) => {
      mock.stdout!.once('data', ready);
      mock.once('exit', (code) => dead(new Error(`the mock stopped: ${code}`)));
    });
  });
  afterAll(async () => {
    mock?.kill('SIGTERM');
    await site.default.stop();
  });

  const agree = async (
    scenario: (ask: Ask) => Promise<void>,
    workflow: boolean,
  ) => {
    if (workflow) await site.restoreWorkflowSite();
    else await site.default.seed();
    const real = await transcript(REAL, scenario);
    await fetch(`${MOCK}/_reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workflow }),
    }).then((res) => res.text());
    const mocked = await transcript(MOCK, scenario);
    expect(mocked).toEqual(real);
  };

  describe('a site of plain pages', () => {
    for (const [name, scenario] of Object.entries(PLAIN)) {
      it(name, () => agree(scenario, false), 120_000);
    }
  });
  describe('a site with an editorial workflow', () => {
    for (const [name, scenario] of Object.entries(EDITORIAL)) {
      it(name, () => agree(scenario, true), 120_000);
    }
  });
});
