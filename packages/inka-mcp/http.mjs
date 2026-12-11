#!/usr/bin/env node
/**
 * The hosted Inka MCP server: any MCP client reaches it by URL
 * (`<public URL>/mcp`, Streamable HTTP) and signs in with OAuth (oauth.mjs),
 * through the site's own sign-in. Each request runs as its user, on a page
 * from a pool shared by every user (adminPool.mjs). It keeps no state: the
 * tokens carry what it needs, sealed, and each request stands alone.
 *
 * Configuration (environment):
 *   INKA_ADMIN_URL       the site's admin, e.g. https://admin.example.org
 *   INKA_API_URL         the site's API, e.g. https://api.example.org: where
 *                        the front end fetches a page's images and files from,
 *                        and the only origin a preview sends the editor's
 *                        token to. Without it a preview of an unpublished
 *                        page shows its media broken, because Plone answers
 *                        those requests with a redirect to its login.
 *   INKA_MCP_PUBLIC_URL  the address clients connect to, e.g.
 *                        https://mcp.example.org (the endpoint is then /mcp)
 *                        or https://example.org/@mcp, a path on a site's own
 *                        host that a CDN routes here, which IS the endpoint;
 *                        the admin's RAZZLE_INKA_MCP_URL must be the same, so
 *                        its connect page will send sign-ins here
 *   INKA_MCP_HOSTS       other names a request may arrive under, comma-separated
 *                        (optional). A request must name a host the server
 *                        answers to, which is the public URL's; something in
 *                        front of it may send its own name instead, as a CDN
 *                        routing a path here sends the origin's (and Fly
 *                        routes on that header, so it cannot be rewritten)
 *   INKA_MCP_SECRET      the sealing key: 32 random bytes, base64
 *   INKA_MCP_CODES       where sign-in codes wait between sign-in and the client's
 *                        exchange, and where the pictures a client's view fetches
 *                        and the files an agent stages (stage_media) are kept
 *                        (codes.mjs; sealed keeps neither): `memory`
 *                        (one instance, or several
 *                        with a route, below), `sealed` (any instance, nothing
 *                        held), or `stored` (a store of the deployment's own that
 *                        every instance reaches: start the server from an entry
 *                        of your own, `await main(process.env, { makeStore })`,
 *                        where makeStore(env) returns the store codes.mjs
 *                        storedCodes describes)
 *   INKA_MCP_POOL_SIZE   at most how many admin pages to share (how many calls at
 *                        once); the pool holds as many as fit in the memory the
 *                        server may use, up to this (poolSize.mjs)
 *   INKA_MCP_PAGE_IDLE_SECONDS  how long a page may sit unused before it is
 *                        loaded afresh (the admin may have been redeployed)
 *   PORT                 the port to listen on
 *   INKA_FRONTEND_URL    optional: the front end the editor uses
 *   SENTRY_DSN           optional: report what a tool call throws (sentry.mjs).
 *                        UNSET MEANS OFF -- nothing is started and nothing is
 *                        sent, which is what a local run and CI want. With it,
 *                        SENTRY_ENVIRONMENT and SENTRY_RELEASE say which
 *                        deployment and which commit.
 *
 * What depends on where it runs is the deployment's own code, passed from an
 * entry of its own: `await main(process.env, { makeStore, route })`.
 *   makeStore(env)  the store for INKA_MCP_CODES=stored (codes.mjs storedCodes)
 *   route           with `memory` on several instances, how an exchange that
 *                   reaches another instance gets to the one holding its code,
 *                   and a view's ask for a picture to the one holding it:
 *                   { instance: this instance's name (letters, digits, '-'),
 *                     send(owner, req, res): answer the exchange for `owner` }.
 *                   Sticky sessions can't do this: the exchange comes from the
 *                   client's server, without the browser's cookies. Two sends:
 *                   replayBy(header, value), for a proxy that replays a request
 *                   by a response header (it must replay the POST with its
 *                   body; nginx's X-Accel-Redirect makes it a GET), and
 *                   forwardTo(peerUrl), where instances reach each other.
 */
