import { describe, it, expect, afterEach, afterAll, vi } from 'vitest';
import { createServer, request } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { hostedServer, codesFrom, replayBy, forwardTo } from './http.mjs';
import { sealer } from './sealed.mjs';
import { localCodes, sealedCodes, localPictures, localMedia } from './codes.mjs';
import { MAX_FILE_BYTES } from './server.mjs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';


/**
 * An HTTP request with Node's own client, never following a redirect (the
 * suite's jsdom replaces the global fetch): its status, headers and body.
 */
function call(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: { get: (name) => res.headers[name.toLowerCase()] ?? null },
        json: async () => JSON.parse(text),
        text: async () => text,
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const CLIENT_CB = 'https://client.example/cb';

/** A Plone token (a JWT) for `user`. */
const plone = (user) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'HS256' })}.${part({ sub: user, exp: Math.floor(Date.now() / 1000) + 12 * 3600 })}.sig`;
};

// The suite's setup (Volto's) stubs the global fetch for the admin's
// component tests; these run a real server, which renews the sign-in through
// the admin below with a real one.
vi.unstubAllGlobals();

/**
 * The admin, as far as signing in needs it: the server renews the token the
 * connect page sends (@login-renew), and this renews any, for the same user.
 */
const admin = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/++api++/@login-renew') {
    res.statusCode = 404;
    res.end();
    return;
  }
  const { sub } = JSON.parse(Buffer.from(req.headers.authorization.split('.')[1], 'base64url').toString());
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ token: plone(sub) }));
});
await new Promise((listening) => { admin.listen(0, '127.0.0.1', listening); });
const ADMIN = `http://127.0.0.1:${admin.address().port}`;
// These tests never open a page, so the API has only to be an address: a
// preview is what fetches from it, and the stand-in admin's serves.
const API = ADMIN;
afterAll(() => new Promise((closed) => { admin.close(closed); }));

const running = [];
afterEach(async () => {
  // As the server stops: its streams end first, then the server stops listening.
  await Promise.all(running.splice(0).map(({ listening, close }) => close().then(() => new Promise((done) => listening.close(done)))));
});

/**
 * Instances of the server, each on a port of its own, made by `make(port)`,
 * all reached at `public` by clients. `path`: the path the public URL names,
 * for a server behind something that routes one to it.
 */
async function instances(count, make, { path = '' } = {}) {
  const ports = await Promise.all(Array.from({ length: count }, () => new Promise((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  })));
  const publicUrl = `http://127.0.0.1:${ports[0]}${path}`;
  return ports.map((port) => {
    const { app, close } = hostedServer({ adminUrl: ADMIN, apiUrl: API, publicUrl, poolSize: 1, pageIdleMs: 60_000, reporting: null, ...make(port) });
    const listening = createServer(app).listen(port, '127.0.0.1');
    running.push({ listening, close });
    return `http://127.0.0.1:${port}`;
  });
}

/** Register, authorize and allow on `on`, as a client and the admin's connect page do: the code sent back. */
async function signIn(on) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const client = await (await call(`${on}/register`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [CLIENT_CB], client_name: 'Some agent', token_endpoint_auth_method: 'none' }),
  })).json();
  const authorize = new URL(`${on}/authorize`);
  for (const [k, v] of Object.entries({
    client_id: client.client_id, redirect_uri: CLIENT_CB, response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', state: 'client-state',
  })) authorize.searchParams.set(k, v);
  const toAdmin = new URL((await call(authorize.href)).headers.get('location'));
  const allowed = await call(`${on}/oauth/callback`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: String(new URLSearchParams({ token: plone('jane'), state: toAdmin.searchParams.get('state') })),
  });
  const code = new URL(allowed.headers.get('location')).searchParams.get('code');
  return { client, verifier, code };
}

/** The client's exchange of `code` at `on`. */
const exchange = (on, { client, verifier, code }) => call(`${on}/token`, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: String(new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: CLIENT_CB })),
});

