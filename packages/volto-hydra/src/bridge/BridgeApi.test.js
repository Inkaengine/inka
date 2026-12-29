import { describe, it, expect, vi } from 'vitest';
import { BridgeApi } from './BridgeApi';

const rpc = (result) => ({ request: vi.fn().mockResolvedValue(result) });

/**
 * A BridgeApi wired to an adapter that has ANNOUNCED itself.
 *
 * These tests used to construct one with no adapter at all and still get
 * passthrough, because BridgeApi defaulted to it when nothing had announced.
 * That default is gone: passthrough now requires an adapter that claims
 * 'http-passthrough', so a test exercising passthrough has to say so. Stating
 * the capability is also what the test MEANS — it is about how a Plone-dialect
 * adapter is addressed, not about what happens before anyone answers.
 */
const passthroughApi = (r) =>
  new BridgeApi(r, {
    getAdapterInfo: () => ({ capabilities: ['http-passthrough'] }),
    whenAdapterReady: () =>
      Promise.resolve({ capabilities: ['http-passthrough'] }),
  });

/** An adapter that does NOT speak Plone's dialect: everything goes by intent. */
const semanticApi = (r) =>
  new BridgeApi(r, {
    getAdapterInfo: () => ({ capabilities: [] }),
    whenAdapterReady: () => Promise.resolve({ capabilities: [] }),
  });

describe('BridgeApi', () => {
  it('exposes exactly the five Api methods', () => {
    const api = passthroughApi(rpc({}));
    for (const m of ['get', 'post', 'put', 'patch', 'del']) {
      expect(typeof api[m]).toBe('function');
    }
  });

  it('maps a GET to the http passthrough intent', async () => {
    const r = rpc({ '@id': 'http://x/news' });
    const api = passthroughApi(r);
    const res = await api.get('/news', {
      headers: { Accept: 'application/json' },
    });
    expect(r.request).toHaveBeenCalledWith('http', {
      op: 'get',
      path: '/news',
      data: undefined,
      headers: { Accept: 'application/json' },
      params: undefined,
    });
    expect(res).toEqual({ '@id': 'http://x/news' });
  });

  it('passes the body through on a PATCH', async () => {
    const r = rpc({});
    const api = passthroughApi(r);
    await api.patch('/news', { data: { title: 'New' } });
    expect(r.request).toHaveBeenCalledWith(
      'http',
      expect.objectContaining({
        op: 'patch',
        path: '/news',
        data: { title: 'New' },
      }),
    );
  });

  it('propagates a bridge error unchanged', async () => {
    const err = Object.assign(new Error('nope'), {
      code: 'NOT_FOUND',
      status: 404,
    });
    const api = passthroughApi({ request: vi.fn().mockRejectedValue(err) });
    await expect(api.get('/missing')).rejects.toMatchObject({ status: 404 });
  });

  /**
   * Renewal is the only thing that ever asks whether the site still ACCEPTS
   * the token the browser holds, and /connect-agent offers Allow on the
   * answer — so where the adapter can carry the question, it is asked, with
   * the admin's own token, which is the token the answer is about.
   *
   * Setting document.cookie is not decoration: without it currentAuthToken()
   * returns undefined and every one of these takes the no-token branch, which
   * is how the old single test passed while asserting nothing about the relay.
   */
  describe('@login-renew', () => {
    const withCookie = (token) => {
      document.cookie = `auth_token=${token}`;
      return () => {
        document.cookie = 'auth_token=; max-age=0';
      };
    };

    it("asks the site, carrying the admin's own token", async () => {
      const clear = withCookie('held-token');
      try {
        const r = rpc({ token: 'fresh-token' });
        const res = await passthroughApi(r).post('/@login-renew');
        expect(r.request).toHaveBeenCalledWith(
          'http',
          expect.objectContaining({
            op: 'post',
            path: '/@login-renew',
            headers: expect.objectContaining({
              Authorization: 'Bearer held-token',
            }),
          }),
        );
        expect(res).toEqual({ token: 'fresh-token' });
      } finally {
        clear();
      }
    });

    it('answers from the cookie when no adapter can be asked', async () => {
      const clear = withCookie('held-token');
      try {
        const r = rpc({});
        const res = await semanticApi(r).post('/@login-renew');
        expect(r.request).not.toHaveBeenCalled();
        expect(res).toEqual({ token: 'held-token' });
      } finally {
        clear();
      }
    });

    it('is not pressed as a login provider called "renew"', async () => {
      // `@login-renew` also matches the `@login-<option>` branch, which would
      // ask the adapter to sign in with a provider that does not exist.
      const r = rpc({});
      await semanticApi(r).post('/@login-renew');
      expect(r.request).not.toHaveBeenCalledWith(
        'auth.loginWithOption',
        expect.anything(),
      );
    });
  });

  describe('a failed call', () => {
    const rejectingApi = (err) =>
      semanticApi({ request: vi.fn().mockRejectedValue(err) });

    it('carries a response, as Volto reducers read it', async () => {
      const err = Object.assign(new Error('nope'), {
        code: 'UNAUTHORIZED',
        status: 401,
      });
      await expect(rejectingApi(err).get('/news')).rejects.toMatchObject({
        status: 401,
        response: { status: 401, error: expect.anything() },
      });
    });

    it('keeps the code and status the caller decides on', async () => {
      const err = Object.assign(new Error('gone'), {
        code: 'NOT_FOUND',
        status: 404,
      });
      await expect(rejectingApi(err).get('/missing')).rejects.toMatchObject({
        code: 'NOT_FOUND',
        status: 404,
      });
    });

    it('carries what the CMS said where Volto reads it', async () => {
      // Two readers, two keys, and superagent's error has both: userSession's
      // LOGIN_RENEW_FAIL goes for `response.error`, while Edit and the save
      // failure wording read `response.body`. Writing only `error` left the
      // author's apology quoting "server error 500" while the CMS had said
      // exactly what went wrong.
      const err = Object.assign(new Error('Plone returned 500 for /news'), {
        code: 'SERVER_ERROR',
        status: 500,
        data: {
          type: 'AttributeError',
          message: "'dict' object has no attribute 'startswith'",
        },
      });
      await expect(rejectingApi(err).patch('/news')).rejects.toMatchObject({
        response: {
          status: 500,
          body: {
            type: 'AttributeError',
            message: "'dict' object has no attribute 'startswith'",
          },
          error: { type: 'AttributeError' },
        },
      });
    });

    it('unwraps the nested shape Plone uses for a handled refusal', async () => {
      const err = Object.assign(new Error('Resource is locked.'), {
        code: 'SERVER_ERROR',
        status: 403,
        data: { error: { type: 'BadRequest', message: 'Resource is locked.' } },
      });
      await expect(rejectingApi(err).patch('/news')).rejects.toMatchObject({
        response: {
          body: { type: 'BadRequest', message: 'Resource is locked.' },
        },
      });
    });

    it('leaves a response the adapter already gave alone', async () => {
      const err = Object.assign(new Error('nope'), {
        status: 400,
        response: { status: 400, error: { type: 'BadRequest', message: 'said so' } },
      });
      await expect(rejectingApi(err).get('/news')).rejects.toMatchObject({
        response: { error: { message: 'said so' } },
      });
    });
  });

  it('works when called with no options object', async () => {
    const r = rpc({});
    const api = passthroughApi(r);
    await api.get('/news');
    expect(r.request).toHaveBeenCalledWith(
      'http',
      expect.objectContaining({ op: 'get', path: '/news' }),
    );
  });
});