import { createServer as httpServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import express from 'express';
import { createMcpHandler, InMemoryServerEventBus } from '@modelcontextprotocol/server';
import { toNodeHandler, hostHeaderValidation } from '@modelcontextprotocol/node';
// The SDK's OAuth authorization server, kept as it was (v2 left it in this
// frozen copy): the sign-in clients already use is unchanged.
// mcpAuthRouter is not used: it anchors /authorize, /token and /register at
// the host's root whatever path the issuer names, and serves the
// authorization server's metadata only at the root. A server under a path
// mounts the same handlers itself, below.
import {
  authorizationHandler, tokenHandler, clientRegistrationHandler, revocationHandler, metadataHandler,
  createOAuthMetadata, getOAuthProtectedResourceMetadataUrl, requireBearerAuth,
} from '@modelcontextprotocol/server-legacy/auth';
import { createServer, MAX_FILE_BYTES } from './server.mjs';
import { mediaIn, MEDIA_PREFIX } from './media.mjs';
import { adminPool } from './adminPool.mjs';
import { oauthProvider } from './oauth.mjs';
import { sealer } from './sealed.mjs';
import {
  localCodes, storedCodes, sealedCodes, localPictures, storedPictures, localMedia, storedMedia, instanceOfCode,
} from './codes.mjs';
import { renewThrough, watchSignOut } from './signIn.mjs';
import { memoryLimit, poolSize as poolSizeFor } from './poolSize.mjs';
import { reporter, sentryOptions } from './sentry.mjs';

/**
 * The bus a listening client (subscriptions/listen) hears changes on, telling
 * each new listener at once that the tools changed. A deploy changes them, and
 * ends every stream; the client listens again on the new server, which can't
 * know which tools that client last listed, so it says to list them again.
 * Otherwise a client went on with the old list, calling tools that were gone
 * and never seeing new ones, until the person refreshed it by hand.
 */
function toldOnListening() {
  const bus = new InMemoryServerEventBus((error) => console.log(`listen: ${error.message}`));
  return {
    publish: (event) => bus.publish(event),
    subscribe(listener) {
      const stop = bus.subscribe(listener);
      let listening = true;
      // After the listen is acknowledged, which the SDK does once this returns.
      setImmediate(() => { if (listening) listener({ kind: 'tools_list_changed' }); });
      return () => {
        listening = false;
        stop();
      };
    },
  };
}

/** A form post's fields (the connect page posts application/x-www-form-urlencoded). */
async function formFields(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return Object.fromEntries(new URLSearchParams(body));
}

// An instance's name, as a code carries it and a route uses it in a header or
// an address: letters, digits and '-' only, so a made-up code can't send an
// exchange anywhere but to another instance.
const INSTANCE_NAME = /^[A-Za-z0-9-]{1,64}$/;
// A name only if it is a string: RegExp#test reads undefined as "undefined".
const isInstanceName = (name) => typeof name === 'string' && INSTANCE_NAME.test(name);

/** Where {instance} goes in `template`, or an error naming `what`. */
function instanceTemplate(what, template) {
  if (!String(template).includes('{instance}')) throw new Error(`${what} must say where {instance} goes`);
  return template;
}

/**
 * A route's send: answer with `header`, set to `value` with {instance}
 * replaced, for the proxy in front to replay the request on that instance.
 */
export function replayBy(header, value) {
  instanceTemplate('a replay value', value);
  return async (owner, req, res) => {
    res.set(header, value.replaceAll('{instance}', owner)).status(307).end();
  };
}

/**
 * A route's send: pass the request (a code exchange, or a view's ask for a
 * picture) on to the instance, at `peerUrl` with {instance} replaced (e.g.
 * http://{instance}.internal:8080), and hand back its answer. A request
 * already passed on is not passed on again.
 */
export function forwardTo(peerUrl) {
  instanceTemplate('a peer URL', peerUrl);
  const base = peerUrl.replace(/\/$/, '');
  return async (owner, req, res) => {
    const asJson = req.path === '/mcp';
    if (req.headers['x-inka-mcp-forwarded']) {
      res.status(400).json(asJson
        ? { jsonrpc: '2.0', error: { code: -32602, message: 'not a picture this server took' }, id: req.body?.id ?? null }
        : { error: 'invalid_grant', error_description: 'not a code from this server, or already used' });
      return;
    }
    const target = new URL(`${base.replaceAll('{instance}', owner)}${req.path}`);
    const body = asJson ? JSON.stringify(req.body) : new URLSearchParams(req.body).toString();
    const answer = await new Promise((resolve, reject) => {
      const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
      const out = send(target, {
        method: 'POST',
        headers: {
          'Content-Type': asJson ? 'application/json' : 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          'X-Inka-MCP-Forwarded': '1',
          ...(req.headers.authorization && { Authorization: req.headers.authorization }),
          ...(req.headers.accept && { Accept: req.headers.accept }),
          ...(req.headers['mcp-protocol-version'] && { 'MCP-Protocol-Version': req.headers['mcp-protocol-version'] }),
        },
      }, (back) => {
        const chunks = [];
        back.on('data', (chunk) => chunks.push(chunk));
        back.on('end', () => resolve({ status: back.statusCode, headers: back.headers, body: Buffer.concat(chunks) }));
        back.on('error', reject);
      });
      out.on('error', reject);
      out.end(body);
    });
    res.status(answer.status);
    for (const header of ['content-type', 'cache-control', 'pragma']) {
      if (answer.headers[header]) res.set(header, answer.headers[header]);
    }
    res.send(answer.body);
  };
}

/**
 * The server as an Express app (from the MCP SDK), and `close()` for its
 * browser. `publicUrl` is where clients reach it. `codes`: where sign-in
 * codes wait, `pictures` where the pictures a view fetches are kept and
 * `media` where the files an agent stages are, each or null to keep none
 * (codes.mjs). `route`: for local codes, pictures and files on several
 * instances, { instance, send } (see the configuration above).
 */
export function hostedServer({ adminUrl, apiUrl, publicUrl, secret, codes, pictures, media, route, poolSize, pageIdleMs, frontendUrl, reporting, hosts = [] }) {
  if (!apiUrl) throw new Error('hostedServer: `apiUrl` is required, the site\'s API (INKA_API_URL): a preview carries the editor\'s token there');
  if (!codes) throw new Error('hostedServer: `codes` is required, where sign-in codes wait (codes.mjs; codesFrom reads INKA_MCP_CODES)');
  if (pictures === undefined) throw new Error('hostedServer: `pictures` is required, where pictures are kept, or null for none (codesFrom gives it)');
  if (media === undefined) throw new Error('hostedServer: `media` is required, where the files an agent stages are kept, or null for none (codesFrom gives it)');
  if (reporting === undefined) throw new Error('hostedServer: `reporting` is required (sentry.mjs reporter), or null to report nothing');
  if (route && !isInstanceName(route.instance)) {
    throw new Error(`a route's instance is its name: letters, digits and '-' (got ${JSON.stringify(route.instance)})`);
  }
  // The public URL names the MCP endpoint. At a host's root it names the host
  // and /mcp is the endpoint, as it always was; with a path
  // (https://inka.sh/@mcp, a path a CDN routes here) that path IS the
  // endpoint, and everything else the server answers hangs under it.
  const base = new URL(publicUrl);
  const prefix = base.pathname.replace(/\/+$/, '');
  const mcpUrl = new URL(prefix || '/mcp', base.origin);
  // The authorization server is the server itself, so a path makes it the
  // issuer: that is what puts its metadata under the path at the root
  // (/.well-known/oauth-authorization-server/@mcp, RFC 8414) rather than at
  // the root itself, which is the site's. At a host of its own the issuer is
  // the host, as it was.
  const issuerUrl = new URL(prefix || '/', base.origin);
  // A path of this server's own, under the prefix.
  const at = (path) => `${prefix}${path}`;
  const admin = adminUrl.replace(/\/$/, '');
  const provider = oauthProvider({
    box: sealer(secret),
    codes,
    adminUrl: admin,
    callbackUrl: new URL(at('/oauth/callback'), base.origin).href,
    renew: (token) => renewThrough(admin, token),
    log: (line) => console.log(`oauth: ${line}`),
  });
  const pool = adminPool({ adminUrl: admin, apiUrl, frontendUrl, size: poolSize, maxIdleMs: pageIdleMs });

  // Requests must name this server's host (DNS rebinding protection), checked
  // before a body is read, as the SDK's createMcpExpressApp does. Its body
  // limit is express.json's default, 100 KB, and a file the person drops in
  // the drop view comes in one call, base64.
  //
  // The host is the public URL's, and `hosts` names any other that reaches
  // here: a CDN routing a path to this server asks its origin by the origin's
  // own name, which is the Host the server sees. That name cannot be rewritten
  // on the way (Fly routes on the Host header, and a request carrying the
  // site's name reaches no app: 502), so the server is told it instead.
  const app = express();
  const hostIsOurs = hostHeaderValidation([base.hostname, ...hosts]);
  app.use((req, res, next) => { if (hostIsOurs(req, res)) next(); });
  app.use(express.json({ limit: Math.ceil(MAX_FILE_BYTES * 4 / 3) + 64 * 1024 }));
  // Each request, as it ends: method, path (never its query: codes travel
  // there) and status; for a refused sign-in step, the OAuth error answered
  // (an error code and description, nothing secret).
  app.use((req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400 && ['/token', '/register', '/authorize'].includes(req.path)) {
        console.log(`http: ${req.method} ${req.path} answered ${JSON.stringify({ error: body?.error, error_description: body?.error_description })}`);
      }
      return json(body);
    };
    res.on('finish', () => console.log(`http: ${req.method} ${req.path} ${res.statusCode}`));
    next();
  });
  // A code exchange whose code another instance holds goes to that instance,
  // and so does a tool call naming what another instance holds: a view's ask
  // for a picture, stage_media from a picture, a change naming a file an agent
  // added (heldIn).
  if (route) {
    app.post(mcpUrl.pathname, async (req, res, next) => {
      const { method, params } = req.body ?? {};
      const refuse = (message) => res.status(400).json({ jsonrpc: '2.0', error: { code: -32602, message }, id: req.body.id ?? null });
      const owners = new Set(method === 'tools/call' ? heldIn(params).map(instanceOfCode) : []);
      owners.delete(null);
      if (owners.size > 1) {
        refuse('this call names files held on different instances: add them again, then make the change');
        return;
      }
      const [owner] = owners;
      if (owner === undefined || owner === route.instance) {
        next();
        return;
      }
      if (!isInstanceName(owner)) {
        refuse('not something this server holds');
        return;
      }
      await route.send(owner, req, res);
    });
    app.post(at('/token'), async (req, res, next) => {
      // Read here; the SDK's own parser then finds the body read and keeps this.
      req.body = await formFields(req);
      const owner = req.body?.grant_type === 'authorization_code' ? instanceOfCode(req.body.code) : null;
      if (owner === null || owner === route.instance) {
        next();
        return;
      }
      if (!isInstanceName(owner)) {
        res.status(400).json({ error: 'invalid_grant', error_description: 'not a code from this server, or already used' });
        return;
      }
      await route.send(owner, req, res);
    });
  }
  // The authorization server's own metadata, with its endpoints under the
  // prefix (the SDK builds them from the host's root; everything else in the
  // document is as it makes it, so nothing drifts from the handlers below).
  const metadata = createOAuthMetadata({ provider, issuerUrl });
  const under = (href) => new URL(at(new URL(href).pathname), base.origin).href;
  for (const endpoint of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint']) {
    if (metadata[endpoint]) metadata[endpoint] = under(metadata[endpoint]);
  }
  const pathOf = (href) => new URL(href).pathname;
  app.use(pathOf(metadata.authorization_endpoint), authorizationHandler({ provider }));
  app.use(pathOf(metadata.token_endpoint), tokenHandler({ provider }));
  if (metadata.registration_endpoint) {
    // The client id is the sealed registration (oauth.mjs), not a random id.
    app.use(pathOf(metadata.registration_endpoint), clientRegistrationHandler({
      clientsStore: provider.clientsStore, clientIdGeneration: false,
    }));
  }
  if (metadata.revocation_endpoint) app.use(pathOf(metadata.revocation_endpoint), revocationHandler({ provider }));

  const resource = { resource: mcpUrl.href, authorization_servers: [metadata.issuer], resource_name: 'Inka' };
  // Both discovery documents belong at the host's root with the resource's
  // path appended (RFC 9728 for the resource, RFC 8414 for the server), which
  // is where a refusal points and what a client reads first. Under a path
  // they are the only two paths this server answers at the root, so a CDN
  // routing /.well-known/oauth-* here takes nothing else from the site.
  app.use(pathOf(getOAuthProtectedResourceMetadataUrl(mcpUrl)), metadataHandler(resource));
  app.use(`/.well-known/oauth-authorization-server${prefix}`, metadataHandler(metadata));
  // And both under the path as well, for a client that looks for them beside
  // the endpoint rather than at the root. At a host's root the resource's is
  // the alias a client that looked there found a 404 at.
  app.use(at('/.well-known/oauth-protected-resource'), metadataHandler(resource));
  if (prefix) app.use(at('/.well-known/oauth-authorization-server'), metadataHandler(metadata));

  // The admin's connect page posts here: Allow (the Plone token) or Cancel.
  app.post(at('/oauth/callback'), async (req, res) => {
    let next;
    try {
      next = await provider.callback(await formFields(req));
    } catch (error) {
      res.status(400).type('text/plain').send(`Not signed in: ${error.message}. Start again from your MCP client.`);
      return;
    }
    res.redirect(next);
  });

  const signedIn = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });
  // Each request on its own (stateless), on the 2026-07-28 revision or a
  // client's of 2025: the tools act as the request's user.
  const mcp = createMcpHandler(({ authInfo: { extra: { user, plone } } }) => createServer(() => watchSignOut(
    pool.forUser(async () => ({ id: user, token: plone })),
    // A sign-in a tool finds the site refusing is refused here from then on
    // (provider.signedOut), so the client is asked to sign in again.
    () => provider.signedOut(plone),
  // A hosted server reads no one's computer: a file comes by URL or picture.
  ), { pictures, media, localFiles: null, userOf: () => user, reporting }), {
    bus: toldOnListening(),
    onerror: (error) => console.log(`mcp: ${error.message}`),
  });
  const serve = toNodeHandler(mcp, { onerror: (error) => console.log(`mcp: ${error.message}`) });
  // The body was read above (it is larger than the handler reads itself).
  app.all(mcpUrl.pathname, signedIn, (req, res) => serve(req, res, req.body));

  // Listening clients' streams end gracefully first, so they listen again at
  // once (on the server that replaces this one), then the admin's browser.
  return { app, mcpPath: mcpUrl.pathname, close: () => mcp.close().then(() => pool.close()) };
}

