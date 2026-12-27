import { afterEach, describe, expect, test, vi } from 'vitest';
import { PloneAdapter } from './index.js';

/**
 * The http passthrough carries the admin's OWN requests, verbatim. Volto keeps
 * its own store and decides when to ask again — when it does, it means it: the
 * template re-fetch on unlock exists precisely to replace a stale copy. The
 * adapter's read cache answering that from memory hands back the stale copy.
 */
describe('PloneAdapter http passthrough', () => {
  afterEach(() => vi.unstubAllGlobals());

  const adapterWithFetch = async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ '@id': '/x', title: 'X' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' });
    await adapter.init({ cmsBaseUrl: 'http://cms', emit: () => {} });
    return { adapter, fetchMock };
  };

  test('a repeated GET reaches the CMS each time', async () => {
    const { adapter, fetchMock } = await adapterWithFetch();
    await adapter.dispatch('http', { op: 'get', path: '/templates/layout' });
    await adapter.dispatch('http', { op: 'get', path: '/templates/layout' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * A Hydra frontend is NEVER same-origin with the CMS.
 *
 * The adapter runs in the proxy frame, which is served by the frontend — a
 * different origin from the CMS by construction, in every deployment. So every
 * request it makes is cross-origin, and a browser refuses a credentialled
 * cross-origin request whose response carries `Access-Control-Allow-Origin: *`
 * — which is what a dev CMS, and this repo's own mock, send.
 *
 * Sending credentials only when there is no token therefore broke exactly the
 * case that has no token: the anonymous reads before sign-in. Driving the real
 * GDS frontend's proxy against the mock, `@site` and the registration read were
 * both blocked, and nothing said so out loud — `bridge.ready` resolved with no
 * user, so the frame reported "needs sign-in" when the truth was "could not
 * reach the CMS".
 */
describe('PloneAdapter cross-origin requests', () => {
  afterEach(() => vi.unstubAllGlobals());

  const captureInit = async ({ token }) => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ '@id': '/x' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new PloneAdapter({
      cmsBaseUrl: 'http://cms',
      ...(token ? { getAuthToken: () => token } : {}),
    });
    await adapter.init({ cmsBaseUrl: 'http://cms', emit: () => {} });
    fetchMock.mockClear();
    await adapter.dispatch('http', { op: 'get', path: '/@site' });
    return fetchMock.mock.calls.at(-1)?.[1] ?? {};
  };

  test('sends no credentials when it holds a token', async () => {
    expect((await captureInit({ token: 't' })).credentials).toBe('omit');
  });

  test('sends no credentials when it holds NO token either', async () => {
    // The case that was broken. Cookies would be useless here anyway: they are
    // the CMS's cookies, and this frame is not on the CMS's origin.
    expect((await captureInit({ token: null })).credentials).toBe('omit');
  });
});

/**
 * What the CMS SAID about a refusal, in both the shapes Plone says it in.
 *
 * plone.restapi nests a handled refusal — `{"error": {"type", "message"}}` —
 * and an UNHANDLED exception comes back flat: `{"type": "AttributeError",
 * "message": "'dict' object has no attribute 'startswith'"}`, which is exactly
 * the 500 an author hit nine saves running. Reading only the nested shape left
 * the flat one as "Plone returned 500", and the editor's own apology for a
 * failed save ("quoting: …") had nothing but the number to quote.
 *
 * The parsed body travels on the error as `data`, which is the field the bridge
 * carries to the admin, so whoever words the failure still has the CMS's own
 * type and sentence.
 */
describe('PloneAdapter error bodies', () => {
  afterEach(() => vi.unstubAllGlobals());

  const failingWith = async (body, status = 500) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const adapter = new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' });
    await adapter.init({ cmsBaseUrl: 'http://cms', emit: () => {} });
    return adapter
      .dispatch('http', { op: 'patch', path: '/news', data: { title: 'x' } })
      .then(
        () => null,
        (err) => err,
      );
  };

  test('quotes an unhandled exception, which Plone reports flat', async () => {
    const err = await failingWith({
      type: 'AttributeError',
      message: "'dict' object has no attribute 'startswith'",
    });
    expect(err.message).toContain("'dict' object has no attribute 'startswith'");
    expect(err.data).toMatchObject({
      type: 'AttributeError',
      message: "'dict' object has no attribute 'startswith'",
    });
  });

  test('quotes a handled refusal, which Plone nests', async () => {
    const err = await failingWith(
      { error: { type: 'BadRequest', message: 'Resource is locked.' } },
      403,
    );
    expect(err.message).toContain('Resource is locked.');
    expect(err.data).toMatchObject({
      error: { type: 'BadRequest', message: 'Resource is locked.' },
    });
  });

  test('still says the status when the body says nothing', async () => {
    const err = await failingWith({}, 502);
    expect(err.message).toContain('Plone returned 502');
  });
});

/**
 * Everything the admin's own HTTP client did for a Plone, the passthrough has
 * to do: it is the only client the admin has.
 */
describe('PloneAdapter http passthrough, beyond JSON in and out', () => {
  afterEach(() => vi.unstubAllGlobals());

  const answering = (response) => {
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetchMock);
    return {
      fetchMock,
      adapter: new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' }),
    };
  };
  const json = (body) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

  test('params are the query string', async () => {
    const { adapter, fetchMock } = answering(json({}));
    await adapter.dispatch('http', { op: 'get', path: '/x?a=1', params: { b: 'two words' } });
    expect(fetchMock.mock.calls[0][0]).toBe('http://cms/++api++/x?a=1&b=two+words');
  });

  test('an attached file is sent as a form, with the browser naming its boundary', async () => {
    const { adapter, fetchMock } = answering(json({}));
    const file = new Blob(['/old,/new'], { type: 'text/csv' });
    await adapter.dispatch('http', { op: 'post', path: '/@aliases', attach: [['file', file]] });
    const sent = fetchMock.mock.calls[0][1];
    expect(sent.body).toBeInstanceOf(FormData);
    expect(await sent.body.get('file').text()).toBe('/old,/new');
    expect(sent.headers['Content-Type']).toBeUndefined();
  });

  test('an answer that is not JSON is its text', async () => {
    const { adapter } = answering(
      new Response('/old,/new', { headers: { 'Content-Type': 'text/csv; charset=utf-8' } }),
    );
    await expect(adapter.dispatch('http', { op: 'get', path: '/@aliases' })).resolves.toBe(
      '/old,/new',
    );
  });

  test('a page that moved says where, when the admin asks to know', async () => {
    const moved = json({ '@id': 'http://cms/new' });
    Object.defineProperty(moved, 'redirected', { value: true });
    Object.defineProperty(moved, 'url', { value: 'http://cms/++api++/new?expand=actions' });
    const { adapter } = answering(moved);
    await expect(
      adapter.dispatch('http', { op: 'get', path: '/old', checkUrl: true }),
    ).rejects.toMatchObject({
      code: 'MOVED',
      status: 301,
      data: { url: 'http://cms/++api++/new?expand=actions' },
    });
    await expect(adapter.dispatch('http', { op: 'get', path: '/old' })).resolves.toEqual({
      '@id': 'http://cms/new',
    });
  });
});

/** Who may do what on one page: Plone's grid of people and roles, as a form. */
describe('PloneAdapter sharing', () => {
  afterEach(() => vi.unstubAllGlobals());

  const NONE = { Editor: false, Reader: false };
  const listed = [
    { id: 'staff', title: 'All staff', type: 'group', roles: { ...NONE, Reader: true } },
    // Held from elsewhere: Plone says so with a word, not true.
    { id: 'admin', title: 'admin', type: 'user', roles: { Editor: 'global', Reader: 'acquired' } },
  ];
  const directory = [
    { id: 'writers', title: 'The writers', type: 'group', roles: NONE },
    { id: 'wren', title: 'Wren', type: 'user', roles: NONE },
  ];

  const site = () => {
    const posted = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, { method, body }) => {
        const { pathname, searchParams } = new URL(url);
        if (method === 'POST') {
          posted.push(JSON.parse(body));
          return new Response(null, { status: 204 });
        }
        const answer = {
          '/++api++/news': { id: 'news' },
          '/++api++/news/@workflow': {
            state: { id: 'published', title: 'Published' },
            transitions: [],
          },
          '/++api++/news/@actions': { object: [{ id: 'local_roles' }] },
          '/++api++/news/@sharing': {
            available_roles: [
              { id: 'Editor', title: 'Can edit' },
              { id: 'Reader', title: 'Can view' },
            ],
            entries: searchParams.has('search') ? [...listed, ...directory] : listed,
            inherit: true,
          },
        }[pathname];
        return new Response(JSON.stringify(answer ?? {}), {
          status: answer ? 200 : 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    return {
      posted,
      adapter: new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' }),
    };
  };

  test('shows who was given a role here, by name, and not who holds it from elsewhere', async () => {
    const { adapter } = site();
    const { update } = await adapter.dispatch('state.getForms', { path: '/news' });
    expect(update.data).toMatchObject({ Editor: [], Reader: ['staff'] });
    expect(update.schema.properties.Reader.choices).toContainEqual(['staff', 'All staff']);
  });

  test('finds people and groups by what was typed', async () => {
    const { adapter } = site();
    await expect(
      adapter.dispatch('vocabulary.get', { name: 'principals', title: 'wr', path: '/news' }),
    ).resolves.toMatchObject({
      items: [
        { token: 'writers', title: 'The writers' },
        { token: 'wren', title: 'Wren' },
      ],
    });
  });

  test('gives a role to a group as a group, and says nothing of anyone else', async () => {
    const { adapter, posted } = site();
    await adapter.dispatch('state.transition', {
      path: '/news',
      id: 'update',
      data: { Editor: ['writers'], Reader: ['staff'], inherit: true },
    });
    expect(posted).toEqual([
      {
        entries: [{ id: 'writers', type: 'group', roles: { Editor: true, Reader: false } }],
        inherit: true,
      },
    ]);
  });

  test('takes a role away', async () => {
    const { adapter, posted } = site();
    await adapter.dispatch('state.transition', {
      path: '/news',
      id: 'update',
      data: { Editor: [], Reader: [], inherit: true },
    });
    expect(posted[0].entries).toEqual([{ id: 'staff', type: 'group', roles: NONE }]);
  });

  test('refuses a name the site does not know', async () => {
    const { adapter, posted } = site();
    await expect(
      adapter.dispatch('state.transition', {
        path: '/news',
        id: 'update',
        data: { Editor: ['nobody'], Reader: ['staff'] },
      }),
    ).rejects.toThrow(/nobody/);
    expect(posted).toEqual([]);
  });
});

/**
 * A form is sent back whole, the page's own fields as they were included. Each
 * save is a version in the page's history, and needs the right to edit it.
 */
describe('PloneAdapter transitions', () => {
  afterEach(() => vi.unstubAllGlobals());

  const site = (may = ['edit', 'local_roles']) => {
    const writes = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, { method, body }) => {
        const path = new URL(url).pathname.replace('/++api++', '');
        if (method !== 'GET') {
          writes.push([method, path, JSON.parse(body)]);
          return new Response(null, { status: 204 });
        }
        const answer = {
          '/news': {
            id: 'news',
            exclude_from_nav: false,
            effective: '2026-01-01T09:00:00',
            expires: null,
            subjects: ['roads'],
            creators: ['admin'],
            rights: '',
          },
          '/news/@workflow': {
            state: { id: 'private', title: 'Private' },
            transitions: [{ '@id': 'http://cms/news/@workflow/publish', title: 'Publish' }],
          },
          '/news/@actions': { object: may.map((id) => ({ id })) },
          '/news/@sharing': { available_roles: [], entries: [], inherit: true },
        }[path];
        return new Response(JSON.stringify(answer), {
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    return {
      writes,
      adapter: new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' }),
    };
  };
  const send = (adapter, id, data) =>
    adapter.dispatch('state.transition', { path: '/news', id, data });

  test('an editor of a page with no workflow is told so, and nobody else', async () => {
    const rootFor = (may) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
          const { pathname } = new URL(url);
          const answer = pathname.endsWith('/@workflow')
            ? { history: [], transitions: [] }
            : { object: may.map((id) => ({ id })) };
          return new Response(JSON.stringify(answer), {
            headers: { 'Content-Type': 'application/json' },
          });
        }),
      );
      return new PloneAdapter({ cmsBaseUrl: 'http://cms', getAuthToken: () => 't' });
    };
    await expect(
      rootFor(['view', 'edit']).dispatch('state.get', { path: '/' }),
    ).resolves.toMatchObject({ state: null, transitions: [] });
    await expect(
      rootFor(['view']).dispatch('state.get', { path: '/' }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  test('offers what the workflow does, in its words, and claims nothing about it', async () => {
    const { adapter } = site();
    const { state, transitions } = await adapter.dispatch('state.get', { path: '/news' });
    expect(state).toEqual({ name: 'private', label: 'Private' });
    expect(transitions).toEqual([{ id: 'publish', label: 'Publish' }]);
  });

  test('publishing saves nothing on the page when nothing on it changed', async () => {
    const { adapter, writes } = site();
    await send(adapter, 'publish', { id: 'news', exclude_from_nav: false, comment: 'Ready' });
    expect(writes).toEqual([['POST', '/news/@workflow/publish', { comment: 'Ready' }]]);
  });

  test('publishing sets the dates that changed, and who has access first', async () => {
    const { adapter, writes } = site();
    await send(adapter, 'publish', {
      effective: '2026-01-01T09:00:00',
      expires: '2027-01-01T09:00:00',
      inherit: false,
    });
    expect(writes).toEqual([
      ['POST', '/news/@sharing', { entries: [], inherit: false }],
      ['POST', '/news/@workflow/publish', { expires: '2027-01-01T09:00:00' }],
    ]);
  });

  test('a page that stays as it is can have its dates changed', async () => {
    const { adapter, writes } = site();
    await send(adapter, 'update', { effective: null, expires: null });
    expect(writes).toEqual([['PATCH', '/news', { effective: null }]]);
  });

  test('tags are saved when they changed, and not when they did not', async () => {
    const { adapter, writes } = site();
    await send(adapter, 'update', { subjects: ['roads'], creators: ['admin'] });
    expect(writes).toEqual([]);
    await send(adapter, 'publish', { subjects: ['roads', 'rail'] });
    expect(writes).toEqual([
      ['POST', '/news/@workflow/publish', {}],
      ['PATCH', '/news', { subjects: ['roads', 'rail'] }],
    ]);
  });

  test('asks only for what this person may change', async () => {
    const fields = async (may, id) =>
      Object.keys(
        (await site(may).adapter.dispatch('state.getForms', { path: '/news' }))[id]?.schema
          .properties ?? {},
      );
    const recorded = ['effective', 'expires', 'comment', 'include_children'];
    expect(await fields([], 'publish')).toEqual(recorded);
    expect(await fields([], 'update')).toEqual([]);
    expect(await fields(['local_roles'], 'publish')).toEqual(['inherit', ...recorded]);
    expect(await fields(['local_roles'], 'update')).toEqual(['inherit']);
    expect(await fields(['edit'], 'update')).toEqual([
      'effective',
      'expires',
      'id',
      'subjects',
      'exclude_from_nav',
      'creators',
      'rights',
    ]);
  });

  test('publishing saves what did change, and follows a new address', async () => {
    const { adapter, writes } = site();
    await expect(
      send(adapter, 'publish', { id: 'latest', exclude_from_nav: true }),
    ).resolves.toEqual({ redirect: '/latest' });
    expect(writes[1]).toEqual(['PATCH', '/news', { exclude_from_nav: true, id: 'latest' }]);
  });

  test('an update writes only the half that changed', async () => {
    const { adapter, writes } = site();
    await send(adapter, 'update', { id: 'news', exclude_from_nav: false, inherit: false });
    expect(writes).toEqual([['POST', '/news/@sharing', { entries: [], inherit: false }]]);
    writes.length = 0;
    await send(adapter, 'update', { id: 'news', exclude_from_nav: true, inherit: true });
    expect(writes).toEqual([['PATCH', '/news', { exclude_from_nav: true }]]);
  });
});