/** BridgeApi stands in for Volto's Api, so what it refuses reads the same. */
describe('what Volto reads of a failure', () => {
  const failing = (error) =>
    passthroughApi({ request: vi.fn().mockRejectedValue(error) });

  it('a page that moved, by the code and url its redirect uses', async () => {
    const moved = Object.assign(new Error('/old has moved'), {
      code: 'MOVED',
      status: 301,
      data: { url: 'http://plone.test/++api++/new' },
    });
    await expect(failing(moved).get('/old')).rejects.toMatchObject({
      code: 301,
      url: 'http://plone.test/++api++/new',
    });
  });

  it('a session that ended, by the status its middleware reads', async () => {
    const ended = Object.assign(new Error('Unauthorized'), {
      code: 'UNAUTHORIZED',
      status: 401,
    });
    await expect(failing(ended).get('/news')).rejects.toMatchObject({
      response: { status: 401, statusCode: 401 },
    });
  });

  it('passes on a file to send, and that the address matters', async () => {
    const r = rpc({});
    const attach = [['file', new Blob(['a,b'])]];
    await passthroughApi(r).post('/@aliases', { attach, checkUrl: true });
    expect(r.request).toHaveBeenCalledWith(
      'http',
      expect.objectContaining({ attach, checkUrl: true }),
    );
  });
});

it('takes a path with no first slash, as some of Volto\'s actions give one', async () => {
  const r = rpc({});
  await passthroughApi(r).get('@types');
  expect(r.request).toHaveBeenCalledWith(
    'http',
    expect.objectContaining({ path: '/@types' }),
  );
});