/**
 * The ids of what an instance holds that a tool call names: the picture a
 * view asks for, the pictures stage_media holds, and every file an agent staged
 * that its arguments name (media ids, anywhere in them).
 */
function heldIn(params) {
  const args = params?.arguments ?? {};
  const ids = [...mediaIn(args)].map((id) => id.slice(MEDIA_PREFIX.length));
  if (params?.name === 'picture' && args.id) ids.push(args.id);
  if (params?.name === 'stage_media') {
    for (const file of args.files ?? []) if (file?.picture) ids.push(file.picture);
  }
  return ids;
}

function required(env, name) {
  const value = env[name];
  if (!value) throw new Error(`inka-mcp: ${name} is not set`);
  return value;
}

/**
 * The code store INKA_MCP_CODES describes, and the route it is used with.
 * `makeStore(env)`: the deployment's own store, for `stored`. `route`: the
 * deployment's own, for `memory` on several instances.
 */
export async function codesFrom(env, secret, { makeStore, route } = {}) {
  const kind = required(env, 'INKA_MCP_CODES');
  if (route && kind !== 'memory') {
    throw new Error(`a route routes codes held in memory; INKA_MCP_CODES is ${kind}, which any instance can take`);
  }
  if (kind === 'sealed') return { codes: sealedCodes({ box: sealer(secret) }), pictures: null, media: null };
  if (kind === 'stored') {
    if (!makeStore) {
      throw new Error('INKA_MCP_CODES=stored needs your store: start the server from your own entry, with `await main(process.env, { makeStore })`');
    }
    const store = await makeStore(env);
    return {
      codes: storedCodes({ store, now: Date.now }),
      pictures: storedPictures({ store, now: Date.now }),
      media: storedMedia({ store, now: Date.now }),
    };
  }
  if (kind !== 'memory') throw new Error(`INKA_MCP_CODES is memory, sealed or stored, not ${JSON.stringify(kind)}`);
  if (!route) {
    return {
      codes: localCodes({ instance: null, now: Date.now }),
      pictures: localPictures({ instance: null, now: Date.now }),
      media: localMedia({ instance: null, now: Date.now }),
    };
  }
  if (!isInstanceName(route.instance)) {
    throw new Error(`a route's instance is its name: letters, digits and '-' (got ${JSON.stringify(route.instance)})`);
  }
  return {
    codes: localCodes({ instance: route.instance, now: Date.now }),
    pictures: localPictures({ instance: route.instance, now: Date.now }),
    media: localMedia({ instance: route.instance, now: Date.now }),
    route,
  };
}