describe('a sign-in code across instances', () => {
  it('sealed: any instance takes it', async () => {
    const secret = randomBytes(32).toString('base64');
    const [one, two] = await instances(2, () => ({ secret, codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null }));
    const answer = await exchange(two, await signIn(one));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toHaveProperty('access_token');
  });

  it('local, forwarded: another instance passes the exchange to the one that issued it', async () => {
    const secret = randomBytes(32).toString('base64');
    const [one, two] = await instances(2, (port) => ({
      secret,
      pictures: null,
      media: null,
      codes: localCodes({ instance: String(port), now: Date.now }),
      route: { instance: String(port), send: forwardTo('http://127.0.0.1:{instance}') },
    }));
    const signedIn = await signIn(one);
    const answer = await exchange(two, signedIn);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toHaveProperty('access_token');
    // Good once, wherever it is tried again.
    expect((await exchange(two, signedIn)).status).toBe(400);
  });

  it("local, a deployment's own route: another instance hands the exchange to it, naming the one that issued it", async () => {
    const secret = randomBytes(32).toString('base64');
    const [one, two] = await instances(2, (port) => ({
      secret,
      pictures: null,
      media: null,
      codes: localCodes({ instance: `m${port}`, now: Date.now }),
      route: { instance: `m${port}`, send: replayBy('X-Replay-To', 'machine={instance};path=/token') },
    }));
    const answer = await exchange(two, await signIn(one));
    expect(answer.headers.get('x-replay-to')).toBe(`machine=m${new URL(one).port};path=/token`);
  });

  it('local, routed: a code naming an instance that is not a plain name is refused, not routed', async () => {
    const secret = randomBytes(32).toString('base64');
    const [one] = await instances(1, (port) => ({
      secret,
      pictures: null,
      media: null,
      codes: localCodes({ instance: `m${port}`, now: Date.now }),
      route: { instance: `m${port}`, send: forwardTo('http://127.0.0.1:{instance}') },
    }));
    const signedIn = await signIn(one);
    const answer = await exchange(one, { ...signedIn, code: `evil.example%2Fx~${randomBytes(8).toString('base64url')}` });
    expect(answer.status).toBe(400);
  });
});

/** A tool call on `on`, signed in with `accessToken`, as an MCP client (or a view, through it) sends one: its JSON-RPC answer. */
async function callTool(on, accessToken, name, args) {
  const answer = await call(`${on}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await answer.text();
  // Streamable HTTP answers as an event stream: the message is its data line.
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  // A call refused before it reaches the tools (routing) is answered as plain JSON.
  const message = data ? JSON.parse(data.slice(6)) : answer.headers.get('content-type')?.startsWith('application/json') && JSON.parse(text);
  return { status: answer.status, headers: answer.headers, message };
}

const PICTURE = { mimeType: 'image/png', data: 'iVBORw0KGgo' };

describe('a picture across instances', () => {
  // A client (Claude) hands the view a tool's result without its pictures:
  // the view asks for each by id (the `picture` tool), and like a code
  // exchange, the ask can reach any instance.
  // Forwarding reaches an instance by its name (here, its port); a replay
  // names it to the proxy in front, any way the deployment likes.
  async function twoInstances(send, nameOf = (port) => `m${port}`) {
    const secret = randomBytes(32).toString('base64');
    const pictures = {};
    const media = {};
    const urls = await instances(2, (port) => {
      pictures[port] = localPictures({ instance: nameOf(port), now: Date.now });
      media[port] = localMedia({ instance: nameOf(port), now: Date.now });
      return {
        secret,
        codes: localCodes({ instance: nameOf(port), now: Date.now }),
        pictures: pictures[port],
        media: media[port],
        route: { instance: nameOf(port), send },
      };
    });
    return { urls, picturesOn: (url) => pictures[new URL(url).port], mediaOn: (url) => media[new URL(url).port] };
  }

  it('local, forwarded: another instance passes the ask to the one holding the picture', async () => {
    const { urls: [one, two], picturesOn } = await twoInstances(forwardTo('http://127.0.0.1:{instance}'), String);
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const id = await picturesOn(one).issue({ user: 'jane', ...PICTURE });
    const { status, message } = await callTool(two, token, 'picture', { id });
    expect(status).toBe(200);
    expect(message.result.structuredContent).toEqual(PICTURE);
  });

  it("local, a deployment's own route: the ask is handed back, naming the instance holding the picture", async () => {
    const { urls: [one, two], picturesOn } = await twoInstances(replayBy('X-Replay-To', 'machine={instance}'));
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const id = await picturesOn(one).issue({ user: 'jane', ...PICTURE });
    const { headers } = await callTool(two, token, 'picture', { id });
    expect(headers.get('x-replay-to')).toBe(`machine=m${new URL(one).port}`);
  });

  it("is only the user's who took it", async () => {
    const { urls: [one], picturesOn } = await twoInstances(forwardTo('http://127.0.0.1:{instance}'), String);
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const id = await picturesOn(one).issue({ user: 'someone-else', ...PICTURE });
    const { message } = await callTool(one, token, 'picture', { id });
    expect(message.result.isError).toBe(true);
    expect(message.result.structuredContent).toBeUndefined();
  });
});

describe('a file an agent staged, across instances', () => {
  // A call naming a file (a media id, anywhere in its arguments) goes to the
  // instance holding it, as a picture's does; so does stage_media from a picture.
  async function twoInstances() {
    const secret = randomBytes(32).toString('base64');
    const held = {};
    const urls = await instances(2, (port) => {
      const instance = `m${port}`;
      held[port] = { pictures: localPictures({ instance, now: Date.now }), media: localMedia({ instance, now: Date.now }) };
      return {
        secret, codes: localCodes({ instance, now: Date.now }), ...held[port],
        route: { instance, send: replayBy('X-Replay-To', 'machine={instance}') },
      };
    });
    return { urls, on: (url) => held[new URL(url).port] };
  }
  const FILE = { user: 'jane', name: 'a.png', type: 'image/png', data: 'iVBORw0KGgo' };

  it('a change naming a file is handed to the instance holding it', async () => {
    const { urls: [one, two], on } = await twoInstances();
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const id = `media:${await on(one).media.issue(FILE)}`;
    const { headers } = await callTool(two, token, 'edit_blocks', {
      path: '/news', expectedVersion: 'v1', ops: [{ op: 'update', id: 'b1', set: { url: id } }],
    });
    expect(headers.get('x-replay-to')).toBe(`machine=m${new URL(one).port}`);
  });

  it('stage_media from a picture is handed to the instance holding the picture', async () => {
    const { urls: [one, two], on } = await twoInstances();
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const picture = await on(one).pictures.issue({ user: 'jane', ...PICTURE });
    const { headers } = await callTool(two, token, 'stage_media', { files: [{ picture }] });
    expect(headers.get('x-replay-to')).toBe(`machine=m${new URL(one).port}`);
  });

  it('a change naming files held on two instances is refused, saying to add them again', async () => {
    const { urls: [one, two], on } = await twoInstances();
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const ops = [
      { op: 'update', id: 'b1', set: { url: `media:${await on(one).media.issue(FILE)}` } },
      { op: 'update', id: 'b2', set: { url: `media:${await on(two).media.issue(FILE)}` } },
    ];
    const { status, message } = await callTool(one, token, 'edit_blocks', { path: '/news', expectedVersion: 'v1', ops });
    expect(status).toBe(400);
    expect(message.error.message).toMatch(/held on different instances: add them again/);
  });
  // A file the person drops in the drop view comes in one call, base64: the
  // body parser's default limit (100 KB) refused a photo.
  it('takes a dropped file as large as a file may be staged', async () => {
    const { urls: [one] } = await twoInstances();
    const { access_token: token } = await (await exchange(one, await signIn(one))).json();
    const data = Buffer.alloc(MAX_FILE_BYTES).toString('base64');
    const { status, message } = await callTool(one, token, 'stage_dropped', { name: 'photo.jpg', type: 'image/jpeg', data });
    expect(status).toBe(200);
    expect(message.result.structuredContent.files[0]).toMatchObject({ name: 'photo.jpg', bytes: MAX_FILE_BYTES });
  });
});

describe('hostedServer', () => {
  it('refuses to start without a code store', () => {
    expect(() => hostedServer({ adminUrl: ADMIN, apiUrl: API, publicUrl: 'http://127.0.0.1:1', secret: randomBytes(32).toString('base64'), poolSize: 1, pageIdleMs: 60_000 }))
      .toThrow(/codes/);
  });

  // As for pictures and media: a deployment says where errors go, `null`
  // saying nowhere, rather than silently reporting nothing by default.
  it('wants to be told where a tool error is reported, or that it is not', () => {
    expect(() => hostedServer({
      adminUrl: ADMIN,
      apiUrl: API,
      publicUrl: 'http://127.0.0.1:1',
      secret: randomBytes(32).toString('base64'),
      codes: localCodes({ instance: null, now: Date.now }),
      pictures: null,
      media: null,
      poolSize: 1,
      pageIdleMs: 60_000,
    })).toThrow(/reporting/);
  });

  // DNS rebinding: a page on another site whose name resolves here can't
  // drive the server, since its requests name that site's host.
  it('refuses a request naming another host', async () => {
    const [one] = await instances(1, (port) => ({
      secret: randomBytes(32).toString('base64'), codes: localCodes({ instance: `h${port}`, now: Date.now }), pictures: null, media: null,
    }));
    const answer = await call(`${one}/mcp`, { method: 'POST', headers: { Host: 'evil.example', 'Content-Type': 'application/json' }, body: '{}' });
    expect(answer.status).toBe(403);
  });
});

/** A fresh instance, signed in to: its URL, the instance (to stop) and the headers a signed-in request carries. */
async function signedInTo() {
  const secret = randomBytes(32).toString('base64');
  const [one] = await instances(1, () => ({ secret, codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null }));
  const { access_token: token } = await (await exchange(one, await signIn(one))).json();
  return { one, instance: running.at(-1), headers: { Authorization: `Bearer ${token}` } };
}

/** A client on the 2026-07-28 revision, signed in to a fresh instance; and the instance. */
async function signedInClient() {
  const { one, instance, headers } = await signedInTo();
  const client = new Client({ name: 'test', version: '0' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', one), { requestInit: { headers } }));
  return { client, instance };
}

/**
 * A JSON-RPC request as a client of 2025 sends one (no per-request envelope),
 * and its result: the answer may come as JSON or as an event stream.
 */
async function legacyCall(one, headers, id, method, params) {
  const answer = await call(`${one}/mcp`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  expect(answer.status).toBe(200);
  const text = await answer.text();
  const json = answer.headers.get('content-type').startsWith('text/event-stream')
    ? text.split('\n').filter((line) => line.startsWith('data:')).map((line) => JSON.parse(line.slice(5))).find((message) => message.id === id)
    : JSON.parse(text);
  expect(json.error).toBeUndefined();
  return json.result;
}

/** Resolves with the first `method` notification `client` gets (a test's timeout ends the wait). */
const nextNotice = (client, method) => new Promise((resolve) => { client.setNotificationHandler(method, resolve); });

// A client keeps the tools it listed until it is told they changed. A deploy
// changes them, and a client that went on with the old list called tools that
// were gone and never saw new ones, until the person refreshed the connector
// by hand. On 2026-07-28 a client listens (subscriptions/listen) and the
// server tells it there.
describe('clients learn the tools changed, without being refreshed by hand', () => {
  it('serves the 2026-07-28 revision', async () => {
    const { client } = await signedInClient();
    expect(client.getProtocolEra()).toBe('modern');
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toContain('get_page');
  });

  // A deploy ends every stream, and the client listens again on the new
  // server, which has no way to know which tools that client last listed:
  // so each new listener is told at once to list them again.
  it('tells a client that starts listening to list the tools again', async () => {
    const { client } = await signedInClient();
    const changed = nextNotice(client, 'notifications/tools/list_changed');
    await client.listen({ toolsListChanged: true });
    await changed;
  });

  // Ended gracefully, a client listens again straight away; a dropped stream
  // counts against how often a client re-listens before it gives up for hours.
  it('ends a listening client\'s stream gracefully when the server stops', async () => {
    const { client, instance } = await signedInClient();
    const listening = await client.listen({ toolsListChanged: true });
    await instance.close();
    expect(await listening.closed).toBe('graceful');
  });

  it('still serves a client of 2025', async () => {
    const { one, headers } = await signedInTo();
    const started = await legacyCall(one, headers, 1, 'initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' },
    });
    expect(started.protocolVersion).toBe('2025-06-18');
    const { tools } = await legacyCall(one, headers, 2, 'tools/list', {});
    expect(tools.map(({ name }) => name)).toContain('get_page');
  });
});

describe('INKA_MCP_CODES', () => {
  const secret = randomBytes(32).toString('base64');

  it("stored: the deployment's own store, passed to the server from its own entry, given the environment", async () => {
    const held = new Map();
    const makeStore = (env) => ({
      async put(key, value) { held.set(env.MY_PREFIX + key, value); },
      async get(key) { return held.get(env.MY_PREFIX + key) ?? null; },
      async take(key) { const v = held.get(env.MY_PREFIX + key) ?? null; held.delete(env.MY_PREFIX + key); return v; },
    });
    const { codes, route } = await codesFrom({ INKA_MCP_CODES: 'stored', MY_PREFIX: 'x:' }, secret, { makeStore });
    expect(route).toBeUndefined();
    const data = { client: 'c', redirect: 'r', code_challenge: 'x', plone: 'a.b.c' };
    expect(await codes.take(await codes.issue(data))).toEqual(data);
    expect([...held.keys()]).toEqual([]);
  });

  it('stored, with no store passed: says how to pass one', async () => {
    await expect(codesFrom({ INKA_MCP_CODES: 'stored' }, secret)).rejects.toThrow(/main\(process\.env, \{ makeStore \}\)/);
  });

  it('says what it takes when it is something else', async () => {
    await expect(codesFrom({ INKA_MCP_CODES: 'redis://somewhere' }, secret)).rejects.toThrow(/memory, sealed or stored/);
  });

  it('memory with a route: codes name the instance the route says this is', async () => {
    const route = { instance: 'm-1', send: replayBy('fly-replay', 'instance={instance}') };
    const { codes, route: kept } = await codesFrom({ INKA_MCP_CODES: 'memory' }, secret, { route });
    expect(kept).toBe(route);
    const data = { client: 'c', redirect: 'r', code_challenge: 'x', plone: 'a.b.c' };
    expect((await codes.issue(data)).startsWith('m-1~')).toBe(true);
  });

  it("a route needs its instance's name: a platform variable that isn't set is refused", async () => {
    await expect(codesFrom({ INKA_MCP_CODES: 'memory' }, secret, { route: { instance: undefined, send: forwardTo('http://{instance}') } }))
      .rejects.toThrow(/letters, digits and '-'/);
  });

  it("a route's instance is a plain name", async () => {
    await expect(codesFrom({ INKA_MCP_CODES: 'memory' }, secret, { route: { instance: 'evil.example/x', send: forwardTo('http://{instance}') } }))
      .rejects.toThrow(/letters, digits and '-'/);
  });

  it('a replay or a forward says where {instance} goes', () => {
    expect(() => replayBy('X-Replay-To', 'somewhere')).toThrow(/\{instance\}/);
    expect(() => forwardTo('http://peer')).toThrow(/\{instance\}/);
  });

  it('memory: pictures are held as codes are, naming the instance', async () => {
    const route = { instance: 'm-1', send: replayBy('fly-replay', 'instance={instance}') };
    const { pictures } = await codesFrom({ INKA_MCP_CODES: 'memory' }, secret, { route });
    expect((await pictures.issue({ user: 'jane', ...PICTURE })).startsWith('m-1~')).toBe(true);
  });

  it("stored: pictures in the deployment's store too", async () => {
    const held = new Map();
    const makeStore = () => ({
      async put(key, value) { held.set(key, value); },
      async get(key) { return held.get(key) ?? null; },
      async take(key) { const v = held.get(key) ?? null; held.delete(key); return v; },
    });
    const { pictures } = await codesFrom({ INKA_MCP_CODES: 'stored' }, secret, { makeStore });
    await pictures.issue({ user: 'jane', ...PICTURE });
    expect([...held.keys()]).toEqual([expect.stringMatching(/^inka-mcp:picture:/)]);
  });

  it('sealed: no pictures are kept (nothing is held, and a picture is too big for its id)', async () => {
    const { pictures } = await codesFrom({ INKA_MCP_CODES: 'sealed' }, secret);
    expect(pictures).toBeNull();
  });

  it('files an agent stages are kept where pictures are, and not at all when sealed', async () => {
    const route = { instance: 'm-1', send: replayBy('fly-replay', 'instance={instance}') };
    const { media } = await codesFrom({ INKA_MCP_CODES: 'memory' }, secret, { route });
    expect((await media.issue({ user: 'jane', name: 'a.png', type: 'image/png', data: 'x' })).startsWith('m-1~')).toBe(true);
    const held = new Map();
    const makeStore = () => ({
      async put(key, value) { held.set(key, value); },
      async get(key) { return held.get(key) ?? null; },
      async take(key) { const v = held.get(key) ?? null; held.delete(key); return v; },
    });
    await (await codesFrom({ INKA_MCP_CODES: 'stored' }, secret, { makeStore })).media.issue({ user: 'jane', name: 'a.png', type: 'image/png', data: 'x' });
    expect([...held.keys()]).toEqual([expect.stringMatching(/^inka-mcp:media:/)]);
    expect((await codesFrom({ INKA_MCP_CODES: 'sealed' }, secret)).media).toBeNull();
  });

  it('routes only codes held in memory', async () => {
    const route = { instance: 'm-1', send: forwardTo('http://{instance}') };
    await expect(codesFrom({ INKA_MCP_CODES: 'sealed' }, secret, { route })).rejects.toThrow(/routes codes held in memory/);
  });
});

// A deployment can put the server under a path of a site it shares a host
// with (https://inka.sh/@mcp), where a CDN routes that path to it. The public
// URL then names the MCP endpoint itself, and everything a client asks for
// hangs under it -- except the two discovery documents, which RFC 8414 and
// RFC 9728 put at the host's root, under the path.
describe('a public URL that names a path', () => {
  const PATH = '/@mcp';

  /** A fresh instance under PATH: the host it is on, and the base a client is given. */
  async function underAPath() {
    const secret = randomBytes(32).toString('base64');
    const [origin] = await instances(
      1,
      () => ({ secret, codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null }),
      { path: PATH },
    );
    return { origin, base: `${origin}${PATH}` };
  }

  /** A JSON-RPC request to `endpoint`, signed in with `token`: its result. */
  async function rpc(endpoint, token, method) {
    const answer = await call(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
    });
    const text = await answer.text();
    const data = text.split('\n').find((line) => line.startsWith('data: '));
    return { status: answer.status, headers: answer.headers, message: data ? JSON.parse(data.slice(6)) : JSON.parse(text) };
  }

  it('signs a client in under the path, and answers its calls at the path itself', async () => {
    const { base } = await underAPath();
    const token = await (await exchange(base, await signIn(base))).json();
    expect(token).toHaveProperty('access_token');
    const { status, message } = await rpc(base, token.access_token, 'tools/list');
    expect(status).toBe(200);
    expect(message.error).toBeUndefined();
    expect(message.result.tools.length).toBeGreaterThan(0);
  });

  it('tells a client where to sign in, naming the paths under it', async () => {
    const { origin, base } = await underAPath();
    // The resource's metadata: RFC 9728 puts it at the root, the resource's
    // path appended, which is where the refusal points.
    const refused = await call(base, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toContain(`${origin}/.well-known/oauth-protected-resource${PATH}`);
    const resource = await (await call(`${origin}/.well-known/oauth-protected-resource${PATH}`)).json();
    expect(resource.resource).toBe(base);
    expect(resource.authorization_servers).toEqual([`${base}`]);
    // The authorization server's metadata: RFC 8414 inserts the path too.
    const server = await (await call(`${origin}/.well-known/oauth-authorization-server${PATH}`)).json();
    expect(server.issuer).toBe(base);
    expect(server.authorization_endpoint).toBe(`${base}/authorize`);
    expect(server.token_endpoint).toBe(`${base}/token`);
    expect(server.registration_endpoint).toBe(`${base}/register`);
  });

  // What a path must NOT change: at a host of its own the server's identity
  // is the host, and its metadata is at the root. tests-playwright's
  // mcp-hosted.spec.ts asserts this of the deployed shape; this says it here
  // too, where it runs in a second.
  it('leaves a server at a host root naming the host, not a path under it', async () => {
    const secret = randomBytes(32).toString('base64');
    const [origin] = await instances(1, () => ({ secret, codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null }));
    const resource = await (await call(`${origin}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(resource.resource).toBe(`${origin}/mcp`);
    expect(resource.authorization_servers).toEqual([`${origin}/`]);
    expect(await (await call(`${origin}/.well-known/oauth-protected-resource`)).json()).toEqual(resource);
    const server = await (await call(`${origin}/.well-known/oauth-authorization-server`)).json();
    expect(server.issuer).toBe(`${origin}/`);
    expect(server.registration_endpoint).toBe(`${origin}/register`);
  });

  it('serves nothing at the host root, which is the site it shares the host with', async () => {
    const { origin } = await underAPath();
    for (const path of ['/mcp', '/authorize', '/token', '/register', '/oauth/callback']) {
      expect((await call(`${origin}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(404);
    }
  });
});

describe('the names a request may arrive under', () => {
  /** A server, reached at `origin`, that also answers to `hosts`. */
  async function serving(hosts) {
    const secret = randomBytes(32).toString('base64');
    const [origin] = await instances(1, () => ({
      secret, codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null, ...(hosts ? { hosts } : {}),
    }));
    return origin;
  }

  const asHost = (origin, host) => call(`${origin}/.well-known/oauth-protected-resource`, { headers: { Host: host } });

  it('refuses a name the server does not answer to', async () => {
    const origin = await serving();
    const answer = await asHost(origin, 'cdn.example');
    expect(answer.status).toBe(403);
    expect((await answer.json()).error.message).toBe('Invalid Host: cdn.example');
  });

  it('answers to a name it was told reaches it', async () => {
    // A CDN that routes a path here sends its own name for the origin as the
    // Host, not the site's: Fly routes on that header, so it cannot be
    // rewritten (it answers 502 without it). The server is told the names
    // that reach it instead.
    const origin = await serving(['cdn.example', 'other.example']);
    for (const host of ['cdn.example', 'other.example']) {
      expect((await asHost(origin, host)).status).toBe(200);
    }
    expect((await asHost(origin, 'nobody.example')).status).toBe(403);
  });

  it('still answers to the name its public URL gives', async () => {
    const origin = await serving(['cdn.example']);
    expect((await asHost(origin, '127.0.0.1')).status).toBe(200);
  });
});