/**
 * Start the server as the environment describes. A deployment with a code
 * store of its own starts it from an entry of its own, passing `makeStore`.
 */
export async function main(env, { makeStore, route } = {}) {
  const atMost = Number(required(env, 'INKA_MCP_POOL_SIZE'));
  const memory = memoryLimit();
  const { size: poolSize, fits } = poolSizeFor({ memory, atMost });
  console.log(`pool: ${poolSize} admin pages (${Math.round(memory / 1048576)} MB fits ${fits}; INKA_MCP_POOL_SIZE ${atMost})`);
  const secret = required(env, 'INKA_MCP_SECRET');
  const { app, mcpPath, close } = hostedServer({
    adminUrl: required(env, 'INKA_ADMIN_URL'),
    apiUrl: required(env, 'INKA_API_URL'),
    publicUrl: required(env, 'INKA_MCP_PUBLIC_URL'),
    secret,
    ...(await codesFrom(env, secret, { makeStore, route })),
    poolSize,
    pageIdleMs: Number(required(env, 'INKA_MCP_PAGE_IDLE_SECONDS')) * 1000,
    frontendUrl: env.INKA_FRONTEND_URL,
    hosts: (env.INKA_MCP_HOSTS ?? '').split(',').map((host) => host.trim()).filter(Boolean),
    // The SDK is imported ONLY when a DSN asks for it: it is external to the
    // bundle (its instrumentation patches modules as they load), so this is
    // also what keeps a server without Sentry from needing it installed.
    reporting: sentryOptions(env) ? reporter(env, await import('@sentry/node')) : null,
  });
  // Every request, before anything can refuse it (the SDK's Host check runs
  // first in the app): method, path without its query, Host, user agent, and
  // the status it got.
  const listening = httpServer((req, res) => {
    // Taken now: Express rewrites req.url as it routes.
    const path = req.url.split('?')[0];
    // A refused MCP request says why in its body (a JSON-RPC error, no
    // arguments or tokens): kept to log with it.
    let refusal = '';
    if (path === mcpPath) {
      const end = res.end.bind(res);
      res.end = (chunk, ...rest) => {
        if (res.statusCode >= 400 && chunk) refusal = String(chunk).slice(0, 300);
        return end(chunk, ...rest);
      };
    }
    res.on('finish', () => {
      if (refusal) {
        console.log(`req: refused ${req.method} ${mcpPath} protocol=${req.headers['mcp-protocol-version']} accept="${req.headers.accept}" -> ${refusal}`);
      }
      // For an MCP request, what it asked for: its JSON-RPC method, and the
      // tool for a tool call (no arguments).
      const rpc = path === mcpPath && req.body?.method
        ? ` ${req.body.method}${req.body.params?.name ? `:${req.body.params.name}` : ''}` : '';
      console.log(`req: ${req.method} ${path}${rpc} host=${req.headers.host} ua="${req.headers['user-agent']}" -> ${res.statusCode}`);
    });
    app(req, res);
  }).listen(Number(required(env, 'PORT')));
  // The streams first: the server waits for every connection to end.
  const stop = () => close().then(() => listening.close(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
