/**
 * Reusable mock Plone REST API server.
 * Implements minimal Plone REST API endpoints for content editing.
 * Serves content from disk (JSON files in content directories).
 *
 * Run standalone: node mock-plone-api.js
 * Or import the express app: import { app } from './mock-plone-api.js';
 */

import {
  checkContent,
  checkContentTypes,
  checkEditorRules,
  checkExport,
  loadSchemas,
  PLONE_TYPES,
  typesOfProfile,
  validate,
} from '@inka/content-validator';
import cors from 'cors';
import express from 'express';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import querystring from 'node:querystring';
import url from 'node:url';
import { DeserializationError, jsonBody, renderUncaught } from './json-body.js';
import { linksByUid, linksByPath, linkByPath } from './links-by-uid.js';
import * as principalsAndRules from './mock-principals-and-rules.js';
import { mintToken, verifyToken } from './mock-tokens.js';
import { imageSize, pngOfSize, scaledSize } from './scaled-image.js';
import { withoutTemplateOwnedBlocks } from './template-owned.js';
import { rulesHold } from '@volto-hydra/helpers/questionRules.js';
import { htmlText } from '@volto-hydra/helpers/searchableText.js';

const app = express();

// Zope's marshalling: `name:list=a&name:list=b` is the option `name` = [a, b]
// (Volto's searchContent sends every array option that way). Folded as the
// query is parsed, so no endpoint reads `name:list` itself.
app.set('query parser', (str) => {
  const query = querystring.parse(str);
  for (const key of Object.keys(query)) {
    if (!key.endsWith(':list')) continue;
    const name = key.slice(0, -':list'.length);
    query[name] = [query[name] ?? [], query[key]].flat();
    delete query[key];
  }
  return query;
});

const PORT = process.env.PORT || 8888;

// Every absolute URL this server emits is built from the port it is ACTUALLY
// listening on. `PORT` is overridable (playwright passes HYDRA_MOCK_API_PORT,
// see tests-playwright/ports.ts) so a parent project embedding this checkout
// can move the server off 8888 — and a URL still naming 8888 then points at a
// dead port, or at whatever unrelated server got there first.
const API_ORIGIN = `http://localhost:${PORT}`;

// Content fixtures on disk are written against the canonical origin: `@id`s,
// image `url`s and hrefs all say localhost:8888. That is a storage convention,
// not a claim about where the server runs, so it is normalised on the way out
// (see rewriteFixtureOrigin). Covered by tests-playwright/api/fixture-origin.spec.ts.
const FIXTURE_ORIGIN = 'http://localhost:8888';

// A project's own settings: CONTENT_MOUNTS and CONTENT_SCHEMAS in mock-api.env in
// the working directory. Read only when CONTENT_MOUNTS isn't already set, so a
// caller naming its own content never gets the file's CONTENT_SCHEMAS with it.
if (!process.env.CONTENT_MOUNTS) {
  try {
    process.loadEnvFile('mock-api.env');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

/**
 * The content directories to serve, from CONTENT_MOUNTS (required):
 * "mountPath:dirPath,mountPath2:dirPath2". Example: "/docs:./docs,/:./site/content".
 * Mounts at the same path are layers: where several hold a path, the one listed
 * first serves it (claimPath).
 */
function parseContentMounts() {
  const mountsEnv = process.env.CONTENT_MOUNTS;
  if (!mountsEnv) {
    throw new Error(
      'CONTENT_MOUNTS is required: the content to serve, as "mountPath:dirPath,..." '
      + '(e.g. CONTENT_MOUNTS=/:./content), in the environment or in mock-api.env in the working directory. '
      + 'Set CONTENT_SCHEMAS too, to check the content against its block schemas.',
    );
  }

  return mountsEnv.split(',').map(mount => {
    const [mountPath, dirPath] = mount.split(':');
    const resolvedDir = path.isAbsolute(dirPath) ? dirPath : path.resolve(process.cwd(), dirPath);
    return { mountPath: mountPath || '/', dirPath: resolvedDir };
  });
}

const CONTENT_MOUNTS = parseContentMounts();
const CONTENT_SCHEMAS = process.env.CONTENT_SCHEMAS || null;
// The search text the frontend's editor writes (its `searchableTextFormat`): plain text
// unless "html". Content read from disk is given it in the same format.
const SEARCHABLE_TEXT_FORMAT = process.env.SEARCHABLE_TEXT_FORMAT || undefined;
// Template slots whose blocks are placed where the editor wouldn't put them, on
// purpose (a docs site's examples): their placement and length go unchecked, every
// other rule still applies. Comma-separated, as `plone-content --exempt-slot`.
const CONTENT_EXEMPT_SLOTS = (process.env.CONTENT_EXEMPT_SLOTS || '').split(',').filter(Boolean);
// The site's own GenericSetup profile folder, if it has one: the types its
// types.xml declares are the site's beside Plone's own. With it, content of any
// other type fails the check; without it, types go unchecked.
const SITE_TYPES = process.env.CONTENT_PROFILE
  ? new Set([...PLONE_TYPES, ...typesOfProfile(process.env.CONTENT_PROFILE)])
  : null;

// The types the site keeps out of its search (`plone.types_not_searched`), as
// its profile's registry.xml adds them. plone.restapi applies them to an
// `@search` that asks with `use_site_search_settings`, and to no other.
const TYPES_NOT_SEARCHED = process.env.CONTENT_PROFILE
  ? typesNotSearchedOfProfile(process.env.CONTENT_PROFILE)
  : new Set();

function typesNotSearchedOfProfile(profileDir) {
  let xml;
  try {
    xml = fs.readFileSync(path.join(profileDir, 'registry.xml'), 'utf8');
  } catch {
    return new Set();
  }
  const record = xml.match(
    /<record\b[^>]*\bname="plone\.types_not_searched"[^>]*>([\s\S]*?)<\/record>/,
  );
  if (!record) return new Set();
  return new Set(
    [...record[1].matchAll(/<element>\s*([^<]*?)\s*<\/element>/g)].map((m) => m[1]),
  );
}

/** The prefix of the non-root mount a path is under (`/_test_data` for `/_test_data/x`), or null. */
function prefixMountOf(urlPath) {
  const mount = CONTENT_MOUNTS.find(
    ({ mountPath }) => mountPath !== '/' && (urlPath === mountPath || urlPath.startsWith(`${mountPath}/`)),
  );
  return mount ? mount.mountPath : null;
}

/**
 * A mount's redirects as site-relative [old, new] pairs, or [] when it has none.
 *
 * A markdown mount keeps them in its own folder (redirects.json beside
 * index.md), site-relative: markdown has no physical path. @export makes them
 * physical, with the site path the caller names.
 *
 * A JSON (exportimport) mount's redirects.json sits beside its content dir,
 * as plone.exportimport lays it out, and holds PHYSICAL paths ({"/Plone/old": "/Plone/new"}): that is what
 * plone.exportimport writes, and what its importer hands, as is, to
 * plone.app.redirector's storage, which is keyed by physical path. The site's
 * physical path is its root item's @id (plone_site_root/data.json). An entry
 * outside it is one Plone would store where no request looks — a redirect
 * that never fires — so it fails here rather than working only in the mock.
 * A mount without a site root (or one whose @id is "/") has no prefix.
 *
 * Read fresh each call (tiny file, only hit on a 404 or @aliases) so dev edits
 * take effect without a restart.
 */
function readRedirects(mount) {
  const { dirPath } = mount;
  if (isMarkdownMount(mount)) {
    const ownFile = path.join(dirPath, 'redirects.json');
    if (!fs.existsSync(ownFile)) return [];
    return Object.entries(JSON.parse(fs.readFileSync(ownFile, 'utf8'))).map(([from, to]) => {
      if (!from.startsWith('/') || !to.startsWith('/')) {
        throw new Error(`${ownFile}: redirect paths start with / (site-relative): ${JSON.stringify(from)} -> ${JSON.stringify(to)}`);
      }
      return [from, to];
    });
  }
  const redirectsFile = path.join(dirPath, '..', 'redirects.json');
  if (!fs.existsSync(redirectsFile)) return [];
  const map = JSON.parse(fs.readFileSync(redirectsFile, 'utf8'));
  const rootFile = path.join(dirPath, 'plone_site_root', 'data.json');
  const rootId = fs.existsSync(rootFile) ? JSON.parse(fs.readFileSync(rootFile, 'utf8'))['@id'] : '/';
  const sitePath = rootId === '/' ? '' : rootId;
  // A key may be stored EITHER way, and both resolve to the same served path:
  //
  //   /Plone/old   what plone.exportimport round-trips today, because it copies
  //                IRedirectionStorage verbatim and that storage is keyed by
  //                Zope-physical path.
  //   /old         portal-relative, as every other @id in the archive is. A
  //                converted tree strips the site prefix by design, and a
  //                distribution applied by its own boot/deploy step (e.g. an
  //                apply_redirects_file step) prefixes on the way in.
  //
  // This used to THROW on the second form. That is wrong twice over: the
  // validator in this repo already accepts a wholly site-relative file and
  // reports only a MIX, and throwing here happens while parsing the mount, so
  // one unexpected key 500s EVERY page rather than reporting one bad entry.
  // Whether a file is in the right form for its importer is the validator's
  // question; serving it is this function's.
  const relative = (p) => {
    if (p === sitePath) return '/';
    if (p.startsWith(sitePath + '/')) return p.slice(sitePath.length);
    if (p.startsWith('/')) return p;
    throw new Error(
      `${redirectsFile}: ${JSON.stringify(p)} is not a path — a redirect key is ` +
      `either portal-relative (${JSON.stringify('/old')}) or physical ` +
      `(${JSON.stringify(sitePath + '/old')})`,
    );
  };
  return Object.entries(map).map(([from, to]) => [relative(from), relative(to)]);
}

/**
 * A JSON (exportimport) mount's relations, by the UID they start from:
 * Map<from_uuid, Map<from_attribute, to_uuid>>, or null when it has none.
 *
 * plone.exportimport keeps a relation OUT of the item's data.json: it is in
 * relations.json beside the content dir (`[{from_attribute, from_uuid,
 * to_uuid}]`), and its RelationsImporter sets it on the object after the
 * content is in. A page's preview image (`preview_image_link`) is one. Only
 * the relation fields the mock serves (RELATION_FIELDS) are read; Plone's
 * other relations (relatedItems, a block's links) are not served from here.
 * A markdown mount has no relations.json.
 *
 * Re-read when the file changes, so dev edits take effect without a restart.
 */
const relationsCache = new Map(); // relations.json path -> { mtimeMs, byUid }
function readRelations(mount) {
  if (isMarkdownMount(mount)) return null;
  const file = path.join(mount.dirPath, '..', 'relations.json');
  if (!fs.existsSync(file)) return null;
  const { mtimeMs } = fs.statSync(file);
  const cached = relationsCache.get(file);
  if (cached && cached.mtimeMs === mtimeMs) return cached.byUid;
  const byUid = new Map();
  for (const rel of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    if (!rel.from_attribute || !rel.from_uuid || !rel.to_uuid) {
      throw new Error(`${file}: a relation names from_attribute, from_uuid and to_uuid: ${JSON.stringify(rel)}`);
    }
    if (!RELATION_FIELDS.includes(rel.from_attribute)) continue;
    if (!byUid.has(rel.from_uuid)) byUid.set(rel.from_uuid, new Map());
    byUid.get(rel.from_uuid).set(rel.from_attribute, rel.to_uuid);
  }
  relationsCache.set(file, { mtimeMs, byUid });
  return byUid;
}

/**
 * `content` with the relations its mounts' relations.json give it, each as the
 * mock stores a relation field on disk (`resolveuid/<UID>`), so it is served,
 * summarised (summarizeRelations) and catalogued as if data.json held it.
 * relations.json wins over a value in data.json, as the importer's later step
 * does. A copy: the caches are never written to.
 */
function withRelations(content) {
  if (!content?.UID) return content;
  let out = content;
  for (const mount of CONTENT_MOUNTS) {
    const fields = readRelations(mount)?.get(content.UID);
    if (!fields) continue;
    for (const [field, toUid] of fields) {
      if (out === content) out = { ...content };
      out[field] = `resolveuid/${toUid}`;
    }
  }
  return out;
}

/**
 * Resolve a moved-content redirect, mimicking plone.app.redirector. Returns
 * the new mount-prefixed path or null.
 */
function getRedirectTarget(cleanPath) {
  for (const { mountPath, dirPath } of CONTENT_MOUNTS) {
    const rel = mountPath === '/'
      ? cleanPath
      : (cleanPath.startsWith(mountPath) ? cleanPath.slice(mountPath.length) || '/' : null);
    if (rel == null) continue;
    const hit = readRedirects({ mountPath, dirPath }).find(([from]) => from === rel);
    if (hit) {
      return mountPath === '/' ? hit[1] : mountPath + hit[1];
    }
  }
  return null;
}

/**
 * Enumerate every redirects.json entry across mounts as mount-prefixed
 * {path, 'redirect-to'} pairs. Used by the @aliases endpoint.
 */
function getAllRedirects() {
  const out = [];
  for (const { mountPath, dirPath } of CONTENT_MOUNTS) {
    for (const [from, to] of readRedirects({ mountPath, dirPath })) {
      out.push({
        path: mountPath === '/' ? from : mountPath + from,
        'redirect-to': mountPath === '/' ? to : mountPath + to,
      });
    }
  }
  return out;
}

// The ESM loader (readTree) is imported once at startup and
// held so a mount can be reloaded SYNCHRONOUSLY (on a watcher change or a cache
// miss) without re-awaiting a dynamic import.
let mdRuntime = null;

// Content validation runs once every mount is loaded — see validateServedContent,
// awaited as part of `ready`.

// Session-based transient content storage for uploads
// Uploads are stored per-session so they don't appear for other users
// Format: { sessionId: { '/path': content, ... } }
const sessionContent = {};

// Bytes of images uploaded within a session, so @@images can serve back what
// was just POSTed. Without this the mock accepts an upload and then 404s every
// scale URL it advertised. Format: { 'sessionId:/path:field': {buffer, mime} }
const sessionBlobs = {};

// Paths deleted within a session. Disk content can't actually be removed (it
// is shared by every session and reloaded by the watcher), so a DELETE records
// a tombstone here and getContent treats the path as gone for that session
// only. Format: { sessionId: Set<'/path'> }
const sessionDeletions = {};

// Locks taken with @lock, as Plone keeps them: one per page, seen by every
// user, naming who holds it. An editor locks the page it opens and unlocks it
// when it leaves; until then another user's save is refused. Content is kept
// per session, but a lock is the page's, so it is not.
// Format: { '/path': lock }
const locks = {};

/**
 * Tokens the site no longer accepts (POST @mock-revoke-token): what a reset
 * site does to every token it had issued, here for one test's token only, so
 * the tests running beside it keep theirs.
 */
const revokedTokens = new Set();

/**
 * The user a token is for — its `sub`, as Plone's JWT names it — if the site
 * accepts it: signed by the site (mock-tokens.js), unexpired and not revoked.
 * Else null: Plone does not refuse a token it won't accept, it treats the
 * request as anonymous.
 */
function tokenSubject(token) {
  if (revokedTokens.has(token)) return null;
  return verifyToken(token)?.sub ?? null;
}

/** The user a request is made as, or null for anonymous (see tokenSubject). */
function requestUser(req) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return null;
  return tokenSubject(auth.slice(7));
}

/** The lock on `path`, if it has not lapsed (a lock lasts its `timeout` seconds). */
function lockOn(path) {
  const lock = locks[path];
  if (lock && (lock.time + lock.timeout) * 1000 <= Date.now()) delete locks[path];
  return locks[path];
}

/**
 * plone.app.iterate's lock on a page with a copy out, for as long as it is out,
 * per session like the copy. Its rules are plone.locking's: lock() leaves a locked
 * page as it is, @lock's DELETE can't remove a lock of another type, and a save
 * must carry its token.
 */
const sessionIterateLocks = {};
const iterateLockOn = (path, sessionId) => sessionIterateLocks[sessionId]?.[path];

/** Is `path` locked by someone other than the user making `req`? */
function lockedAgainst(req, path) {
  const lock = lockOn(path);
  return !!lock && lock.creator !== requestUser(req);
}

const UNLOCKED = { locked: false, stealable: true };

// Explicit child ordering per container, set by @order. Absent means "use the
// natural order", which is what every existing test relies on.
const sessionOrder = {};

/**
 * @move and @copy accept either one source or a list — the contents view lets
 * an editor select several rows and paste them together, so Volto always sends
 * whatever was selected. Each entry may be an absolute URL or a plain path.
 */
function normaliseSources(raw) {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.filter(Boolean).map((entry) => {
    const value = typeof entry === 'string' ? entry : entry?.['@id'];
    if (typeof value !== 'string') return null;
    return /^https?:\/\//.test(value)
      ? new URL(value).pathname.replace('/++api++', '') || '/'
      : value;
  }).filter(Boolean);
}

// res.sendFile refuses a path through a dot-directory unless told otherwise,
// and a content mount can sit under one (node_modules/.pnpm, a .cache checkout).
const SEND_FILE_OPTIONS = { dotfiles: 'allow' };

// Map URL paths to source directories (for loading content from disk)
const contentDirMap = {};

// A mount may be a README-shaped markdown tree instead of a data.json tree.
// Those are read once at startup into these maps; everything downstream --
// enrichment, @components, search, @@images, resolveuid -- is unchanged,
// because it all works on the raw content object.
//
// The markdown loader is pulled in with a single dynamic import during startup.
// `ready` resolves when the trees are loaded; the server awaits it before
// listening.
const MARKDOWN_BLOB_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.pdf': 'application/pdf',
};
const markdownItems = new Map();   // url path -> raw content
const markdownBlobs = new Map();   // url path -> absolute blob file
const markdownOrder = new Map();   // folder url path -> authored child order (curated)
let ready = Promise.resolve();
// The prototype engine, imported once for the /@export endpoint's markdown mode.
let engine = null; // { emitPage, parsePrototypes, withoutDefaultSearchText }

// Map UIDs to URL paths (for resolveuid endpoint)
const uidToPathMap = {};

// Map UIDs to their getObjPositionInParent value (from __metadata__.json ordering)
const uidPositionMap = {};

/**
 * Get session ID from request header.
 * Uses the Bearer auth token as the session identifier. AdminUIHelper
 * gives each test a token of its own (mintToken), so every
 * test gets an isolated session and its saves don't leak into others.
 * Admin (Volto) and Nuxt SSR both forward the same Authorization header,
 * so they share that one test's session.
 * @param {Object} req - Express request
 * @returns {string} Session ID (defaults to '_default' for unauthenticated requests)
 */
/** Renewed token -> the session id its state lives under. */
const sessionAliases = {};

const ANONYMOUS_SESSION = '_default';

function getSessionId(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7);
    return sessionIdentity(`token:${token}`);
  }
  // An ANONYMOUS request may still name the session it is reading.
  //
  // Session isolation and authentication are different questions, and keying
  // both on the Bearer token conflated them: a test that changed content and
  // then read it as a visitor could never see its own change, because dropping
  // the Authorization header also dropped the session. That is not how a CMS
  // behaves — a PATCH is visible to everyone — so an edit could not be shown
  // reaching the public site, which is the whole point of those tests.
  //
  // This header says WHICH session; the Authorization header still decides
  // whether the caller is authenticated, so a request carrying only this one is
  // anonymous and is permission-checked as such.
  const named = req.headers['x-hydra-session'];
  if (typeof named === 'string' && named !== '') {
    return sessionIdentity(`token:${named}`);
  }
  // Unauthenticated requests use default session (no persistence)
  return ANONYMOUS_SESSION;
}

/**
 * Store uploaded content in session-specific storage
 * @param {string} sessionId - Session ID from request
 * @param {string} urlPath - Content path
 * @param {Object} content - Content object to store
 */
function setSessionContent(sessionId, urlPath, content) {
  if (!sessionContent[sessionId]) {
    sessionContent[sessionId] = {};
  }
  const parts = assetsPathParts(urlPath, sessionId);
  if (!parts?.rest) {
    sessionContent[sessionId][urlPath] = content;
    // Written again after a delete, it exists again.
    sessionDeletions[sessionId]?.delete(urlPath);
    return;
  }
  // Inside the assets folders, one item is at a path under every language
  // root folder, and at each its UID is its own with that language added
  // (`<uid>-en`, `<uid>-de`), which resolves to that path; the bare UID
  // resolves nowhere (checked on Plone 6.2).
  const roots = languageRootFolders(sessionId);
  const languages = roots.map((root) => rootLanguage(root, sessionId));
  const suffix = languages.find((language) => String(content.UID || '').endsWith(`-${language}`));
  const base = content.UID
    ? suffix
      ? content.UID.slice(0, -(suffix.length + 1))
      : content.UID
    : randomUUID().replace(/-/g, '');
  for (const root of roots) {
    const itemPath = `${root}/${ASSETS_ID}${parts.rest}`;
    const UID = `${base}-${rootLanguage(root, sessionId)}`;
    // The caller's own object keeps the UID of the path it wrote, so a create
    // answers with the UID it was made at.
    sessionContent[sessionId][itemPath] = itemPath === urlPath ? Object.assign(content, { UID }) : { ...content, UID };
    uidToPathMap[UID] = itemPath;
    sessionDeletions[sessionId]?.delete(itemPath);
  }
}

/**
 * Carry a session across a token change.
 *
 * Real Plone's @login-renew answers with a fresh JWT, so the mock does too —
 * but every store here is keyed on the token, and without this a renewal would
 * strand each edit in the session the caller just stopped using. The admin
 * renews on a timer, so that would look like edits vanishing at random.
 */
function migrateSession(fromToken, toToken) {
  if (!fromToken || fromToken === toToken) return;
  // The renewed token becomes another NAME for the same session rather than a
  // copy of it. Copying each store meant a store that was still empty at
  // renewal time got no entry, so anything written afterwards landed under one
  // name and was read back under the other — the session's translations, and
  // whether its site is multilingual, both went missing that way. One identity
  // has no such gap, and needs nothing added to it when a new store appears.
  sessionAliases[`token:${toToken}`] = sessionIdentity(`token:${fromToken}`);
}

/** Follow a session id through any renewals to the identity holding its state. */
function sessionIdentity(sessionId) {
  const seen = new Set();
  let id = sessionId;
  while (sessionAliases[id] && !seen.has(id)) {
    seen.add(id);
    id = sessionAliases[id];
  }
  return id;
}

// Middleware
app.use(cors());

// Refuse a request addressed to a host this server will not brand its URLs
// with, rather than answering it.
//
// API_ORIGIN above fixes the host at `localhost`, and fifty call sites build
// absolute URLs from it. Asked at `127.0.0.1` the server answered perfectly
// well and every `@id` in the answer named a different ORIGIN to the browser
// that asked — which is not an error anywhere, just a thing that silently
// stops working. The seeded-Plone journey was declared on `127.0.0.1` (copied
// from the real CMSes beside it, which have their own reasons for an address);
// Volto could not flatten the cross-origin `@id`, dropped the expanded
// `@components.actions` with it, and showed "Forbidden" on a public document.
// What the suite reported was a block count stuck at zero a minute later.
//
// The HOST only, never the port: tests in this directory listen on an
// ephemeral port while API_ORIGIN still names the configured one, and the host
// is what a browser compares anyway.
//
// Making the mock brand what it was ASKED by — Plone's virtual host monster,
// in effect — would be the faithful fix, and is a change at all fifty sites.
// This is the half that turns the silence into a sentence.
const BRANDED_HOST = new URL(API_ORIGIN).hostname;
app.use((req, res, next) => {
  if (req.hostname && req.hostname !== BRANDED_HOST) {
    return res.status(421).json({
      type: 'MisdirectedRequest',
      message:
        `addressed as "${req.hostname}", but every URL this mock emits is ` +
        `built from "${API_ORIGIN}". Address it as ${BRANDED_HOST} — a browser ` +
        `given ${BRANDED_HOST} @ids by a ${req.hostname} server treats them as ` +
        `another origin, and nothing says so.`,
    });
  }
  next();
});

// Every body is kept as the text it was sent, whatever its type: the handlers
// that read one decode it with jsonBody, as Plone's services do (json-body.js).
// The limit is for image uploads, which arrive as base64 inside the JSON.
app.use(express.text({ type: () => true, limit: '50mb' }));

// Normalise the fixtures' baked origin to ours on the way out. Every JSON
// response goes through res.json, so this is the one place a URL can leave the
// server — no endpoint has to remember to call the rewrite itself.
app.use((req, res, next) => {
  const sendJson = res.json.bind(res);
  res.json = (body) => sendJson(rewriteFixtureOrigin(body));
  next();
});

// Virtual Host Monster path rewriting middleware
// Volto's proxy adds VHM paths like: /VirtualHostBase/http/localhost:8888/++api++/VirtualHostRoot/@login
// And also sends requests with ++api++ prefix like: /++api++/@site
// Strip these prefixes and extract the actual path while preserving query string
// Also track if this is an API request (contains ++api++) vs frontend request
app.use((req, res, next) => {
  const parsedUrl = url.parse(req.url, true);
  let cleanPath = parsedUrl.pathname;

  // Check if this is an API request (contains ++api++ prefix or Accept: application/json header)
  const acceptHeader = req.headers.accept || '';
  req.isApiRequest = cleanPath.includes('++api++') || acceptHeader.includes('application/json');

  // Handle full VHM path: /VirtualHostBase/http/localhost:8888/++api++/VirtualHostRoot/@login
  const vhmPattern = /^\/VirtualHostBase\/[^/]+\/[^/]+\/\+\+api\+\+\/VirtualHostRoot(.*)$/;
  const vhmMatch = cleanPath.match(vhmPattern);

  if (vhmMatch) {
    cleanPath = vhmMatch[1] || '/';
  }

  // Strip ++api++ anywhere in path (start or mid-path):
  //   /++api++/@site           -> /@site
  //   /blocks/search/++api++/@ -> /blocks/search/@
  cleanPath = cleanPath.replace(/\/?\+\+api\+\+\/?/g, '/');

  // Normalize multiple slashes to single slash (e.g., //@search -> /@search)
  cleanPath = cleanPath.replace(/\/+/g, '/');

  // Ensure path starts with /
  if (!cleanPath.startsWith('/')) {
    cleanPath = '/' + cleanPath;
  }

  // Reconstruct URL with cleaned path and preserved query string
  req.url = cleanPath + (parsedUrl.search || '');
  next();
});

// Request logging (only in debug mode)
if (process.env.DEBUG) {
  app.use((req, res, next) => {
    const authHeader = req.headers.authorization;
    console.log(`${req.method} ${req.path}${authHeader ? ' [AUTH: ' + authHeader.substring(0, 30) + '...]' : ' [NO AUTH]'}`);
    next();
  });
}

/**
 * Check if request has valid authentication
 * @param {Object} req - Express request object
 * @returns {boolean} True if authenticated
 */
function isAuthenticated(req) {
  return requestUser(req) !== null;
}

/**
 * The addable types need a signed-in user, in Plone: @types is Unauthorized to
 * anonymous (and so to a token the site no longer accepts). So is the `types`
 * expansion the editor asks for on its first read, refusing the whole read
 * (see the content GET: only once the page is found, as Plone looks it up
 * first).
 */
const UNAUTHORIZED = { type: 'Unauthorized', message: 'Unauthorized()' };
app.use((req, res, next) => {
  if (/\/@types(\/|$)/.test(req.path) && !isAuthenticated(req)) return res.status(401).json(UNAUTHORIZED);
  next();
});

/**
 * POST /@mock-revoke-token (test only): stop accepting the request's token, as
 * a site reset (a deploy) stops accepting every token it had issued. Requests
 * with it are anonymous from then on; signing in again gets one that works.
 */
app.post('/@mock-revoke-token', (req, res) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) {
    return res.status(400).json({ type: 'BadRequest', message: 'No token to revoke.' });
  }
  revokedTokens.add(auth.slice(7));
  res.status(204).end();
});

/**
 * Filter actions based on authentication status
 * Unauthenticated users don't get edit permission
 * @param {Object} content - Content object with @components
 * @param {boolean} authenticated - Whether user is authenticated
 * @returns {Object} Content with filtered actions
 */
function filterActionsForAuth(content, authenticated) {
  if (!content || !content['@components'] || !content['@components'].actions) {
    return content;
  }

  // Clone content to avoid mutating original
  const filtered = JSON.parse(JSON.stringify(content));

  if (!authenticated) {
    // Remove edit action for unauthenticated users
    if (filtered['@components'].actions.object) {
      filtered['@components'].actions.object = filtered[
        '@components'
      ].actions.object.filter((action) => action.id !== 'edit');
    }
  }

  return filtered;
}

/**
 * Generate image_scales for Image content types.
 * Used by object browser thumbnails, relation summaries and image blocks.
 *
 * An Image's `image` field is the same shape as a lead image's, and the summary
 * real Plone builds from it is the same summary -- so this is getLeadImageScales
 * on the `image` field, not a second implementation.
 *
 * It WAS a second implementation, and a wrong one: two rungs (`preview` and
 * `large`), each `Math.min`-ed against the source rather than scaled to fit, so
 * for any image narrower than 400px both came back at the original width and
 * the summary advertised three names for one size. A 149px logo in a 45px
 * carousel box had nothing finer to pick, which is what block-sanity's
 * over-download check reported. It also hardcoded `image/jpeg` and `<id>.jpg`,
 * so a PNG was advertised as a JPEG under a filename that did not exist.
 */
function getImageScales(content) {
  if (content['@type'] !== 'Image' || !content.image) {
    return null;
  }
  return getLeadImageScales(content, 'image');
}

/**
 * Generate image_scales for a non-Image content item that has a lead image
 * field set via blob_path (Documents/CaseStudy with the ILeadImage behaviour).
 * Real Plone exposes image_field + image_scales for these in listing brains;
 * our distribution export only carries the raw blob_path field, so synthesise
 * the brain shape here. Downloads are relative (`@@images/<field>[/scale]`) so
 * the frontend prefixes the item @id — same as getImageScales. No actual
 * resizing happens; the @@images endpoint serves the same bytes at any scale.
 */
function getLeadImageScales(content, fieldName) {
  const f = content[fieldName];
  if (!f) return null;
  const width = f.width || 800;
  const height = f.height || 600;
  const scaleConfigs = {
    icon: 32, tile: 64, thumb: 128, mini: 200, preview: 400,
    teaser: 600, large: 800, larger: 1000, great: 1200, huge: 1600,
  };
  const scales = {};
  for (const [name, maxDim] of Object.entries(scaleConfigs)) {
    if (maxDim < width || maxDim < height) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      scales[name] = {
        download: `@@images/${fieldName}/${name}`,
        width: Math.round(width * ratio),
        height: Math.round(height * ratio),
      };
    }
  }
  return {
    [fieldName]: [{
      'content-type': f['content-type'] || 'image/jpeg',
      download: `@@images/${fieldName}`,
      filename: f.filename || `${content.id || fieldName}`,
      width,
      height,
      scales,
    }],
  };
}

/**
 * Generate scales object for an image field
 * @param {string} fullUrl - Full URL of the content item
 * @param {string} fieldName - Image field name (e.g., 'image', 'preview_image')
 * @param {number} width - Original image width
 * @param {number} height - Original image height
 */
function generateScalesForField(fullUrl, fieldName, width, height) {
  const scaleConfigs = {
    icon: 32, tile: 64, thumb: 128, mini: 200,
    preview: 400, teaser: 600, large: 800, larger: 1000,
    great: 1200, huge: 1600,
  };
  const scales = {};
  for (const [name, maxDim] of Object.entries(scaleConfigs)) {
    if (maxDim < width || maxDim < height) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      scales[name] = {
        download: `${fullUrl}/@@images/${fieldName}/${name}`,
        width: Math.round(width * ratio),
        height: Math.round(height * ratio),
      };
    }
  }
  return scales;
}

/**
 * Transform distribution blob_path fields to proper download URLs.
 * Distribution content uses `blob_path` for image/preview_image fields;
 * the Plone REST API uses `download` URLs and `scales`.
 */
function transformBlobPaths(content, fullUrl) {
  const imageFields = ['image', 'preview_image'];
  const result = { ...content };
  for (const field of imageFields) {
    if (result[field]?.blob_path) {
      const { blob_path, ...rest } = result[field];
      result[field] = {
        ...rest,
        download: `${fullUrl}/@@images/${field}`,
        scales: generateScalesForField(fullUrl, field, rest.width || 800, rest.height || 600),
      };
    }
  }
  // A File's `file` field needs the same treatment. It was left out, so
  // blob_path — an export-layout detail no client should see — was served
  // raw, where real Plone returns a download URL.
  if (result.file?.blob_path) {
    const { blob_path, ...rest } = result.file;
    result.file = { ...rest, download: `${fullUrl}/@@download/file` };
  }
  return result;
}

/**
 * Generate placeholder image_scales for search results
 * Mimics Plone's image_scales structure - uses relative @@images paths.
 * The metadata is invented, the bytes are not: @@images/* serves the item's own
 * file (`<item>/<field>/`) and 404s without one, so an item listed with these
 * scales must have that file.
 */
function getPlaceholderImageScales(title, fieldName = 'image') {
  // Use a hash based on title for consistent URLs
  const hash = (title || 'item').split('').reduce((a, b) => ((a << 5) - a + b.charCodeAt(0)) | 0, 0).toString(16);
  return {
    [fieldName]: [{
      'content-type': 'image/svg+xml',
      'download': `@@images/${fieldName}-800-${hash}.svg`,
      'filename': 'placeholder.svg',
      'height': 600,
      'width': 800,
      'scales': {
        'preview': {
          'download': `@@images/${fieldName}/preview`,
          'height': 300,
          'width': 400,
        },
        'mini': {
          'download': `@@images/${fieldName}/mini`,
          'height': 150,
          'width': 200,
        },
        'thumb': {
          'download': `@@images/${fieldName}/thumb`,
          'height': 96,
          'width': 128,
        },
      },
    }],
  };
}

/**
 * The words plone_lexicon makes of a text, for indexing and searching alike
 * (Products/CMFPlone/profiles/default/catalog.xml): its "Unicode Whitespace
 * splitter" takes runs of Unicode word characters (`\w+`, re.UNICODE), so an
 * accented letter stays in its word and a hyphen splits two; its "Unicode
 * Ignoring Accents Case Normalizer" lowercases, and strips the accents of a
 * word starting with a Latin letter (U+0041 to U+024F, baseNormalize). Not
 * modelled: unidecode's transliterations beyond dropping marks (ß → ss), and
 * the splitter's bigrams for Chinese, Japanese, Korean and Thai.
 */
function lexiconWords(text) {
  return (String(text || '').normalize('NFKC').match(/[\p{L}\p{N}_]+/gu) || []).map((word) => {
    const first = word.codePointAt(0);
    const base = first >= 0x41 && first <= 0x24f ? word.normalize('NFD').replace(/\p{M}/gu, '') : word;
    return base.toLowerCase();
  });
}

/**
 * Match a SearchableText query against an item, mimicking Plone 6.2's
 * plone.app.querystring 3.0.0 `munge_search_term`: split the term on
 * whitespace, then each word must prefix-match a word token in any of
 * title/description/id. (Plone uses ZCText word-prefix indexing; we
 * tokenize on `\W+` and check `startsWith`, which is close enough.)
 */
const TEXT_CONTAINS = 'plone.app.querystring.operation.string.contains';
const TEXT_SEARCH = 'plone.app.querystring.operation.string.search';
const TEXT_OPERATORS = {
  [TEXT_CONTAINS]: {
    'title': 'Contains',
    'widget': null,
    'operation': TEXT_CONTAINS,
  },
  [TEXT_SEARCH]: {
    'title': 'Search',
    'widget': 'StringWidget',
    'operation': 'plone.app.querystring.queryparser._search',
  },
};

/**
 * The SearchableText operations this "site" has. `string.search` is not core
 * Plone: it comes from a plone.app.querystring fork (raw, un-munged
 * terms for collective.elasticsearch) that some production sites run. Stock 6.2
 * (plone.app.querystring 3.0.0, demo.plone.org) has only `contains`.
 * MOCK_QUERYSTRING_SEARCH=1 makes the mock the fork. Read per request, so the
 * mock's own tests can exercise both in one process.
 */
function searchableTextOperations() {
  return process.env.MOCK_QUERYSTRING_SEARCH === '1'
    ? [TEXT_CONTAINS, TEXT_SEARCH]
    : [TEXT_CONTAINS];
}

/**
 * The fork's `string.search`: the term reaches the catalog UN-munged, so
 * ZCTextIndex operators keep their meaning — `OR` between alternatives, `AND`
 * (or plain adjacency) within one, a quoted phrase as a phrase, and a prefix
 * match only where the reader typed `*`. Contrast `contains`, whose munging
 * turns every word into a required prefix (matchSearchableText below).
 */
function matchRawSearch(searchTerm, item, blocksText = '') {
  const tokens = lexiconWords([item.title, item.description, item.id, blocksText].filter(Boolean).join(' '));
  const sequence = ` ${tokens.join(' ')} `;
  const matchesAlternative = (alt) => {
    const phrases = [...alt.matchAll(/"([^"]+)"/g)].map((m) => lexiconWords(m[1]).join(' '));
    const words = alt
      .replace(/"[^"]+"/g, ' ')
      .split(/\s+/)
      .filter((w) => w && w.toUpperCase() !== 'AND');
    return (
      phrases.every((ph) => sequence.includes(` ${ph} `)) &&
      words.every((w) => matchesWords(w, tokens))
    );
  };
  return (searchTerm || '')
    .split(/\s+OR\s+/i)
    .map((alt) => alt.trim())
    .filter(Boolean)
    .some(matchesAlternative);
}

/**
 * A text index (ZCTextIndex: Title, Description) asked on its own —
 * `@search?Title=`, or a `Title` or `Description` criterion, which
 * plone.app.querystring passes to the catalog
 * un-munged: every word must be a whole word of the title, unless it ends in
 * `*`, which makes it a prefix. Checked against Plone 6.2: `Comp` finds
 * nothing, `Comp*` finds "Complaint…", `omplain` finds nothing.
 */
function matchTextIndex(query, title) {
  const words = lexiconWords(title);
  return String(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((term) => matchesWords(term, words));
}

/**
 * Whether one query term (whitespace-free) is in a text's lexicon words. The
 * lexicon splits it as it splits the text ("never-dated" is two words, all
 * required); a trailing `*` makes its last word a prefix.
 */
function matchesWords(term, words) {
  const wild = term.endsWith('*');
  const asked = lexiconWords(term);
  return (
    asked.length > 0 &&
    asked.every((q, i) =>
      wild && i === asked.length - 1 ? words.some((w) => w.startsWith(q)) : words.includes(q),
    )
  );
}

/**
 * Relevance, as Plone ranks a SearchableText search that names no sort_on.
 * The index is ZCTextIndex's OkapiIndex (Okapi BM25, K1 = 1.2, B = 0.75): a
 * page scores higher the more often it has the searched words, for its length,
 * and a rarer word counts for more. Each word matches as a prefix, as
 * `contains` munges it (matchSearchableText); a `search` term's operators and
 * quotes are dropped and its words scored the same way. `items` are the
 * matches; `textOf(item)` is the page's searchable text (title, description,
 * id and blocks). Returns them best first; equal scores keep their order.
 */
const OKAPI_K1 = 1.2;
const OKAPI_B = 0.75;
/**
 * Put a container's items in the order THIS session wrote for it, if it wrote
 * one: a drag (`ordering`) or a Rearrange (`sort`), both of which land in
 * sessionOrder as a list of child ids.
 *
 * Items the order does not name keep their natural position after the ones it
 * does, as the contents view treats them. Every listing of a container has to
 * ask — the folder's own `items`, the contents search, the navigation — or the
 * order sticks in one view and not the others, which is how a reorder came to
 * show in the contents table and not in the folder it had reordered.
 */
function applySessionOrder(items, order) {
  if (!order) return items;
  const rank = (item) => {
    const id = String(item['@id'] || '')
      .split('?')[0]
      .split('/')
      .filter(Boolean)
      .pop();
    const at = order.indexOf(id);
    return at === -1 ? order.length : at;
  };
  return items.sort((a, b) => rank(a) - rank(b));
}

/**
 * What a date operation asks of a date index: a window, as the queryparser
 * builds one (plone.app.querystring.queryparser).
 *
 * Every date operation ends up in `_between`, `_largerThan` or `_lessThan`,
 * which are ZCatalog ranges and therefore INCLUSIVE at the bound. The relative
 * ones take a NUMBER OF DAYS, not a date, and snap to the day's edges —
 * `lessThanRelativeDate` is "between now and N days from now",
 * `moreThanRelativeDate` is "between now and N days ago", and `before`/`after`
 * RelativeDate are open-ended from today's earliest time offset by N.
 *
 * A value it cannot read means the criterion contributes nothing, which is
 * what each of those functions does with an unparseable value (`return {}`) —
 * it is not an error, and a query carrying one still answers.
 */
function dateWindow(operation, value) {
  const family = operation.replace(/^.*\.operation\.date\./, '');
  const at = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const time = (v) => {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? null : t;
  };
  const days = () => {
    const n = Number.parseInt(value, 10);
    return Number.isNaN(n) ? 0 : n;
  };
  const earliest = (t) => new Date(new Date(t).setHours(0, 0, 0, 0)).getTime();
  const latest = (t) => new Date(new Date(t).setHours(23, 59, 59, 999)).getTime();

  switch (family) {
    case 'largerThan': {
      const t = time(value);
      return t === null ? null : { min: t };
    }
    case 'lessThan': {
      const t = time(value);
      return t === null ? null : { max: t };
    }
    case 'between': {
      // `_between` reads an empty end as "no upper bound" and an empty start as
      // "no lower", and sorts the pair otherwise; `_dateBetween` falls back to
      // the epoch for an unreadable start and to now for an unreadable end.
      const pair = [].concat(value ?? []);
      if (pair.length === 0) return null;
      const start = pair[0] === '' ? null : (time(pair[0]) ?? 0);
      const end = pair[1] === '' ? null : (time(pair[1]) ?? at);
      if (start === null && end === null) return null;
      if (start === null) return { max: end };
      if (end === null) return { min: start };
      return { min: Math.min(start, end), max: Math.max(start, end) };
    }
    case 'today':
      return { min: earliest(at), max: latest(at) };
    case 'afterToday':
      return { min: at };
    case 'beforeToday':
      return { max: at };
    case 'lessThanRelativeDate':
      return { min: earliest(at), max: latest(at + days() * DAY) };
    case 'largerThanRelativeDate':
      return { min: earliest(at - days() * DAY), max: latest(at) };
    case 'beforeRelativeDate':
      return { max: earliest(at) - days() * DAY };
    case 'afterRelativeDate':
      return { min: earliest(at) + days() * DAY };
    default:
      return undefined; // not a date operation this knows: let the caller refuse
  }
}

/**
 * The catalog's sort, for one index: a comparator over serialised items, or
 * null when nothing was asked for.
 *
 * `sort_order: descending` REVERSES the sorted sequence in Plone, ties
 * included (Catalog.sortResults, and OrderingMixin.resortAllItemsInContext's
 * `[*reversed(brains)]`). Negating a comparator is not the same thing: a
 * stable sort leaves tied items in input order, so descending would not be
 * ascending backwards wherever a key does not discriminate. Callers sort
 * ascending with this and reverse the array.
 *
 * ZCatalog raises CatalogError for a name it has no index for rather than
 * answering unsorted (Catalog._getSortIndex), which is why an unknown key is a
 * refusal at the call sites rather than a silent pass through here.
 */
function catalogComparator(sortOn) {
  if (!sortOn) return null;
  if (sortOn === 'getObjPositionInParent') {
    // Folder order: use __metadata__.json ordering (UID→position),
    // falling back to contentDirMap key order (filesystem alphabetical).
    const allPaths = Object.keys(contentDirMap);
    return (a, b) => {
      const aPos = a.UID ? uidPositionMap[a.UID] : undefined;
      const bPos = b.UID ? uidPositionMap[b.UID] : undefined;
      if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
      if (aPos !== undefined) return -1; // items with ordering come first
      if (bPos !== undefined) return 1;
      // Fallback to contentDirMap key order
      const aPath = new URL(a['@id']).pathname;
      const bPath = new URL(b['@id']).pathname;
      return allPaths.indexOf(aPath) - allPaths.indexOf(bPath);
    };
  }
  // sortable_title is an index Plone makes from the title (case folded);
  // no item carries a field of that name.
  const sortValue = (item) =>
    sortOn === 'sortable_title' ? String(item.title ?? '').toLowerCase() : item[sortOn] || '';
  return (a, b) => {
    const aVal = sortValue(a);
    const bVal = sortValue(b);
    return aVal < bVal ? -1 : aVal > bVal ? 1 : 0;
  };
}

function rankByRelevance(searchTerm, items, textOf) {
  const words = lexiconWords(searchTerm).filter((w) => w !== 'and' && w !== 'or' && w !== 'not');
  if (words.length === 0) {
    throw new Error(`rankByRelevance: no words to rank by in ${JSON.stringify(searchTerm)}`);
  }
  const docs = items.map((item) => lexiconWords(textOf(item)));
  const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(docs.length, 1) || 1;
  const counts = docs.map((tokens) => words.map((w) => tokens.filter((t) => t.startsWith(w)).length));
  const idf = words.map((_, i) => {
    const having = counts.filter((c) => c[i] > 0).length;
    return Math.log(1 + docs.length / Math.max(having, 1));
  });
  const score = counts.map((c, d) =>
    c.reduce((sum, tf, i) => {
      const norm = OKAPI_K1 * (1 - OKAPI_B + (OKAPI_B * docs[d].length) / avgLength);
      return sum + (idf[i] * tf * (OKAPI_K1 + 1)) / (tf + norm);
    }, 0),
  );
  return items
    .map((item, i) => ({ item, i, s: score[i] }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.item);
}

/** A page's searchable text, as the catalog has it: title, description, id and blocks. */
function searchableTextOf(content) {
  return [content?.title, content?.description, content?.id, blocksSearchableText(content?.blocks)]
    .filter(Boolean)
    .join(' ');
}

function matchSearchableText(searchTerm, item, blocksText = '') {
  // munge_search_term makes every word a required prefix (`word*`), its
  // BAD_CHARS (? - + *) spaces; the lexicon then reads each word.
  const parts = lexiconWords(searchTerm);
  if (parts.length === 0) return true;
  const haystackTokens = lexiconWords([item.title, item.description, item.id, blocksText].filter(Boolean).join(' '));
  return parts.every((p) => haystackTokens.some((tok) => tok.startsWith(p)));
}

/**
 * The human title of a content type, as a catalog brain's `type_title` carries
 * it. Memoised: this is read once per search RESULT, and hitting the schema
 * files per item made a listing of 50 do 50 stats.
 */
const typeTitleCache = new Map();
function typeTitleOf(typeName) {
  if (!typeName) return undefined;
  if (typeTitleCache.has(typeName)) return typeTitleCache.get(typeName);
  let title = typeName;
  const schemaPath = path.join(
    import.meta.dirname,
    'api',
    `schema-${String(typeName).toLowerCase()}.json`,
  );
  if (fs.existsSync(schemaPath)) {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
    if (schema.title) title = schema.title;
  }
  typeTitleCache.set(typeName, title);
  return title;
}

/**
 * The text of a page's blocks, as plone.restapi's blocks indexer adds it to
 * SearchableText (plone/restapi/indexers.py, blocks.py). It visits the blocks in a block's
 * `blocks` and `data.blocks`, children first, listed in a layout or not, and takes each
 * one's `searchableText`. So object lists are not visited, and a block is found by what its
 * save wrote. A Text block that was never saved here (a JSON fixture) is read from its
 * `value`, which is what its save would write.
 * test_search_text.py holds real Plone to the same cases (search-text-cases.json).
 */
function blocksSearchableText(blocks) {
  const texts = [];
  const slateText = (nodes) =>
    nodes.map((n) => (typeof n?.text === 'string' ? n.text : '') + slateText(n?.children || [])).join(' ');
  const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const visit = (block) => {
    if (!isMap(block)) return;
    if (isMap(block.data?.blocks)) Object.values(block.data.blocks).forEach(visit);
    if (isMap(block.blocks)) Object.values(block.blocks).forEach(visit);
    // Its words: plain text, or HTML that marks each field (helpers' searchableText.js).
    if (block.searchableText) texts.push(htmlText(block.searchableText));
    // A Text block nothing was typed in has no value, and no text.
    else if (block['@type'] === 'slate' && 'value' in block) texts.push(slateText(block.value));
  };
  Object.values(blocks || {}).forEach(visit);
  return texts.join(' ');
}

/**
 * A stable, distinct date per document, so ordering by one is observable.
 * Minutes apart within one day: far enough to order, close enough that a
 * fixture reads as "about the same time".
 */
const mockDateFor = (path, offsetMinutes) => {
  let hash = 0;
  for (const ch of String(path)) hash = (hash * 31 + ch.charCodeAt(0)) % 1440;
  const minutes = (hash + offsetMinutes) % 1440;
  const day = 1 + (hash % 27);
  return new Date(
    Date.UTC(2025, 0, day, Math.floor(minutes / 60), minutes % 60),
  ).toISOString();
};

/**
 * Format a content item for search results
 * Includes image_field and image_scales matching real Plone API structure
 * Includes is_folderish for folder navigation in object browser
 * Includes hasPreviewImage for teaser blocks to show target's preview image

/**
 * Does this content have a preview image the mock can actually serve?
 * Common for Documents, News Items, etc. For distribution-style content the
 * preview_image is a blob_path reference; unless the bytes also exist on disk
 * under the content dir, the mock can't serve the @@images URL — so don't claim
 * a preview image we can't deliver.
 */
function hasServablePreviewImage(content) {
  if (previewImageLinkScales(content)) return true;
  const declaresPreview = !!(content.preview_image || content['@type'] === 'Image');
  if (declaresPreview && content.preview_image?.blob_path) {
    const urlPath = (content['@id'] || '').replace(/^https?:\/\/[^/]+/, '') || '/';
    const dirInfo = contentDirMap[urlPath];
    return !!(dirInfo && findFirstImageFile(dirInfo.dirPath, 3));
  }
  return declaresPreview;
}

/**
 * The scales of the Image an item's `preview_image_link` points at, as
 * plone.volto's PreviewImageScalesFieldAdapter gives them: the linked image's
 * own scales, each stamped with `base_path`, the linked image's path, because
 * their downloads are relative to it and not to the item. Null when the item
 * links no image, or the link names nothing the mock holds (a broken
 * relation, which plone.volto's indexers treat as no link).
 *
 * plone.volto's image_field indexer prefers this field over `preview_image`
 * and the lead image, so catalogImageFields asks for it first.
 */
function previewImageLinkScales(content) {
  const value = content.preview_image_link;
  if (!value) return null;
  const ref = typeof value === 'string' ? value : value['@id'];
  if (typeof ref !== 'string') return null;
  const uid = ref.match(/resolveuid\/([A-Za-z0-9][-A-Za-z0-9]*)/)?.[1];
  const linkedPath = uid ? uidToPathMap[uid] : ref.replace(/^https?:\/\/[^/]+/, '');
  if (!linkedPath) return null;
  const linked = loadRawContentFromDisk(linkedPath);
  if (!linked || linked['@type'] !== 'Image') return null;
  const scales = getImageScales(linked)?.image;
  if (!scales?.length) return null;
  return scales.map((scale) => ({ ...scale, base_path: linkedPath }));
}

/**
 * The catalog's description of an item's image, as plone.restapi's summary
 * serializer gives it — in search results AND in a folder's `items`. Always
 * both keys, matching real Plone:
 *   with an image:    image_field='preview_image_link', 'image' or 'preview_image', image_scales={...}
 *   without an image: image_field='',                           image_scales=null
 */
function catalogImageFields(content, baseUrl, hasPreviewImage = hasServablePreviewImage(content)) {
  const linked = previewImageLinkScales(content);
  if (linked) {
    return { image_field: 'preview_image_link', image_scales: { preview_image_link: linked } };
  }
  if (content['@type'] === 'Image') {
    return {
      image_field: 'image',
      image_scales: getImageScales(content) || getPlaceholderImageScales(content.title),
    };
  }
  if (content.image && (content.image.blob_path || content.image.width)) {
    // Lead image field (CaseStudy/Document with ILeadImage). Real Plone
    // exposes image_field='image' + image_scales for these in listings; the
    // @@images endpoint resolves the blob_path (incl. cross-referenced blobs).
    return { image_field: 'image', image_scales: getLeadImageScales(content, 'image') };
  }
  if (hasPreviewImage) {
    return {
      image_field: 'preview_image',
      image_scales: getPlaceholderImageScales(content.title, 'preview_image'),
    };
  }
  return { image_field: '', image_scales: null };
}

/**
 * Every block @type on a page, nested blocks included (plone.volto's
 * block_types indexer): the entries of a `blocks` dict at any depth — not any
 * object with an @type (a link's `{"@type": "Document"}` is not a block).
 */
function blockTypesOf(content) {
  const types = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    if (node.blocks && typeof node.blocks === 'object' && !Array.isArray(node.blocks)) {
      for (const block of Object.values(node.blocks)) {
        if (typeof block?.['@type'] === 'string') types.add(block['@type']);
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(content);
  return [...types];
}

/**
 * What a summary may carry, as plone.restapi 10.0.4 decides it.
 *
 * Both sets were CAPTURED from a real Plone 6.2 + plone.volto backend rather
 * than reasoned about, by asking it for one item with no metadata_fields and
 * then with _all. Guessing them from restapi's source gives the wrong answer:
 * its own default set is six fields, and plone.volto widens it — which is why
 * a listing receives image_scales without asking for it.
 *
 * CATALOG_SCHEMA is that site's catalog columns, so it carries site-specific
 * ones (block_types, sync_uid). A consumer whose catalog differs can pass
 * MOCK_CATALOG_COLUMNS to add its own, the way
 * RESTAPI_ADDITIONAL_NON_METADATA_ATTRIBUTES widens the real one.
 *
 * Note what is NOT a column: getObjPositionInParent. Before 10.0.4 a backend
 * echoed any attribute named in metadata_fields, so asking for it appeared to
 * work; 10.0.4 drops it and logs the rejection at DEBUG, which is to say
 * silently. Serving it here unconditionally is exactly how a frontend comes to
 * depend on a field production will not send.
 */
const DEFAULT_METADATA_FIELDS = new Set([
  '@id', '@type', 'description', 'effective', 'end', 'getObjSize',
  'getRemoteUrl', 'head_title', 'image_field', 'image_scales', 'mime_type',
  'nav_title', 'review_state', 'start', 'title', 'type_title',
]);

/** Boolean indexes @search filters on: Plone's own, and kitconcept.seo's "No
 *  Index", which a site indexes so search can leave such a page out. */
const BOOLEAN_INDEXES = ['exclude_from_nav', 'seo_noindex'];
const BOOLEAN_VALUES = { true: true, '1': true, false: false, '0': false };

const CATALOG_SCHEMA = new Set([
  ...DEFAULT_METADATA_FIELDS,
  'CreationDate', 'Creator', 'Date', 'Description', 'EffectiveDate',
  'ExpirationDate', 'ModificationDate', 'Subject', 'Title', 'Type', 'UID',
  'block_types', 'cmf_uid', 'created', 'exclude_from_nav', 'expires',
  'getIcon', 'getId', 'getPath', 'getURL', 'hasPreviewImage', 'id',
  'is_folderish', 'is_working_copy', 'listCreators', 'location', 'modified',
  'portal_type', 'review_state', 'sync_uid',
  ...String(process.env.MOCK_CATALOG_COLUMNS || '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean),
]);

/**
 * Narrow a summary to what the query asked for: the default set, plus any
 * requested field that is a catalog column, or the whole schema for `_all`.
 * A requested field outside the schema is dropped, as the real one drops it.
 */
function applyMetadataFields(item, req) {
  // A GET carries it in the query string; @querystring-search is a POST and
  // carries it in the body, which is why the real one (summary.py) reads the
  // body with json_body when the form is empty, and only then. Reading only the
  // query would leave every POST listing unfiltered — the exact blind spot this
  // is here to remove.
  const form = !req ? {} : Object.keys(req.query).length ? req.query : jsonBody(req);
  const raw = form.metadata_fields;
  const asked = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
  const allowed = asked.includes('_all')
    ? CATALOG_SCHEMA
    : new Set([
        ...DEFAULT_METADATA_FIELDS,
        ...asked.filter((f) => CATALOG_SCHEMA.has(f)),
      ]);
  const out = {};
  for (const [key, value] of Object.entries(item)) {
    if (allowed.has(key)) out[key] = value;
  }
  return out;
}

/**
 * An item as the object browser's search returns it (metadata_fields: '_all'):
 * every catalog column. What a pick stores of it, in a link field or beside a
 * text link, comes from this; so does what loading Markdown puts back.
 */
function objectBrowserEntry(content) {
  return applyMetadataFields(formatSearchItem(content, ''), { query: { metadata_fields: '_all' } });
}

/**
 * Format a content item for search results
 * Includes image_field and image_scales matching real Plone API structure
 * Includes is_folderish for folder navigation in object browser
 * Includes hasPreviewImage for teaser blocks to show target's preview image
 */
const UNSET_EFFECTIVE = '1969-12-31T00:00:00+00:00';

function formatSearchItem(content, baseUrl) {
  const hasPreviewImage = hasServablePreviewImage(content);

  const item = {
    '@id': content['@id'],
    '@type': content['@type'],
    // The human name of the type, which every catalog brain carries and
    // plone.restapi's search serializer always emits. Volto's Links-and-
    // references view prints it, so omitting it showed a blank column here and
    // a filled one against a real Plone.
    'type_title': typeTitleOf(content['@type']),
    'id': content.id,
    'title': content.title,
    'description': content.description || '',
    'review_state': reviewStateOf(content),
    'is_working_copy': content.is_working_copy === true,
    'UID': content.UID,
    'is_folderish': content.is_folderish !== undefined ? content.is_folderish : true,
    'hasPreviewImage': hasPreviewImage,
    // The catalog's floor for an item with no publishing date.
    'effective': content.effective || UNSET_EFFECTIVE,
    'created': content.created || null,
    // The date the page itself answers with.
    'modified':
      content.modified || mockDateFor(new URL(content['@id'], baseUrl || 'http://mock').pathname, 7),
    // Catalog brain attributes that nav-shaped listings rely on:
    // - getObjPositionInParent: position within immediate parent folder
    //   (from __metadata__.json ordering). The hierarchical post-sort
    //   in ploneFetchItems uses this to assemble parent-then-children.
    // - exclude_from_nav: whether the item is hidden from navigation —
    //   authors filter on this via a querystring criterion.
    'getObjPositionInParent': content.UID && uidPositionMap[content.UID] !== undefined
      ? uidPositionMap[content.UID]
      : null,
    'exclude_from_nav': content.exclude_from_nav === true,
    // Subject (capital S) is the Plone catalog index name; the @querystring-search
    // filter reads `item.Subject` for facet.Subject criteria. Populate from the
    // content's `subjects` field (the lowercase schema field).
    'Subject': content.subjects || [],
    // The catalog's date columns, same story as Subject: capitalised brain
    // names, filled from the item's own schema fields. They were in
    // CATALOG_SCHEMA and in the sortable-index vocabulary, so the Contents
    // listing offered "Last modified" and "Publishing date" and then printed
    // "None" in every row of every test -- columns a real site always fills,
    // and the only locale-formatted text in the admin's chrome.
    'ModificationDate': content.modified || null,
    'CreationDate': content.created || null,
    'EffectiveDate': content.effective || null,
    ...catalogImageFields(content, baseUrl, hasPreviewImage),
    ...catalogFileFields(content),
  };

  return item;
}

/**
 * Plone's getObjSize: a blob's size the way the catalog formats it
 * (Products.CMFPlone.utils.human_readable_size — "19.5 KB", "0 KB" when empty).
 */
function humanReadableSize(size) {
  if (!size) return '0 KB';
  for (const [unit, bytes] of [['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024]]) {
    if (Math.floor(size / bytes)) return `${(size / bytes).toFixed(1)} ${unit}`;
  }
  return `${(size / 1024).toFixed(1)} KB`;
}

/**
 * The catalog metadata Plone keeps for every item and a search with
 * metadata_fields=_all returns: its type, the blob's mime type and size (a File's
 * `file`, an Image's `image`), and who made it.
 */
function catalogFileFields(content) {
  const blob = content.file || content.image;
  const creators = content.creators || [];
  return {
    'portal_type': content['@type'],
    'mime_type': blob ? blob['content-type'] : null,
    'getObjSize': humanReadableSize(blob ? blob.size : 0),
    'Creator': creators[0] || null,
    'listCreators': creators,
  };
}

/**
 * Load raw content from disk (without enrichment, for internal use)
 * @param {string} urlPath - The URL path to load content for
 * @returns {Object|null} The raw content object or null if not found
 */
/**
 * Give an item's internal path references the prefix its mount gave the items.
 *
 * Content mounted under a prefix (`/_test_data`) was authored for a site whose
 * root it was: it links `/another-page` and points image fields at
 * `/dev/blocks/x/photo.svg`, and under the mount those name nothing — the items
 * are at `/_test_data/another-page`. A real site has one root, so its
 * references resolve. Rewritten only when the path as written does NOT resolve
 * and the mounted one DOES (the part before any `/@@view` is what is checked),
 * so a reference that works today never moves and one that names nothing
 * anywhere is left as authored.
 */
function mountInternalRefs(content, urlPath) {
  // The LONGEST mount that holds this path — not mountFor's first match, which
  // assumes the most specific mount is listed first: the docs repo lists `/`
  // first (`/:dist,/_test_data:fixtures`), and every item then looked unmounted.
  const prefix = CONTENT_MOUNTS.map((m) => m.mountPath)
    .filter((m) => m !== '/' && (urlPath === m || urlPath.startsWith(m + '/')))
    .sort((a, b) => b.length - a.length)[0];
  if (!prefix) return content;
  // The item's own @id is its identity, not a reference — only it is skipped.
  // An @id inside a field (`href: [{"@id": "/test-page"}]`, the shape Plone
  // stores a link in) is a reference like any other.
  const walk = (value, top = false) => {
    if (typeof value === 'string') {
      if (!value.startsWith('/') || value.startsWith('//') || value.startsWith(prefix + '/')) return value;
      const [pathPart] = value.split('/@@');
      const clean = pathPart.replace(/\/$/, '');
      if (contentDirMap[clean] || !contentDirMap[prefix + clean]) return value;
      return prefix + value;
    }
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = top && k === '@id' ? v : walk(v);
      return out;
    }
    return value;
  };
  return walk(content, true);
}

/**
 * A mount's root, when its directory has no data.json of its own: a plain
 * folder. Its content sits under it, @search lists it, and breadcrumbs name it
 * as an ancestor -- so it answers, as real Plone's folders do. Null for any
 * other path.
 */
function mountRootFolder(urlPath) {
  if (urlPath === '/' || !CONTENT_MOUNTS.some(({ mountPath }) => mountPath === urlPath)) return null;
  const id = urlPath.split('/').filter(Boolean).pop();
  return {
    '@type': 'Folder',
    id,
    UID: `virtual-mount-${id}`,
    title: id.replace(/[_-]/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase()),
    description: '',
    review_state: 'published',
  };
}

function loadRawContentFromDisk(urlPath) {
  // Read from the loaded caches: a markdown item, or a JSON data.json on disk.
  // Markdown is a whole-tree cache; JSON is read per-path here.
  const readCached = () => {
    if (markdownItems.has(urlPath)) return markdownItems.get(urlPath);
    const dirInfo = contentDirMap[urlPath];
    if (dirInfo && !dirInfo.markdown) {
      const dataPath = path.join(dirInfo.dirPath, 'data.json');
      if (fs.existsSync(dataPath)) {
        return mountInternalRefs(JSON.parse(fs.readFileSync(dataPath, 'utf-8')), urlPath);
      }
    }
    for (const { mountPath, dirPath } of CONTENT_MOUNTS) {
      const relativePath = mountPath === '/' ? urlPath : urlPath.replace(mountPath, '');
      const dataPath = path.join(dirPath, relativePath.replace(/^\//, ''), 'data.json');
      if (fs.existsSync(dataPath)) {
        return mountInternalRefs(JSON.parse(fs.readFileSync(dataPath, 'utf-8')), urlPath);
      }
    }
    return mountRootFolder(urlPath);
  };

  // A miss is a miss: content added since startup is the watcher's to reload
  // (setupContentWatchers), never a request's (see mock-no-rescan.test.js).
  return withRelations(readCached());
}

/**
 * Load content from disk for a given URL path (with enrichment)
 * @param {string} urlPath - The URL path to load content for
 * @returns {Object|null} The enriched content object or null if not found
 */
/**
 * Parse the ?expand= query string into an array of component names.
 * Real Plone treats this as a comma-separated list driving which
 * @components entries are returned expanded vs as @id stubs.
 */
function parseExpand(req) {
  const raw = req?.query?.expand;
  if (!raw) return [];
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * The `expand.<component>.<param>` options that accompany ?expand=, passed through to the
 * component builders. Plone spells component options this way (`expand.navigation.depth`);
 * keeping the raw keys means a builder reads the same name Plone documents.
 */
function parseExpandParams(req) {
  const out = {};
  for (const [key, value] of Object.entries(req?.query || {})) {
    if (key.startsWith('expand.')) out[key] = value;
  }
  return out;
}

function loadContentFromDisk(urlPath, expandList = [], sessionId, expandParams = {}) {
  const baseUrl = `http://localhost:${PORT}`;
  const content = loadRawContentFromDisk(urlPath);
  if (!content) return null;

  return enrichContent(content, urlPath, baseUrl, expandList, sessionId, expandParams);
}

/**
 * Format raw content for navigation (avoids enrichment to prevent circular calls).
 * remainingDepth controls how much of the subtree to include: 0 means no
 * children, 1 means direct children only, etc.
 */
/**
 * The content a @components builder is allowed to read: session first, then
 * disk, and RAW either way.
 *
 * `getContent` is the enriching reader — it attaches @components — so calling it
 * from inside a component builder is a cycle waiting for the right mount. The
 * session store wins here for the same reason it wins there: a page renamed or
 * hidden in this session is renamed or hidden in the menu.
 */
function rawContentForComponents(urlPath, sessionId) {
  const inSession = sessionId ? sessionContent[sessionId]?.[urlPath] : undefined;
  return inSession || loadRawContentFromDisk(urlPath) || assetsFolder(urlPath, sessionId);
}

/* ── Multilingual, as plone.app.multilingual serves it ───────────────────────
 *
 * A translation GROUP holds one item per language; being "translations of each
 * other" is membership of the same group, which is why linking is symmetric and
 * needs no per-item list. Fixtures declare a group in frontmatter
 * (`translation-group`); linking and unlinking at runtime are session state,
 * like every other write this mock accepts.
 */

// The site's own languages. Env-configurable like every other site setting
// here; a session may widen it (see /@mock-site-features).
const DEFAULT_LANGUAGE = process.env.MOCK_SITE_DEFAULT_LANGUAGE || 'en';

function availableLanguages(sessionId) {
  const session = sessionId ? siteFeaturesFor(sessionId).languages : null;
  if (session) return session;
  return (process.env.MOCK_SITE_LANGUAGES || DEFAULT_LANGUAGE)
    .split(',')
    .map((lang) => lang.trim())
    .filter(Boolean);
}

/**
 * A title turned into an id, as plone.i18n's normalizer does it: lowercase,
 * accents folded to their base letter, anything else a hyphen. Plone derives
 * the id from the title whenever the client does not send one — Volto's add
 * form never does — so a created page lands at a readable path instead of
 * `untitled-document-<timestamp>`.
 */
function normalizeId(title) {
  if (!title) return '';
  return String(title)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/gi, 'ss')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

// Plone serialises `language` as a vocabulary term. Titles are the language's
// own name, as Plone's vocabulary gives it: "Italiano", "اردو", and a
// regional one with its region, "English (United Kingdom)" (checked on Plone
// 6.2). The names come from Intl, in the language itself, capitalised as
// Plone's list has them.
function languageTitle(code) {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language', languageDisplay: 'standard' }).of(code);
    if (!name || name.toLowerCase() === code.toLowerCase()) return code;
    return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return code; // not a language tag Intl knows
  }
}

function languageField(token) {
  const code = token && token !== '##DEFAULT##' ? token : DEFAULT_LANGUAGE;
  return { token: code, title: languageTitle(code) };
}

/**
 * A reference to content — a path, a full URL on this server, or a UID — as the
 * path it names, or null.
 */
function resolveContentReference(reference, sessionId) {
  if (!reference) return null;
  const ref = String(reference);
  const asPath = (ref.startsWith('http') ? new URL(ref).pathname : ref).replace(/\/$/, '');
  if (asPath.startsWith('/') && rawContentForComponents(asPath, sessionId)) return asPath;
  if (uidToPathMap[ref]) return uidToPathMap[ref];
  return (
    allContentPaths(sessionId).find(
      (p) => rawContentForComponents(p, sessionId)?.UID === ref,
    ) || null
  );
}

/**
 * The languages plone.app.multilingual's setUpLanguage doesn't name a folder
 * by their code, with the id it gives the folder instead. No folder can be
 * called `id` (every object keeps its own id under that name), so
 * Indonesian's is `id-id`. Its language is `id` all the same, and it is a
 * navigation root like any other language's.
 */
const PLONE_LANGUAGE_FOLDER_IDS = { id: 'id-id' };

/**
 * The language root folder a path lives under, or null.
 *
 * plone.app.multilingual puts each language in its own top-level folder and
 * makes that folder the NAVIGATION ROOT for everything inside it — which is
 * what stops a menu, a breadcrumb trail or a search listing the site in two
 * languages at once. A path outside any of them (a single-language site, or a
 * shared folder) has no language root and is rooted at the site, as before.
 */
function languageRootFor(urlPath, sessionId) {
  const first = String(urlPath || '/').split('/').filter(Boolean)[0];
  if (!first) return null;
  const candidate = `/${first}`;
  const folder = rawContentForComponents(candidate, sessionId);
  if (!folder || folder.is_folderish === false) return null;
  // A language root folder is a top-level folder that IS a language: /en whose
  // own language is `en`, or /id-id whose own language is `id`, the id
  // plone.app.multilingual gives Indonesian's (PLONE_LANGUAGE_FOLDER_IDS).
  // Asked of the content rather than of the site's configured list, because
  // the folders are the fact — a session that has not asked for a
  // multilingual site still sees /en as /en's tree, and an ordinary folder
  // like /_test_data (no language of its own) is never one.
  const language =
    typeof folder.language === 'object' ? folder.language?.token : folder.language;
  if (!language) return null;
  return language === first || PLONE_LANGUAGE_FOLDER_IDS[language] === first ? candidate : null;
}

/** The language of a language root folder (a path languageRootFor gave): its own. */
function rootLanguage(root, sessionId) {
  return tokenOf(rawContentForComponents(root, sessionId)?.language) || root.slice(1);
}

/** sessionId -> { multilingual, languages } */
const sessionSiteFeatures = {};
/** sessionId -> { [path]: groupId | null } — null is "unlinked in this session" */
const sessionTranslationGroups = {};

function siteFeaturesFor(sessionId) {
  return (
    sessionSiteFeatures[sessionId] || {
      multilingual: false,
      languages: null,
      languageIndependent: {},
      failingTypes: [],
    }
  );
}

/**
 * Whether this session's site has plone.app.multilingual installed: the whole
 * site (MOCK_SITE_MULTILINGUAL=1), or this session's (/@mock-site-features).
 * Listing several languages (MOCK_SITE_LANGUAGES) doesn't make a site
 * multilingual, in Plone or here: a single-language site lists them for a
 * translation widget.
 */
function isMultilingual(sessionId) {
  return process.env.MOCK_SITE_MULTILINGUAL === '1' || !!siteFeaturesFor(sessionId).multilingual;
}

function translationGroupOf(urlPath, sessionId) {
  const overlay = sessionId ? sessionTranslationGroups[sessionId] : undefined;
  if (overlay && Object.prototype.hasOwnProperty.call(overlay, urlPath)) {
    return overlay[urlPath];
  }
  const raw = rawContentForComponents(urlPath, sessionId);
  return raw?.['translation-group'] || null;
}

function setTranslationGroup(sessionId, urlPath, group) {
  if (!sessionTranslationGroups[sessionId]) sessionTranslationGroups[sessionId] = {};
  sessionTranslationGroups[sessionId][urlPath] = group;
}

function languageOf(urlPath, sessionId) {
  const raw = rawContentForComponents(urlPath, sessionId);
  if (raw?.language) {
    return typeof raw.language === 'string' ? raw.language : raw.language.token;
  }
  // Fall back to the language root folder the item sits in: an item created in
  // /de is German whether or not the creator said so.
  const root = urlPath.split('/').filter(Boolean)[0];
  return availableLanguages(sessionId).includes(root) ? root : DEFAULT_LANGUAGE;
}

/*
 * What decides an item's language on a multilingual site, as
 * plone.app.multilingual decides it.
 *
 * Its setup leaves whatever stays at the site root in no language (''), and
 * its createdEvent gives anything added, moved or copied the language of the
 * folder it lands in: a language root folder's, '' outside them, and none at
 * all inside the language-independent assets folders. The language a create
 * posts is ignored.
 */

// The language-independent folder plone.app.multilingual's setup puts in each
// language root folder ("Assets"). One folder, seen from every language.
const ASSETS_ID = 'assets';

const tokenOf = (language) =>
  language && typeof language === 'object' ? language.token : language;

/** `/en/assets/x` → { language: 'en', rest: '/x' }; null outside the assets folders. */
function assetsPathParts(urlPath, sessionId) {
  if (!isMultilingual(sessionId)) return null;
  const match = /^\/([^/]+)\/([^/]+)(\/.*)?$/.exec(String(urlPath || ''));
  if (!match || match[2] !== ASSETS_ID) return null;
  const root = `/${match[1]}`;
  if (languageRootFor(root, sessionId) !== root) return null;
  return { language: rootLanguage(root, sessionId), rest: match[3] || '' };
}

/**
 * Every path one item has: inside the assets folders, the same item under
 * each language root folder (`/en/assets/x`, `/de/assets/x`), as
 * plone.app.multilingual's assets folders are one folder seen from every
 * language. Anywhere else, its own path alone.
 */
function assetsMirrorPaths(urlPath, sessionId) {
  const parts = assetsPathParts(urlPath, sessionId);
  if (!parts?.rest) return [urlPath];
  return languageRootFolders(sessionId).map((root) => `${root}/${ASSETS_ID}${parts.rest}`);
}

/** Keep bytes for one field of an item, at each of its paths. */
function setFieldBytes(sessionId, contentPath, field, bytes) {
  for (const itemPath of assetsMirrorPaths(contentPath, sessionId)) {
    sessionBlobs[`${sessionId}:${itemPath}:${field}`] = bytes;
  }
}

/** The assets folder itself, as a language root folder holds it. */
function assetsFolder(urlPath, sessionId) {
  const parts = assetsPathParts(urlPath, sessionId);
  if (!parts || parts.rest) return null;
  return {
    '@type': 'LIF',
    id: ASSETS_ID,
    UID: `assets-${parts.language}`,
    title: 'Assets',
    description: '',
    language: parts.language,
    exclude_from_nav: true,
    is_folderish: true,
    review_state: 'published',
  };
}

/** Every language root folder, as paths ('/en', '/de'). */
function languageRootFolders(sessionId) {
  const tops = new Set(
    allContentPaths(sessionId)
      .map((p) => p.split('/').filter(Boolean)[0])
      .filter(Boolean)
      .map((first) => `/${first}`),
  );
  return [...tops].filter((p) => languageRootFor(p, sessionId) === p).sort();
}

/**
 * An item's language: a code, '' for language neutral, or null inside the
 * assets folders. A single-language site keeps the rules it always had.
 */
function contentLanguageOf(urlPath, sessionId) {
  if (!isMultilingual(sessionId)) return languageOf(urlPath, sessionId);
  const assets = assetsPathParts(urlPath, sessionId);
  if (assets) return assets.rest ? null : assets.language;
  const root = languageRootFor(urlPath, sessionId);
  if (!root) {
    // Setup blanked whatever was at the root; only what this session put
    // there since carries a language of its own.
    const stored = sessionId ? sessionContent[sessionId]?.[urlPath] : undefined;
    const own = stored ? tokenOf(stored.language) : undefined;
    return own == null ? '' : own;
  }
  // Inside a language folder an item takes the folder's language, unless it
  // was set to none: plone.app.multilingual keeps that, wherever it is.
  const own = tokenOf(rawContentForComponents(urlPath, sessionId)?.language);
  return own == null ? rootLanguage(root, sessionId) : own;
}

/**
 * What the catalog's Language index holds for an item: its language, and ''
 * for one in no language (the assets folders' content included), so a
 * search can ask for `Language: [lang, '']`.
 */
function catalogLanguageOf(urlPath, sessionId) {
  return contentLanguageOf(urlPath, sessionId) ?? '';
}

/** The language something added to `folderPath` gets. */
function languageForNewItemIn(folderPath, sessionId) {
  const parts = assetsPathParts(folderPath, sessionId);
  if (parts) return null;
  const root = languageRootFor(folderPath, sessionId);
  return root ? rootLanguage(root, sessionId) : '';
}

/** `language` as plone.restapi serialises it: a vocabulary term, or '' / null. */
function serializedLanguage(raw, urlPath, sessionId) {
  if (isMultilingual(sessionId)) {
    const language = contentLanguageOf(urlPath, sessionId);
    if (language === null || language === '') return language;
    return languageField(language);
  }
  return languageField(
    typeof raw.language === 'object' && raw.language
      ? raw.language.token
      : raw.language || languageOf(urlPath, sessionId),
  );
}

/** Every content path this session can see — disk plus its own writes. */
function allContentPaths(sessionId) {
  const sessionPaths = sessionId ? Object.keys(sessionContent[sessionId] || {}) : [];
  return [...new Set([...Object.keys(contentDirMap), ...sessionPaths])].filter(
    (p) => !(sessionId && sessionDeletions[sessionId]?.has(p)),
  );
}

const isLanguageRootFolder = (urlPath, sessionId) =>
  languageRootFor(urlPath, sessionId) === urlPath;

/**
 * Language → path for every item in this item's translation group, itself
 * included (ITranslationManager.get_translations). The language root folders
 * are one group of their own, linked by plone.app.multilingual's setup.
 */
function translationsByLanguage(urlPath, sessionId) {
  if (isLanguageRootFolder(urlPath, sessionId)) {
    return Object.fromEntries(
      languageRootFolders(sessionId).map((p) => [contentLanguageOf(p, sessionId), p]),
    );
  }
  const out = { [contentLanguageOf(urlPath, sessionId)]: urlPath };
  const group = translationGroupOf(urlPath, sessionId);
  if (group) {
    for (const p of allContentPaths(sessionId)) {
      if (p !== urlPath && translationGroupOf(p, sessionId) === group) {
        out[contentLanguageOf(p, sessionId)] = p;
      }
    }
  }
  return out;
}

/**
 * The other members of this item's translation group that the reader may
 * view: `@id` and `language`, as pam.py lists them. plone.app.multilingual's
 * get_restricted_translations leaves out what the reader can't open, so an
 * anonymous reader isn't told about a private translation.
 */
function translationsOf(urlPath, baseUrl, sessionId) {
  const own = contentLanguageOf(urlPath, sessionId);
  return Object.entries(translationsByLanguage(urlPath, sessionId))
    .filter(([language]) => language !== own)
    .filter(([, p]) => {
      const item = rawContentForComponents(p, sessionId);
      return !item || mayView(item, sessionId);
    })
    .map(([language, p]) => ({ '@id': `${baseUrl}${p}`, language }))
    .sort((a, b) => a.language.localeCompare(b.language));
}

/**
 * The `translations` component, as plone.restapi's pam.py builds it: outside
 * the language root folders (the navigation root is the site) it is only the
 * `@id`; inside, the other translations and `root`, the language root folder
 * of every language.
 */
function buildTranslationsComponent(cleanPath, baseUrl, sessionId) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  const component = { '@id': `${fullUrl}/@translations` };
  if (!languageRootFor(cleanPath, sessionId)) return component;
  return {
    ...component,
    items: translationsOf(cleanPath, baseUrl, sessionId),
    root: Object.fromEntries(
      languageRootFolders(sessionId).map((p) => [contentLanguageOf(p, sessionId), `${baseUrl}${p}`]),
    ),
  };
}

/**
 * Where a translation of `urlPath` into `targetLanguage` belongs.
 *
 * Plone answers with the nearest ancestor that HAS a translation in the target
 * language, so a translated section keeps its shape. The language root folder
 * is the last such ancestor, and the answer for a page directly beneath it.
 */
function translationLocation(urlPath, targetLanguage, baseUrl, sessionId) {
  const parts = urlPath.split('/').filter(Boolean);
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const ancestor = '/' + parts.slice(0, i).join('/');
    const match = translationsOf(ancestor, baseUrl, sessionId).find(
      (t) => t.language === targetLanguage,
    );
    if (match) return match['@id'];
  }
  return `${baseUrl}/${targetLanguage}`;
}

/**
 * A navigation entry, with EXACTLY the fields plone.restapi's navigation
 * serializer emits: @id, title, description, review_state, and items for the
 * level below (see its services/navigation/get.py, which builds entries from
 * `url`, `Title`, `Description`, `review_state` and nothing else).
 *
 * It used to add @type, id, UID, is_folderish and hasPreviewImage. None of them
 * is in a real navigation response — hasPreviewImage is a plone.volto CATALOG
 * column, so it reaches search results and listings, not the menu — and a mock
 * that offers a field the CMS does not is an invitation to read it. That is the
 * @order mistake in a smaller shape: code written against this file, correct
 * here, wrong against Plone. Nothing read them, which is the only reason this
 * was cheap to correct.
 *
 * is_folderish stays as an INPUT, deciding whether to recurse, because the mock
 * knows it from the content it holds. It just does not travel in the reply.
 */
function formatNavItem(rawContent, urlPath, baseUrl, remainingDepth, sessionId) {
  const children = (remainingDepth > 0 && rawContent.is_folderish !== false)
    ? getNavigationItems(urlPath, remainingDepth, baseUrl, sessionId)
    : [];
  // Exactly the fields a real Plone's @navigation item carries. Checked
  // against a live one: @id, description, items, review_state, title (and
  // use_view_action_in_listings where the type sets it) — and nothing else.
  //
  // UID, is_folderish and hasPreviewImage have all been added here at one time
  // or another, and nothing reads any of them FROM navigation: hasPreviewImage
  // is a @search metadata column and a link summary's field, which is where it
  // belongs. A field this reply invents is one a frontend can come to depend on
  // and then lose against the CMS.
  return {
    '@id': `${baseUrl}${urlPath}`,
    'title': rawContent.title,
    'description': rawContent.description || '',
    'review_state': reviewStateOf(rawContent),
    'items': children,
  };
}

/**
 * Get navigation items at a specific level under a base path
 * Only includes content from disk (contentDirMap), not session uploads
 * Uses raw content to avoid circular enrichment calls
 * @param {string} basePath - The base path to get navigation for (e.g., '/' or '/site')
 * @param {number} depth - How many levels deep to include (default 1)
 */
/*
 * The menu follows the SESSION, not just the disk.
 *
 * This took a sessionId at both call sites — `getRootNavigationItems` and the
 * /@navigation route — and did not declare a fourth parameter, so JavaScript
 * dropped it and every item came off disk regardless. The plumbing read as
 * though the menu were session-aware while nothing about it was, which is the
 * hardest kind of wrong to see: a title renamed and SAVED in an editing session
 * still came back as its old self, and the only symptom was a demo of "the
 * pages ARE the menu" where the menu never changed.
 *
 * Session content wins where there is any, exactly as the content routes do.
 * That covers a retitle (the label IS the title), an exclude_from_nav tick, and
 * a page created or moved in the session — all three of which the menu is
 * supposed to follow.
 */
function getNavigationItems(basePath = '/', depth = 1, baseUrlIn, sessionId) {
  const baseUrl = baseUrlIn || `http://localhost:${PORT}`;
  const normalizedBase = basePath.replace(/\/$/, '') || '/';
  const baseDepth = normalizedBase === '/' ? 0 : normalizedBase.split('/').filter(p => p).length;

  // Disk AND the session. A page created, moved or pasted in this session exists
  // only in the session store, so enumerating contentDirMap alone leaves it out
  // of the menu — cut a page into another folder and the menu goes on showing it
  // where it was, or not at all. The contents view already unions the two for
  // the same reason; the menu is the same question asked of the same tree. A
  // path deleted (or cut away) in this session drops out here too, or the menu
  // keeps offering a page that is no longer there.
  const sessionPaths = sessionId ? Object.keys(sessionContent[sessionId] || {}) : [];
  const candidates = [...new Set([...Object.keys(contentDirMap), ...sessionPaths])];
  const items = candidates
    .filter((itemPath) => {
      if (itemPath === '/') return false;
      if (itemPath === normalizedBase) return false; // Exclude the base itself
      if (sessionId && sessionDeletions[sessionId]?.has(itemPath)) return false;

      // Check if item is under the base path
      if (normalizedBase !== '/' && !itemPath.startsWith(normalizedBase + '/')) {
        return false;
      }

      // Direct children of the base only — formatNavItem recurses for the
      // rest of the subtree with remainingDepth-1.
      const itemParts = itemPath.split('/').filter(p => p);
      return itemParts.length === baseDepth + 1;
    })
    .map((itemPath) => {
      const rawContent = rawContentForComponents(itemPath, sessionId);
      if (!rawContent) return null;
      if (rawContent.exclude_from_nav) return null;
      if (!mayView(rawContent, sessionId)) return null;
      if (rawContent['@type'] === 'Image' || rawContent['@type'] === 'File') return null;
      return formatNavItem(rawContent, itemPath, baseUrl, depth - 1, sessionId);
    })
    .filter(Boolean);

  // An explicit ordering set via @order in THIS session wins over the one on
  // disk. The contents view already honours it; the menu has to as well, or
  // reordering pages there reorders the listing and leaves the menu alone —
  // and the menu IS the content tree, which is the whole point of the gesture.
  // Items the ordering does not name keep their natural position after the ones
  // it does, exactly as the contents view treats them.
  const explicit = sessionId && sessionOrder[sessionId]?.[normalizedBase];
  if (explicit) return applySessionOrder(items, explicit);

  // Sort by __metadata__.json ordering (UID→position), preserving
  // contentDirMap key order (filesystem alphabetical) as fallback.
  items.sort((a, b) => {
    const aPos = a.UID ? uidPositionMap[a.UID] : undefined;
    const bPos = b.UID ? uidPositionMap[b.UID] : undefined;
    if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
    if (aPos !== undefined) return -1;
    if (bPos !== undefined) return 1;
    return 0; // preserve original order
  });

  return items;
}

/**
 * Get root-level navigation items.
 * Merges items from all content mounts so test content (/_test_data/*)
 * appears alongside docs content in the navigation.
 */
function getRootNavigationItems(sessionId) {
  // Top-level items each pre-populated with their immediate children, so
  // the dropdown menu shows the next level on hover. depth=2 means "two
  // levels of items in total" — top + their direct children — which is
  // what the previous (depth-1-with-implicit-child-recursion) code produced.
  return getNavigationItems('/', 2, undefined, sessionId);
}

// ── Per-component builders ────────────────────────────────────────────────
//
// Single source of truth for each @components entry. Used by:
//   1. generateComponents() — the inline expansion path that fills
//      @components when ?expand=... lists the component on a content GET/POST.
//   2. Dedicated endpoint handlers (`/@actions`, `/@breadcrumbs`, ...) that
//      respond to direct fetches from clients.
//
// Without this dedupe the two paths drift: the inline @components.actions
// historically had `view + edit + folderContents` while the dedicated
// /@actions endpoint had only `view + edit`, so reducers seeing the same
// "actions" data via different code paths got different results.

// plone.restapi's shape: `items` are the page's ancestors and the page, root
// first-ancestor-first — the site root itself is NOT an item, it is `root`. A
// frontend that wants a Home crumb adds it from `root` (as Volto's Breadcrumbs
// does). The mock used to put {title: 'Home'} first, so a frontend rendering
// `items` as given looked right here and lost its Home crumb against Plone.
function buildBreadcrumbsComponent(cleanPath, baseUrl, sessionId) {
  // plone.restapi's breadcrumbs run from the navigation root, which inside a
  // language folder is the folder (plone.app.multilingual makes each one a
  // navroot): `root` is the folder, and the trail starts below it, so the
  // folder itself has none, as the site root has none.
  const languageRoot = languageRootFor(cleanPath, sessionId);
  const rootPath = languageRoot || '';
  const pathParts = cleanPath.slice(rootPath.length).split('/').filter(Boolean);
  const items = [];
  let currentPath = rootPath;
  for (const part of pathParts) {
    currentPath += '/' + part;
    const partContent = loadRawContentFromDisk(currentPath);
    items.push({
      '@id': baseUrl + currentPath,
      title: partContent?.title || part,
    });
  }
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  return {
    '@id': `${fullUrl}/@breadcrumbs`,
    items,
    root: baseUrl + rootPath,
  };
}

function buildActionsComponent(cleanPath, baseUrl, sessionId) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  const isRoot = cleanPath === '/';
  // Folderish unless the content says otherwise — the rule the rest of this
  // mock uses. The site root and any folder can hold content rules
  // (plone.app.contentrules marks them IRuleAssignable).
  const folderish = isRoot || loadRawContentFromDisk(cleanPath)?.is_folderish !== false;
  const folderUrl = folderish ? fullUrl : fullUrl.replace(/\/[^/]+$/, '') || baseUrl;
  const action = (id, title, url) => ({ icon: '', id, title, url });
  // What a real Plone 6 site with plone.volto serves a Manager: the actions in
  // Products.CMFPlone, plone.volto and plone.app.iterate's actions.xml whose
  // `visible`, `available_expr` and permissions hold for a Manager, with the
  // URL each `url_expr` gives. plone.restapi's recording (actions_get.resp)
  // agrees on view/edit/folderContents/history/local_roles, the object_buttons
  // and the user actions; it predates the serializer gaining `url`, which a
  // live Plone 6 (demo.plone.org) emits and Volto reads — Footer.jsx renders
  // `item.url ? flattenToAppURL(item.url) : addAppURL(item.id)`.
  //
  // Left out, as a Manager on a fresh site does not see them: Paste (only with
  // something on the clipboard), RSS / Print / Syndication / Undo (not
  // visible), Accessibility (hidden by plone.volto), the ical import actions
  // (plone.app.event, only on a folder set up for it), Moderate comments
  // (plone.app.discussion, not installed in Plone 6.1). portal_tabs and
  // document_actions come back empty from a live Plone 6.
  return {
    document_actions: [],
    object: [
      action('view', 'View', fullUrl),
      action('edit', 'Edit', `${fullUrl}/edit`),
      action('folderContents', 'Contents', `${folderUrl}/folder_contents`),
      action('history', 'History', `${fullUrl}/@@historyview`),
      action('local_roles', 'Sharing', `${fullUrl}/@@sharing`),
      ...(folderish ? [action('contentrules', 'Rules', `${fullUrl}/@@manage-content-rules`)] : []),
    ],
    object_buttons: [
      action('cut', 'Cut', `${fullUrl}/object_cut`),
      action('copy', 'Copy', `${fullUrl}/object_copy`),
      action('delete', 'Delete', `${fullUrl}/delete_confirmation`),
      action('rename', 'Rename', `${fullUrl}/object_rename`),
      ...(isRoot ? [] : [action('redirection', 'URL Management', `${fullUrl}/@@manage-aliases`)]),
      // plone.app.iterate's, and the ids Volto gates its working-copy buttons
      // on. NOT in actions_get.resp, which records a site without it.
      // A page with a copy out offers neither: only its copy can be checked in.
      ...(workingCopyOf(cleanPath, sessionId)
        ? [action('iterate_checkin', 'Check in', `${fullUrl}/@@content-checkin`)]
        : []),
      ...(!workingCopyOf(cleanPath, sessionId) && !copyOutOf(cleanPath, sessionId)
        ? [action('iterate_checkout', 'Check out', `${fullUrl}/@@content-checkout`)]
        : []),
    ],
    portal_tabs: [],
    site_actions: [
      action('sitemap', 'Site Map', `${baseUrl}/sitemap`),
      action('contact', 'Contact', `${baseUrl}/contact-form`),
    ],
    user: [
      action('preferences', 'Preferences', `${baseUrl}/@@personal-preferences`),
      action('dashboard', 'Dashboard', `${baseUrl}/dashboard`),
      action('plone_setup', 'Site Setup', `${baseUrl}/@@overview-controlpanel`),
      action('logout', 'Log out', `${baseUrl}/logout`),
    ],
  };
}

function buildNavigationComponent(cleanPath, baseUrl, sessionId, depth) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  // Rooted at the navroot: the site, or the language folder for a page inside
  // one. A menu that ignored this would offer every page of every language.
  const languageRoot = languageRootFor(cleanPath, sessionId);
  return {
    '@id': `${fullUrl}/@navigation`,
    // `depth` comes from `expand.navigation.depth`: real Plone honours it on the INLINE
    // expansion too, and this builder used to hardcode 2 there — so the mock nested at
    // depth=1, where Plone does not. The /@navigation route read the param and the
    // expansion did not: the same two-paths-one-component drift this file keeps hitting.
    items: getNavigationItems(
      languageRoot || '/',
      depth === undefined ? 2 : depth,
      undefined,
      sessionId,
    ),
  };
}

// Content snapshots per path, grown on PATCH — versions the compare view diffs.
const contentVersions = new Map();

// How many versions to SYNTHESIZE for a page nobody has edited — so every
// page's History offers something to compare in demos and dev.
const SYNTH_VERSIONS = 2;

// Deterministic PRNG (xfnv1a hash -> mulberry32), seeded by path#version:
// the same synthetic version renders identically every time it is asked for.
function seededRand(seed) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A plausible OLDER revision, derived deterministically from current content:
// content grows over time, so version N drops the trailing blocks the later
// versions "added"; and one paragraph gets a seeded word-swap so copy visibly
// changed too. Purely synthetic — a real PATCH snapshot always wins.
function synthesizeVersion(cleanPath, content, version, total) {
  const rand = seededRand(`${cleanPath}#${version}`);
  const old = JSON.parse(JSON.stringify(content));
  const layout = old.blocks_layout && old.blocks_layout.items;
  if (Array.isArray(layout) && layout.length > 2) {
    const drop = Math.min(layout.length - 2, total - version);
    const dropped = layout.splice(layout.length - drop, drop);
    for (const uid of dropped) delete old.blocks[uid];
  }
  // Swap the two longest words in one seeded slate paragraph — visibly
  // different copy without looking corrupted.
  // A paragraph of plain words: its text is the one run it holds.
  const wordsOf = (b) => (b?.['@type'] === 'slate' && b.value?.length === 1 && b.value[0].type === 'p'
    && b.value[0].children.length === 1 && typeof b.value[0].children[0].text === 'string'
    ? b.value[0].children[0].text.split(' ') : []);
  const slates = Object.values(old.blocks || {}).filter((b) => wordsOf(b).length > 6);
  if (slates.length) {
    const target = slates[Math.floor(rand() * slates.length)];
    const words = wordsOf(target);
    const byLen = words.map((w, i) => [w.length, i]).sort((a, b) => b[0] - a[0]);
    const [i, j] = [byLen[0][1], byLen[1][1]];
    [words[i], words[j]] = [words[j], words[i]];
    const swapped = words.join(' ');
    delete target.plaintext;
    delete target.searchableText;
    target.value = [{ type: 'p', children: [{ text: swapped }] }];
  }
  old.modified = new Date(Date.parse('2026-01-01T09:00:00Z') + version * 86400000).toISOString();
  return old;
}

/**
 * Plone's simple_publication_workflow.
 *
 * Shape comes from plone.restapi's recorded workflow_get response — see
 * checking-against-plone.md. Note what is NOT in it: a transition names no destination
 * state, only an @id and a title. Behaviour (which transition leads where) is
 * simulated here because the workflow definition is not over REST at all.
 */
/**
 * Plone keeps the trail per WORKFLOW, in a dict keyed by the workflow's id —
 * `{simple_publication_workflow: [entry, …]}` — not a bare list. Content
 * exported from a real site therefore arrives carrying `workflow_history: {}`,
 * and reading that as a list threw ("is not iterable") the moment anything
 * published a page, taking @history down with it.
 */
const SPW_ID = 'simple_publication_workflow';

/** The trail for OUR workflow, whatever shape the content arrived in. */
function workflowTrail(content) {
  const history = content?.workflow_history;
  if (Array.isArray(history)) return history; // a mock-written list, pre-fix
  if (history && typeof history === 'object') return history[SPW_ID] ?? [];
  return [];
}

const SPW = {
  private: [
    { id: 'publish', title: 'Publish', to: 'published' },
    { id: 'submit', title: 'Submit for publication', to: 'pending' },
  ],
  pending: [
    { id: 'publish', title: 'Publish', to: 'published' },
    { id: 'reject', title: 'Reject', to: 'private' },
    { id: 'retract', title: 'Retract', to: 'private' },
  ],
  published: [{ id: 'retract', title: 'Retract', to: 'private' }],
};

/** SPW states an anonymous reader may not view (Plone answers them 401). */
const ANONYMOUS_HIDDEN_STATES = new Set(['private', 'pending']);

/**
 * The types bound to NO workflow, and so with no review_state at all.
 *
 * Products/CMFPlone/profiles/default/workflows.xml binds
 * simple_publication_workflow as the default and then lists File, Image and
 * Plone Site with no workflow of their own. A real Plone answers `null` for
 * their review_state — verified against a live site, where every one of its
 * images reports null — and their @workflow is empty.
 *
 * This mock used to call them `published`, which is a state they cannot be in.
 */
const UNWORKFLOWED_TYPES = new Set(['File', 'Image', 'Plone Site']);

/** Does this type have a workflow? */
const isWorkflowed = (type) => !UNWORKFLOWED_TYPES.has(type);

/**
 * The state a newly created item is in.
 *
 * simple_publication_workflow's initial_state is `private`, so a page a
 * frontend has just created is NOT public until someone publishes it. This
 * mock used to answer `published`, so nothing built against it ever met the
 * state a real Plone starts content in.
 */
const initialReviewState = (type) => (isWorkflowed(type) ? 'private' : null);

/**
 * The review_state to report for stored content.
 *
 * An unworkflowed type has none, whatever is on disk. For the rest, a fixture
 * that does not say is taken as published: authored fixture content stands for
 * a live site, and the states that matter to a test are the ones it writes
 * down.
 */
const reviewStateOf = (content) =>
  isWorkflowed(content?.['@type']) ? (content?.review_state ?? 'published') : null;

/**
 * Whether the session's reader may view `item` (raw content or a summary).
 *
 * Plone filters EVERY catalog query by this (allowedRolesAndUsers), not just
 * a fetch of the item itself: listings, searches and menus offer an anonymous
 * reader published content only. Here only the GET of the item refused it, so
 * a private page was listed to the public and its link 401'd when followed.
 *
 * A hidden state is viewable by the item's Owner and by roles such as Manager
 * or Editor. @login here makes everyone who signs in a Manager, so being
 * signed in is the whole test; ownership would decide only for a reader
 * without such a role, and this mock has none.
 */
function mayView(item, sessionId) {
  if (typeof sessionId !== 'string') {
    throw new Error(`mayView needs the reader's session, got ${sessionId}`);
  }
  if (!ANONYMOUS_HIDDEN_STATES.has(item.review_state)) return true;
  return sessionId !== ANONYMOUS_SESSION;
}

/**
 * The roles the reader holds, as portal_membership would report them.
 *
 * This mock has one authenticated user and it is a Manager (see @login-renew's
 * user payload), so a session either holds a token or is anonymous — the same
 * distinction mayView already makes.
 */
function rolesOf(sessionId) {
  return sessionId === ANONYMOUS_SESSION ? ['Anonymous'] : ['Manager', 'Authenticated'];
}

/**
 * Is the item inside its publication dates — what Plone's effectiveRange index
 * answers, and what keeps a page scheduled for next month out of every listing
 * until next month.
 *
 * An unset date does not bound anything: no `effective` means "as soon as it is
 * published", no `expires` means "until someone says otherwise", which is how
 * Plone indexes them (the floor and ceiling of effectiveRange).
 */
function isEffective(item, at = Date.now()) {
  const bound = (value) => {
    if (!value) return null;
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? null : t;
  };
  const effective = bound(item.effective);
  const expires = bound(item.expires);
  if (effective !== null && effective > at) return false;
  if (expires !== null && expires < at) return false;
  return true;
}

/**
 * What `_showInactive` resolves a show_inactive criterion to: true only if the
 * reader holds one of the roles the criterion names.
 *
 * It is not a filter on items and the value is not a date — it is the list of
 * roles allowed to see inactive content, and the parser turns it into a single
 * boolean for the whole query. So asking for it grants nothing by itself: an
 * anonymous visitor naming Manager still gets false.
 */
function showsInactive(query, sessionId) {
  const held = new Set(rolesOf(sessionId));
  return (query ?? []).some(
    (cond) =>
      String(cond.o || '').includes('showInactive') &&
      [].concat(cond.v ?? []).some((role) => held.has(role)),
  );
}

const STATE_TITLES = {
  private: 'Private',
  pending: 'Pending review',
  published: 'Published',
};

function buildWorkflowComponent(cleanPath, baseUrl, sessionId) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  // RAW, never getContent. getContent enriches, and enrichment builds
  // @components — including this one. For a mount with no site root on disk
  // that closes a loop: getContent('/') generates a root, generating it builds
  // its components, and this builder asks getContent('/') again. Every request
  // for that root died with "Maximum call stack size exceeded", and a Next
  // frontend fetches the root for its chrome, so every page did.
  const content = rawContentForComponents(cleanPath, sessionId);
  // Nothing to report for a type with no workflow. A real Plone answers
  // {history: [], state: {id: "", title: ""}, transitions: []} — verified
  // against a live site's Image — rather than inventing a state for it.
  if (content && !isWorkflowed(content['@type'])) {
    return {
      '@id': `${fullUrl}/@workflow`,
      history: [],
      state: { id: '', title: '' },
      transitions: [],
    };
  }
  const state = reviewStateOf(content);
  return {
    '@id': `${fullUrl}/@workflow`,
    history: [
      {
        action: null,
        actor: 'admin',
        comments: '',
        review_state: state,
        time: '1995-07-31T17:30:00+00:00',
        title: STATE_TITLES[state] ?? state,
      },
    ],
    state: { id: state, title: STATE_TITLES[state] ?? state },
    // Deliberately {@id, title} only. An adapter that wants a destination
    // state has to get it somewhere else — which is the finding.
    transitions: (SPW[state] ?? []).map((t) => ({
      '@id': `${fullUrl}/@workflow/${t.id}`,
      title: t.title,
    })),
  };
}

/**
 * Local roles. Shape from plone.restapi's recorded sharing_folder_get —
 * see checking-against-plone.md.
 *
 * Entry-major, with a {Role: bool} map per principal — the grid. Transposing
 * that into one field per role is the ADAPTER's job, in both directions.
 */
const AVAILABLE_ROLES = [
  { id: 'Contributor', title: 'Can add' },
  { id: 'Editor', title: 'Can edit' },
  { id: 'Reader', title: 'Can view' },
  { id: 'Reviewer', title: 'Can review' },
];

const sessionSharing = {};

/**
 * Working copies. Shapes from plone.restapi's recorded workingcopy_* —
 * see checking-against-plone.md.
 * A checkout lives at a DIFFERENT path, which is the whole reason the
 * transition has to say where the editing session should go.
 */
const sessionWorkingCopies = {};

function workingCopyOf(cleanPath, sessionId) {
  return sessionWorkingCopies[sessionId]?.[cleanPath] ?? null;
}

/** The working copy checked out of `cleanPath`, or null. */
function copyOutOf(cleanPath, sessionId) {
  const copies = Object.entries(sessionWorkingCopies[sessionId] ?? {});
  return copies.find(([, baseline]) => baseline === cleanPath)?.[0] ?? null;
}

function noRoles() {
  return Object.fromEntries(AVAILABLE_ROLES.map((r) => [r.id, false]));
}

function getSharing(cleanPath, sessionId) {
  const stored = sessionSharing[sessionId]?.[cleanPath];
  if (stored) return stored;
  return {
    available_roles: AVAILABLE_ROLES,
    // TWO groups, not one. A sharing matrix with a single row cannot show what
    // the view is for — you cannot see a role being given to one group and not
    // another — and `Reviewer: 'global'` is the second thing it has to show: a
    // role held GLOBALLY, which Plone marks with that string rather than `true`
    // and which the UI renders as an inherited tick you cannot clear here.
    // Both were in this mock until the rewrite dropped them.
    entries: [
      {
        disabled: false,
        id: 'AuthenticatedUsers',
        login: null,
        roles: noRoles(),
        title: 'Logged-in users',
        type: 'group',
      },
      {
        disabled: false,
        id: 'Reviewers',
        login: null,
        roles: { ...noRoles(), Reviewer: 'global' },
        title: 'Reviewers',
        type: 'group',
      },
    ],
    inherit: true,
  };
}

function buildNavrootComponent(cleanPath, baseUrl, sessionId) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  // Inside a language, the language folder is the root.
  const languageRoot = languageRootFor(cleanPath, sessionId);
  if (languageRoot) {
    const folder = loadRawContentFromDisk(languageRoot) || {};
    return {
      '@id': `${fullUrl}/@navroot`,
      navroot: {
        '@id': `${baseUrl}${languageRoot}`,
        '@type': folder['@type'] || 'Folder',
        title: folder.title || languageRoot.slice(1),
        ...(folder.description ? { description: folder.description } : {}),
        language: languageField(folder.language),
      },
    };
  }
  // The navigation root is the SITE ROOT object, so serialise its real title and
  // description — Plone does, and a frontend is entitled to read the site's name
  // out of the response it already has rather than fetching the root itself.
  // This used to answer `title: 'Site'` regardless, which is a lie a consumer
  // can only discover by comparing against a real backend: our own frontend had
  // grown a second request for the site root with a comment explaining that
  // navroot "would work against Plone and quietly differ under test".
  const root = loadRawContentFromDisk('/') || {};
  return {
    '@id': `${fullUrl}/@navroot`,
    navroot: {
      '@id': baseUrl,
      '@type': root['@type'] || 'Plone Site',
      title: root.title || 'Site',
      ...(root.description ? { description: root.description } : {}),
    },
  };
}

function buildTypesComponent() {
  return listAddableTypes();
}

/**
 * Normalise a templateId to the path this mock stores content under.
 * A reference may be a `resolveuid/UID`, an absolute URL, or a plain path — all three
 * appear in fixtures. resolveuid is resolved through the same uidToPath index the
 * /resolveuid route uses, so a template addressed by uid and one addressed by path are
 * the same entry.
 */
function templateIdToPath(templateId) {
  if (!templateId || typeof templateId !== 'string') return null;
  const uidMatch = templateId.match(/(?:^|\/)resolveuid\/([^/?#]+)$/);
  if (uidMatch) {
    // A template added after startup is in the index once the content watcher
    // has reloaded (see setupContentWatchers).
    const resolved = uidToPathMap[uidMatch[1]];
    return resolved ? resolved.replace(/\/+$/, '') || '/' : null;
  }
  let p = templateId;
  if (p.startsWith('http')) {
    try { p = new URL(p).pathname; } catch { return null; }
  }
  p = p.replace('/++api++', '');
  if (!p.startsWith('/')) p = `/${p}`;
  return p.replace(/\/+$/, '') || '/';
}

/**
 * The search component (collective.restapi.searchexpansion): `?expand=search` runs the
 * catalog search its `expand.search.<index>` options spell and answers it inside the page
 * read. The mock answers the two searches a frontend asks this way, as full objects: its
 * forced templates by path (templateSearchParams in packages/helpers), a depth-0 search for
 * one or more paths; and what one or more folders hold, a depth-1 search (a frontend
 * finding the templates a site has made in its templates folders).
 * SEARCH_OPTIONS lists those options; searchOptionsRefused names any other, which the
 * content GET refuses rather than ignore.
 */
const SEARCH_OPTIONS = new Set([
  'expand.search.path.query',
  'expand.search.path.depth',
  'expand.search.fullobjects',
  'expand.search.b_size',
]);

function searchOptionsRefused(params) {
  const refused = Object.keys(params).filter(
    (key) => key.startsWith('expand.search.') && !SEARCH_OPTIONS.has(key),
  );
  if (params['expand.search.path.query'] !== undefined && !['0', '1'].includes(params['expand.search.path.depth'])) {
    refused.push('expand.search.path.depth (only 0 or 1)');
  }
  if (params['expand.search.path.query'] !== undefined && params['expand.search.fullobjects'] !== '1') {
    refused.push('expand.search.fullobjects (only 1)');
  }
  return refused;
}

function buildSearchComponent(cleanPath, baseUrl, sessionId, params) {
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;
  const paths = [params['expand.search.path.query'] ?? []].flat().map((path) => String(path).replace(/\/+$/, '') || '/');
  // Depth 0: the paths themselves. Depth 1: what each folder holds.
  const found = params['expand.search.path.depth'] === '1'
    ? allContentPaths(sessionId).filter((itemPath) => paths.includes(itemPath.replace(/\/[^/]+$/, '') || '/'))
    : paths;
  const items = found
    .map((path) => getContent(path, sessionId, []))
    .filter((content) => content != null && mayView(content, sessionId))
    // A full object minus its own @components, as the add-on serializes a result.
    .map(({ '@components': _own, ...item }) => item);
  const size = params['expand.search.b_size'];
  return {
    '@id': `${fullUrl}/@search`,
    items: size === undefined ? items : items.slice(0, Number(size)),
    items_total: items.length,
  };
}

/**
 * Generate the FULL @components map (every entry expanded). The
 * expand-aware caller (enrichContent) decides which entries are included
 * vs left as @id stubs.
 */
// One builder per @components entry, so a caller can build exactly the entries
// it was asked for. Plone's serializer only runs the expanders named in
// ?expand=; building the whole set and discarding the rest made asking for one
// cheap component cost the same as asking for all of them — measured on this
// mock at 111ms plain vs 223ms for ?expand=breadcrumbs alone, against 17ms for
// fetching all four as separate endpoints.
//
// Every entry is a function, so every entry is lazy. That subsumes the thunk
// `templates` used to need for being expensive: nothing here is built unless it
// was asked for, whatever it costs.
const COMPONENT_BUILDERS = {
  // It reads each item it finds, which is why nothing here is built unless it
  // was asked for: an unexpanded read used to pay for a component nobody wanted.
  search: (cleanPath, baseUrl, sessionId, params = {}) =>
    buildSearchComponent(cleanPath, baseUrl, sessionId, params),
  // @actions has no session here on purpose: the adapter reads @actions
  // directly, and that route IS session-aware, so a working copy still
  // reports iterate_checkin.
  actions: (cleanPath, baseUrl) => buildActionsComponent(cleanPath, baseUrl),
  // breadcrumbs is session-aware for the same reason navigation is: a trail
  // built from disk alone ignores what this session renamed or moved.
  breadcrumbs: (cleanPath, baseUrl, sessionId) =>
    buildBreadcrumbsComponent(cleanPath, baseUrl, sessionId),
  // navigation DOES need it. A frontend reads the menu from `?expand=
  // navigation` on the page it is rendering, not from the /@navigation
  // route — so leaving the session out here means the menu is the one on
  // disk no matter what the editing session has done to it. The route was
  // made session-aware and this path was not, which is the same bug one
  // layer up: the two paths this file exists to keep identical drifted
  // again, and only the one nothing reads was fixed.
  navigation: (cleanPath, baseUrl, sessionId, params = {}) =>
    buildNavigationComponent(
      cleanPath,
      baseUrl,
      sessionId,
      params['expand.navigation.depth'] !== undefined
        ? parseInt(params['expand.navigation.depth'], 10)
        : undefined,
    ),
  // navroot is session-aware because a language root folder is the navroot for
  // everything inside it, and which folder that is depends on content the
  // session may have created.
  navroot: (cleanPath, baseUrl, sessionId) =>
    buildNavrootComponent(cleanPath, baseUrl, sessionId),
  templates: (cleanPath, baseUrl, sessionId, params = {}) =>
    buildTemplatesComponent(
      cleanPath,
      baseUrl,
      sessionId,
      // Plone spells component options `expand.<component>.<param>` — the same shape
      // as `expand.navigation.depth`. Comma-separated, since a frontend forces several
      // layouts (a page layout and a footer layout).
      splitList(params['expand.templates.extra']),
    ),
  // Volto's api middleware drops the `translations` expander entirely on a site
  // that is not multilingual, so asking for it is itself the signal.
  translations: (cleanPath, baseUrl, sessionId) =>
    buildTranslationsComponent(cleanPath, baseUrl, sessionId),
  types: () => buildTypesComponent(),
  workflow: (cleanPath, baseUrl) => buildWorkflowComponent(cleanPath, baseUrl),
};

function generateComponents(urlPath, baseUrl, sessionId, params = {}) {
  const cleanPath = urlPath.replace(/\/$/, '') || '/';
  return Object.fromEntries(
    Object.entries(COMPONENT_BUILDERS).map(([name, build]) => [
      name,
      build(cleanPath, baseUrl, sessionId, params),
    ]),
  );
}

/**
 * Resolve resolveuid/UID references in content to actual paths.
 * Like Plone's serializer, converts resolveuid/UID strings to addressable
 * locations.
 *
 * Every one gets a full URL, as Plone's serializer gives a link, a block's
 * template (`@template`'s `@id`) included: the editor and frontends take its
 * path (templateIdOf).
 */
function resolveUidUrls(obj) {
  if (typeof obj === 'string') {
    // A readable UID can hold a capital (`docs-examples-rssFeed-001`), so the
    // alphabet is not lowercase-only: it used to stop at the capital and leave
    // the rest of the UID in the page, which resolved to nothing.
    return obj.replace(/(?:\.\.\/)*resolveuid\/([A-Za-z0-9][-A-Za-z0-9]*)/g, (match, uid) => {
      const resolvedPath = uidToPathMap[uid];
      if (!resolvedPath) return match;
      return `http://localhost:${PORT}${resolvedPath}`;
    });
  }
  if (Array.isArray(obj)) return obj.map(item => resolveUidUrls(item));
  if (obj && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = resolveUidUrls(value);
    }
    return result;
  }
  return obj;
}

/**
 * Rewrite the fixtures' canonical origin to the one we are serving from.
 *
 * Plone builds absolute URLs from the incoming request, so stored content
 * never dictates the origin. Our fixtures are static files that had to pick
 * one, and picked 8888; this is the equivalent normalisation. Only the origin
 * is touched — paths, and any other host, are left alone.
 */
function rewriteFixtureOrigin(obj) {
  if (API_ORIGIN === FIXTURE_ORIGIN) return obj;
  if (typeof obj === 'string') {
    return obj.startsWith(FIXTURE_ORIGIN)
      ? API_ORIGIN + obj.slice(FIXTURE_ORIGIN.length)
      : obj;
  }
  if (Array.isArray(obj)) return obj.map(rewriteFixtureOrigin);
  if (obj && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = rewriteFixtureOrigin(value);
    }
    return result;
  }
  return obj;
}

/**
 * Add image_scales to catalog brain references embedded in block data.
 * Real Plone includes image_scales in catalog brains; our content export doesn't.
 * Walks the data and for any object with image_field but no image_scales,
 * looks up the referenced image content and generates scales.
 */
/**
 * Relation fields (currently `preview_image_link`, from volto.preview_image_link)
 * are stored on disk as `resolveuid/UID`. Plone's RelationChoiceFieldSerializer
 * serialises them as a SUMMARY of the linked object — not a url string:
 *
 *   plone.restapi serializer/relationfield.py:23
 *     summary = getMultiAdapter((value.to_object, request), ISerializeToJsonSummary)()
 *
 * and plone.volto registers a JSONSummarySerializerMetadata utility adding
 * `image_field` and `image_scales` to every summary (plone.volto/summary.py).
 *
 * IMPORTANT — `image_field` is NULL on a relation summary. Verified against real
 * Plone 6.1.5 (plone.restapi 9.15.6) and 6.2.1 (10.0.2): the catalog BRAIN has
 * `image_field: 'image'`, but the summary produced for a relation does not. An
 * earlier version of this mock invented `image_field: 'image'` so that
 * enrichImageBrains() would attach the scales — which made consumers key off a
 * field real Plone never sends, and hid a live bug in og:image resolution.
 * So attach image_scales here, directly, and leave image_field null.
 */
const RELATION_FIELDS = ['preview_image_link'];

function summarizeRelations(content, baseUrl) {
  const out = { ...content };
  for (const field of RELATION_FIELDS) {
    const value = out[field];
    if (typeof value !== 'string') continue; // already a summary, or unset
    const contentPath = value.startsWith('http') ? new URL(value).pathname : value;
    const raw = loadRawContentFromDisk(contentPath);
    if (!raw) continue;
    const summary = {
      '@id': `${baseUrl}${contentPath}`,
      '@type': raw['@type'],
      title: raw.title,
      description: raw.description || '',
      review_state: reviewStateOf(raw),
      image_field: null,
    };
    if (raw['@type'] === 'Image') {
      const scales = getImageScales(enrichContent(raw, contentPath, baseUrl));
      // A relation to a non-image simply has no image_scales — that, not
      // image_field, is how a consumer tells the two apart.
      if (scales) summary.image_scales = scales;
    }
    out[field] = summary;
  }
  return out;
}

/**
 * The image_scales of a referenced object, derived from the content ON DISK.
 *
 * Deliberately does NOT call enrichContent: a reference can point at the very
 * object being enriched. Volto writes exactly that when an author picks the
 * page's own lead image for an image block (`url: "../../resolveuid/<the
 * page's own UID>"`), and enriching the referenced content then found the same
 * block, loaded the same page and recursed until the stack gave out — a 500
 * for the page AND for `@search`, so nothing came up at all.
 *
 * Scales need only the field's width/height: the downloads are relative
 * (`@@images/<field>[/scale]`), as getLeadImageScales explains. So the raw
 * content is all this needs, and no walk can re-enter.
 *
 * WHAT REAL PLONE DOES, checked rather than assumed (plone.restapi 10.2.1,
 * `serializer/blocks.py` `ResolveUIDSerializerBase._process_data`): a block is
 * a dict, so for each of `@id`, `url`, `href`, `preview_image` holding a
 * string it calls `resolve_uid`, and when a BRAIN comes back it sets
 * `image_scales` from `brain.image_scales` — the catalog metadata, not
 * anything computed per request. That metadata covers lead images on ordinary
 * types, not only Image objects: measured on a live Plone 6.2.3 catalog, 137
 * of 213 items carry it — Image 97, CaseStudy 33, News Item 7 — shaped
 * `{"image": [{content-type, download, filename, height, scales, size,
 * width}]}`, keyed by the field the OBJECT has.
 *
 * Hence: keyed by the object's own field, and `image_field` on the reference
 * only picks between an object's fields — it cannot name a field the object
 * lacks, which is why 'image' remains the fallback.
 */
function referencedImageScales(rawContent, imageField) {
  if (!rawContent || typeof rawContent !== 'object') return null;
  if (rawContent['@type'] === 'Image' && rawContent.image) {
    return getImageScales(rawContent);
  }
  // A lead image on an ordinary type (the ILeadImage behaviour). Real Plone
  // answers with the brain's own keys, so a reference naming a field the
  // object does not have still gets the object's image.
  for (const field of [imageField, 'image'].filter(Boolean)) {
    if (rawContent[field]) return getLeadImageScales(rawContent, field);
  }
  return null;
}

function enrichImageBrains(obj, baseUrl, isRoot = true) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(item => enrichImageBrains(item, baseUrl, false));

  // plone.restapi's ResolveUIDSerializerBase, on every object inside the
  // content (not the content itself): the first of `@id`, `url`, `href` and
  // `preview_image` that names an item on the site gives the object that
  // item's image_scales. Keyed on those keys alone -- never on a block type, a
  // field's name elsewhere, or `image_field` -- because that is all Plone keys
  // on. An object that already carries scales keeps them: a fixture may state
  // the ones a real catalog entry would have.
  if (!isRoot && !obj.image_scales) {
    for (const key of ['@id', 'url', 'href', 'preview_image']) {
      const ref = obj[key];
      if (typeof ref !== 'string' || !ref) continue;
      // resolveUidUrls has already run, so an internal reference is a real path.
      if (ref.startsWith('http') && !ref.startsWith(baseUrl)) continue;
      const contentPath = ref.startsWith('http') ? new URL(ref).pathname : ref;
      if (!contentPath.startsWith('/')) continue;
      const rawContent = loadRawContentFromDisk(contentPath);
      if (!rawContent) continue;
      const scales = referencedImageScales(rawContent, obj.image_field);
      if (scales) obj = { ...obj, image_scales: scales };
      break;
    }
  }

  // Recurse into nested objects
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    result[key] = enrichImageBrains(value, baseUrl, false);
  }
  return result;
}

/**
 * A folder's immediate children — disk AND the session — sorted by
 * __metadata__.json ordering. Like Plone's content serializer, returns summary
 * representations of children.
 *
 * It read contentDirMap alone, so anything this session created was invisible
 * here: a folder's `items` came back empty, and — worse, because it reported
 * success — the ordering PATCH had nothing to reorder. Its base order was the
 * empty disk listing, the moved id was not in it, and the reorder silently did
 * nothing. Found by importing a tree and watching the importer say "ordered" while
 * the order never changed.
 *
 * Same fix the navigation path already had, for the same reason: the two callers
 * this file exists to keep identical had drifted, and only the one nothing read
 * was corrected.
 */
function getFolderChildItems(folderPath, baseUrl, sessionId) {
  const normalizedFolder = folderPath.replace(/\/$/, '') || '/';
  const folderDepth = normalizedFolder === '/' ? 0 : normalizedFolder.split('/').filter(Boolean).length;
  const deleted = (sessionId && sessionDeletions[sessionId]) || new Set();

  const items = allContentPaths(sessionId)
    .filter((itemPath) => {
      if (itemPath === '/') return false;
      if (itemPath === normalizedFolder) return false;
      if (deleted.has(itemPath)) return false;
      if (normalizedFolder !== '/' && !itemPath.startsWith(normalizedFolder + '/')) return false;
      const itemParts = itemPath.split('/').filter(Boolean);
      return itemParts.length === folderDepth + 1;
    })
    .map((itemPath) => {
      // Session first, then disk — the reader a @components builder may use.
      const rawContent = rawContentForComponents(itemPath, sessionId);
      if (!rawContent) return null;
      return {
        '@id': `${baseUrl}${itemPath}`,
        '@type': rawContent['@type'],
        'description': rawContent.description || '',
        'review_state': reviewStateOf(rawContent),
        'title': rawContent.title,
        'UID': rawContent.UID,
        // A Volto site's summaries carry the item's image too (plone.volto adds
        // image_field/image_scales to the default metadata) — in a folder's
        // items exactly as in search results, so a folder view can show each
        // child's preview without fetching it.
        ...catalogImageFields({ ...rawContent, '@id': itemPath }, baseUrl),
      };
    })
    .filter(Boolean);

  // Sort by __metadata__.json ordering (UID→position)
  items.sort((a, b) => {
    const aPos = a.UID ? uidPositionMap[a.UID] : undefined;
    const bPos = b.UID ? uidPositionMap[b.UID] : undefined;
    if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
    if (aPos !== undefined) return -1;
    if (bPos !== undefined) return 1;
    return 0;
  });

  // Then whatever this session wrote over it. Without this the folder's own
  // `items` answered from disk however often it had been reordered: a drag
  // moved the row in the contents table (which lists through @search) and the
  // folder it belonged to never changed.
  return applySessionOrder(items, sessionId && sessionOrder[sessionId]?.[normalizedFolder]);
}

/**
 * Enrich content with generated fields (@id, @components, permissions, etc.)
 * Content files use distribution format with relative @id paths.
 */
/**
 * Build a stubbed @components map: every component is just {'@id': '<endpoint URL>'}.
 * Mirrors real Plone — without ?expand=, components are stubs that point to
 * dedicated endpoints (`@actions`, `@breadcrumbs`, ...). Reducers that need
 * the data either dispatch separate fetches or rely on the apiExpanders
 * middleware to add ?expand= which the request handler then expands.
 */
function stubComponents(fullUrl) {
  const ids = ['actions', 'aliases', 'breadcrumbs', 'contextnavigation', 'navigation', 'navroot', 'translations', 'types', 'workflow'];
  const stubs = {};
  for (const k of ids) {
    stubs[k] = { '@id': `${fullUrl}/@${k}` };
  }
  return stubs;
}

/**
 * Replace stubs for the named components with their fully-expanded bodies.
 * `expandList` is parsed from ?expand= on the incoming request.
 */
function expandComponents(stubs, expandList, urlPath, baseUrl, sessionId, params = {}) {
  if (!expandList || expandList.length === 0) return stubs;
  const cleanPath = urlPath.replace(/\/$/, '') || '/';
  const out = { ...stubs };
  for (const name of expandList) {
    // Only the named entries are built. An unknown name leaves its stub, which
    // is what Plone does with an expander it has no registration for.
    const build = COMPONENT_BUILDERS[name];
    if (build) out[name] = build(cleanPath, baseUrl, sessionId, params);
  }
  return out;
}

/**
 * A folder's `items` as Plone serves them: batched (plone.restapi's
 * HypermediaBatch), 25 by default, from the request's `b_start` / `b_size`,
 * with `items_total` still the whole folder. ploneFetchItems answers a
 * folder-contents listing from here, so every child on every page would page
 * nothing.
 */
/**
 * A folder's `items` as its reader may see them (see mayView). Filtered here,
 * where the reader is known, because the content itself is also built for
 * internal reads that have no reader.
 */
function withViewableItems(content, sessionId) {
  if (!Array.isArray(content.items)) return content;
  const items = content.items.filter((item) => mayView(item, sessionId));
  return { ...content, items, items_total: items.length };
}

function batchFolderItems(content, query = {}) {
  if (!Array.isArray(content.items)) return content;
  const start = Number(query.b_start ?? 0);
  const size = Number(query.b_size ?? 25);
  return { ...content, items: content.items.slice(start, start + size) };
}

function enrichContent(content, urlPath, baseUrl, expandList = [], sessionId, expandParams = {}) {
  // Always use urlPath for @id (includes mount prefix), normalize trailing slash
  const cleanPath = urlPath.replace(/\/$/, '') || '/';
  const fullUrl = cleanPath === '/' ? baseUrl : `${baseUrl}${cleanPath}`;

  // Convert parent @id to full URL if needed
  let parent = content.parent;
  if (parent && parent['@id'] && !parent['@id'].startsWith('http')) {
    parent = {
      ...parent,
      '@id': baseUrl + parent['@id']
    };
  } else if (!parent) {
    // Every item with no stored parent reports the SITE ROOT as its parent,
    // which is wrong for anything nested — /de/dienstleistungen is a child of
    // /de. Deriving it from the path here is the obvious fix and it is not
    // this one: it fails four of the compare-languages tests against the Nuxt
    // frontend, so something downstream reads this. Left as it was, on
    // purpose, with the gap stated rather than half-fixed.
    parent = {
      '@id': baseUrl,
      '@type': 'Plone Site',
      'title': 'Site'
    };
  }

  // Transform distribution blob_path fields to download URLs
  const transformed = transformBlobPaths(content, fullUrl);

  // Dynamically build items (folder children) like Plone does,
  // sorted by __metadata__.json ordering
  const isFolderish = transformed.is_folderish !== undefined ? transformed.is_folderish : true;
  const childItems = isFolderish ? getFolderChildItems(cleanPath, baseUrl, sessionId) : [];
  // A language root folder holds the language-independent assets folder
  // plone.app.multilingual's setup made in it.
  if (isFolderish && isMultilingual(sessionId) && languageRootFor(cleanPath, sessionId) === cleanPath) {
    const assets = assetsFolder(`${cleanPath}/${ASSETS_ID}`, sessionId);
    childItems.push({
      '@id': `${baseUrl}${cleanPath}/${ASSETS_ID}`,
      '@type': assets['@type'],
      description: '',
      review_state: assets.review_state,
      title: assets.title,
      UID: assets.UID,
    });
  }

  // As plone.restapi's serializer has them, and Volto's toasts read them: a page
  // with a copy out names it; the copy names itself and what it is a copy of.
  const copyOut = copyOutOf(cleanPath, sessionId);
  const copyOf = workingCopyOf(cleanPath, sessionId);
  const workingCopyFields = {
    working_copy: copyOut || copyOf ? { '@id': `${baseUrl}${copyOut || cleanPath}` } : null,
    working_copy_of: copyOf ? { '@id': `${baseUrl}${copyOf}` } : null,
  };
  const enriched = {
    ...transformed,
    ...workingCopyFields,
    '@id': fullUrl,
    'UID': transformed.UID || `${transformed.id || urlPath.replace(/\//g, '-')}-uid`,
    'review_state': reviewStateOf(transformed),
    'is_folderish': isFolderish,
    'allow_discussion': transformed.allow_discussion !== undefined ? transformed.allow_discussion : false,
    'exclude_from_nav': transformed.exclude_from_nav || false,
    // DISTINCT per document, derived from its path.
    //
    // These were one fixed timestamp for everything, which made any ordering
    // by date vacuously correct: a sort could not tell a working one from an
    // ignored one, and a date COLUMN showed every row the same day. The
    // contents view's first offered sort key is a date on Plone, so the sort
    // test was asserting a reversal that could never happen.
    //
    // From the path, not a counter: the same document gets the same date on
    // every request, which a listing's order depends on.
    'created': transformed.created || mockDateFor(cleanPath, 0),
    'modified': transformed.modified || mockDateFor(cleanPath, 7),
    'lock': iterateLockOn(cleanPath, sessionId) || lockOn(cleanPath) || transformed.lock || UNLOCKED,
    'parent': parent,
    // Plone serialises `language` as a vocabulary term, never the bare code a
    // fixture writes — and Volto reads `content.language.token` throughout its
    // multilingual views.
    'language': serializedLanguage(transformed, cleanPath, sessionId),
    'items': childItems,
    'items_total': childItems.length,
    '@components': expandComponents(stubComponents(fullUrl), expandList, urlPath, baseUrl, sessionId, expandParams),
    // Permissions - granted by default, but a fixture may set `_mockPermissions` to model
    // an unauthorized case (e.g. a templates folder the user can't add to, or a template
    // document the user can't modify). This mirrors Plone's per-object permission flags.
    'can_manage_portlets': true,
    'can_view': transformed._mockPermissions?.can_view ?? true,
    'can_edit': transformed._mockPermissions?.can_edit ?? true,
    'can_delete': transformed._mockPermissions?.can_delete ?? true,
    'can_add': transformed._mockPermissions?.can_add ?? true,
    'can_list_contents': true
  };

  // 1. Resolve resolveuid/UID references to actual URLs (like Plone's serializer)
  // 2. Turn relation fields into summaries of their target (RelationChoiceFieldSerializer)
  // 3. Add image_scales to anything summary-shaped (image_field + @id)
  // 4. Give every form block the validator catalogue its serializer injects
  // 5. Refresh every teaser from its target (TeaserBlockSerializer)
  return serializeTeasers(
    addFormValidationSettings(
      enrichImageBrains(
        summarizeRelations(resolveUidUrls(enriched), baseUrl),
        baseUrl,
      ),
    ),
    baseUrl,
    sessionId,
  );
}

/**
 * plone.restapi's TeaserBlockSerializer (serializer/blocks.py,
 * TeaserBlockSerializerBase), the one block serializer that refreshes a link
 * from its target on every read; every other block's link is served as stored.
 *
 * - A teaser with no `overwrite` key is an old one, served as stored with
 *   overwrite: true.
 * - `href` is read as a list (a string is wrapped into one) and href[0] is the
 *   target. ONE reference object fails there in Plone, `value[0]` on a dict
 *   (KeyError 0, a 503), so it fails here too rather than serving content
 *   Plone can't.
 * - The target's summary is merged into href[0], and unless `overwrite` is set
 *   its title/description/head_title replace the block's own.
 * - A link to a page this site doesn't have is cleared (href: []), unless it
 *   is an absolute http(s) URL.
 */
function serializeTeasers(node, baseUrl, sessionId) {
  if (Array.isArray(node)) return node.map((n) => serializeTeasers(n, baseUrl, sessionId));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = serializeTeasers(value, baseUrl, sessionId);
  }
  if (out['@type'] !== 'teaser' || !out.href) return out;
  if (!('overwrite' in out)) return { ...out, overwrite: true };

  let value = out.href;
  if (typeof value === 'string') value = [{ '@id': value }];
  if (!Array.isArray(value)) {
    throw new Error(
      `a teaser's href must be a list, as plone.restapi's teaser serializer reads href[0] ` +
        `(it fails with KeyError 0 on ${JSON.stringify(out.href)})`,
    );
  }
  const url = value[0]?.['@id'] ?? '';
  const target = teaserTargetOf(url, baseUrl, sessionId);
  if (target) {
    const summary = formatSearchItem(target, baseUrl);
    if (!out.overwrite) {
      for (const k of ['title', 'description', 'head_title']) {
        if (k in summary) out[k] = summary[k];
      }
    }
    out.href = [{ ...value[0], ...summary }, ...value.slice(1)];
  } else if (!url.startsWith('http')) {
    out.href = [];
  }
  return out;
}

/** The stored item a teaser's link names on this site, or null (url_to_brain). */
function teaserTargetOf(url, baseUrl, sessionId) {
  let urlPath = url;
  if (/^https?:\/\//.test(url)) {
    const parsed = new URL(url);
    if (parsed.origin !== new URL(baseUrl).origin) return null;
    urlPath = parsed.pathname;
  }
  urlPath = urlPath.replace(/\/$/, '') || '/';
  if (!urlPath.startsWith('/')) return null;
  if (sessionId && sessionDeletions[sessionId]?.has(urlPath)) return null;
  return rawContentForComponents(urlPath, sessionId) || null;
}

/**
 * collective.volto.formsupport's form serializer adds `validationSettings` to
 * every form block on read — the catalogue of settable validators the sidebar
 * builds its "Rule settings" widget from. It is regenerated on each GET, so it
 * is a property of the RESPONSE, not of what is stored, and a fixture that
 * carried one by hand would be testing its own copy instead of the contract.
 */
function addFormValidationSettings(node) {
  if (Array.isArray(node)) return node.map(addFormValidationSettings);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = addFormValidationSettings(value);
  }
  if (out['@type'] === 'form') {
    out.validationSettings = { ...VALIDATION_SETTINGS_CATALOGUE };
  }
  return out;
}

/**
 * Scan content directory and populate contentDirMap (recursively)
 * Content is loaded from disk on-demand, not cached
 */
function scanContentDir(contentDirPath, mount) {
  const { mountPath } = mount;
  if (!fs.existsSync(contentDirPath)) {
    console.log(`Content directory not found: ${contentDirPath}`);
    return;
  }

  console.log(`Scanning content from ${contentDirPath} mounted at ${mountPath}`);

  // Read __metadata__.json ordering if present (Plone distribution format)
  const metadataPath = path.join(contentDirPath, '__metadata__.json');
  if (fs.existsSync(metadataPath)) {
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
    if (metadata.ordering) {
      for (const [uid, position] of Object.entries(metadata.ordering)) {
        uidPositionMap[uid] = position;
      }
    }
  }

  const dirs = fs.readdirSync(contentDirPath, { withFileTypes: true });
  dirs.forEach((dir) => {
    // Support both real directories and symlinks to directories
    const fullDirPath = path.join(contentDirPath, dir.name);
    const isDir = dir.isDirectory() || (dir.isSymbolicLink() &&
      fs.statSync(fullDirPath).isDirectory());
    if (isDir) {
      const dataPath = path.join(fullDirPath, 'data.json');
      if (fs.existsSync(dataPath)) {
        const content = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
        // Use @id from content if it's a path, otherwise use directory name
        let contentPath = content['@id']?.startsWith('/') ? content['@id'] : '/' + (content.id || dir.name);

        // Handle distribution site root (plone_site_root dir or @id=/Plone)
        if (dir.name === 'plone_site_root' || contentPath === '/Plone') {
          contentPath = '/';
        }

        // Apply mount prefix (skip if @id already starts with mountPath)
        const urlPath = mountPath === '/' || contentPath.startsWith(mountPath)
          ? contentPath
          : mountPath + contentPath;

        // Only store the directory mapping, content loaded on-demand
        if (claimPath(urlPath, mount)) {
          contentDirMap[urlPath] = { dirPath: fullDirPath, dirName: dir.name, mount, uid: content.UID };
          // Track UID→path for resolveuid endpoint
          if (content.UID) {
            uidToPathMap[content.UID] = urlPath;
          }
          console.log(`Registered content: ${urlPath}`);
        }
      }
      // Always recurse into subdirectories to find nested content (e.g., templates/)
      scanContentDir(fullDirPath, mount);
    }
  });
}

/**
 * Generate site root content (not from disk)
 *
 * Expand-aware like every other read (enrichContent): named components expanded, the
 * rest @id stubs. It used to serialise generateComponents() whole, and that map holds
 * lazy thunks, which JSON.stringify silently drops — so the synthesised root was the one
 * page an expansion never answered, without anything saying so.
 */
function getSiteRoot(expandList = [], sessionId, expandParams = {}) {
  const baseUrl = `http://localhost:${PORT}`;
  return {
    '@id': baseUrl + '/',
    '@type': 'Plone Site',
    id: 'Plone',
    title: 'Plone Site',
    description: '',
    items: [],
    items_total: 0,
    is_folderish: true,
    blocks: {},
    blocks_layout: { items: [] },
    '@components': expandComponents(
      stubComponents(baseUrl),
      expandList,
      '/',
      baseUrl,
      sessionId,
      expandParams,
    ),
    can_manage_portlets: true,
    can_view: true,
    can_edit: true,
    can_delete: true,
    can_add: true,
    can_list_contents: true,
  };
}

/** A markdown tree is one with an index.md at its root; a distribution tree has
 *  plone_site_root/data.json instead. */
const isMarkdownMount = (mount) => fs.existsSync(path.join(mount.dirPath, 'index.md'));

/** The mount that serves a url path (the ContentSource for it), or undefined. */
const mountFor = (urlPath) => contentDirMap[urlPath]?.mount;

/**
 * Whether `mount` may serve `urlPath`, which it holds. Mounts at the same path
 * are layers: a site's own content over a starter it builds on, or a frontend's
 * fixtures over that starter. Where several hold a path, the one listed first
 * serves it, whatever their formats. Markdown loads after JSON, so a later
 * layer may have taken the path already: it gives it up here, uid and all, and
 * its item there is not served at all.
 */
function claimPath(urlPath, mount) {
  const held = contentDirMap[urlPath];
  if (!held || held.mount === mount) return true;
  if (CONTENT_MOUNTS.indexOf(held.mount) < CONTENT_MOUNTS.indexOf(mount)) return false;
  if (held.uid && uidToPathMap[held.uid] === urlPath) delete uidToPathMap[held.uid];
  markdownItems.delete(urlPath);
  markdownBlobs.delete(urlPath);
  return true;
}

/** (Re)load ONE markdown mount into the shared caches, then validate the tree.
 *  Synchronous (uses the held mdRuntime), so a miss or a watcher change can drive
 *  it. Additive, like the JSON rescan: it refreshes/adds items but a full restart
 *  is what clears deletions. */
function loadMarkdownMount(mount) {
  if (!mdRuntime) return;
  const { readTree } = mdRuntime;
  const { mountPath, dirPath } = mount;
  // Pass the mountPath as the link prefix so hand-authored .md cross-links resolve
  // to the served @ids (a /docs mount serves its tree under /docs, not at root).
  const prefix = mountPath === '/' ? '' : mountPath;
  // Markdown decodes from the page alone; what needs the frontend's schemas runs after.
  const { items, blobFiles, folderForm, order } = readTree(dirPath, { prefix, isFolderish: isFolderishType });
  const { resolveSchemaExamples, resolveLinkSummaries } = mdRuntime.fromSchemas;
  for (const page of items.values()) resolveSchemaExamples(page, { schemaFor: mdRuntime.schemaFor });
  // The text search finds each block by, where the markdown stores none: the
  // editor's save writes it, and a tree read from disk was never saved.
  if (contentSchemas) {
    for (const [p, page] of items) {
      // A value the export left out for being its schema's default, put back
      // as the editor saves it; then the search text, which reads the full block.
      const full = mdRuntime.fromSchemas.withSchemaDefaults(page, contentSchemas);
      items.set(p, mdRuntime.fromSchemas.withMissingSearchText(full, contentSchemas, { format: SEARCHABLE_TEXT_FORMAT }));
    }
  }
  const urlFor = (p) => (mountPath === '/' ? p : mountPath + (p === '/' ? '' : p));
  // The authored `order:` is a CURATED list (it may deliberately omit asset
  // folders like images/static). Keep it so a re-export writes it back verbatim
  // instead of regenerating a full order that pulls those folders into the nav.
  const serves = (p) => contentDirMap[urlFor(p)]?.mount === mount;
  for (const [p, item] of items) {
    const urlPath = urlFor(p);
    if (!claimPath(urlPath, mount)) continue;
    item['@id'] = urlPath;
    markdownItems.set(urlPath, item);
    // `folder` records the AUTHORED file form (X/index.md vs X.md) so a
    // re-export writes the source back in the same shape.
    contentDirMap[urlPath] = { dirPath, markdown: true, folder: folderForm && folderForm.has(p), mount, uid: item.UID };
    if (item.UID) {
      uidToPathMap[item.UID] = urlPath;
      if (item.getObjPositionInParent !== undefined) uidPositionMap[item.UID] = item.getObjPositionInParent;
    }
  }
  // A text link's item snapshot (data.item) is put back from the item it points
  // at, as a search returns it: the link editor's snapshot, which Markdown omits.
  // After the pages are registered: a search gives each its place in its folder.
  resolveLinkSummaries(items, { schemaFor: mdRuntime.schemaFor, prefix, catalogEntry: objectBrowserEntry });
  // A folder another layer serves keeps that layer's order, and its blobs.
  if (order) for (const [p, list] of order) if (serves(p)) markdownOrder.set(urlFor(p), list);
  for (const [p, file] of blobFiles) if (serves(p)) markdownBlobs.set(urlFor(p), file);
  console.log(`Registered ${items.size} markdown items from ${dirPath} at ${mountPath}`);
}

/**
 * Validate the site this mock SERVES — every mount, JSON and markdown, as one
 * content tree — with the same validator the deploy gate and the
 * `plone-content` CLI use. Returns the error list.
 *
 * Whole-site, not per-mount: a /docs page's link to '/' or a fixture's image in
 * another mount only resolves once every mount is in. Each item is checked as
 * served (after mountInternalRefs), keyed by the path the mock serves it at.
 * Mounts that are exportimport trees (have __metadata__.json) also get the
 * export-shape check, since they are what gets imported into a real Plone.
 */
async function validateServedContent() {
  // ALLOW_MISSING_BLOBS=true: a blob whose bytes are not on disk is a warning,
  // not an error — what `plone-content --allow-missing-blobs` does. For a pull
  // request whose content references a file CI makes only after the merge (a
  // recorded clip, say). Every other problem is still fatal.
  const allowMissingBlobs = process.env.ALLOW_MISSING_BLOBS === 'true';
  const errors = [];
  const warnings = [];
  const keep = (result) => {
    errors.push(...result.errors);
    warnings.push(...(result.warnings || []));
  };
  for (const { dirPath } of CONTENT_MOUNTS) {
    if (!isMarkdownMount({ dirPath }) && fs.existsSync(path.join(dirPath, '__metadata__.json'))) {
      keep(validate(dirPath, { allowMissingBlobs }));
    }
  }
  const paths = new Set([...markdownItems.keys(), ...Object.keys(contentDirMap)]);
  const source = [...paths].map((urlPath) => {
    const data = loadRawContentFromDisk(urlPath);
    if (data == null) throw new Error(`content-check: ${urlPath} is registered but has no content`);
    return { rel: urlPath, data: { ...data, '@id': urlPath } };
  });
  keep(checkContent(source, { schemas: contentSchemas, allowMissingBlobs }));
  if (SITE_TYPES) keep(checkContentTypes(source, SITE_TYPES));
  // What the editor's save refuses (a required field left empty, a value its widget
  // doesn't write, a block its region doesn't allow): content the editor couldn't
  // save is no example of anything. Field values are checked by Volto's own
  // validators, built from its source (`pnpm build:volto-validation`); a mock
  // without them still checks placement and says, as a warning, that field values
  // weren't checked.
  if (contentSchemas) {
    keep(await checkEditorRules(source, contentSchemas, { exemptSlots: CONTENT_EXEMPT_SLOTS }));
  }
  for (const m of warnings) console.warn(`[content-check] warning: ${m.trim()}`);
  return errors.map((m) => m.trim());
}

/**
 * The block schemas the served content is checked against, from CONTENT_SCHEMAS:
 * the module the frontend's config loads (`.mjs`/`.js`, default export) or a
 * `.json` file, shaped `{ blockType: { blockSchema, schemaEnhancer? } }`. They
 * judge every mount -- each field's value against its widget, every stored field
 * against what the block declares -- decode markdown mounts (a `codeExample`
 * that shows a schema, link summaries) and check what @export writes. Without
 * them the content gets only the structural checks. Loaded at startup, before
 * the served content is validated.
 */
let contentSchemas = null;
async function loadContentSchemas() {
  if (!CONTENT_SCHEMAS) return;
  contentSchemas = await loadSchemas(CONTENT_SCHEMAS);
}

function reportContentErrors(errors) {
  console.error(`[content-check] ${errors.length} problem(s) in the served content:`);
  for (const m of errors) console.error(`  ${m}`);
}

/** Startup: invalid content is fatal — tests must not run against a site that
 *  would not import, or that links to nothing. There is no way out: content a
 *  test needs broken is created at runtime (session content), never served. */
async function assertServedContentValid() {
  const errors = await validateServedContent();
  if (errors.length) {
    reportContentErrors(errors);
    throw new Error(`${errors.length} content problem(s) — fix the content (listed above)`);
  }
}

/** A reload (watcher or cache miss) only reports: one bad edit mid-session
 *  should not take the dev server down. The next start is the gate. */
async function reportServedContentProblems() {
  const errors = await validateServedContent();
  if (errors.length) reportContentErrors(errors);
}

/** Reload one mount, format-agnostically -- the ContentSource.reload() seam that
 *  both the watcher and the cache-miss path call, so neither is JSON-specific. */
function reloadMount(mount) {
  if (isMarkdownMount(mount)) { loadMarkdownMount(mount); storeMarkdownLinksByUid(); return; }
  if (mount.mountPath !== '/' && fs.existsSync(path.join(mount.dirPath, 'data.json'))) {
    contentDirMap[mount.mountPath] = { dirPath: mount.dirPath, dirName: path.basename(mount.dirPath), mount };
  }
  scanContentDir(mount.dirPath, mount);
}

/** Import the ESM loaders once, hold them, and load every markdown mount. */
/**
 * The prototype engine, imported the first time `/@export` asks for markdown.
 *
 * LAZY on purpose. This pulls in the whole markdown toolchain — unified, the
 * remark plugins, yaml — and those are dependencies of THIS repo, not of the
 * frontends that vendor it and run this mock server against their own install.
 * Importing it at startup meant a consumer whose tests never touch markdown
 * still died on ERR_MODULE_NOT_FOUND before serving a single request, and the
 * failure looked like "the mock API would not start", not like a missing
 * dependency of a feature they do not use.
 */
async function getEngine() {
  if (!engine) {
    const { emitPage, parsePrototypes } = await import('@inka/blockmd/prototype-mapping.mjs');
    const { withoutDefaultSearchText, withoutSchemaDefaults, statedDefaults, withoutLinkSummaries } = await import('./from-schemas.js');
    engine = { emitPage, parsePrototypes, withoutDefaultSearchText, withoutSchemaDefaults, statedDefaults, withoutLinkSummaries };
  }
  return engine;
}

/**
 * Which content types this mock site makes folderish, as Plone does: with
 * plone.volto a Document, Event or News Item is folderish whether or not it
 * holds anything (checked against a live Plone 6.2 + plone.volto: Document,
 * Event, News Item true; Link, Image false); a file-like or link item is not.
 * The mock stands in for the site, so it says; the markdown mount asks.
 */
const NOT_FOLDERISH_TYPES = new Set(['Image', 'File', 'Link', 'Collection']);
const isFolderishType = (type) => !NOT_FOLDERISH_TYPES.has(type);

/**
 * Every link in the Markdown mounts' pages stored by the uid of the item it
 * points at, exactly as the JSON export stores one (links-by-uid.js) -- a
 * Markdown mount IS decoded through that conversion and then served as JSON
 * content, so what it serves has to be the same shape.
 *
 * Plone holds a link an editor saved as `resolveuid/<uid>`, and its serializer
 * answers with the item's URL; serving the authored path instead handed every
 * frontend a shape production stopped sending when the export moved to uids,
 * so a frontend that fails to flatten the URL rendered a link to the API and
 * no test against this mock could see it.
 *
 * Runs once every mount is registered, so a link from one mount to another
 * finds its item. Re-running is harmless: a uid is no longer a path.
 */
function storeMarkdownLinksByUid() {
  const uidOf = (sitePath) => contentDirMap[sitePath]?.uid;
  for (const [urlPath, item] of markdownItems) {
    if (!item.blocks) continue;
    markdownItems.set(urlPath, { ...item, blocks: linksByUid(item.blocks, uidOf) });
  }
}

async function initMarkdownMounts() {
  const mounts = CONTENT_MOUNTS.filter(isMarkdownMount);
  if (!mounts.length) return;
  const { readTree } = await import('@inka/blockmd/markdown-mount.mjs');
  mdRuntime = {
    readTree,
    fromSchemas: await import('./from-schemas.js'),
    schemaFor: (type) => contentSchemas?.[type]?.blockSchema ?? null,
  };
  for (const mount of mounts) loadMarkdownMount(mount);
  storeMarkdownLinksByUid();
}

// Scan content directories on startup (content loaded on-demand)
function initContentDirMap() {
  CONTENT_MOUNTS.forEach((mount) => {
    const { mountPath, dirPath } = mount;
    // A markdown mount is loaded from its index.md tree by initMarkdownMounts and
    // must NOT be JSON-scanned: scanContentDir walks for data.json dirs and would
    // pick up any nested distribution tree (e.g. docs/content/, the generated
    // deploy artifact that lives inside the docs source dir), double-registering
    // content the markdown `exclude:` manifest deliberately skips.
    if (isMarkdownMount({ dirPath })) return;
    // Register the mount point itself if it has a root data.json (e.g., /_test_data folder page).
    // The '/' mount is handled via plone_site_root inside scanContentDir.
    if (mountPath !== '/') {
      const rootDataPath = path.join(dirPath, 'data.json');
      if (fs.existsSync(rootDataPath)) {
        contentDirMap[mountPath] = { dirPath, dirName: path.basename(dirPath), mount };
        console.log(`Registered content: ${mountPath}`);
      }
    }
    scanContentDir(dirPath, mount);
  });
  console.log(`Registered ${Object.keys(contentDirMap).length} content paths`);
}

// A request never rescans the content tree. It used to, locally: on every miss
// (a uid, an image) and on every depth-less search, a synchronous scanContentDir
// over every mount. A frontend's test run rescanned thousands of times; each held
// the event loop, and when it let go Node ran its timers before reading sockets,
// so a keep-alive connection that had timed out meanwhile was closed with a
// request already sent down it (ECONNRESET), failing the page being rendered.
// Content added after startup is the watcher's job (setupContentWatchers): it
// reloads when the tree CHANGES. See mock-no-rescan.test.js.

// Initialize on startup
initContentDirMap();
// Markdown mounts need a dynamic import, so loading them is async. Anything
// that serves requests must await `ready` first, or the first request can
// arrive before the tree is in memory.
ready = loadContentSchemas().then(initMarkdownMounts).then(assertServedContentValid);

// Watch content mounts for additions/deletions/modifications and rebuild
// contentDirMap. node --watch only restarts the JS process on .js edits —
// new fixture directories aren't reliably detected, so listings and other
// catalog queries would miss fresh content until restart. fs.watch with
// recursive:true covers macOS + Windows; Linux falls back to no-op (tests
// fixtures only see live additions during local dev, not CI).
function setupContentWatchers() {
  const debounceMs = 100;
  let timer = null;
  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      // Reload every mount through the format-agnostic seam -- markdown trees
      // reload and re-validate too, not just the JSON contentDirMap.
      for (const mount of CONTENT_MOUNTS) reloadMount(mount);
      // Reported, not fatal, mid-session; a failure of the check itself is shown too.
      reportServedContentProblems().catch((err) => console.error(`[content-check] ${err.stack}`));
    }, debounceMs);
  };
  for (const { dirPath } of CONTENT_MOUNTS) {
    if (!fs.existsSync(dirPath)) continue;
    try {
      fs.watch(dirPath, { recursive: true, persistent: false }, onChange);
      console.log(`Watching content dir: ${dirPath}`);
    } catch (err) {
      // Linux doesn't support recursive — let it throw so the missing
      // support is visible rather than silently degrading.
      throw err;
    }
  }
}
// Live reload is a LOCAL-DEV convenience: edit a fixture, see it served without a
// restart. In CI the fixtures are checked-out source that nothing edits mid-run,
// so the watch has no value — and it actively hurts: ANY write under the content
// dir fires the watcher, and one change re-runs scanContentDir over the WHOLE
// tree, re-logging every mount (~260 lines per change), flooding the CI log into
// the tens of thousands of lines and slowing the suite. No spec writes a disk
// fixture and expects a reload, so don't watch in CI.
if (!process.env.CI) setupContentWatchers();

/**
 * Get content for a path
 * Checks: session uploads -> disk content -> generated site root
 * @param {string} urlPath - Content path
 * @param {string} sessionId - Session ID for session-specific uploads
 */
function getContent(urlPath, sessionId, expandList = [], expandParams = {}) {
  // A path deleted in this session is gone for this session, even if disk
  // content still backs it.
  if (sessionId && sessionDeletions[sessionId]?.has(urlPath)) {
    return null;
  }
  // Check session-specific storage first (for content created in this session).
  if (sessionId && sessionContent[sessionId]) {
    const store = sessionContent[sessionId];
    let stored = store[urlPath];
    // A reader may address session-created content under a prefix mount (test
    // fixtures mounted at /_test_data, say) even though it was created under a
    // bare path (e.g. the admin's templatesPath "/templates/x" while the frontend
    // fetches "/_test_data/templates/x"). Un-prefix a missed path by the mount it
    // falls under, so created content is served in-session either way. Strip
    // ONLY (never add a prefix) so this can't shadow bare disk content.
    if (!stored) {
      const mount = prefixMountOf(urlPath);
      if (mount) stored = store[urlPath.slice(mount.length) || '/'];
    }
    if (stored) {
      // Session content may be stored raw (POST handlers) or already-enriched
      // (legacy callers that built full responses inline). Re-enrich
      // unconditionally so the read-time @components reflect the current
      // request's ?expand= choices, like Plone does.
      const baseUrl = `http://localhost:${PORT}`;
      return enrichContent(stored, urlPath, baseUrl, expandList, sessionId, expandParams);
    }
  }

  // Try disk first (distribution content may have a site root). The SESSION
  // still goes with it: the page may be untouched while a sibling was renamed
  // or hidden, and the menu on this page has to show that.
  const diskContent = loadContentFromDisk(urlPath, expandList, sessionId, expandParams);
  if (diskContent) return diskContent;

  const assets = assetsFolder(urlPath, sessionId);
  if (assets) {
    return enrichContent(assets, urlPath, `http://localhost:${PORT}`, expandList, sessionId, expandParams);
  }

  // Fall back to generated site root
  if (urlPath === '/') {
    return getSiteRoot(expandList, sessionId, expandParams);
  }

  return null;
}

/**
 * POST /@login-renew
 * Renew/validate existing JWT token - generates fresh token each time
 */
app.post('/@login-renew', (req, res) => {
  if (process.env.DEBUG) {
    console.log('Token renewal requested');
  }

  // A fresh token for the user the old one is for, in the same session (see
  // migrateSession), as Plone renews it; without one, Plone refuses.
  const previous = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = previous ? tokenSubject(previous) : null;
  if (!user) {
    return res.status(401).json({ error: { type: 'Unauthorized', message: 'No valid token to renew.' } });
  }
  const renewed = mintToken(user);
  migrateSession(previous, renewed);
  res.json({
    token: renewed,
    user: {
      '@id': `${API_ORIGIN}/@users/${user}`,
      id: user,
      fullname: user === 'admin' ? 'Admin User' : user,
      email: `${user}@example.com`,
      roles: ['Manager', 'Authenticated'],
    },
  });
});

/**
 * GET /@login
 * The site's login options, beside the login form (plone.restapi lists them
 * from ILoginProviders). This site has a demo editor, as plone.demoeditor
 * offers it: a sign-in with no password (POST @login-demo).
 */
app.get('/@login', (req, res) => {
  res.json({
    options: [{
      id: 'demo',
      plugin: 'demo',
      title: 'Try it as a demo editor',
      url: `${req.protocol}://${req.get('host')}/@login-demo`,
    }],
  });
});

/**
 * POST /@login-demo
 * Sign in as the demo editor, with no password (plone.demoeditor).
 */
app.post('/@login-demo', (req, res) => {
  res.json({ token: mintToken('demo') });
});

/**
 * POST /@login
 * Authenticate and return JWT token with user info - generates fresh token each time
 */
app.post('/@login', (req, res) => {
  const { login, password } = jsonBody(req);

  if (process.env.DEBUG) {
    console.log(`Login attempt - username: ${login}, password: ${password ? '***' : 'missing'}`);
  }

  if (login && password) {
    // Generate fresh token with new expiration
    const token = mintToken(login);
    // A login that succeeds means the CMS HAS this account, so @users has to
    // agree: it answers 404 for an id it does not know, and every test that logs
    // in under its own name would otherwise be unable to identify itself. This
    // mock accepts any credentials by design; registering the account keeps the
    // two endpoints telling the same story.
    const response = { token, user: userRecord(login) };

    if (process.env.DEBUG) {
      console.log(`Login successful, returning token: ${token.substring(0, 20)}...`);
      console.log(`Response body:`, JSON.stringify(response));
    }

    res.json(response);
  } else {
    if (process.env.DEBUG) {
      console.log(`Login failed - missing credentials`);
    }

    res.status(401).json({
      error: {
        type: 'Invalid',
        message: 'Login and password required',
      },
    });
  }
});

/**
 * POST /@logout
 * Logout and invalidate the session (mock - always succeeds)
 */
app.post('/@logout', (req, res) => {
  if (process.env.DEBUG) {
    console.log('Logout requested');
  }
  // Return 204 No Content on successful logout (Plone behavior)
  res.status(204).send();
});

/**
 * POST /:target/@move — relocate content into this container.
 *
 * plone.restapi posts to the TARGET folder with the source in the body. The
 * mock keeps disk content immutable and shared, so a move is recorded as a
 * session relocation: the subtree reads from its new path and 404s at the old
 * one, for the calling session only.
 */
app.post('{/*path}/@move', (req, res) => {
  const targetPath = req.path.replace('/@move', '') || '/';
  const sessionId = getSessionId(req);
  const sources = normaliseSources(jsonBody(req).source);
  if (sources.length === 0) {
    return res.status(400).json({
      error: { type: 'BadRequest', message: '@move requires a source' },
    });
  }

  const results = [];
  for (const sourcePath of sources) {
  const source = getContent(sourcePath, sessionId);
  if (!source) {
    return res.status(404).json({
      error: { type: 'NotFound', message: `No such resource: ${sourcePath}` },
    });
  }
  if (targetPath === sourcePath || targetPath.startsWith(`${sourcePath}/`)) {
    return res.status(400).json({
      error: {
        type: 'BadRequest',
        message: 'Cannot move a document inside itself',
      },
    });
  }

  const id = sourcePath.split('/').filter(Boolean).pop();
  const destPath = `${targetPath === '/' ? '' : targetPath}/${id}`;

  // Relocate the whole subtree: every descendant path moves with its parent,
  // exactly as a real move does. Anything else silently orphans children.
  const everyPath = new Set([
    ...Object.keys(contentDirMap),
    ...Object.keys(sessionContent[sessionId] || {}),
  ]);
  for (const p of everyPath) {
    if (p !== sourcePath && !p.startsWith(`${sourcePath}/`)) continue;
    const moved = getContent(p, sessionId);
    if (!moved) continue;
    const suffix = p.slice(sourcePath.length);
    const raw = JSON.parse(JSON.stringify(moved));
    delete raw['@components'];
    // plone.app.multilingual's createdEvent runs on a move too: the item, and
    // all it holds, takes the language of the folder it lands in.
    if (isMultilingual(sessionId)) raw.language = languageForNewItemIn(targetPath, sessionId);
    setSessionContent(sessionId, `${destPath}${suffix}`, raw);
    if (!sessionDeletions[sessionId]) sessionDeletions[sessionId] = new Set();
    sessionDeletions[sessionId].add(p);
    if (raw.UID) uidToPathMap[raw.UID] = `${destPath}${suffix}`;
  }

  // Absolute URLs, as plone.restapi's copymove formats them from
  // absolute_url(). Bare paths here meant the adapter's URL handling was never
  // exercised against the shape a real Plone answers with.
  results.push({
    source: `http://localhost:${PORT}${sourcePath}`,
    target: `http://localhost:${PORT}${destPath}`,
  });
  }

  return res.json(results);
});

/**
 * POST /:parent/@order — reorder a child within its container.
 */
/**
 * POST /:target/@copy — duplicate content into this container.
 *
 * Same shape as @move, but the source stays put and the copy gets a fresh UID
 * so it is a genuinely distinct document rather than a second path onto one.
 */
let copyCount = 0;
app.post('{/*path}/@copy', (req, res) => {
  const targetPath = req.path.replace('/@copy', '') || '/';
  const sessionId = getSessionId(req);
  const sources = normaliseSources(jsonBody(req).source);
  if (sources.length === 0) {
    return res.status(400).json({
      error: { type: 'BadRequest', message: '@copy requires a source' },
    });
  }
  const sourcePath = sources[0];
  const source = getContent(sourcePath, sessionId);
  if (!source) {
    return res.status(404).json({
      error: { type: 'NotFound', message: `No such resource: ${sourcePath}` },
    });
  }
  // As Plone pastes: an id already taken in the folder becomes copy_of_<id>,
  // then copy2_of_<id>…, so a copy never lands on the original.
  const taken = new Set(allContentPaths(sessionId));
  const sourceId = sourcePath.split('/').filter(Boolean).pop();
  const inTarget = (id) => `${targetPath === '/' ? '' : targetPath}/${id}`;
  let id = sourceId;
  for (let n = 1; taken.has(inTarget(id)); n += 1) {
    id = n === 1 ? `copy_of_${sourceId}` : `copy${n}_of_${sourceId}`;
  }
  const destPath = inTarget(id);
  // What the item holds is copied with it, each a distinct object.
  const subtree = [...taken].filter((p) => p === sourcePath || p.startsWith(`${sourcePath}/`));
  for (const from of subtree) {
    const item = from === sourcePath ? source : getContent(from, sessionId);
    if (!item) continue;
    const to = `${destPath}${from.slice(sourcePath.length)}`;
    const raw = JSON.parse(JSON.stringify(item));
    delete raw['@components'];
    if (from === sourcePath) raw.id = id;
    // A copy is added to its folder, so it takes the folder's language.
    if (isMultilingual(sessionId)) raw.language = languageForNewItemIn(targetPath, sessionId);
    copyCount += 1;
    raw.UID = `${raw.UID || raw.id}-copy-${copyCount}`;
    setSessionContent(sessionId, to, raw);
    uidToPathMap[raw.UID] = to;
  }
  return res.json([{ source: sourcePath, target: destPath }]);
});

/**
 * POST /:parent/@order — 404, because plone.restapi has no such endpoint.
 *
 * It was implemented here, and only here. Ordering in Plone is a PATCH on the
 * container carrying `ordering` (its OrderingMixin); this route was invented by
 * an earlier version of this mock, an adapter was written against the invention
 * in the same commit, and its contract suite went green — a contract proves the
 * adapter and the mock AGREE, and when one author writes both halves from one
 * assumption, agreement is a tautology. It passed for two weeks while every
 * reorder against a real Plone 404'd.
 *
 * Named rather than left to Express's catch-all, so the next caller is told
 * where to go instead of guessing at a bare 404.
 */
app.post('{/*path}/@order', (req, res) =>
  res.status(404).json({
    error: {
      type: 'NotFound',
      message:
        'plone.restapi has no @order endpoint. Reorder with PATCH on the ' +
        'container: {"ordering": {"obj_id": "<id>", "delta": "top"|"bottom"|<int>}}',
    },
  }),
);

/**
 * DELETE /:path (content removal)
 *
 * Drops session-created content outright and tombstones disk-backed content
 * so it reads as gone for the calling session. Plone answers 204 with no body.
 */
app.delete('/{*path}', (req, res, next) => {
  // Special endpoints (e.g. */@lock) have their own handlers.
  if (req.path.startsWith('/@') || req.path.includes('/@')) {
    return next();
  }

  const sessionId = getSessionId(req);
  const urlPath = req.path.replace(/\/$/, '') || '/';

  if (getContent(urlPath, sessionId) === null) {
    return res.status(404).json({
      error: { type: 'NotFound', message: `No such resource: ${urlPath}` },
    });
  }

  if (!sessionDeletions[sessionId]) {
    sessionDeletions[sessionId] = new Set();
  }
  // An item in the assets folders goes from every language's at once.
  for (const itemPath of assetsMirrorPaths(urlPath, sessionId)) {
    if (sessionContent[sessionId]) {
      delete sessionContent[sessionId][itemPath];
    }
    sessionDeletions[sessionId].add(itemPath);
  }

  return res.status(204).send();
});

/**
 * POST /:path (content creation)
 * Create new content (e.g., Image upload)
 * Used by ImageWidget for file uploads
 */
// The plone.exportimport siblings that ride alongside a content tree.
/** Where a mount keeps its site's own files (principals.json, portlets.json,
 *  …): a Markdown tree in its own folder, beside its index.md, as it keeps its
 *  redirects (readRedirects); an exportimport tree beside its content folder,
 *  as plone.exportimport lays them out. */
const siblingsDirOf = (mount) => (isMarkdownMount(mount) ? mount.dirPath : path.join(mount.dirPath, '..'));
const DISTRIBUTION_SIBLINGS = ['discussions.json', 'portlets.json', 'principals.json',
                               'redirects.json', 'relations.json', 'translations.json'];
// A blob rides in one of these two fields on Image/File content.
const BLOB_FIELDS = ['image', 'file'];
// Minimal, importer-valid siblings for a mount that ships none of its own.
const SIBLING_DEFAULTS = {
  'discussions.json': {}, 'portlets.json': [], 'principals.json': { groups: [], users: [] },
  'redirects.json': {}, 'relations.json': [], 'translations.json': [],
};

/**
 * Emit a plone.exportimport distribution at `dest/content` from IN-MEMORY items
 * — the served content shape, not disk. This is the only correct source: a
 * markdown mount has no exportimport tree on disk (it is decoded into memory at
 * load), and a mount's on-disk folder layout is not the served layout. Each
 * item's own data.json is written verbatim (its blob_path is already valid for
 * its mount, be it UID-keyed from JSON or tree-relative from markdown — the
 * format only requires blob_path to appear in _blob_files_ with its bytes
 * present, which this keeps true either way); blob bytes are copied in from
 * wherever they live via `blobSourceOf`.
 *
 * @param {string} dest                       staging dir (content/ is (re)created)
 * @param {Array<{urlPath, data}>} items       served items, data = data.json shape
 * @param {(uid:string)=>number|undefined} opts.positionOf  getObjPositionInParent, for ordering
 * @param {(urlPath,field,blobPath)=>string} opts.blobSourceOf  abs source file for a blob's bytes
 * @param {string[]} [opts.siblingsFrom]       dirs to copy the 6 siblings from (first that has each wins)
 * @param {Object<string,string>} [opts.redirects]  redirects.json to write (physical paths) instead of copying one
 * @returns the written __metadata__
 */
function writeDistribution(dest, items, { positionOf = () => undefined, blobSourceOf, siblingsFrom = [], allowMissingBlobs = false, redirects } = {}) {
  const destContent = path.join(dest, 'content');
  fs.rmSync(destContent, { recursive: true, force: true });
  fs.mkdirSync(destContent, { recursive: true });

  const dirKeyFor = (urlPath) => (urlPath === '/' ? 'plone_site_root' : urlPath.replace(/^\/+/, ''));
  const dataFiles = [];
  const blobFiles = new Set();
  const localRoles = {};
  const ordering = {};

  for (const { urlPath, data } of items) {
    const dirKey = dirKeyFor(urlPath);
    const itemDir = path.join(destContent, dirKey);
    fs.mkdirSync(itemDir, { recursive: true });

    // Blobs are normalised to the canonical exportimport layout,
    // `<item dir>/<field>/<filename>`. A mount's own blob_path can't be trusted
    // to be safe here: a markdown standalone Image is served at, say,
    // `/images/p.jpg` with blob_path `images/p.jpg`, so its data.json dir and its
    // blob file would claim the very same path. Placing the blob under a field
    // subfolder (as Plone does) removes that collision and unifies both mount
    // kinds. `data` may be a shared cache object, so rewrite a shallow copy.
    const out = { ...data };
    for (const field of BLOB_FIELDS) {
      const blobPath = data[field] && data[field].blob_path;
      if (!blobPath) continue;
      const src = blobSourceOf(urlPath, field, blobPath);
      if (!src || !fs.existsSync(src)) {
        // Generated doc assets (screenshots, demo video) are git-ignored and
        // regenerated at deploy time. A deploy MUST have them (default: throw),
        // but a structure-only check on a fresh checkout has not; there, skip
        // the bytes-less blob with a warning rather than fail the export.
        if (allowMissingBlobs) {
          console.warn(`${urlPath}: no bytes for ${field}.blob_path "${blobPath}" (looked at ${src}) — skipping (allowMissingBlobs)`);
          continue;
        }
        throw new Error(`${urlPath}: no bytes for ${field}.blob_path "${blobPath}" (looked at ${src})`);
      }
      const filename = (data[field].filename) || path.basename(blobPath);
      const canonical = `${dirKey}/${field}/${filename}`;
      const destBlob = path.join(destContent, canonical);
      fs.mkdirSync(path.dirname(destBlob), { recursive: true });
      fs.copyFileSync(src, destBlob);
      blobFiles.add(canonical);
      out[field] = { ...data[field], blob_path: canonical };
    }

    fs.writeFileSync(path.join(itemDir, 'data.json'), JSON.stringify(out, null, 2) + '\n');
    dataFiles.push(`${dirKey}/data.json`);
    if (data.UID) {
      // local_roles is constant in this content set; every item is Owner-admin.
      localRoles[data.UID] = { local_roles: { admin: ['Owner'] } };
      const pos = positionOf(data.UID);
      if (pos !== undefined) ordering[data.UID] = pos;
    }
  }

  // Parents before children (plone_site_root first) so the importer can attach
  // each item to an already-created parent.
  const depthOf = (rel) => (rel.startsWith('plone_site_root/') ? 0 : rel.split('/').length);
  dataFiles.sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));

  for (const sib of DISTRIBUTION_SIBLINGS) {
    if (sib === 'redirects.json' && redirects) {
      fs.writeFileSync(path.join(dest, sib), JSON.stringify(redirects, null, 2) + '\n');
      continue;
    }
    const from = siblingsFrom.map((d) => path.join(d, sib)).find((p) => fs.existsSync(p));
    if (from) fs.copyFileSync(from, path.join(dest, sib));
    else fs.writeFileSync(path.join(dest, sib), JSON.stringify(SIBLING_DEFAULTS[sib], null, 2) + '\n');
  }

  const meta = {
    __version__: '1.0.0',
    _data_files_: dataFiles,
    _blob_files_: [...blobFiles].sort(),
    default_page: {},
    local_roles: localRoles,
    ordering,
    relations: [],
  };
  fs.writeFileSync(path.join(destContent, '__metadata__.json'), JSON.stringify(meta, null, 2) + '\n');
  return meta;
}

/**
 * Gather every served content item from memory (JSON items read through their
 * cache, markdown items straight from the decoded cache — `loadRawContentFromDisk`
 * unifies both) and emit them as one distribution via `writeDistribution`. Blob
 * bytes come from `markdownBlobs` for a markdown item, else from the owning JSON
 * mount's dir (its blob_path is relative to that content root). Returns the
 * written __metadata__, or null when there is no content to export.
 */
/**
 * Every exportable mount's redirects, as plone.exportimport writes them:
 * PHYSICAL paths under `sitePath` ("/Plone"), the site's path in the Zope root.
 * The importer stores each pair as is, keyed by physical path, so a
 * site-relative pair would be stored where no request looks. Throws an
 * ExportRequestError when there are redirects and no usable `sitePath`.
 */
class ExportRequestError extends Error {}
function exportRedirects(mounts, sitePath) {
  const pairs = [];
  for (const mount of mounts) {
    for (const [from, to] of readRedirects(mount)) {
      const prefixed = (p) => (mount.mountPath === '/' ? p : mount.mountPath + (p === '/' ? '' : p));
      pairs.push([prefixed(from), prefixed(to)]);
    }
  }
  if (!pairs.length) return {};
  if (typeof sitePath !== 'string' || !/^\/[^/]+(\/[^/]+)*$/.test(sitePath)) {
    throw new ExportRequestError(
      `the content has ${pairs.length} redirect(s); pass sitePath (the site's physical path, e.g. "/Plone") ` +
      `so redirects.json holds the physical paths Plone stores them by (got ${JSON.stringify(sitePath)})`,
    );
  }
  const physical = (p) => (p === '/' ? sitePath : sitePath + p);
  return Object.fromEntries(pairs.map(([from, to]) => [physical(from), physical(to)]));
}

/**
 * The item a link names, for a step that has to read the target: a page holds
 * its links by uid (`storeMarkdownLinksByUid`), as Plone does, so a plain path
 * lookup finds nothing. A path is still accepted -- JSON content may hold one.
 */
const linkTarget = (id) => loadRawContentFromDisk(linkByPath(id, (uid) => uidToPathMap[uid]));

function buildDistributionFromMemory(dest, { allowMissingBlobs = false, sitePath } = {}) {
  // Only genuine content-source mounts are exportable: a plone.exportimport tree
  // (has __metadata__.json) or a markdown tree (has index.md). A loose fixture
  // mount like /_test_data is neither — it holds intentionally-malformed test
  // pages and must never end up in a deploy tar. Each path is exported from the
  // mount that serves it.
  const exportable = (m) => isMarkdownMount(m) || fs.existsSync(path.join(m.dirPath, '__metadata__.json'));

  // A page read from Markdown is served with each link's summary of its target
  // put back, from the mock's own catalogue (resolveLinkSummaries); that
  // fill-in, mock values and all, is not the content's. The export ships the
  // link as the Markdown gave it, and a summary the Markdown gives is kept.
  const asWritten = (urlPath, data) => (markdownItems.has(urlPath)
    ? mdRuntime.fromSchemas.withoutLinkSummaries(data, {
      schemaFor: mdRuntime.schemaFor,
      targetOf: linkTarget,
      catalogEntry: objectBrowserEntry,
    })
    : data);
  const items = [];
  for (const urlPath of Object.keys(contentDirMap)) {
    const owner = mountFor(urlPath);
    if (!owner || !exportable(owner)) continue;
    const data = loadRawContentFromDisk(urlPath);
    if (data) items.push({ urlPath, data: asWritten(urlPath, data) });
  }
  if (!items.length) return null;
  // Each link to an item in the export stored by the item's uid, as Plone
  // stores a link an editor saves: its import keeps blocks as they are
  // (links-by-uid.js).
  const uidByPath = new Map(items.filter(({ data }) => data.UID).map(({ urlPath, data }) => [urlPath, data.UID]));
  for (const item of items) {
    if (item.data.blocks) item.data = { ...item.data, blocks: linksByUid(item.data.blocks, (p) => uidByPath.get(p)) };
  }

  const blobSourceOf = (urlPath, _field, blobPath) => {
    if (markdownBlobs.has(urlPath)) return markdownBlobs.get(urlPath);
    const mount = mountFor(urlPath);
    return mount ? path.join(mount.dirPath, blobPath) : null;
  };
  // Siblings come from any JSON mount that carries them (one level up from its
  // content dir); a pure-markdown deploy falls back to the defaults.
  const siblingsFrom = CONTENT_MOUNTS
    .map(siblingsDirOf)
    .filter((d) => DISTRIBUTION_SIBLINGS.some((s) => fs.existsSync(path.join(d, s))));

  return writeDistribution(dest, items, {
    positionOf: (uid) => uidPositionMap[uid],
    blobSourceOf,
    siblingsFrom,
    allowMissingBlobs,
    redirects: exportRedirects(CONTENT_MOUNTS.filter(exportable), sitePath),
  });
}

/**
 * Export the whole content tree (mock-API extra feature). The real Plone
 * Mirrors plone.exportimport's real `@export` REST service (Plone 6.2+): it
 * answers with a ZIP (`application/zip`) of the exportimport tree — data.json +
 * __metadata__.json + siblings + blob files — so `format: 'json'` (the default,
 * and the only shape real Plone offers) responds the same way: a deployable
 * distribution, byte-for-byte importable, emitted from the IN-MEMORY served
 * content across every content-source mount (JSON or markdown alike, since
 * markdown mounts have no exportimport tree on disk), and validated before it
 * ships.
 * `format: 'markdown'` is OUR extension on top: it runs each block-bearing item
 * through the prototype engine and returns the same ZIP container holding the
 * markdown trees instead of exportimport JSON; the CALLER supplies the
 * prototypes in the body (`{ matched, tagged }` declaration text) so the mock
 * API needs no format config of its own.
 *   POST /@export  { format: 'json'|'markdown', prototypes?: { matched, tagged }, sitePath? }
 *     sitePath: the site's physical path ("/Plone"), required for json when
 *     the content has redirects — redirects.json holds physical paths.
 *     json     -> application/zip  (export.zip: content/**, siblings)
 *     markdown -> application/zip  (export-markdown.zip: docs/**, site/** trees)
 */
// Express 4 doesn't catch a rejected handler: an error in an export would leave the
// request hanging, so it is passed on, and answered as an error.
app.post('/@export', (req, res, next) => exportContent(req, res).catch(next));

async function exportContent(req, res) {
  await ready;
  const { format = 'json', prototypes = {}, allowMissingBlobs = false, sitePath } = jsonBody(req);

  if (format === 'markdown') {
    const { emitPage, parsePrototypes, withoutDefaultSearchText, withoutSchemaDefaults, statedDefaults, withoutLinkSummaries } = await getEngine();
    const YAML = (await import('yaml')).default;
    const { SERVER_STATE } = await import('./server-state.js');
    const { BLOB_FIELD, blobDefaults, PLONE_ADDRESS_FIELDS } = await import('@inka/blockmd/markdown-mount.mjs');

    // The CALLER supplies the readability rules; this endpoint writes each page
    // as a WHOLE, self-contained file — frontmatter (page meta + assignments +
    // the rules that page used) + a clean body — so "export the site and put it
    // back" is just: POST here, write the strings to disk. Split the caller's
    // rule text by block type so each file carries only the rules it needs.
    const splitByType = (text) => {
      const map = new Map();
      let cur = null, depth = 0;
      for (const line of (text || '').split('\n')) {
        const opens = (line.match(/<block\b/g) || []).length;
        const selfs = (line.match(/<block\b[^>]*\/>/g) || []).length;
        const closes = (line.match(/<\/block>/g) || []).length;
        const net = (opens - selfs) - closes;
        if (!cur) {
          const m = /<block\s+is="([^"]+)"/.exec(line);
          if (!m) continue;
          cur = { type: m[1], lines: [line] }; depth = net;
        } else { cur.lines.push(line); depth += net; }
        if (cur && depth <= 0) {
          const prev = map.get(cur.type);
          map.set(cur.type, prev ? `${prev}\n${cur.lines.join('\n')}` : cur.lines.join('\n'));
          cur = null; depth = 0;
        }
      }
      return map;
    };
    const collectTypes = (blocks, out = new Set()) => {
      for (const b of Object.values(blocks || {})) {
        if (!b || typeof b !== 'object') continue;
        if (b['@type']) out.add(b['@type']);
        if (b.blocks) collectTypes(b.blocks, out);
        for (const v of Object.values(b)) if (Array.isArray(v)) for (const it of v) if (it && it.blocks) collectTypes(it.blocks, out);
      }
      return out;
    };
    const flow = (o) => `{ ${Object.entries(o).map(([k, v]) => `${k}: ${v}`).join(', ')} }`;
    const section = (key, map, used) => {
      // Emit in the caller's declaration order (map insertion order), not the
      // order blocks were encountered — so the rule list is stable across exports.
      const lines = [...map.keys()].filter((t) => used.has(t)).flatMap((t) => map.get(t).split('\n'));
      return lines.length ? `${key}: |\n${lines.map((l) => `  ${l}`).join('\n')}` : '';
    };

    // A blob (Image/File) is carried in its parent folder's `blobs:`, never
    // emitted as its own page. Reconstruct the two folder-level facts the mount
    // derives from tree position — child `order:` and `blobs:` — from the served
    // tree, so folders round-trip too.
    const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.avif']);
    const typeForFile = (f) => (IMAGE_EXT.has(path.extname(f).toLowerCase()) ? 'Image' : 'File');
    const isBlobItem = (d) => !!(d && BLOB_FIELD[d['@type']] && d[BLOB_FIELD[d['@type']]] && d[BLOB_FIELD[d['@type']]].blob_path);
    const blobName = (d) => {
      const field = d[BLOB_FIELD[d['@type']]];
      return field.filename || path.basename(field.blob_path);
    };
    // Where each blob of a folder is written, relative to the folder. A Markdown
    // tree's stays where its folder's `blobs:` names it (something else may
    // write it there: recorded clips). Any other goes beside the folder's
    // index.md under its own name, unless another blob there has that name (two
    // videos both uploaded as `adding.mp4`); then each of those goes in a folder
    // named for its item's id, keeping its name, so neither overwrites the other.
    const blobFilesOf = new Map();
    const blobFilesIn = (parent) => {
      if (blobFilesOf.has(parent)) return blobFilesOf.get(parent);
      const blobs = (childrenByParent[parent] || [])
        .map((k) => [k, loadRawContentFromDisk(k)]).filter(([, d]) => isBlobItem(d));
      const authored = (k, d) => contentDirMap[k].markdown
        && path.relative(relOf(mountFor(k), parent), d[BLOB_FIELD[d['@type']]].blob_path);
      const uses = new Map();
      for (const [k, d] of blobs) if (!authored(k, d)) uses.set(blobName(d), (uses.get(blobName(d)) || 0) + 1);
      const files = new Map(blobs.map(([k, d]) => [k, authored(k, d)
        || (uses.get(blobName(d)) > 1 ? `${d.id.replace(/\.[^.]+$/, '')}/${blobName(d)}` : blobName(d))]));
      const taken = new Map();
      for (const [k, f] of files) {
        if (taken.has(f)) throw new Error(`${parent}: ${taken.get(f)} and ${k} would both be written as ${f}`);
        taken.set(f, k);
      }
      blobFilesOf.set(parent, files);
      return files;
    };
    const parentOf = (k) => k.replace(/\/[^/]+$/, '') || '/';
    const blobEntry = (k, d) => {
      const field = d[BLOB_FIELD[d['@type']]];
      const file = blobFilesIn(parentOf(k)).get(k);
      const entry = { file, uid: d.UID };
      if (d.id !== blobName(d).replace(/\.[^.]+$/, '')) entry.id = d.id;
      if (d['@type'] !== typeForFile(file)) entry.type = d['@type'];
      for (const [k, v] of Object.entries(blobDefaults(d['@type'], field.filename))) {
        if (d[k] !== undefined && JSON.stringify(d[k]) !== JSON.stringify(v)) entry[k] = d[k];
      }
      return entry;
    };
    const childrenByParent = {};
    for (const k of Object.keys(contentDirMap)) {
      if (k === '/') continue;
      const parent = k.replace(/\/[^/]+$/, '') || '/';
      (childrenByParent[parent] || (childrenByParent[parent] = [])).push(k);
    }
    // Write a page as a FOLDER (`X/index.md`) exactly when it was AUTHORED that
    // way — the markdown mount recorded the source form (contentDirMap[k].folder).
    // A page authored flat (`X.md`) stays flat even if is_folderish; a folder
    // landing stays a folder even with no child pages. A flat page that GAINED
    // children still needs a folder to hold them. A JSON mount has no `folder`
    // flag: a folderish item, or one holding children (an image is one), is a
    // folder. This one set decides both where a page is written and how links
    // from and to it are made relative, so the two can't disagree.
    const folderish = new Set();
    for (const k of Object.keys(contentDirMap)) {
      const info = contentDirMap[k];
      const d = loadRawContentFromDisk(k) || {};
      const hasChildren = (childrenByParent[k] || []).length > 0;
      const authored = info && info.markdown ? (info.folder || hasChildren) : (d.is_folderish || hasChildren);
      if (authored || d['@type'] === 'Plone Site') folderish.add(k);
    }

    // Reverse the mount's link/media resolution: the served blocks carry absolute
    // paths (the mount rewrote `./x.md` → `/docs/x` at load), but the source — and
    // the export — should carry the authored RELATIVE `.md`/media links, so a
    // re-export barely diffs. Inverse of resolveMarkdownLink/resolveMediaUrl.
    const relFrom = (baseSegs, targetSegs) => {
      let i = 0;
      while (i < baseSegs.length && i < targetSegs.length && baseSegs[i] === targetSegs[i]) i++;
      return [...baseSegs.slice(i).map(() => '..'), ...targetSegs.slice(i)];
    };
    const unresolve = (url, baseSegs, m, media) => {
      if (!url || /^(https?:|mailto:|data:|#)/.test(url)) return url;
      const [target, ...an] = url.split('#');
      const anchor = an.length ? `#${an.join('#')}` : '';
      const pfx = m.mountPath;
      let treePath;
      if (pfx !== '/') {
        if (target !== pfx && !target.startsWith(`${pfx}/`)) return url; // another mount / external
        treePath = target.slice(pfx.length) || '/';
      } else {
        if (!target.startsWith('/')) return url;
        treePath = target;
      }
      const targetSegs = treePath.split('/').filter(Boolean);
      let parts = relFrom(baseSegs, targetSegs);
      if (!media) {
        const served = (pfx !== '/' ? pfx : '') + (treePath === '/' ? '' : treePath) || '/';
        if (folderish.has(served)) parts.push('index.md');
        else if (parts.length) parts[parts.length - 1] += '.md';
        else parts = ['index.md'];
      } else if (!parts.length) {
        return url;
      }
      let rel = parts.join('/');
      if (!rel.startsWith('..')) rel = `./${rel}`;
      return `${rel}${anchor}`;
    };
    const unresolveBlocks = (node, baseSegs, m) => {
      if (Array.isArray(node)) { node.forEach((n) => unresolveBlocks(n, baseSegs, m)); return; }
      if (!node || typeof node !== 'object') return;
      if (node.type === 'link' && node.data && typeof node.data.url === 'string') node.data.url = unresolve(node.data.url, baseSegs, m, false);
      // A plain address under a name Plone resolves, on any block (the same
      // names, and the same rule, the Markdown load resolves it by).
      const isFile = (id) => /\.[\w]+$/.test(id.split(/[#?]/)[0].split('/').pop());
      for (const key of PLONE_ADDRESS_FIELDS) {
        if (typeof node[key] === 'string') node[key] = unresolve(node[key], baseSegs, m, isFile(node[key]));
      }
      // A reference's @id, in either shape a field holds it: ONE object where
      // the field's picker selects one thing, a list where it selects several
      // (storedLinkShape). A page is written as its .md, a file (a name with
      // an extension) as itself.
      //
      // This matched only the LIST, the mirror of the same assumption in
      // resolveMarkdownLinksInBlocks: so a single reference was resolved at
      // load and never put back, and the export wrote the served absolute path
      // where the source had `./x.md`. An object_list item's own id
      // (`slide-1`) is not a path under the mount, so unresolve() returns it
      // untouched and widening the match leaves those alone.
      const asSource = (l) => ({
        ...l,
        '@id': unresolve(l['@id'], baseSegs, m, /\.[\w]+$/.test(l['@id'].split(/[#?]/)[0].split('/').pop())),
      });
      const isRef = (l) => l && typeof l === 'object' && !Array.isArray(l) && typeof l['@id'] === 'string';
      for (const [k, v] of Object.entries(node)) {
        if (Array.isArray(v) && v.length && v.every(isRef)) node[k] = v.map(asSource);
        else if (isRef(v)) node[k] = asSource(v);
      }
      for (const v of Object.values(node)) unresolveBlocks(v, baseSegs, m);
    };

    const matchedMap = splitByType(prototypes.matched || '');
    const taggedMap = splitByType(prototypes.tagged || '');
    const protos = [
      ...parsePrototypes(prototypes.matched || ''),
      ...parsePrototypes(prototypes.tagged || '', { explicit: true }),
    ];

    // The markdown file for one served item (frontmatter + body). Folders carry
    // the reconstructed order:/blobs: — this is an EXPORT, so nothing is stripped.
    const emitFile = (c, p, m) => {
      // Trim edge whitespace on EVERY frontmatter string, top-level and nested
      // (a `contents:`/`blobs:` child's description). A leading/trailing newline
      // forces a YAML FOLDED block scalar (`>-`), and the `yaml` package folds
      // DIFFERENTLY across major versions (v1 vs v2) — so an unpinned/
      // hoisting-dependent `yaml` makes the frontmatter emit differ between
      // environments (the round-trip gate caught exactly this). A plain scalar
      // is byte-identical across versions, and edge whitespace on a metadata
      // string is meaningless inconsistent data anyway. (blocks/blocks_layout are
      // in SERVER_STATE, so block content is never reached here.)
      const deepTrim = (v) => (
        typeof v === 'string' ? v.trim()
          : Array.isArray(v) ? v.map(deepTrim)
            : (v && typeof v === 'object')
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepTrim(x)]))
              : v);
      const meta = deepTrim(Object.fromEntries(
        Object.entries(c).filter(([k]) => !SERVER_STATE.has(k)),
      ));
      const kidPairs = (childrenByParent[p] || []).map((k) => [k, loadRawContentFromDisk(k)]).filter(([, d]) => d);
      const kids = kidPairs.map(([, d]) => d);
      const childPages = kids.filter((d) => !isBlobItem(d))
        .sort((a, b) => (uidPositionMap[a.UID] ?? 0) - (uidPositionMap[b.UID] ?? 0));
      const blobItems = kids.filter(isBlobItem);
      const front = [
        YAML.stringify(meta).trim(),
        // Prefer the AUTHORED order (curated — may omit asset folders); only
        // synthesise one from the child scan for a folder that never had it.
        (markdownOrder.get(p) || (childPages.length ? childPages.map((d) => d.id) : null))
          ? YAML.stringify({ order: markdownOrder.get(p) || childPages.map((d) => d.id) }).trim() : '',
        blobItems.length ? YAML.stringify(deepTrim({ blobs: kidPairs.filter(([, d]) => isBlobItem(d)).map(([k, d]) => blobEntry(k, d)) })).trim() : '',
      ].filter(Boolean).join('\n');
      if (c.blocks && c.blocks_layout?.items?.length) {
        // The page's own directory (relative to the mount), for relative links.
        const rel = m.mountPath === '/' ? (p === '/' ? '' : p.replace(/^\//, '')) : p.replace(m.mountPath, '').replace(/^\//, '');
        const baseSegs = (folderish.has(p) ? rel : rel.replace(/\/?[^/]*$/, '')).split('/').filter(Boolean);
        // The blocks the page's template owns are the template's: every reader merges
        // the template in, so the page's markdown holds only what it says itself.
        const ownBlocks = withoutTemplateOwnedBlocks({ ...c, '@id': p }, {
          pathOf: templateIdToPath,
          load: (path) => loadRawContentFromDisk(path),
        });
        // Search text the frontend would give the page anyway stays out of the markdown
        // (loading fills it again); search text set to something else is kept. So
        // does a value its schema declares as the default, and a link field's
        // summary of its target (loading puts each back). Template slots are
        // the author's and are written as they are.
        const own = contentSchemas
          ? withoutLinkSummaries(
            withoutSchemaDefaults(withoutDefaultSearchText(ownBlocks, contentSchemas, { format: SEARCHABLE_TEXT_FORMAT }), contentSchemas, { keep: statedDefaults(protos) }),
            { schemaFor: (type) => contentSchemas[type]?.blockSchema ?? null, targetOf: linkTarget, catalogEntry: objectBrowserEntry })
          : ownBlocks;
        // A served page holds its links by uid, as Plone does; the Markdown an
        // author reads holds a relative path. Back to the served path first --
        // that is what unresolve() knows how to make relative again.
        const blocks = linksByPath(structuredClone(own.blocks), (uid) => uidToPathMap[uid]);
        unresolveBlocks(blocks, baseSegs, m);
        const { markdown } = emitPage(protos, { blocks, blocks_layout: own.blocks_layout });
        const used = collectTypes(c.blocks);
        // No blocks-assignments: decode auto-mints uids when they're absent, and
        // the current sources omit them — writing them back would churn every file.
        const fmBody = [front, section('blocks-matched', matchedMap, used), section('blocks-tagged', taggedMap, used)]
          .filter(Boolean).join('\n');
        const body = c.title ? markdown.replace(/^# *$/m, () => `# ${c.title}`) : markdown;
        return `---\n${fmBody}\n---\n\n${body}\n`;
      }
      return `---\n${front}\n---\n`;
    };

    const relOf = (m, u) => (m.mountPath === '/' ? (u === '/' ? '' : u.replace(/^\//, ''))
      : u.replace(m.mountPath, '').replace(/^\//, ''));

    // Build ONE unified tree, keyed by URL path — real Plone has no "mounts"
    // (that is a mock-only split of the source), so the export must not encode
    // them: root content sits at the archive root, a `/docs` child folder under
    // `docs/`. The CALLER re-separates the tree into our source mounts afterwards.
    const stagingMd = fs.mkdtempSync(path.join(os.tmpdir(), 'plone-export-md-'));
    // A mount's subtree lands at its URL path ('' for the root mount, 'docs' for
    // /docs) — NOT its source-dir basename.
    const treeRootOf = (m) => path.join(stagingMd, m.mountPath === '/' ? '' : m.mountPath.replace(/^\//, ''));
    try {
      for (const m of CONTENT_MOUNTS) {
        const treeRoot = treeRootOf(m);
        const igSrc = path.join(m.dirPath, '.blockmdignore');
        if (fs.existsSync(igSrc)) {
          fs.mkdirSync(treeRoot, { recursive: true });
          fs.copyFileSync(igSrc, path.join(treeRoot, '.blockmdignore'));
        }
      }
      for (const p of Object.keys(contentDirMap)) {
        const c = loadRawContentFromDisk(p);
        if (!c) continue;
        // Each path from the mount that serves it.
        const m = mountFor(p);
        if (!m) continue;
        const treeRoot = treeRootOf(m);
        const rel = relOf(m, p);
        if (isBlobItem(c)) {
          // Copy the blob's bytes next to its parent folder's index.md.
          const field = c[BLOB_FIELD[c['@type']]];
          // The blob sits next to its parent folder's index.md; a root-level blob
          // (rel with no slash) has parent '' — not itself.
          const parentDir = rel.includes('/') ? rel.replace(/\/[^/]*$/, '') : '';
          const dest = path.join(treeRoot, parentDir, blobFilesIn(parentOf(p)).get(p));
          if (contentDirMap[p].markdown) {
            // A Markdown mount found the bytes as it loaded, and warned then
            // about any it lacked (generated doc assets are git-ignored).
            const src = markdownBlobs.get(p);
            if (src && fs.existsSync(src)) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(src, dest); }
            continue;
          }
          // An exportimport tree keeps them at the item's blob_path, under the
          // mount's directory, as the JSON export reads them.
          const src = path.join(m.dirPath, field.blob_path);
          if (!fs.existsSync(src)) {
            if (allowMissingBlobs) {
              console.warn(`${p}: no bytes for blob_path "${field.blob_path}" (looked at ${src}) — skipping (allowMissingBlobs)`);
              continue;
            }
            throw new Error(`${p}: no bytes for blob_path "${field.blob_path}" (looked at ${src})`);
          }
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(src, dest);
          continue;
        }
        // A page (not an Image/File object) may still carry blob FIELDS — a lead
        // image, a file field. Same shape (a value with a blob_path); the bytes
        // live at that tree-relative blob_path. Copy every one so the archive is
        // self-contained and re-mountable.
        const copyFieldBlobs = (node) => {
          if (Array.isArray(node)) { node.forEach(copyFieldBlobs); return; }
          if (!node || typeof node !== 'object') return;
          if (typeof node.blob_path === 'string') {
            const bsrc = path.join(m.dirPath, node.blob_path);
            const bdest = path.join(treeRoot, node.blob_path);
            if (fs.existsSync(bsrc)) { fs.mkdirSync(path.dirname(bdest), { recursive: true }); fs.copyFileSync(bsrc, bdest); }
          }
          for (const v of Object.values(node)) copyFieldBlobs(v);
        };
        copyFieldBlobs(c);
        const dest = path.join(treeRoot, rel === '' ? 'index.md' : (folderish.has(p) ? `${rel}/index.md` : `${rel}.md`));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, emitFile(c, p, m));
      }
      // The non-content distribution JSON (redirects, relations, translations,
      // portlets, discussions, principals) at the root — the same siblings the
      // exportimport (format:json) export ships, so the markdown archive is a
      // COMPLETE distribution, not just content. Sourced from any mount that
      // carries them (one level up from its content dir), else minimal defaults.
      const siblingsFrom = CONTENT_MOUNTS
        .map(siblingsDirOf)
        .filter((d) => DISTRIBUTION_SIBLINGS.some((s) => fs.existsSync(path.join(d, s))));
      for (const sib of DISTRIBUTION_SIBLINGS) {
        // Redirects as a Markdown tree keeps them, site-relative: an
        // exportimport tree's are physical ("/Plone/old"), and copied as they
        // were, none of them would ever match.
        if (sib === 'redirects.json') {
          const redirects = Object.fromEntries(getAllRedirects().map((r) => [r.path, r['redirect-to']]));
          fs.writeFileSync(path.join(stagingMd, sib), JSON.stringify(redirects, null, 2) + '\n');
          continue;
        }
        const from = siblingsFrom.map((d) => path.join(d, sib)).find((p) => fs.existsSync(p));
        if (from) fs.copyFileSync(from, path.join(stagingMd, sib));
        else fs.writeFileSync(path.join(stagingMd, sib), JSON.stringify(SIBLING_DEFAULTS[sib], null, 2) + '\n');
      }
      const zipPath = path.join(stagingMd, 'export-markdown.zip');
      const members = fs.readdirSync(stagingMd);
      // A ZIP container, like real plone.exportimport @export (not a gzip tar).
      execFileSync('zip', ['-r', '-q', '-X', zipPath, ...members], { cwd: stagingMd });
      const buf = fs.readFileSync(zipPath);
      res.set('Content-Type', 'application/zip');
      res.set('Content-Disposition', 'attachment; filename="export-markdown.zip"');
      return res.send(buf);
    } finally {
      fs.rmSync(stagingMd, { recursive: true, force: true });
    }
  }

  if (format !== 'json') {
    return res.status(400).json({ error: `unknown format "${format}" (use json|markdown)` });
  }

  // json: respond exactly like @@export-content — a gzipped tar of the
  // distribution. Build it in a temp dir, validate, tar, stream, clean up.
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'plone-export-'));
  try {
    let merged;
    try {
      merged = buildDistributionFromMemory(staging, { allowMissingBlobs, sitePath });
    } catch (e) {
      if (e instanceof ExportRequestError) return res.status(400).json({ error: e.message });
      throw e;
    }
    if (!merged) {
      return res.status(409).json({ error: 'no content to export' });
    }
    // Never ship a tree the importer would choke on.
    const contentDir = path.join(staging, 'content');
    const { errors } = checkExport(contentDir, { schemas: contentSchemas, allowMissingBlobs });
    if (errors.length) {
      return res.status(500).json({ error: 'export failed validation', errors: errors.slice(0, 20) });
    }
    const zipPath = path.join(staging, 'export.zip');
    // Zip the tree relative to `staging` so entries are content/... and siblings,
    // matching real plone.exportimport @export (application/zip).
    const members = ['content', ...DISTRIBUTION_SIBLINGS.filter((s) => fs.existsSync(path.join(staging, s)))];
    execFileSync('zip', ['-r', '-q', '-X', zipPath, ...members], { cwd: staging });
    const buf = fs.readFileSync(zipPath);
    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', 'attachment; filename="export.zip"');
    return res.send(buf);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/**
 * The fields a create was SENT, minus the instructions to the create itself.
 *
 * Plone stores whatever the type's schema has. Hand-picking a few per type
 * dropped the rest without a word, so a field the editor filled in looked saved
 * and was gone on the next read.
 */
function postedFields(body) {
  const {
    // Instructions to the create, not content.
    '@type': _type,
    '@static_behaviors': _behaviors,
    translation_of: _translationOf,
    id: _id,
    // Computed by the server, whatever a client sends. Volto's add form
    // carries `parent` in its form data, and on a TRANSLATION that parent is
    // the page being translated from — storing it would put the German page's
    // parent at /en/services, which is where breadcrumbs, navigation and the
    // navroot all read from.
    parent: _parent,
    '@id': _atId,
    '@components': _components,
    items: _items,
    is_folderish: _isFolderish,
    ...posted
  } = body;
  return posted;
}

/**
 * The language half of a create, and the translation half, for ANY type.
 *
 * plone.app.multilingual translates whatever the type is — a page, a folder, an
 * image, a file — through this same pair: `translation_of` says which group the
 * new item joins, and the FOLDER it is added to says its language
 * (createdEvent: a language root folder's, '' outside them, none in an assets
 * folder). The `language` a create posts is ignored on a multilingual site;
 * a single-language site keeps it, having nothing to set it from.
 *
 * Returns null, or the answer that refuses the create: a `translation_of`
 * naming nothing is refused rather than dropped, because the alternative is
 * telling the editor their translation was created and leaving it in no group.
 * A second translation into one language is refused as Plone refuses it:
 * register_translation's KeyError, which Zope answers with a 503 after the
 * transaction (and the new item) is rolled back.
 */
function applyTranslationOnCreate(raw, body, path, sessionId) {
  const parentPath = path.replace(/\/[^/]+$/, '') || '/';
  if (isMultilingual(sessionId)) raw.language = languageForNewItemIn(parentPath, sessionId);
  else if (body.language) raw.language = body.language;
  if (!body.translation_of) return null;

  // Volto sends the ORIGINAL'S PATH (Add.jsx passes
  // flattenToAppURL(content['@id'])), while plone.app.multilingual's own
  // examples use a UID. Accept either rather than only the one this mock found
  // convenient.
  const originalPath = resolveContentReference(body.translation_of, sessionId);
  if (!originalPath) {
    return {
      status: 400,
      body: { error: { type: 'BadRequest', message: `translation_of: nothing found at ${body.translation_of}` } },
    };
  }
  if (
    isMultilingual(sessionId) &&
    Object.prototype.hasOwnProperty.call(translationsByLanguage(originalPath, sessionId), raw.language ?? '')
  ) {
    return {
      status: 503,
      body: {
        context: `${API_ORIGIN}${parentPath === '/' ? '' : parentPath}`,
        message: "'Translation already exists'",
        type: 'KeyError',
      },
    };
  }
  const group =
    translationGroupOf(originalPath, sessionId)
    || `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  setTranslationGroup(sessionId, originalPath, group);
  setTranslationGroup(sessionId, path, group);
  return null;
}

/**
 * The bytes stored for one field of an item: uploaded in this session, or the
 * file on disk beside the item's content. Null when there are none.
 */
function storedFieldBytes(contentPath, fieldName, sessionId) {
  const blob = sessionBlobs[`${sessionId}:${contentPath}:${fieldName}`];
  if (blob) return blob;
  let file = markdownBlobs.get(contentPath) || null;
  if (!file) {
    const dirInfo = contentDirMap[contentPath];
    const dir = dirInfo ? path.join(dirInfo.dirPath, fieldName) : null;
    const files = dir && fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    file = files.length ? path.join(dir, files[0]) : null;
  }
  if (!file) return null;
  return {
    buffer: fs.readFileSync(file),
    mime: MARKDOWN_BLOB_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
  };
}

/** A file field as a create or an edit sends it: new bytes (`data`), or a file as read back (no data). */
function uploadedFile(value, fallbackName, fallbackType) {
  const buffer = value?.data != null ? Buffer.from(value.data, value.encoding || 'base64') : null;
  return {
    buffer,
    filename: value?.filename || fallbackName,
    contentType: value?.['content-type'] || fallbackType,
    // The decoded bytes, as Plone counts them.
    size: buffer ? buffer.length : value?.size || 0,
  };
}

const isFileValue = (value) => !!value && typeof value === 'object' && 'filename' in value;

/**
 * The original's language-independent fields, for a create that carries
 * translation_of on a multilingual site: plone.restapi (our fork) runs
 * plone.app.multilingual's copy_fields before the posted data is applied, so
 * the original's values win over any sent, and a required one (the File's
 * file) can be left out. A file or image is the original's own: same name,
 * same bytes, served from the translation's path.
 */
function languageIndependentValuesFor(body, sessionId) {
  if (!isMultilingual(sessionId) || !body.translation_of) return null;
  const originalPath = resolveContentReference(body.translation_of, sessionId);
  const original = originalPath ? getContent(originalPath, sessionId) : null;
  if (!original) return null; // applyTranslationOnCreate refuses it
  const values = {};
  const blobs = {};
  for (const field of languageIndependentFields(original['@type'], sessionId)) {
    if (original[field] === undefined) continue;
    values[field] = JSON.parse(JSON.stringify(original[field]));
    if (isFileValue(original[field])) {
      const stored = storedFieldBytes(originalPath, field, sessionId);
      if (stored) blobs[field] = stored;
    }
  }
  return { values, blobs };
}

/** Keep a file field's bytes: what was uploaded, or what it shares with the original. */
function storeFieldBytes(sessionId, contentPath, field, upload, shared) {
  const bytes = upload.buffer
    ? { buffer: upload.buffer, mime: upload.contentType }
    : shared?.blobs?.[field];
  if (bytes) setFieldBytes(sessionId, contentPath, field, bytes);
}

/**
 * An edit's file fields as Plone stores them. A file sent with new bytes
 * (`data`) is kept as its name, type, size and download URL, and the bytes go
 * to the blob store; one sent back as it was read (no data) is left as sent.
 */
function storeEditedFiles(sessionId, contentPath, edited, previous) {
  const out = { ...edited };
  for (const [field, value] of Object.entries(edited)) {
    if (!isFileValue(value) || value.data == null) continue;
    const upload = uploadedFile(value, value.filename, 'application/octet-stream');
    setFieldBytes(sessionId, contentPath, field, {
      buffer: upload.buffer,
      mime: upload.contentType,
    });
    const { data: _data, encoding: _encoding, ...meta } = value;
    const before = previous?.[field] && typeof previous[field] === 'object' ? previous[field] : {};
    out[field] = {
      ...before,
      ...meta,
      'content-type': upload.contentType,
      filename: upload.filename,
      size: upload.size,
      download: `${API_ORIGIN}${contentPath}/@@download/${field}`,
    };
  }
  return out;
}

/**
 * plone.app.multilingual's LanguageIndependentModifier: an edit to any item in
 * a translation group copies its language-independent fields to the others,
 * whichever item was edited. A translation whose fields changed is modified
 * (its `modified` moves, though none of its own text did); one already
 * holding those values is left alone. A shared file is the edited item's
 * bytes, served from each translation's own path.
 */
function copyLanguageIndependentEdit(sessionId, sourcePath, sourceType, edited) {
  if (!isMultilingual(sessionId)) return;
  const fields = languageIndependentFields(sourceType, sessionId).filter((field) =>
    Object.prototype.hasOwnProperty.call(edited, field),
  );
  if (!fields.length) return;
  const now = new Date().toISOString();
  for (const targetPath of Object.values(translationsByLanguage(sourcePath, sessionId))) {
    if (targetPath === sourcePath) continue;
    const target = getContent(targetPath, sessionId);
    if (!target) continue;
    const values = {};
    for (const field of fields) {
      const value = edited[field];
      if (isFileValue(value)) {
        values[field] = { ...value, download: `${API_ORIGIN}${targetPath}/@@download/${field}` };
        const bytes = sessionBlobs[`${sessionId}:${sourcePath}:${field}`];
        if (bytes) sessionBlobs[`${sessionId}:${targetPath}:${field}`] = bytes;
      } else {
        values[field] = value;
      }
    }
    const changed = fields.some(
      (field) => JSON.stringify(target[field]) !== JSON.stringify(values[field]),
    );
    if (!changed) continue;
    const raw = JSON.parse(JSON.stringify({ ...target, ...values, modified: now }));
    delete raw['@components'];
    delete raw.lock;
    setSessionContent(sessionId, targetPath, raw);
  }
}

/**
 * The id Plone gives a File or Image: its file's name, normalised
 * ("Annual Report.PDF" → annual-report.pdf), made unique in its folder by a
 * number before the extension (logo.png, logo-1.png), as checked on Plone 6.2.
 */
function idFromFileName(parentPath, fileName, sessionId) {
  const base = String(fileName)
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'file';
  return uniqueIdIn(parentPath, base, sessionId, { beforeExtension: true });
}

/**
 * An id Plone derives (from a title or a file name), made unique in its
 * folder as Plone's name chooser makes it: `same-title`, `same-title-1`, and
 * for a file name the number goes before the extension (`logo-1.png`).
 * Checked on Plone 6.2. An id the create names itself is not changed.
 */
function uniqueIdIn(parentPath, base, sessionId, { beforeExtension = false } = {}) {
  const inParent = (id) => `${parentPath === '/' ? '' : parentPath}/${id}`.replace(/\/+/g, '/');
  const taken = (id) => {
    const itemPath = inParent(id);
    return !sessionDeletions[sessionId]?.has(itemPath) && !!rawContentForComponents(itemPath, sessionId);
  };
  const dot = beforeExtension ? base.lastIndexOf('.') : -1;
  const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
  let id = base;
  for (let n = 1; taken(id); n += 1) id = `${stem}-${n}${ext}`;
  return id;
}

/**
 * A required field the create left out, refused as plone.restapi refuses it
 * (validate_all on create): a 400 naming the field, and nothing saved.
 *
 * A File's file and an Image's image; and a page's, a template's (a
 * Document under another name) and a folder's title, which their Dublin Core
 * behaviour requires (checked on Plone 6.2 for a page). A File or Image needs
 * no title: Plone takes its file's name.
 */
const REQUIRED_ON_CREATE = {
  File: ['file'],
  Image: ['image'],
  Document: ['title'],
  Template: ['title'],
  Folder: ['title'],
};

function missingRequiredField(contentType, body) {
  const field = (REQUIRED_ON_CREATE[contentType] || []).find((name) => body[name] == null);
  if (!field) return null;
  return {
    status: 400,
    body: {
      type: 'BadRequest',
      message: `[{'message': 'Required input is missing.', 'field': '${field}', 'error': 'ValidationError'}]`,
    },
  };
}

app.post('/{*path}', (req, res, next) => {
  // Skip special endpoints (already handled above or below)
  if (req.path.startsWith('/@') || req.path.includes('/@')) {
    return next();
  }

  let body = jsonBody(req);

  if (process.env.DEBUG) {
    console.log(`POST content creation: path=${req.path}, @type=${body['@type']}`);
  }

  if (!body['@type']) {
    // No @type means this isn't a content creation request - pass to next handler
    return next();
  }

  // A type this deployment does not have is a 400, as plone.restapi's add
  // service answers when the FTI is missing. Accepting anything meant the mock
  // would create a "Newsletter" or a misspelled "Documnet" and serve it back
  // happily, so nothing could tell a type the CMS has from one an adapter
  // invented — and the set the mock CREATES could drift from the set it
  // DECLARES in @types, which is the same drift one layer down.
  if (!isKnownType(body['@type'])) {
    return res.status(400).json({
      error: {
        type: 'BadRequest',
        message: `Invalid type: ${body['@type']}`,
      },
    });
  }

  const parentPath = req.path || '/';
  const contentType = body['@type'];

  // A translation starts from the original's language-independent fields.
  const shared = languageIndependentValuesFor(body, getSessionId(req));
  if (shared) body = { ...body, ...shared.values };

  const missing = missingRequiredField(contentType, body);
  if (missing) return res.status(missing.status).json(missing.body);

  if (contentType === 'Image') {
    // Return error for test trigger filename
    if (body.image?.filename === 'trigger-error.png') {
      return res.status(500).json({
        error: {
          type: 'InternalServerError',
          message: 'Upload failed: simulated server error',
        },
      });
    }

    // Named after its file, as Plone names it (logo.png), unless an id is sent.
    const imageId =
      body.id || idFromFileName(parentPath, body.image?.filename || body.title || 'image', getSessionId(req));
    const imagePath = `${parentPath === '/' ? '' : parentPath}/${imageId}`.replace(/\/+/g, '/');

    const upload = uploadedFile(body.image, 'image.png', 'image/png');
    // Its size, read from the file as Plone reads it. A shared image (no new
    // bytes) keeps the size it was stored with; a file whose header this
    // cannot read (SVG) gets a default.
    const measured = upload.buffer ? imageSize(upload.buffer) : null;
    const width = measured?.width || body.image?.width || 800;
    const height = measured?.height || body.image?.height || 600;
    // Plone serves an image's download from a scale of its full width, named
    // with a hash: @@images/image-<width>-<32 hex>.<ext>. The hash here is of
    // the item and its file, so the URL changes when the image does.
    const extension = upload.contentType.split('/')[1]?.replace(/\+.*$/, '') || 'png';
    const scaleHash = createHash('md5')
      .update(`${imagePath}:${upload.filename}:${upload.size}`)
      .update(upload.buffer || '')
      .digest('hex');

    // Create the image content
    const imageContent = {
      ...postedFields(body),
      '@id': `${API_ORIGIN}${imagePath}`,
      '@type': 'Image',
      'UID': `uid-${imageId}`,
      'id': imageId,
      'title': body.title || 'Uploaded Image',
      'description': body.description || '',
      'image': {
        'content-type': body.image?.['content-type'] || 'image/png',
        'download': `${API_ORIGIN}${imagePath}/@@images/image-${width}-${scaleHash}.${extension}`,
        'filename': body.image?.filename || 'image.png',
        'height': height,
        'width': width,
        'scales': {
          'preview': {
            'download': `${API_ORIGIN}${imagePath}/@@images/image/preview`,
            'height': 400,
            'width': 400,
          },
          'large': {
            'download': `${API_ORIGIN}${imagePath}/@@images/image/large`,
            'height': 800,
            'width': 800,
          },
        },
        'size': upload.size || 1000,
      },
      'image_scales': {
        'image': [{
          'content-type': body.image?.['content-type'] || 'image/png',
          'download': `@@images/image-${width}-${scaleHash}.${extension}`,
          'filename': body.image?.filename || 'image.png',
          'height': height,
          'width': width,
          'scales': {
            'preview': {
              'download': `@@images/image-400-hash.${body.image?.['content-type']?.split('/')[1] || 'png'}`,
              'height': 400,
              'width': 400,
            },
          },
        }],
      },
      'review_state': initialReviewState('Image'),
    };

    // Store in session-specific storage (or global if no session)
    const sessionId = getSessionId(req);
    const problem = applyTranslationOnCreate(imageContent, body, imagePath, sessionId);
    if (problem) return res.status(problem.status).json(problem.body);
    setSessionContent(sessionId, imagePath, imageContent);

    // Keep the bytes so @@images can serve back the scale URLs this response
    // advertises. Session-scoped, like the content itself.
    storeFieldBytes(sessionId, imagePath, 'image', upload, shared);

    if (process.env.DEBUG) {
      console.log(`Created Image: ${imagePath}${sessionId ? ` (session: ${sessionId})` : ''}`);
    }

    return res.status(201).json(imageContent);
  }

  if (contentType === 'File') {
    // Non-image upload (object-browser folder upload). Id is derived from the
    // filename, matching real Plone, so callers can link to a named file.
    const rawName = body.file?.filename || body.title || 'file';
    const fileId = body.id || idFromFileName(parentPath, rawName, getSessionId(req));
    const filePath = `${parentPath === '/' ? '' : parentPath}/${fileId}`.replace(/\/+/g, '/');
    const upload = uploadedFile(body.file, rawName, 'application/octet-stream');
    const fileContent = {
      ...postedFields(body),
      '@id': `${API_ORIGIN}${filePath}`,
      '@type': 'File',
      'UID': `uid-${fileId}`,
      'id': fileId,
      'title': body.title || rawName,
      'description': body.description || '',
      'file': {
        'content-type': upload.contentType,
        'download': `${API_ORIGIN}${filePath}/@@download/file`,
        'filename': upload.filename,
        'size': upload.size,
      },
      'review_state': initialReviewState('File'),
    };

    const sessionId = getSessionId(req);
    const problem = applyTranslationOnCreate(fileContent, body, filePath, sessionId);
    if (problem) return res.status(problem.status).json(problem.body);
    setSessionContent(sessionId, filePath, fileContent);
    storeFieldBytes(sessionId, filePath, 'file', upload, shared);

    if (process.env.DEBUG) {
      console.log(`Created File: ${filePath}${sessionId ? ` (session: ${sessionId})` : ''}`);
    }

    return res.status(201).json(fileContent);
  }

  // A Template is a Document under another name (Inka's backend copies Document's type).
  if (contentType === 'Document' || contentType === 'Template') {
    // Plone populates server-side fields (UID, created, modified,
    // effective, review_state, etc.) on create — the client only sends
    // title, blocks, blocks_layout (and an optional id, e.g. for
    // templates that want a stable path). Match real Plone's response
    // shape so Volto can transition straight from Add → Edit on the
    // POST response without re-fetching: store the bare doc, then
    // serialize through enrichContent so the response carries
    // @components / is_folderish / parent / items / etc., same as a
    // GET on the same path would.
    const id =
      body.id ||
      uniqueIdIn(parentPath, normalizeId(body.title) || `untitled-document-${Date.now()}`, getSessionId(req));
    const docPath = `${parentPath === '/' ? '' : parentPath}/${id}`.replace(/\/+/g, '/');
    const now = new Date().toISOString();
    const baseUrl = `http://localhost:${PORT}`;
    const rawDoc = {
      '@type': contentType,
      id,
      ...postedFields(body),
      title: body.title || id,
      description: body.description || '',
      blocks: body.blocks || {},
      blocks_layout: body.blocks_layout || { items: [] },
      created: now,
      modified: now,
      // No `effective`: a new item in Plone has none until it is published
      // (simple_publication_workflow's publish sets it), and stamping `now`
      // here both invented one and overrode a date the caller had sent — a
      // page created WITH a publication date came back effective immediately.
      review_state: initialReviewState(body['@type']),
    };

    const sessionId = getSessionId(req);
    // A translation is created with the language it is FOR, and already linked
    // to what it translates — neither side needs a second request to know about
    // the other.
    const problem = applyTranslationOnCreate(rawDoc, body, docPath, sessionId);
    if (problem) return res.status(problem.status).json(problem.body);
    setSessionContent(sessionId, docPath, rawDoc);

    if (process.env.DEBUG) {
      console.log(`Created Document: ${docPath}${sessionId ? ` (session: ${sessionId})` : ''}`);
    }

    return res.status(201).json(enrichContent(rawDoc, docPath, baseUrl, parseExpand(req), sessionId));
  }

  if (contentType === 'Folder') {
    // Folder is a container without blocks — used to exercise the Hydra
    // Add-shadow's type-aware post-create redirect: types without the
    // volto.blocks behavior should land on the canonical view, not
    // /edit. Same response shape as Document so Volto can transition
    // off the POST response.
    // Plone derives an id from the title for any type, not for pages alone —
    // a folder called "Mannschaft" lives at /mannschaft, which is the path
    // every link to it will use.
    const id =
      body.id ||
      uniqueIdIn(parentPath, normalizeId(body.title) || `untitled-folder-${Date.now()}`, getSessionId(req));
    const folderPath = `${parentPath === '/' ? '' : parentPath}/${id}`.replace(/\/+/g, '/');
    const now = new Date().toISOString();
    const baseUrl = `http://localhost:${PORT}`;
    const rawFolder = {
      '@type': 'Folder',
      id,
      ...postedFields(body),
      title: body.title || id,
      description: body.description || '',
      created: now,
      modified: now,
      // No `effective`: a new item in Plone has none until it is published
      // (simple_publication_workflow's publish sets it), and stamping `now`
      // here both invented one and overrode a date the caller had sent — a
      // page created WITH a publication date came back effective immediately.
      review_state: initialReviewState(body['@type']),
    };

    const sessionId = getSessionId(req);
    const problem = applyTranslationOnCreate(rawFolder, body, folderPath, sessionId);
    if (problem) return res.status(problem.status).json(problem.body);
    setSessionContent(sessionId, folderPath, rawFolder);

    if (process.env.DEBUG) {
      console.log(`Created Folder: ${folderPath}${sessionId ? ` (session: ${sessionId})` : ''}`);
    }

    return res.status(201).json(enrichContent(rawFolder, folderPath, baseUrl, parseExpand(req), sessionId));
  }

  if (contentType === 'Link') {
    // A Link is how Plone holds an EXTERNAL link in a tree — including in the
    // navigation, since here the menu IS the content tree. It is content like
    // anything else, with no blocks and a `remoteUrl` as its payload, which is why
    // "link" needs no special kind of node: a Plone Link is a node referencing
    // itself whose URL field carries the destination.
    const id = body.id || normalizeId(body.title) || `untitled-link-${Date.now()}`;
    const linkPath = `${parentPath === '/' ? '' : parentPath}/${id}`.replace(/\/+/g, '/');
    const now = new Date().toISOString();
    const baseUrl = `http://localhost:${PORT}`;
    const rawLink = {
      '@type': 'Link',
      id,
      ...postedFields(body),
      title: body.title || id,
      description: body.description || '',
      remoteUrl: body.remoteUrl || '',
      created: now,
      modified: now,
      effective: now,
      review_state: 'published',
    };

    const sessionId = getSessionId(req);
    setSessionContent(sessionId, linkPath, rawLink);

    if (process.env.DEBUG) {
      console.log(`Created Link: ${linkPath}${sessionId ? ` (session: ${sessionId})` : ''}`);
    }

    return res.status(201).json(enrichContent(rawLink, linkPath, baseUrl, parseExpand(req)));
  }

  // Unsupported content type - return 501 instead of passing to next
  return res.status(501).json({ error: `Content type '${contentType}' not supported` });
});

/**
 * GET /health
 * Health check endpoint for server readiness
 */
app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

/**
 * GET /embedded-document.html
 *
 * A document for a block to EMBED. Served from the API's origin, which is a
 * different origin from the frontend's, so an iframe pointing here is a real
 * cross-origin embed — the shape a video, a map or a PDF preview has — and it
 * always loads, with no third party and no network.
 *
 * That matters because an embed that fails to load is not the same test: the
 * click falls through to the page and the block selects by the ordinary path,
 * which is how a test for embed selection came to pass without ever exercising
 * an embed. It is focusable so that clicking it moves focus the way a real
 * embed's document does.
 */
app.get('/embedded-document.html', (req, res) => {
  res.type('html').send(
    '<!doctype html><meta charset="utf-8"><title>Embedded document</title>' +
      '<style>html,body{margin:0;height:100%;font:14px system-ui}' +
      'main{height:100%;display:grid;place-items:center;background:#eef}</style>' +
      '<main tabindex="0">An embedded document</main>',
  );
});

/**
 * GET /@querystring
 * Get querystring schema (available indexes, operators, sortable indexes)
 * Used by QuerystringWidget to populate criteria and sort dropdowns
 */
/**
 * GET /@querystring — the query vocabulary, from a real Plone's own answer.
 *
 * This used to be written out by hand here, and it drifted from the thing it
 * was imitating. Measured against a live Plone and against
 * plone.app.querystring's own registry profile, it served 11 of the 22
 * indexes, offered `string.is` on Creator — an operation Plone has never
 * registered — claimed Title was sortable when Plone says it is not, and had
 * none of the relative-date operations (afterToday, beforeToday, today,
 * between) on created, modified or effective.
 *
 * That is not cosmetic. The admin builds its query builder, its rearrange menu
 * and its contents columns from this answer, so each missing index is a
 * feature with nothing to test it, and each invented operation is one a
 * frontend can be built against, pass its contract, and have refused by the
 * CMS — exactly how the @order endpoint happened.
 *
 * So the structure is captured rather than authored: api/querystring.json is a
 * real Plone's response (scripts/capture-querystring.mjs). What is NOT captured
 * is each selection index's `values` — the portal types a site holds, the
 * review states its workflows define, the subjects its authors typed. Those
 * belong to whoever is answering, so the capture strips them and this mock
 * fills in its own below.
 */
const QUERYSTRING = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'api', 'querystring.json'), 'utf-8'),
);

/**
 * The indexes a folder can be SORTED by, which is not every index it can be
 * queried by: ZCatalog needs one with a documentToKeyMap (a field or date
 * index, not a keyword one), and plone.app.querystring marks those with
 * `sortable` and advertises them as `sortable_indexes`. Asked for anything
 * else, the catalog raises instead of answering unsorted.
 */
const SORTABLE_INDEXES = new Set(Object.keys(QUERYSTRING.sortable_indexes));

/**
 * This mock's own vocabulary for the indexes that have one: Plone's stock
 * types, and the three states of simple_publication_workflow.
 */
const QUERYSTRING_VALUES = {
  portal_type: {
    'Document': { 'title': 'Page' },
    'News Item': { 'title': 'News Item' },
    'Event': { 'title': 'Event' },
    'Image': { 'title': 'Image' },
    'File': { 'title': 'File' },
    'Link': { 'title': 'Link' },
  },
  review_state: {
    'private': { 'title': 'Private' },
    'pending': { 'title': 'Pending' },
    'published': { 'title': 'Published' },
  },
};

/**
 * A site's index vocabularies, as collective.indexvocabularies makes them.
 *
 * Plone gives a visitor no values for a keyword index: `Subject`'s query field
 * names `plone.app.vocabularies.Keywords`, which plone.restapi closes to
 * anonymous, so @querystring inlines nothing for it. A site that filters on an
 * index lists it in collective.indexvocabularies (`indexvocabularies.indexes`),
 * and for each one that add-on
 *   - registers a vocabulary `collective.indexvocabularies.<index>` over the
 *     index's `uniqueValues()`: no permission of its own, so a visitor may read
 *     it, and the index's values whoever's content they are on;
 *   - points the index's query field at it, creating the field when the site
 *     has none (title the index's name, group Metadata, the selection
 *     operations, not sortable).
 * So @querystring inlines the values for anyone.
 *
 * MOCK_INDEX_VOCABULARIES names those indexes ("Subject,Topic"). Read per
 * request, like the other site flags. An index's values here are the content's
 * own field of that name (`subjects` for Subject, its schema field).
 */
const INDEX_VOCABULARY_PREFIX = 'collective.indexvocabularies.';

function siteIndexVocabularies() {
  return String(process.env.MOCK_INDEX_VOCABULARIES || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** The values an item holds in a keyword index, as the catalog indexes them. */
function keywordIndexValues(item, index) {
  const raw = index === 'Subject' ? item.subjects || item.Subject : item[index];
  if (raw === undefined || raw === null) return [];
  return (Array.isArray(raw) ? raw : [raw]).filter((v) => typeof v === 'string' && v !== '');
}

/**
 * What an index holds FOR this item: one projection, so every operation that
 * compares an index to a value reads it the same way.
 *
 * The catalog's index names are not the content's field names — `getId` is the
 * id, `sortable_title` is the title case-folded, `Subject` is `subjects`,
 * `getRawRelatedItems` is the UIDs its relatedItems point at — and a
 * selection, an equality and a currentUser criterion all have to agree about
 * that, or the same facet filters differently depending on which operation the
 * editor picked.
 *
 * Always a LIST, because a KeywordIndex holds several values per item and a
 * FieldIndex holds one; the operations are written against the list.
 */
const INDEX_VALUES = {
  portal_type: (item) => [item['@type']],
  review_state: (item) => [reviewStateOf(item)],
  // Items here come from loadRawContentFromDisk — the raw content schema
  // field is lowercase `subjects`. The catalog index name `Subject` (capital
  // S) is only added later by formatSearchItem. Read both so this works
  // whether the filter runs on raw or brain-formatted items.
  Subject: (item) => item.subjects || item.Subject || [],
  // A UUIDIndex: `selection.none` on it is how a query leaves out one item.
  UID: (item) => [item.UID],
  // Not in @querystring's registry, but the catalog has the index and
  // @querystring-search applies it (checked on Plone 6.2): how a listing
  // keeps to its page's language.
  Language: (item, sessionId) => [catalogLanguageOf(new URL(item['@id']).pathname, sessionId)],
  getId: (item) => [item.id ?? new URL(item['@id']).pathname.split('/').filter(Boolean).pop()],
  sortable_title: (item) => [String(item.title ?? '').toLowerCase()],
  Creator: (item) => [].concat(item.Creator ?? item.creators ?? []),
  getObjPositionInParent: (item) => [item.getObjPositionInParent ?? uidPositionMap[item.UID]],
  getRawRelatedItems: (item) =>
    [].concat(item.relatedItems ?? []).map((related) =>
      typeof related === 'string' ? related : (related?.UID ?? related?.['@id']),
    ),
};

/** Has this mock any projection of `index`? (A criterion naming one it has
 * not is refused rather than silently matching everything.) */
function hasIndexProjection(index) {
  return index in INDEX_VALUES || siteIndexVocabularies().includes(index);
}

function indexValue(item, index, sessionId) {
  if (index in INDEX_VALUES) return INDEX_VALUES[index](item, sessionId);
  if (siteIndexVocabularies().includes(index)) return keywordIndexValues(item, index);
  return undefined;
}

/** An index's `uniqueValues()`: every value any item holds, private ones too, sorted. */
function indexUniqueValues(index) {
  const values = new Set();
  const mountRoots = CONTENT_MOUNTS.map(({ mountPath }) => mountPath).filter(
    (mountPath) => mountPath !== '/' && !contentDirMap[mountPath],
  );
  for (const itemPath of [...Object.keys(contentDirMap), ...mountRoots]) {
    const raw = loadRawContentFromDisk(itemPath);
    if (!raw) continue;
    for (const value of keywordIndexValues(raw, index)) values.add(value);
  }
  return [...values].sort();
}

/** The query field collective.indexvocabularies creates for an index Plone has none for. */
function indexVocabularyQueryField(index) {
  const operations = [
    'plone.app.querystring.operation.selection.any',
    'plone.app.querystring.operation.selection.all',
    'plone.app.querystring.operation.selection.none',
  ];
  const subject = QUERYSTRING.indexes.Subject;
  return {
    title: index,
    description: '',
    enabled: true,
    group: 'Metadata',
    operations,
    // The same operations as Subject's, so the same operator descriptions.
    operators: Object.fromEntries(operations.map((op) => [op, subject.operators[op]])),
    sortable: false,
  };
}

app.get('{/*path}/@querystring', (req, res) => {
  const indexes = {};
  for (const [name, index] of Object.entries(QUERYSTRING.indexes)) {
    indexes[name] = QUERYSTRING_VALUES[name]
      ? { ...index, values: QUERYSTRING_VALUES[name] }
      : { ...index };
  }
  for (const index of siteIndexVocabularies()) {
    indexes[index] = {
      ...(indexes[index] ?? indexVocabularyQueryField(index)),
      vocabulary: `${INDEX_VOCABULARY_PREFIX}${index}`,
      fetch_vocabulary: true,
      values: Object.fromEntries(indexUniqueValues(index).map((v) => [v, { title: v }])),
    };
  }
  // The fork, ADDED to what stock Plone answers rather than replacing it.
  //
  // `string.search` is not core: it comes from a plone.app.querystring fork
  // (raw, un-munged terms for collective.elasticsearch) that some production
  // sites run, and MOCK_QUERYSTRING_SEARCH=1 makes this mock one of them. The
  // captured answer above is stock — which is why the flag layers on top of
  // it, and why a site without the fork keeps offering `contains` alone.
  const operations = searchableTextOperations();
  indexes.SearchableText = {
    ...indexes.SearchableText,
    operations,
    operators: Object.fromEntries(operations.map((op) => [op, TEXT_OPERATORS[op]])),
  };
  res.json({
    '@id': `${API_ORIGIN}/@querystring`,
    indexes,
    sortable_indexes: QUERYSTRING.sortable_indexes,
  });
});

/**
 * GET /@site
 * Get site information
 */
app.get('/@site', (req, res) => {
  res.json({
    '@id': API_ORIGIN,
    // The Site control panel's title, which Plone keeps apart from the site
    // root's own: a frontend naming its site from here is tested as a given
    // site with MOCK_SITE_TITLE.
    'plone.site_title': process.env.MOCK_SITE_TITLE || 'Plone Site',
    'plone.site_logo': null,
    // Volto 19 reads `plone.default_language` from this response as the
    // middle fallback in its SSR language-resolution chain
    // (server.jsx -> toBackendLang(initialLang)). Volto 18 used
    // `config.settings.defaultLanguage` instead — the source moved from
    // frontend config to backend response, so the mock has to provide it.
    'plone.default_language': process.env.MOCK_SITE_DEFAULT_LANGUAGE || 'en',
    // Defaults to ['en']; set MOCK_SITE_LANGUAGES (comma-separated, e.g.
    // "en,ar,vi,it") to list more — the Google Translate selector only renders
    // when the site advertises 2+ languages. Listing them doesn't make the site
    // multilingual: MOCK_SITE_MULTILINGUAL does (isMultilingual). Env-driven so this stays configurable WITHOUT editing this
    // (submodule) file per run; guarded by our repo's translate specs so a
    // submodule resync that drops it is caught.
    'plone.available_languages': availableLanguages(getSessionId(req)),
    // The three below were missing until this was diffed against
    // plone/server-dev:6. Values are the real server's defaults, not invented: a client
    // reading `plone.allowed_sizes` to pick a scale would have got undefined here.
    'plone.allowed_sizes': [
      'icon 32:32', 'tile 64:64', 'thumb 128:128', 'mini 200:65536',
      'preview 400:65536', 'teaser 600:65536', 'large 800:65536',
      'larger 1000:65536', 'great 1200:65536', 'huge 1600:65536',
      '2k 2000:65536', '4k 4000:65536',
    ],
    'plone.portal_timezone': process.env.MOCK_SITE_TIMEZONE || 'UTC',
    'plone.robots_txt': 'User-agent: *\nDisallow: /\n',
    // What Volto gates every multilingual behaviour on: its `/` redirect, the
    // `translations` expander it adds to content GETs, and the toolbar's
    // Manage Translations entry. True when plone.app.multilingual is
    // installed: for the whole site, or for one session, so a multilingual
    // spec gets a multilingual site while the rest of the suite — which
    // shares this server, in parallel — goes on seeing the single-language
    // one it was written against (isMultilingual).
    features: {
      multilingual: isMultilingual(getSessionId(req)),
    },
  });
});

/**
 * POST /@mock-site-features  {multilingual, languages, languageIndependent, failingTypes}
 *
 * Mock-only, and named so nobody mistakes it for Plone: a real site turns
 * multilingual by installing plone.app.multilingual, which a test cannot do.
 * Scoped to the caller's session — see the `features` note above.
 */
app.post('/@mock-site-features', (req, res) => {
  const sessionId = getSessionId(req);
  const { multilingual, languages, languageIndependent, failingTypes } = jsonBody(req);
  sessionSiteFeatures[sessionId] = {
    multilingual: !!multilingual,
    languages: Array.isArray(languages) && languages.length ? languages : null,
    // { Type: [field, ...] }: fields this site marks language independent as
    // well as the ones stock Plone marks, as a site can through a field's
    // settings or its own profile.
    languageIndependent:
      languageIndependent && typeof languageIndependent === 'object' ? languageIndependent : {},
    // Types whose @types answers 500, as a schema plone.restapi cannot
    // serialise does.
    failingTypes: Array.isArray(failingTypes) ? failingTypes : [],
  };
  res.json(sessionSiteFeatures[sessionId]);
});

/**
 * The @translations endpoints (plone.app.multilingual).
 *
 * GET    lists the group's other languages.
 * POST   {id}        links an existing item into this item's group.
 * DELETE {language}  drops that language out of the group.
 *
 * A link is symmetric because both sides end up in one group, so neither
 * response has to carry the other's list.
 */
const translationsPath = (req) =>
  (req.path.replace('/++api++', '').replace(/\/?@translations$/, '') || '/').replace(/\/+$/, '') || '/';

app.get(/.*\/@translations$/, (req, res) => {
  const cleanPath = translationsPath(req);
  res.json(buildTranslationsComponent(cleanPath, `http://localhost:${PORT}`, getSessionId(req)));
});

// Linking and unlinking answer as plone.restapi's LinkTranslations and
// UnlinkTranslations do (services/multilingual/pam.py): the same checks, in
// the same order, with the same messages.
const translationRefusal = (res, message) =>
  res.status(400).json({ error: { type: 'BadRequest', message } });

app.post(/.*\/@translations$/, (req, res) => {
  const cleanPath = translationsPath(req);
  const sessionId = getSessionId(req);
  const { id } = jsonBody(req);
  if (id == null) return translationRefusal(res, 'Missing content id to link to');
  // Volto sends whatever the object browser gave it: a path, or a full URL on
  // this server. pam.py also takes a UID.
  const targetPath = resolveContentReference(String(id), sessionId);
  if (!targetPath) return translationRefusal(res, 'Content does not exist');
  if (isLanguageRootFolder(targetPath, sessionId)) {
    return translationRefusal(res, 'Language Root Folders can only be linked between each other');
  }
  const targetLanguage = contentLanguageOf(targetPath, sessionId);
  const ownLanguage = contentLanguageOf(cleanPath, sessionId);
  if (translationsByLanguage(cleanPath, sessionId)[targetLanguage]) {
    // Its own language included: linking two items in one language lands here.
    return translationRefusal(res, `Source already translated into language ${targetLanguage}`);
  }
  if (translationsByLanguage(targetPath, sessionId)[ownLanguage]) {
    // pam.py names the TARGET's language in this message too.
    return translationRefusal(res, `Target already translated into language ${targetLanguage}`);
  }
  // register_translation puts the target in the source's group, leaving
  // whatever group it was in.
  const group =
    translationGroupOf(cleanPath, sessionId) ||
    `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  setTranslationGroup(sessionId, cleanPath, group);
  setTranslationGroup(sessionId, targetPath, group);
  res.status(201).set('Location', `http://localhost:${PORT}${cleanPath}`).json({});
});

app.delete(/.*\/@translations$/, (req, res) => {
  const cleanPath = translationsPath(req);
  const sessionId = getSessionId(req);
  const { language } = jsonBody(req);
  if (language == null) return translationRefusal(res, 'You need to provide the language to unlink');
  const members = translationsByLanguage(cleanPath, sessionId);
  if (!Object.prototype.hasOwnProperty.call(members, language)) {
    return translationRefusal(res, `This objects is not translated into ${language}`);
  }
  if (isLanguageRootFolder(cleanPath, sessionId)) {
    return translationRefusal(res, 'Language Root Folders cannot be unlinked');
  }
  // That language's item leaves the group; the rest stays together.
  setTranslationGroup(sessionId, members[language], null);
  res.status(204).send();
});

/**
 * GET /path/@translation-locator?target_language=de
 * Where a translation of this item belongs.
 */
app.get(/.*\/@translation-locator$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@translation-locator$/, '') || '/')
    .replace(/\/+$/, '') || '/';
  const target = req.query.target_language;
  if (target === undefined) {
    // plone.restapi reads request.form["target_language"]: the KeyError
    // reaches Zope, which answers 503 (checked on Plone 6.2).
    return res.status(503).json({
      context: `${API_ORIGIN}${cleanPath === '/' ? '' : cleanPath}`,
      message: "'target_language'",
      type: 'KeyError',
    });
  }
  res.json({
    '@id': translationLocation(cleanPath, String(target), `http://localhost:${PORT}`, getSessionId(req)),
  });
});

/**
 * GET /@workflow
 * Get workflow information for site root
 */
app.get(/.*\/@workflow$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@workflow$/, '') || '/').replace(/\/+$/, '') || '/';
  res.json(buildWorkflowComponent(cleanPath, `http://localhost:${PORT}`, getSessionId(req)));
});

/** A date as plone.restapi writes one: whole seconds, in UTC, "+00:00". */
const ploneNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');

/**
 * CMFCore's WorkflowException. Its message is a msgid whose placeholders
 * plone.restapi never fills in: it translates `str(e)`, the bare msgid.
 */
class WorkflowException extends Error {}

/**
 * Whether `state` is where a transition named `transitionId` leads
 * (plone.restapi's is_same_state): making it again is then no error.
 */
const isSameState = (state, transitionId) =>
  Object.values(SPW).some((moves) => moves.some((t) => t.id === transitionId && t.to === state));

/**
 * plone.restapi's recurse_transition for one item: the dates sent, null
 * included, then now for an undated item, both kept even if the transition
 * then fails (the service answers its 400 without raising, so the request
 * commits). An item with no workflow stops there, its children unvisited.
 */
function transitionItem(path, step, sessionId) {
  const content = getContent(path, sessionId);
  if (!content) return;
  const dated = { ...content, ...step.dates };
  if (!dated.effective) dated.effective = step.now;
  setSessionContent(sessionId, path, dated);
  if (!isWorkflowed(dated['@type'])) return;

  const from = reviewStateOf(dated);
  const move = (SPW[from] ?? []).find((t) => t.id === step.transitionId);
  if (move) {
    const record = {
      action: step.transitionId,
      actor: 'admin',
      comments: step.comment,
      review_state: move.to,
      time: step.now,
      title: STATE_TITLES[move.to] ?? move.to,
    };
    setSessionContent(sessionId, path, {
      ...dated,
      review_state: move.to,
      // Plone keeps the trail on the object, keyed by workflow id; @history
      // reads it back from there. Written in Plone's shape so content that
      // round-trips through the mock stays loadable by a real one.
      workflow_history: {
        ...(typeof dated.workflow_history === 'object' && !Array.isArray(dated.workflow_history)
          ? dated.workflow_history
          : {}),
        [SPW_ID]: [...workflowTrail(dated), record],
      },
    });
  } else if (!isSameState(from, step.transitionId)) {
    throw new WorkflowException("No workflow provides the '${action_id}' action.");
  }
  if (step.includeChildren) {
    for (const child of getFolderChildItems(path, '', sessionId)) {
      transitionItem(child['@id'], step, sessionId);
    }
  }
}

/**
 * POST /:path/@workflow/:transition
 *
 * The body Plone accepts here is real, not invented — see
 * plone.restapi's recorded workflow_post_with_body request: comment,
 * effective, expires, include_children. What it does with it is
 * services/workflow/transition.py's (transitionItem).
 */
app.post(/.*\/@workflow\/[^/]+$/, (req, res) => {
  const raw = req.path.replace('/++api++', '');
  const transitionId = raw.split('/').pop();
  const cleanPath = (raw.replace(/\/?@workflow\/[^/]+$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);

  if (!getContent(cleanPath, sessionId)) return res.status(404).json({ error: { type: 'NotFound' } });

  const body = jsonBody(req);
  const dates = {};
  for (const field of ['effective', 'expires']) {
    if (field in body) dates[field] = body[field] || null;
  }
  const workflowError = (message) => res.status(400).json({ error: { type: 'WorkflowException', message } });
  try {
    transitionItem(
      cleanPath,
      {
        transitionId,
        dates,
        comment: body.comment ?? '',
        includeChildren: body.include_children === true,
        now: ploneNow(),
      },
      sessionId,
    );
  } catch (e) {
    if (e instanceof WorkflowException) return workflowError(e.message);
    throw e;
  }

  // The answer is the item's last review_history entry, which an item with
  // no workflow doesn't have.
  const content = getContent(cleanPath, sessionId);
  if (!isWorkflowed(content['@type'])) return workflowError("No workflow provides '${name}' information.");
  const last = workflowTrail(content).at(-1);
  const state = reviewStateOf(content);
  res.json(
    last ?? {
      action: null,
      actor: 'admin',
      comments: '',
      review_state: state,
      time: content.created ?? null,
      title: STATE_TITLES[state] ?? state,
    },
  );
});

/**
 * GET /@linkintegrity?uids=… — what deleting each item would break, as
 * plone.restapi answers it.
 *
 * One entry per item, carrying the pages that link to THAT item ("breaches",
 * each with its @id, title and uid) and how many items it holds
 * ("items_total"). A link is a string naming the item: by path, by this site's
 * URL, or by UID (resolveuid). Plone keeps links by UID, so a move or rename
 * breaks none; only a delete does.
 *
 * Deleting a folder deletes what is in it, so a page pointing at a CHILD loses
 * its link too — and Plone reports that as the CHILD's breach, not the
 * folder's. DeleteConfirmationInfo.get_breaches walks `catalog(path=folder)`
 * and checks every item in the subtree, each breach carrying its own `target`;
 * LinkIntegrityGet then finds a target it was not asked about, appends it to
 * the uids it is iterating, and gives it its own entry. So asking about a
 * folder answers for the folder AND for each thing inside it that something
 * points at.
 *
 * Attributing those sources to the folder instead — which this did — tells the
 * delete dialog that pages link to the folder when none does, and hides which
 * of the things inside it is actually the one being pointed at.
 *
 * A source inside the subtree is not a breach: it is being deleted as well, so
 * nothing is left pointing anywhere.
 */
app.get(/.*\/@linkintegrity$/, (req, res) => {
  const sessionId = getSessionId(req);
  const baseUrl = `http://localhost:${PORT}`;
  const uids = [].concat(req.query.uids || []);
  const paths = allContentPaths(sessionId);
  const raw = (p) => rawContentForComponents(p, sessionId);
  // As @search and the content GET name an item that has no UID of its own.
  const uidOf = (p) => raw(p) && (raw(p).UID || `${raw(p).id || p.split('/').pop()}-uid`);
  const byUid = new Map(paths.map((p) => [uidOf(p), p]).filter(([uid]) => uid));
  /** Does `value`, anywhere inside it, name this one path or uid? */
  const linksTo = (value, targetPath, targetUid, key) => {
    if (key === 'parent' || key === '@components') return false;
    if (typeof value === 'string') {
      const resolved = value.match(/resolveuid\/([^/?#"]+)/);
      if (resolved) return resolved[1] === targetUid;
      const local = value.replace(/^https?:\/\/[^/]+/, '').replace('/++api++', '').replace(/\/+$/, '');
      return local === targetPath;
    }
    if (Array.isArray(value)) return value.some((v) => linksTo(v, targetPath, targetUid));
    if (value && typeof value === 'object') {
      return Object.entries(value).some(([k, v]) => linksTo(v, targetPath, targetUid, k));
    }
    return false;
  };

  /** The pages OUTSIDE `doomed` that point at exactly `targetPath`. */
  const sourcesFor = (targetPath, doomed) =>
    paths
      .filter((p) => !doomed.has(p))
      .filter((p) => {
        const content = raw(p);
        return (
          content &&
          Object.entries(content).some(
            ([k, v]) => k !== '@id' && k !== 'UID' && linksTo(v, targetPath, uidOf(targetPath), k),
          )
        );
      })
      .map((p) => ({ '@id': `${baseUrl}${p}`, title: raw(p).title, uid: uidOf(p) }));

  // The uid list GROWS while it is walked, exactly as LinkIntegrityGet's does:
  // a breach found on something inside an item is answered for that thing,
  // under its own uid, after the items that were asked for.
  const queue = [...uids];
  const seen = new Set();
  const results = [];
  for (let i = 0; i < queue.length; i += 1) {
    const uid = queue[i];
    if (seen.has(uid)) continue;
    seen.add(uid);
    const path = byUid.get(uid);
    if (!path) continue;
    const inside = paths.filter((p) => p === path || p.startsWith(`${path}/`));
    const doomed = new Set(inside);
    // Everything in the subtree is checked, but each target answers for itself.
    for (const target of inside) {
      if (target === path) continue;
      const targetUid = uidOf(target);
      if (targetUid && !seen.has(targetUid) && sourcesFor(target, doomed).length) {
        queue.push(targetUid);
      }
    }
    results.push({
      '@id': `${baseUrl}${path}`,
      title: raw(path).title,
      items_total: inside.length - 1,
      breaches: sourcesFor(path, doomed),
    });
  }
  res.json(results);
});

/**
 * GET /@history/:version — a content SNAPSHOT: what the page held before edit
 * N+1 (or current for the newest). The compare view renders these in frontend
 * iframes.
 */
app.get(/.*\/@history\/\d+$/, (req, res) => {
  const match = req.path.match(/^(.*)\/@history\/(\d+)$/);
  const cleanPath = (match[1].replace('/++api++', '') || '/').replace(/\/+$/, '') || '/';
  const version = Number(match[2]);
  const versions = contentVersions.get(cleanPath) || [];
  const snapshot = versions.find((v) => v.version === version);
  if (snapshot) return res.json(snapshot.content);
  const current = getContent(cleanPath, getSessionId(req));
  if (!current) return res.status(404).json({ error: { type: 'NotFound' } });
  if (versions.length === 0 && version < SYNTH_VERSIONS) {
    return res.json(synthesizeVersion(cleanPath, current, version, SYNTH_VERSIONS));
  }
  res.json(current);
});

/**
 * PATCH /@history {version} — revert the page to one of its versions, as the
 * History view's "Revert to this revision" does. The state it leaves is kept
 * as a version too, so a revert can itself be reverted.
 */
app.patch(/.*\/@history$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@history$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);
  if (lockedAgainst(req, cleanPath)) {
    return res.status(403).json({ error: { type: 'Forbidden', message: 'Resource is locked.' } });
  }
  const content = getContent(cleanPath, sessionId);
  const versions = contentVersions.get(cleanPath) || [];
  const body = jsonBody(req);
  const version = Number(body.version);
  const snapshot = versions.find((v) => v.version === version);
  if (!content || !snapshot) {
    return res.status(404).json({ error: { type: 'NotFound', message: `${cleanPath} has no version ${body.version}` } });
  }
  versions.push({ version: versions.length, time: new Date().toISOString(), content: JSON.parse(JSON.stringify(content)) });
  contentVersions.set(cleanPath, versions);
  setSessionContent(sessionId, cleanPath, { ...JSON.parse(JSON.stringify(snapshot.content)), modified: new Date().toISOString() });
  return res.json({ message: `${content.title} has been reverted to revision ${version}.` });
});

/**
 * GET /@history — the version + workflow trail the admin's History view lists.
 * The workflow half comes off the content's own workflow_history, which is
 * where a transition wrote it, so the trail grows as the demo publishes and
 * retracts.
 */
app.get(/.*\/@history$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@history$/, '') || '/').replace(/\/+$/, '') || '/';
  const content = getContent(cleanPath, getSessionId(req));
  let versions = contentVersions.get(cleanPath) || [];
  if (versions.length === 0) {
    versions = Array.from({ length: SYNTH_VERSIONS }, (_, n) => ({
      version: n,
      time: new Date(Date.parse('2026-01-01T09:00:00Z') + n * 86400000).toISOString(),
    }));
  }
  // Every saved state is a version, the newest being what the page holds now
  // (@history/<n> already serves it): a page that has been saved lists it too.
  if (contentVersions.get(cleanPath)?.length && content) {
    versions = [...versions, { version: versions.length, time: content.modified }];
  }
  const versioning = versions.map((v) => ({
    '@id': `http://localhost:${PORT}${cleanPath}/@history/${v.version}`,
    actor: { '@id': null, fullname: 'Admin User', id: 'admin', username: 'admin' },
    comments: '',
    may_revert: true,
    time: v.time,
    transition_title: 'Edited',
    type: 'versioning',
    version: v.version,
  }));
  const workflow = workflowTrail(content).map((h, n) => ({
    '@id': `http://localhost:${PORT}${cleanPath}/@history/${n + 1}`,
    action: h.action,
    actor: { '@id': null, fullname: 'Admin User', id: 'admin', username: 'admin' },
    comments: h.comments,
    review_state: h.review_state,
    state_title: h.title,
    time: h.time,
    transition_title: h.title,
    type: 'workflow',
  }));
  res.json([...versioning, ...workflow].sort((a, b) => (a.time < b.time ? 1 : -1)));
});

app.post(/.*\/@workingcopy$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@workingcopy$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);
  const content = getContent(cleanPath, sessionId);
  if (!content) return res.status(404).json({ error: { type: 'NotFound' } });

  const segments = cleanPath.split('/');
  const id = segments.pop();
  const copyPath = [...segments, `copy_of_${id}`].join('/') || '/';

  // A copy goes through the workflow from its start, whatever its original's
  // state: visitors can't see it, while the published original stays put.
  setSessionContent(sessionId, copyPath, { ...content, id: `copy_of_${id}`, review_state: 'private', workflow_history: {}, is_working_copy: true });
  if (!sessionWorkingCopies[sessionId]) sessionWorkingCopies[sessionId] = {};
  sessionWorkingCopies[sessionId][copyPath] = cleanPath;
  const time = Date.now() / 1000;
  sessionIterateLocks[sessionId] = {
    ...sessionIterateLocks[sessionId],
    [cleanPath]: {
      locked: true,
      stealable: false,
      name: 'iterate.lock',
      creator: requestUser(req),
      creator_name: requestUser(req),
      creator_url: `${req.protocol}://${req.get('host')}/author/${requestUser(req)}`,
      time,
      created: new Date(Math.floor(time) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      token: `mock-iterate-lock-${Math.random().toString(36).slice(2)}`,
      timeout: 31557600,
    },
  };

  res.status(201).json({ '@id': `http://localhost:${PORT}${copyPath}` });
});

// The relation catalog, as plone.restapi's @relations answers it for one kind.
// plone.app.iterate's working copies, and a content relation field (each
// page's summaries, e.g. relatedItems) asked by its `target`: the pages whose
// field names that page.
app.get('{/*path}/@relations', (req, res) => {
  const name = req.query.relation;
  const sessionId = getSessionId(req);
  const summary = (path) => {
    const content = getContent(path, sessionId);
    return {
      '@id': `http://localhost:${PORT}${path}`,
      '@type': content['@type'],
      title: content.title,
      description: content.description || '',
      review_state: reviewStateOf(content),
      UID: content.UID,
    };
  };
  // A stored reference names a path as written, or (content authored for a
  // site root, as mountInternalRefs reads it) under its page's own mount.
  const names = (ref, fromPath, targetPath) => {
    const asPath = new URL(ref, `http://localhost:${PORT}`).pathname.replace(/\/$/, '');
    const prefix = prefixMountOf(fromPath);
    return [asPath, prefix && prefix + asPath].some((p) => p && resolveContentReference(p, sessionId) === targetPath);
  };
  const naming = (targetPath) => allContentPaths(sessionId).filter((p) => {
    const values = rawContentForComponents(p, sessionId)?.[name];
    return Array.isArray(values) && values.some((v) => v?.['@id'] && names(v['@id'], p, targetPath));
  });
  let items = [];
  if (name === 'iterate-working-copy') {
    items = Object.entries(sessionWorkingCopies[sessionId] ?? {}).map(([copy, baseline]) => ({ source: summary(baseline), target: summary(copy) }));
  } else if (req.query.target) {
    const targetPath = resolveContentReference(req.query.target, sessionId);
    if (!targetPath) return res.status(404).end();
    items = naming(targetPath).map((p) => ({ source: summary(p), target: summary(targetPath) }));
  }
  res.json({ relations: { [name]: { items, items_total: items.length } } });
});

app.get(/.*\/@workingcopy$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@workingcopy$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);
  const baseline = workingCopyOf(cleanPath, sessionId);
  const copy = copyOutOf(cleanPath, sessionId);
  res.json({
    working_copy: copy ? { '@id': `http://localhost:${PORT}${copy}` } : null,
    working_copy_of: baseline ? { '@id': `http://localhost:${PORT}${baseline}` } : null,
  });
});

function endWorkingCopy(req, res) {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@workingcopy$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);
  const baseline = workingCopyOf(cleanPath, sessionId);
  if (!baseline) {
    return res.status(400).json({
      error: { type: 'BadRequest', message: 'Not a working copy' },
    });
  }
  delete sessionWorkingCopies[sessionId][cleanPath];
  delete sessionIterateLocks[sessionId]?.[baseline];

  // Checking in (PATCH) puts what the copy holds on the original, which keeps
  // its own address, state and trail. Discarding (DELETE) leaves it as it was.
  if (req.method === 'PATCH') {
    const original = getContent(baseline, sessionId);
    const { id: _id, review_state: _state, workflow_history: _trail, is_working_copy: _copy, ...held } = getContent(cleanPath, sessionId);
    setSessionContent(sessionId, baseline, { ...original, ...held, modified: new Date().toISOString() });
  }

  // The copy stops existing. Applying it merges it into the baseline and
  // discarding it throws it away — either way there is no document left at
  // this path, and leaving one behind put a stray `copy_of_*` in every listing
  // for the rest of the session.
  if (sessionContent[sessionId]) delete sessionContent[sessionId][cleanPath];
  if (!sessionDeletions[sessionId]) sessionDeletions[sessionId] = new Set();
  sessionDeletions[sessionId].add(cleanPath);

  // Plone answers neither with a body.
  res.status(204).end();
}

app.patch(/.*\/@workingcopy$/, endWorkingCopy);
app.delete(/.*\/@workingcopy$/, endWorkingCopy);

app.get(/.*\/@sharing$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@sharing$/, '') || '/').replace(/\/+$/, '') || '/';
  const sharing = getSharing(cleanPath, getSessionId(req));
  if (!req.query.search) return res.json(sharing);
  // A search adds whom it finds to those already listed (sharing_search.resp).
  const listed = new Set(sharing.entries.map((e) => e.id));
  const found = principals
    .findPrincipals(req, req.query.search)
    .filter((e) => !listed.has(e.id))
    .map((e) => ({ disabled: false, login: null, ...e, roles: noRoles() }));
  res.json({ ...sharing, entries: [...sharing.entries, ...found] });
});

app.post(/.*\/@sharing$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@sharing$/, '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);
  const current = getSharing(cleanPath, sessionId);

  let body;
  try {
    body = jsonBody(req);
  } catch (err) {
    // plone.restapi's sharing answers a body it cannot read with a 400.
    if (!(err instanceof DeserializationError)) throw err;
    return res.status(400).json({ error: { type: 'DeserializationError', message: err.message } });
  }

  const byId = new Map(current.entries.map((e) => [e.id, e]));
  for (const incoming of body.entries ?? []) {
    const existing = byId.get(incoming.id);
    byId.set(incoming.id, {
      disabled: false,
      login: null,
      title: incoming.id,
      type: incoming.type ?? 'user',
      ...existing,
      id: incoming.id,
      roles: { ...noRoles(), ...(existing?.roles ?? {}), ...incoming.roles },
    });
  }

  if (!sessionSharing[sessionId]) sessionSharing[sessionId] = {};
  sessionSharing[sessionId][cleanPath] = {
    available_roles: AVAILABLE_ROLES,
    entries: [...byId.values()],
    inherit: body.inherit ?? current.inherit,
  };
  res.status(204).end();
});

// Users, groups, roles, the user schema, control panels and content rules.
const principals = principalsAndRules.register(app, {
  getSessionId,
  origin: API_ORIGIN,
  titleOf: (urlPath) => loadRawContentFromDisk(urlPath)?.title || urlPath,
});

/**
 * The account summary @login echoes back.
 *
 * Not a user directory: users live in mock-principals-and-rules.cjs, which
 * owns `/@users`. There used to be a second list here, left over from before
 * that move, and keeping two was its own bug — the module seeds `Ed Editor`
 * while this said `Edith Editor`, so a search by name matched in one and not
 * the other depending on which file answered.
 *
 * Shaped from the login alone, because that is all @login knows: this mock
 * accepts any credentials by design, so the account IS whoever just signed in.
 * The module registers that same name against the session when a request
 * arrives with the token (see signedInAs there), which is how the two agree.
 */
function userRecord(id) {
  return {
    '@id': `${API_ORIGIN}/@users/${id}`,
    id,
    username: id,
    fullname: id === 'admin' ? 'Admin User' : id,
    email: `${id}@example.com`,
    description: '',
    location: '',
    home_page: '',
    portrait: null,
    roles: ['Manager', 'Authenticated'],
    groups: {
      '@id': `${API_ORIGIN}/@users`,
      items: [{ id: 'AuthenticatedUsers', title: 'AuthenticatedUsers' }],
      items_total: 1,
    },
  };
}

// NO @users route here. main moved users into mock-principals-and-rules.cjs,
// which registers `/@users/:userid` from `register()` above — earlier than
// anything here, so an Express route added at this point can never run. One
// was, restored through the merge, and it sat here looking like the thing that
// answered: it did not, and the test that relied on it failed with a 404 that
// pointed at neither file.
//
// The module answers from the session's own users, and a request that carries
// a token is known to it (see signedInAs there). What @login echoes about the
// account that just signed in is shaped by userRecord above.

/**
 * GET /@types/:typeName
 * Get content type schema
 */
/**
 * A type's schema as this session's site serves it: the fields the site
 * marks language independent carry `multilingual_options`, as plone.restapi
 * reports a field that provides ILanguageIndependentField.
 */
function getTypeSchema(typeName, sessionId) {
  const schema = loadTypeSchema(typeName);
  const marked = siteFeaturesFor(sessionId).languageIndependent?.[typeName] || [];
  for (const field of marked) {
    if (schema.properties?.[field]) {
      schema.properties[field] = {
        ...schema.properties[field],
        multilingual_options: { language_independent: true },
      };
    }
  }
  return schema;
}

/** Fields of a type that are language independent on this session's site. */
function languageIndependentFields(typeName, sessionId) {
  return Object.entries(getTypeSchema(typeName, sessionId).properties || {})
    .filter(([, field]) => field?.multilingual_options?.language_independent)
    .map(([name]) => name);
}

/** @types answers 500 for a type this session says cannot be serialised. */
function sendTypeSchema(req, res, typeName) {
  const sessionId = getSessionId(req);
  if (siteFeaturesFor(sessionId).failingTypes?.includes(typeName)) {
    return res.status(500).json({
      type: 'TypeError',
      message: `The schema of ${typeName} cannot be serialised`,
    });
  }
  res.json(getTypeSchema(typeName, sessionId));
}

function loadTypeSchema(typeName) {
  const schemaPath = path.join(
    import.meta.dirname,
    'api',
    `schema-${typeName.toLowerCase()}.json`
  );

  const baseSchemaPath = path.join(import.meta.dirname, 'api', 'schema-base.json');
  const base = fs.existsSync(baseSchemaPath)
    ? JSON.parse(fs.readFileSync(baseSchemaPath, 'utf-8'))
    : { properties: {}, fieldsets: [] };

  let schema;
  if (fs.existsSync(schemaPath)) {
    schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
  } else {
    // Return default Document schema
    schema = {
      title: typeName,
      properties: {
        title: {
          title: 'Title',
          type: 'string',
        },
        description: {
          title: 'Summary',
          type: 'string',
        },
        blocks: {
          title: 'Blocks',
          type: 'object',
        },
        blocks_layout: {
          title: 'Blocks Layout',
          type: 'object',
        },
      },
      required: ['title'],
      fieldsets: [
        {
          id: 'default',
          title: 'Default',
          fields: ['title', 'description'],
        },
      ],
      // Every Plone type says which layouts it has, and the admin's display
      // menu reads it without a guard: `schema.layouts.filter(...)`. A schema
      // without it throws inside the toolbar's More menu and takes the whole
      // menu with it — Manage Translations included — with nothing on screen
      // to say why. A folderish type gets the listing views.
      layouts: ['listing_view', 'summary_view', 'tabular_view', 'album_view'],
    };
  }

  // Merge base schema fields (only add fields not already defined).
  //
  // schema-base.json is the DEXTERITY BEHAVIOURS every content type carries —
  // dates, short name, exclude-from-navigation. The site root carries none of
  // them: it is not a dexterity type. A schema file says so with
  // `mergeBase: false`, and without that opt-out the site root's settings form
  // offers an author a publication date and a way to hide the site from its own
  // menu.
  if (schema.mergeBase === false) {
    delete schema.mergeBase;
    return schema;
  }
  schema.properties = { ...base.properties, ...schema.properties };
  const existingFieldsetIds = new Set((schema.fieldsets || []).map((f) => f.id));
  for (const fs_ of base.fieldsets || []) {
    if (!existingFieldsetIds.has(fs_.id)) {
      schema.fieldsets = [...(schema.fieldsets || []), fs_];
    }
  }

  return schema;
}

/**
 * True when this mock knows the type at all: either it ships a schema file or
 * it is one of the addable types. Real Plone 404s on an unknown type rather
 * than inventing a schema, and adapters have to be able to tell the
 * difference, so the fallback in getTypeSchema must not apply to made-up
 * names.
 */
function isKnownType(typeName) {
  const schemaPath = path.join(
    import.meta.dirname,
    'api',
    `schema-${typeName.toLowerCase()}.json`,
  );
  if (fs.existsSync(schemaPath)) return true;
  if (SITE_TYPES?.has(typeName)) return true;
  return listAddableTypes().some(
    (t) => t['@id'].split('/').pop() === typeName,
  );
}

app.get('/@types/:typeName', (req, res) => {
  const { typeName } = req.params;
  if (!isKnownType(typeName)) {
    return res.status(404).json({
      error: { type: 'NotFound', message: `No such content type: ${typeName}` },
    });
  }
  sendTypeSchema(req, res, typeName);
});

/**
 * GET /@vocabularies/:vocab — minimal vocabulary endpoint. The example Search
 * Shortcuts block reads Keywords (Subject) unique values in site-wide mode.
 */
const VOCAB_ITEMS = {
  // Five, not three, and three of them share a prefix on purpose: a type-ahead
  // is the one caller that asks this endpoint a real question ("what starts
  // with `new`?"), and with no two terms alike every answer was the whole list —
  // which cannot tell a working filter from an ignored one.
  'plone.app.vocabularies.Keywords': [
    'news',
    'newsletter',
    'newsroom',
    'plone',
    'events',
  ],
  // A second one, so a picker that lists vocabularies has something to choose
  // BETWEEN — with one entry, "offers the right list" and "offers any list at
  // all" are the same assertion. Its terms are titled as Plone titles them:
  // the type "Document" reads "Page", so a token echoed as the title would
  // show a type's id where a person expects its name.
  // Every metadata column the catalog holds, as Plone's MetadataFields lists
  // them: a listing result carries these (metadata_fields=_all), so a field
  // mapping can offer a site's own columns without a frontend naming them.
  'plone.app.vocabularies.MetadataFields': [
    { token: 'CreationDate', title: 'Creation date' },
    { token: 'Creator', title: 'Creator' },
    { token: 'Description', title: 'Description' },
    { token: 'EffectiveDate', title: 'Effective date' },
    { token: 'ExpirationDate', title: 'Expiration date' },
    { token: 'ModificationDate', title: 'Modification date' },
    { token: 'Subject', title: 'Subject' },
    { token: 'Title', title: 'Title' },
    { token: 'Type', title: 'Type' },
    { token: 'UID', title: 'UID' },
    { token: 'created', title: 'Created' },
    { token: 'effective', title: 'Effective' },
    { token: 'end', title: 'End' },
    { token: 'exclude_from_nav', title: 'Exclude from navigation' },
    { token: 'expires', title: 'Expires' },
    { token: 'getId', title: 'Short name' },
    { token: 'getObjSize', title: 'Size' },
    { token: 'id', title: 'ID' },
    { token: 'is_folderish', title: 'Is folderish' },
    { token: 'listCreators', title: 'Creators' },
    { token: 'location', title: 'Location' },
    { token: 'mime_type', title: 'MIME type' },
    { token: 'modified', title: 'Modified' },
    { token: 'portal_type', title: 'Portal type' },
    { token: 'review_state', title: 'Review state' },
    { token: 'start', title: 'Start' },
  ],
  'plone.app.vocabularies.ReallyUserFriendlyTypes': [
    { token: 'Document', title: 'Page' },
    { token: 'News Item', title: 'News Item' },
  ],
  // collective.volto.formsupport lists only the captcha providers a site has
  // configured (captcha/vocabularies.py keeps those whose isEnabled() is
  // true): see CONFIGURED_CAPTCHAS.
  'collective.volto.formsupport.captcha.providers': null,
};

// The captcha providers this site can verify. Honeypot needs nothing and is
// always on; reCAPTCHA and hCaptcha need keys and NoRobots questions, which a
// site has only once configured — MOCK_CAPTCHA_PROVIDERS names those (e.g.
// "recaptcha,hcaptcha,hcaptcha_invisible,norobots-captcha").
const CONFIGURED_CAPTCHAS = [
  'honeypot',
  ...String(process.env.MOCK_CAPTCHA_PROVIDERS || '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
];
VOCAB_ITEMS['collective.volto.formsupport.captcha.providers'] = CONFIGURED_CAPTCHAS;
// The vocabularies the content-rule forms read (events, workflow states and
// transitions, groups, roles).
Object.assign(VOCAB_ITEMS, principalsAndRules.EXTRA_VOCABULARIES);

// Optional generated vocabularies, declared by a seed file and switched on
// with VOCAB_SPEC. Used by the adapter contract suite, which needs a
// vocabulary large enough that fetch-everything-and-filter-in-memory shows up
// as a latency failure. Off unless the env var is set, so nothing else here
// changes behaviour.
const GENERATED_VOCABS = {};
if (process.env.VOCAB_SPEC) {
  const specPath = path.resolve(process.cwd(), process.env.VOCAB_SPEC);
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf-8')).vocabularies || {};
  const prefix = process.env.VOCAB_PREFIX || '';
  for (const [name, def] of Object.entries(spec)) {
    GENERATED_VOCABS[`${prefix}${name}`] = Array.from(
      { length: def.generate },
      (_, i) => ({
        token: `${def.tokenPrefix}${i}`,
        title: `${def.titlePrefix}${i}`,
      }),
    );
  }
  console.log(
    `Generated vocabularies: ${Object.entries(GENERATED_VOCABS)
      .map(([k, v]) => `${k} (${v.length})`)
      .join(', ')}`,
  );
}

/**
 * Terms' titles in the languages Plone translates them into, by vocabulary,
 * language and token (plone.app.locales' own, as classic.demo.plone.org
 * serves them). A title not here is the term's own, in English.
 */
const VOCAB_TRANSLATIONS = {
  'plone.app.vocabularies.ReallyUserFriendlyTypes': {
    de: { Document: 'Seite', 'News Item': 'Nachricht' },
    es: { Document: 'Página', 'News Item': 'Noticia' },
    fr: { Document: 'Page', 'News Item': 'Actualité' },
  },
};

/**
 * A vocabulary asked under content (`/fr/@vocabularies/…`), as plone.restapi
 * serves it on any context: answered as at the root, with the context kept
 * for the language (vocabularyLanguage).
 */
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const match = req.path.match(/^(\/.+?)\/@vocabularies(\/[^/]+)?\/?$/);
  if (!match) return next();
  req.vocabularyContext = match[1];
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  req.url = `/@vocabularies${match[2] ?? ''}${query}`;
  next();
});

/**
 * The language Plone negotiates for a vocabulary's titles: the language root
 * folder it is asked under, whatever Accept-Language says; at the root,
 * Accept-Language's first that is one of the site's languages; else the
 * site's default. (Checked on classic.demo.plone.org: `/de/@vocabularies/…`
 * is German with `Accept-Language: es`, and `fr` on a site without French is
 * English.)
 */
function vocabularyLanguage(req) {
  const sessionId = getSessionId(req);
  const root = req.vocabularyContext ? languageRootFor(req.vocabularyContext, sessionId) : null;
  if (root) return rootLanguage(root, sessionId);
  const site = availableLanguages(sessionId);
  for (const part of String(req.get('accept-language') || '').split(',')) {
    const tag = part.split(';')[0].trim().toLowerCase();
    if (!tag) continue;
    if (site.includes(tag)) return tag;
    const base = tag.split('-')[0];
    if (site.includes(base)) return base;
  }
  return DEFAULT_LANGUAGE;
}

/**
 * GET /@vocabularies — the LISTING: every vocabulary this site has, the shape
 * plone.restapi answers with (`@id` + `title`, no token). A field that picks
 * WHICH vocabulary to use reads this.
 */
app.get('/@vocabularies', (req, res) => {
  res.json(
    [...Object.keys(VOCAB_ITEMS), ...Object.keys(GENERATED_VOCABS)].map((name) => ({
      '@id': `http://localhost:${PORT}/@vocabularies/${name}`,
      title: name,
    })),
  );
});

/**
 * Vocabularies a real Plone closes to an anonymous visitor.
 *
 * Not all of them: checked against a live Plone 6.2, anonymously —
 *
 *   plone.app.vocabularies.Keywords                 401
 *   plone.app.vocabularies.Users                    401
 *   plone.app.vocabularies.ReallyUserFriendlyTypes  200
 *   plone.app.vocabularies.MetadataFields           200
 *
 * The two that are closed are the two that expose a site's own data — every
 * keyword in use (including private content's), and every user. Serving these
 * to anyone, as this mock did, is what let a facet UI read a keyword
 * vocabulary in CI and render an empty strip in production (#725).
 */
const ANONYMOUS_FORBIDDEN_VOCABS = new Set([
  'plone.app.vocabularies.Keywords',
  'plone.app.vocabularies.Users',
]);

app.get('/@vocabularies/:vocab', (req, res, next) => {
  if (ANONYMOUS_FORBIDDEN_VOCABS.has(req.params.vocab) && !isAuthenticated(req)) {
    // plone.restapi's own wording and shape, verbatim.
    return res.status(401).json({
      error: {
        type: 'Not authenticated',
        message: `You need to be authenticated to access the vocabulary '${req.params.vocab}'.`,
      },
    });
  }
  next();
});

app.get('/@vocabularies/:vocab', (req, res) => {
  const generated = GENERATED_VOCABS[req.params.vocab];
  if (generated) {
    // Real Plone filters and batches server-side; so must this, or the
    // contract suite's type-ahead latency assertion is meaningless.
    // `?title=` is a case-insensitive substring filter in plone.restapi's
    // serializer — what a type-ahead sends so the server does the narrowing.
    const title = req.query.title;
    const filtered = title
      ? generated.filter((i) => i.title.toLowerCase().includes(String(title).toLowerCase()))
      : generated;
    const size = req.query.b_size ? parseInt(req.query.b_size, 10) : 25;
    const start = req.query.b_start ? parseInt(req.query.b_start, 10) : 0;
    return res.json({
      '@id': `http://localhost:${PORT}/@vocabularies/${req.params.vocab}`,
      items: filtered.slice(start, start + size),
      items_total: filtered.length,
    });
  }

  // A site index vocabulary (siteIndexVocabularies): the index's values, each
  // its own token and title, filtered by `?title=` like any other.
  const indexName = req.params.vocab.startsWith(INDEX_VOCABULARY_PREFIX)
    ? req.params.vocab.slice(INDEX_VOCABULARY_PREFIX.length)
    : undefined;
  if (indexName && siteIndexVocabularies().includes(indexName)) {
    const wanted = String(req.query.title || '').toLowerCase();
    const items = indexUniqueValues(indexName)
      .map((value) => ({ token: value, title: value }))
      .filter((term) => !wanted || term.title.toLowerCase().includes(wanted));
    return res.json({
      '@id': `http://localhost:${PORT}/@vocabularies/${req.params.vocab}`,
      items,
      items_total: items.length,
    });
  }

  if (!VOCAB_ITEMS[req.params.vocab]) {
    return res.status(404).json({
      error: {
        type: 'NotFound',
        message: `No such vocabulary: ${req.params.vocab}`,
      },
    });
  }

  // A term is a bare string where the token is its own title (keywords), or
  // `{ token, title }` where they differ.
  const translated = VOCAB_TRANSLATIONS[req.params.vocab]?.[vocabularyLanguage(req)] ?? {};
  const all = (VOCAB_ITEMS[req.params.vocab] || [])
    .map((v) => (typeof v === 'string' ? { token: v, title: v } : v))
    .map((v) => (translated[v.token] ? { ...v, title: translated[v.token] } : v));
  // `?title=` is a case-insensitive substring filter in plone.restapi's
  // serializer — what a type-ahead sends so the server does the narrowing.
  const title = String(req.query.title || '').toLowerCase();
  const items = title
    ? all.filter((v) => v.title.toLowerCase().includes(title))
    : all;
  res.json({
    '@id': `http://localhost:${PORT}/@vocabularies/${req.params.vocab}`,
    items,
    items_total: items.length,
  });
});

/**
 * GET /rss-stub — canned RSS feed for the RSS Feed example block (the block's
 * feedUrl points here; same-origin so the client-side fetch succeeds).
 */
app.get('/rss-stub', (req, res) => {
  res.type('application/xml').send(
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Stub Feed</title>` +
      `<item><title>Feed One</title><link>http://feed.test/1</link><description>First entry</description><pubDate>Mon, 05 Jan 2026 00:00:00 GMT</pubDate></item>` +
      `<item><title>Feed Two</title><link>http://feed.test/2</link><description>Second entry</description></item>` +
      `</channel></rss>`,
  );
});

/**
 * GET /@types  (and GET /<folder>/@types)
 * List addable content types for the current container. Volto's toolbar
 * Add button reads this to populate the type-picker menu — without it the
 * button is hidden (Toolbar.jsx requires types.length > 0).
 *
 * Document, Folder, Image and File, as an ordinary Plone folder lists them.
 * A container whose data sets `locally_allowed_types` lists only those, as
 * Plone's type constraints (@constraintypes) narrow what it may hold: the
 * editor asks this before it holds an image for upload into a folder.
 */
// `id` and `immediately_addable` are in Plone's @types entries (verified against
// plone/server-dev:6) and were missing here — the same shape
// this file keeps getting wrong by emitting what its callers happened to read rather than
// what Plone serves. `immediately_addable` mirrors `addable` for these two ordinary types.
function listAddableTypes() {
  return [
    {
      // A standard Plone type this mock was missing.
      //
      // It matters for menus: an external link in the navigation is a real `Link`
      // DOCUMENT in Plone, not a separate kind of menu entry — in Plone everything
      // in a tree is content, so its Link is a node referencing itself whose
      // remoteUrl is the payload. Without this type the mock could not hold one,
      // and the adapter's create was refused as an invalid type.
      '@id': `http://localhost:${PORT}/@types/Link`,
      id: 'Link',
      addable: true,
      immediately_addable: true,
      title: 'Link',
    },
    {
      '@id': `http://localhost:${PORT}/@types/Document`,
      id: 'Document',
      addable: true,
      immediately_addable: true,
      title: 'Page',
    },
    {
      '@id': `http://localhost:${PORT}/@types/Folder`,
      id: 'Folder',
      addable: true,
      immediately_addable: true,
      title: 'Folder',
    },
    {
      '@id': `http://localhost:${PORT}/@types/Image`,
      id: 'Image',
      addable: true,
      immediately_addable: true,
      title: 'Image',
    },
    {
      '@id': `http://localhost:${PORT}/@types/File`,
      id: 'File',
      addable: true,
      immediately_addable: true,
      title: 'File',
    },
    {
      // KNOWN, and deliberately not addable.
      //
      // Inka's backend copies Document's type for Template, so a site that
      // edits templates HAS the type — and the admin posts one whenever an
      // author turns a page into a template (RAZZLE_TEMPLATE_TYPE=Template).
      // Leaving it out of the declared types made the create guard refuse
      // exactly that save ("Invalid type: Template"), and the editor sat on
      // /edit waiting for a redirect that could never come.
      //
      // Not offered in the add menu, because that is not how one is made: an
      // author makes a template from a page, never by adding a Template here.
      '@id': `http://localhost:${PORT}/@types/Template`,
      id: 'Template',
      addable: false,
      immediately_addable: false,
      title: 'Template',
    },
  ];
}

/** What the container at `path` lists: every type, or the ones it allows. */
function addableTypesIn(path, sessionId) {
  const allowed = getContent(path, sessionId)?.locally_allowed_types;
  return listAddableTypes().map((type) =>
    allowed && !allowed.includes(type.id)
      ? { ...type, addable: false, immediately_addable: false }
      : type,
  );
}

app.get('/@types', (req, res) => {
  res.json(listAddableTypes());
});
app.get('{/*path}/@types', (req, res) => {
  res.json(addableTypesIn(req.path.replace(/\/@types$/, '') || '/', getSessionId(req)));
});

/**
 * GET /:path/@types/:typeName
 * Get content type schema for a specific content path
 */
app.get('{/*path}/@types/:typeName', (req, res) => {
  const { typeName } = req.params;
  sendTypeSchema(req, res, typeName);
});

/**
 * GET /:path/@breadcrumbs
 * Get breadcrumb trail
 */
app.get('{/*path}/@breadcrumbs', (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@breadcrumbs$/, '') || '/').replace(/\/+$/, '') || '/';
  res.json(buildBreadcrumbsComponent(cleanPath, `http://localhost:${PORT}`, getSessionId(req)));
});

/**
 * GET /:path/@actions
 * Get available actions for content (Edit, View, etc.)
 * Use regex to ensure matching with ++api++ prefix
 */
/**
 * GET /@linkintegrity?uids=<uid> — what links TO these documents.
 *
 * plone.app.linkintegrity keeps a relation catalogue of stored links, which is
 * what makes Plone's delete confirmation able to say "three pages point here".
 * Emulated by SCANNING: walk everything this session can see and look in its
 * blocks for the target — by `resolveuid/<uid>`, which is what Plone rewrites a
 * link to on save, and by the plain path, which is what an authoring tool has
 * before any rewriting. Both, because the contract deliberately does not dictate
 * which encoding a CMS uses.
 *
 * Shape from plone.restapi's LinkIntegrityGet: one entry per uid, the item's own
 * summary plus `breaches` (the SOURCES that link to it, each with an '@id') and
 * `items_total` (how many things are inside it). A missing `uids` is a 400 there,
 * so it is one here.
 */
app.get(/^(?:\/\+\+api\+\+)?\/@linkintegrity$/, (req, res) => {
  const sessionId = getSessionId(req);
  const raw = req.query.uids;
  const uids = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  if (uids.length === 0) {
    return res.status(400).json({
      error: { type: 'BadRequest', message: 'Missing parameter "uids"' },
    });
  }

  const paths = allContentPaths(sessionId);
  const out = [];
  for (const uid of uids) {
    const targetPath = uidToPathMap[uid]
      || paths.find((p) => getContent(p, sessionId)?.UID === uid);
    if (!targetPath) {
      return res.status(404).json({
        error: { type: 'NotFound', message: `No object with UID ${uid}` },
      });
    }
    const needles = [`resolveuid/${uid}`, targetPath];
    const breaches = [];
    for (const candidate of paths) {
      if (candidate === targetPath) continue;
      const source = getContent(candidate, sessionId);
      if (!source) continue;
      // The blocks as stored — a link lives inside slate values, teaser hrefs,
      // listing criteria. Serialising and searching finds all of them without
      // this file needing to know any block's shape, which is the same reason
      // the block engine holds no block knowledge.
      const haystack = JSON.stringify(source.blocks ?? {});
      // A BOUNDARY, not a substring. '/news' occurs inside
      // '/news/first-post', so includes() reported a link to a CHILD as a link
      // to its parent — a delete warning that fires for that teaches editors to
      // dismiss it. Excluding a following path separator (as well as word
      // characters) is what plone.app.linkintegrity gets for free from its
      // relation catalogue.
      const linked = needles.some((needle) =>
        new RegExp(`${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w\\-/])`).test(
          haystack,
        ),
      );
      if (!linked) continue;
      breaches.push({
        '@id': `${API_ORIGIN}${candidate}`,
        title: source.title ?? candidate,
        '@type': source['@type'],
      });
    }
    const contained = paths.filter((p) => p.startsWith(`${targetPath}/`)).length;
    const item = getContent(targetPath, sessionId);
    out.push({
      '@id': `${API_ORIGIN}${targetPath}`,
      title: item?.title ?? targetPath,
      '@type': item?.['@type'],
      breaches,
      items_total: contained,
    });
  }
  return res.json(out);
});

app.get(/.*\/@actions$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@actions$/, '') || '/').replace(/\/+$/, '') || '/';
  res.json(buildActionsComponent(cleanPath, `http://localhost:${PORT}`, getSessionId(req)));
});

/**
 * GET /<path>/@navigation, /<path>/@navroot — sibling components reachable
 * via the @id stubs that @components emits when not in ?expand=. Same
 * builders feed the inline expansion path.
 */
app.get(/.*\/@navigation$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@navigation$/, '') || '/').replace(/\/+$/, '') || '/';
  const baseUrl = `http://localhost:${PORT}`;
  // Real Plone honors `?expand.navigation.depth=N` and
  // `?expand.navigation.root_path=/some/path`. Default: rooted at the path's
  // navigation root (the site, or the language folder for a path inside one),
  // depth 1, as buildNavigationComponent is.
  const depthParam = req.query['expand.navigation.depth'];
  const rootPathParam = req.query['expand.navigation.root_path'];
  if (depthParam !== undefined || rootPathParam !== undefined) {
    const depth = depthParam !== undefined ? parseInt(depthParam, 10) : 1;
    const rootPath = rootPathParam || languageRootFor(cleanPath, getSessionId(req)) || '/';
    res.json({
      '@id': `${baseUrl}${cleanPath}/@navigation`,
      // No filtering here: getNavigationItems already drops what this
      // reader may not view (mayView), for every level of the subtree.
      items: getNavigationItems(rootPath, depth, baseUrl, getSessionId(req)),
    });
    return;
  }
  const navigation = buildNavigationComponent(
    cleanPath,
    baseUrl,
    getSessionId(req),
  );
  res.json(navigation);
});

app.get(/.*\/@navroot$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@navroot$/, '') || '/').replace(/\/+$/, '') || '/';
  res.json(buildNavrootComponent(cleanPath, `http://localhost:${PORT}`, getSessionId(req)));
});

/**
 * GET /@aliases or /:path/@aliases
 * plone.app.redirector aliases (manual redirects). On the site root the
 * response lists every alias; on a context it filters to aliases that
 * target that context (path or descendant), matching plone.restapi's
 * `@aliases` GET behavior in Plone 6.2.
 */
app.get(/.*\/@aliases$/, (req, res) => {
  const cleanPath = (req.path.replace('/++api++', '').replace(/\/?@aliases$/, '') || '/').replace(/\/+$/, '') || '/';
  const baseUrl = `http://localhost:${PORT}`;
  const all = getAllRedirects();
  const items = cleanPath === '/'
    ? all
    : all.filter((a) => a['redirect-to'] === cleanPath || a['redirect-to'].startsWith(cleanPath + '/'));
  res.json({
    '@id': `${baseUrl}${cleanPath === '/' ? '' : cleanPath}/@aliases`,
    items,
    items_total: items.length,
  });
});

/**
 * POST /@querystring-search
 * Search for content using Volto's querystring format.
 * Used by listing blocks to fetch query results.
 *
 * Request body:
 * {
 *   query: [{ i: 'portal_type', o: 'plone.app.querystring.operation.selection.any', v: ['Document'] }],
 *   sort_on: 'effective',
 *   sort_order: 'descending',
 *   b_start: 0,
 *   b_size: 10,
 *   metadata_fields: '_all'
 * }
 */
app.post('{/*path}/@querystring-search', (req, res) => {
  const contextPath = req.path.replace('/++api++/@querystring-search', '').replace('/@querystring-search', '');
  const baseUrl = `http://localhost:${PORT}`;

  let body;
  try {
    body = jsonBody(req);
  } catch (err) {
    // plone.restapi's querystring-search: `raise BadRequest(str(err))`.
    if (!(err instanceof DeserializationError)) throw err;
    return res.status(400).json({ type: 'BadRequest', message: err.message });
  }
  const { query = [], sort_on, sort_order, b_start = 0, b_size = 10, limit } = body;
  console.log('[MOCK-API] @querystring-search query:', JSON.stringify(query));
  // The SearchableText term, once the criteria are applied: with no sort_on,
  // the matches are ranked by it (rankByRelevance).
  let searchedText = null;

  // An operation the site does not have is a 400, as in Plone — never a
  // silent match-everything. See searchableTextOperations.
  const unsupported = query.find(
    (c) =>
      c.i === 'SearchableText' && !searchableTextOperations().includes(c.o),
  );
  if (unsupported) {
    return res.status(400).json({
      message: 'Invalid query.',
      type: 'BadRequest',
    });
  }

  // Extract the "root" path from the path criteria so depth (below) can
  // compute "how far below root is this item". Real Plone applies depth
  // relative to each path criterion; for our use we only support one path
  // criterion at a time — which matches sectionNav's listing config.
  // Resolve `..` / `.` segments in a path the way real Plone does for relativePath.
  // A name goes down only into a child that exists: Plone's _relativePath
  // leaves a name the folder has no child of where it is.
  const resolveRelativePath = (base, rel) => {
    const stack = base.split('/').filter(Boolean);
    for (const seg of rel.split('/').filter(Boolean)) {
      if (seg === '.') continue;
      if (seg === '..') stack.pop();
      else if (contentDirMap['/' + [...stack, seg].join('/')]) stack.push(seg);
    }
    return '/' + stack.join('/');
  };

  // Plone encodes path-criterion depth in the criterion VALUE as
  // `path::depth` (e.g. `/docs/examples::1`, `.::2`). A bare path is a
  // recursive query. The top-level `depth` field on the request body is
  // NOT honoured by Plone's @querystring-search — verified against
  // demo.plone.org — so it is deliberately ignored here.
  // The path index takes three operations (a real Plone's @querystring says so:
  // absolutePath, path, relativePath). `path` ("Navigation path") and
  // `absolutePath` are the SAME query -- asked of a live backend, `/blog`
  // under either answers the same 62 items, and `/blog::1` the same 34 -- so
  // they are one branch here. One site stores `string.path` in 9 of its 12
  // path criteria, and reading only absolutePath left those listings
  // unfiltered.
  const isAbsolutePathQuery = (operation) =>
    operation.includes('absolutePath') || operation.endsWith('.string.path');

  const splitPathDepth = (v) => {
    const s = typeof v === 'string' ? v : '';
    const sep = s.indexOf('::');
    if (sep === -1) return { path: s, depth: null };
    const n = parseInt(s.slice(sep + 2), 10);
    return { path: s.slice(0, sep), depth: Number.isNaN(n) ? null : n };
  };

  // An Absolute path not starting with `/` is a UID (the editor stores the
  // folder picked by its UID): Plone searches that folder's path, and the
  // site root for a UID it has no item of (measured on a live site).
  const absolutePathOf = (v) => {
    const { path } = splitPathDepth(v);
    if (!path || path.startsWith('/')) return path;
    const found = Object.keys(contentDirMap).find((itemPath) => {
      const raw = loadRawContentFromDisk(itemPath);
      return raw && (raw.UID || `${raw.id || itemPath.split('/').pop()}-uid`) === path;
    });
    return found ?? '/';
  };

  // Resolved before the items are gathered, because it decides WHICH items
  // there are rather than filtering them afterwards.
  const inactiveShown = showsInactive(query, getSessionId(req));

  let depthRoot = null;
  let pathDepth = null;
  for (const cond of query) {
    if (cond.i !== 'path') continue;
    const { path: pathV, depth: critDepth } = splitPathDepth(cond.v);
    if (critDepth !== null) pathDepth = critDepth;
    if (isAbsolutePathQuery(cond.o)) {
      depthRoot = absolutePathOf(cond.v);
    } else if (cond.o.includes('relativePath')) {
      let rel = pathV;
      if (rel === '.' || rel === '') rel = '';
      depthRoot = rel ? resolveRelativePath(contextPath, rel) : contextPath;
    }
  }

  // Get all content items using raw content (no enrichment needed for search).
  // loadContentFromDisk enriches every item (resolveuid, image scales, components)
  // which is extremely slow with 70+ items. Search results only need basic fields.
  // The site root is a result too: Plone 6 catalogs it (a search of `/::0`
  // answers it alone). So is a mount's root with no data.json of its own: it
  // answers as a folder (mountRootFolder), and a search of its path finds it
  // as Plone finds any folder at its own path.
  const mountRoots = CONTENT_MOUNTS.map(({ mountPath }) => mountPath).filter(
    (mountPath) => mountPath !== '/' && !contentDirMap[mountPath],
  );
  let allItems = [...Object.keys(contentDirMap), ...mountRoots]
    .map((itemPath) => {
      const raw = loadRawContentFromDisk(itemPath);
      if (!raw) return null;
      // Add @id and UID like enrichContent would, but skip expensive processing
      return {
        ...raw,
        '@id': `${baseUrl}${itemPath}`,
        UID: raw.UID || `${raw.id || itemPath.split('/').pop()}-uid`,
        id: raw.id || itemPath.split('/').pop(),
      };
    })
    .filter((content) => content !== null)
    .filter((content) => mayView(content, getSessionId(req)))
    // Outside its publication dates, an item is not in the catalog — unless
    // the query carried a show_inactive the reader's roles satisfy.
    .filter((content) => inactiveShown || isEffective(content))
    // plone.restapi leaves out the page the search is asked from, whatever
    // the query, unless it is the site root (querystringsearch/get.py:
    // "Exclude 'self' content item"). A listing that must show its own page
    // asks from the root (ploneFetchItems' includeContext).
    .filter((content) => contextPath === '' || contextPath === '/' || new URL(content['@id']).pathname !== contextPath);

  // Apply query filters
  // plone.app.querystring `selection.*` operations apply by index TYPE,
  // not index name: FieldIndexes (portal_type, review_state — one value
  // per item) and KeywordIndexes (Subject — a list per item) share the
  // same .any/.all/.none semantics. indexValue says what each index holds
  // for an item, so the single handler below covers them all instead of
  // per-index branches that drift.
  const accessorFor = (index) =>
    hasIndexProjection(index)
      ? (item) => indexValue(item, index, getSessionId(req)) ?? []
      : null;

  /** Criteria no branch below could apply: a 400 after the loop, never a silent pass. */
  const unapplied = [];

  for (const condition of query) {
    const { i: index, o: operation } = condition;
    // For path criteria the value may carry a `::depth` suffix — strip it
    // for the path match (depth is applied separately, below).
    const value =
      index === 'path'
        ? isAbsolutePathQuery(operation)
          ? absolutePathOf(condition.v)
          : splitPathDepth(condition.v).path
        : condition.v;

    if (operation.includes('selection')) {
      // Generic plone.app.querystring selection filter (see selectionFields):
      //   .all  — item has every wanted value (KeywordIndex only — a
      //           FieldIndex item has one value, so .all of 2+ matches none)
      //   .none — item has no wanted value (nav listings use this to drop
      //           Image/File from portal_type)
      //   .any  — item has at least one wanted value (default)
      const accessor = accessorFor(index);
      const wanted = Array.isArray(value) ? value : [value];
      if (!accessor) {
        // Same reason as the refusal below: an index with no projection here
        // filters nothing, and that reads like a filter everything passed.
        unapplied.push(`selection on '${index}' (indexValue has no projection)`);
      } else if (operation.endsWith('.all')) {
        allItems = allItems.filter((item) =>
          wanted.every((w) => accessor(item).includes(w)),
        );
      } else if (operation.endsWith('.none')) {
        allItems = allItems.filter((item) =>
          !wanted.some((w) => accessor(item).includes(w)),
        );
      } else {
        allItems = allItems.filter((item) =>
          wanted.some((w) => accessor(item).includes(w)),
        );
      }
    } else if (index === 'path' && isAbsolutePathQuery(operation)) {
      // Filter by path. The trailing '/' ensures `/foo` matches `/foo/bar` and
      // not `/foobar`.
      //
      // Whether basePath ITSELF is a result depends on the depth, as measured
      // on a live Plone: `::1` answers its children without it; no depth,
      // `::0` (it alone) and any other depth (`::2`, `::20`) answer it too.
      // (Asked from a page, that page itself is never a result: see where
      // allItems is built.)
      const basePath = value || '/';
      if (basePath === '/' && splitPathDepth(condition.v).depth === 1) {
        allItems = allItems.filter((item) => new URL(item['@id']).pathname !== '/');
      } else if (basePath !== '/') {
        const prefix = basePath.endsWith('/') ? basePath : basePath + '/';
        const withFolder = splitPathDepth(condition.v).depth !== 1;
        allItems = allItems.filter((item) => {
          const itemPath = new URL(item['@id']).pathname;
          return itemPath.startsWith(prefix) || (withFolder && itemPath === basePath);
        });
      }
    } else if (index === 'path' && operation.includes('relativePath')) {
      // Filter by relative path from context.
      // '.' means current context, '..' means parent, etc.
      // (The context page itself is already left out, as it is for every
      // query asked from a page: see where allItems is built.)
      let relValue = value || '';
      if (relValue === '.' || relValue === '') {
        relValue = '';
      }
      // Plone resolves it to an absolute path and searches that, so the
      // folder is a result as for absolutePath (above): except at depth 1.
      const fullPath = relValue ? resolveRelativePath(contextPath, relValue) : contextPath;
      if (fullPath === '/' && splitPathDepth(condition.v).depth === 1) {
        allItems = allItems.filter((item) => new URL(item['@id']).pathname !== '/');
      } else if (fullPath !== '/') {
        const withFolder = splitPathDepth(condition.v).depth !== 1;
        allItems = allItems.filter((item) => {
          const itemPath = new URL(item['@id']).pathname;
          return itemPath.startsWith(fullPath + '/') || (withFolder && itemPath === fullPath);
        });
      }
    } else if (
      index === 'SearchableText' &&
      (operation.includes('string.contains') ||
        operation.includes('string.search'))
    ) {
      // Full-text search across title/description/id and the blocks' text, as the
      // catalog has it for this session. `contains` mirrors
      // Plone 6.2's plone.app.querystring 3.0.0 munging — each word must
      // prefix-match a word token. `search` exists only in fork mode (see
      // searchableTextOperations; stock mode 400s it above) and keeps the raw
      // term's operators (matchRawSearch).
      if (value) {
        searchedText = value;
        const matches = operation === TEXT_SEARCH ? matchRawSearch : matchSearchableText;
        allItems = allItems.filter((item) =>
          matches(
            value,
            item,
            blocksSearchableText(getContent(new URL(item['@id']).pathname, getSessionId(req))?.blocks),
          ),
        );
      }
    } else if (index === 'Title' && operation.includes('string.contains')) {
      // The Title index is its own catalog index, distinct from SearchableText.
      // Without this branch a Title criterion matched nothing in the chain and
      // was dropped, so the endpoint returned the whole collection and any
      // test asserting "the filter found something" passed without filtering.
      if (value) {
        allItems = allItems.filter((item) => matchTextIndex(value, item.title));
      }
    } else if (index === 'Description' && operation.includes('string.contains')) {
      // Description is a ZCTextIndex too, asked the same way as Title: whole
      // words, and a trailing * for a prefix, never a substring. A live Plone
      // 6.2's @querystring gives this index exactly one operation,
      // string.contains, which is why there is nothing else to handle here.
      //
      // Worth keeping because of what its absence cost: with no branch the
      // criterion was unapplied, which first meant "return the whole
      // collection" and then, once an unapplied criterion became a 400, meant
      // a site whose search names Description could not be served at all.
      if (value) {
        allItems = allItems.filter((item) => matchTextIndex(value, item.description));
      }
    } else if (operation.includes('.operation.date.')) {
      // A date index (effective, created, modified, start, end, expires) asked
      // for a window: see dateWindow for how each operation builds one. Like
      // Plone's DateIndex, an item with no date is not in the index and so
      // matches no range, and a value the operation cannot read drops the
      // criterion rather than failing the query.
      const window = dateWindow(operation, value);
      if (window === undefined) {
        unapplied.push(`'${index}' with date operation '${operation}'`);
      } else if (window !== null) {
        allItems = allItems.filter((item) => {
          if (!item[index]) return false;
          const t = new Date(item[index]).getTime();
          if (Number.isNaN(t)) return false;
          if (window.min !== undefined && t < window.min) return false;
          if (window.max !== undefined && t > window.max) return false;
          return true;
        });
      }
    } else if (operation.includes('.operation.int.')) {
      // An int index (getObjPositionInParent): _intEqual, _intLargerThan and
      // _intLessThan, each dropping the criterion for a value that is not an
      // integer, and the comparisons inclusive because they are catalog ranges.
      const wanted = Number.parseInt(value, 10);
      if (!Number.isNaN(wanted)) {
        const family = operation.replace(/^.*\.operation\.int\./, '');
        allItems = allItems.filter((item) => {
          const have = Number(indexValue(item, index, getSessionId(req)));
          if (Number.isNaN(have)) return false;
          if (family === 'largerThan') return have >= wanted;
          if (family === 'lessThan') return have <= wanted;
          return have === wanted;
        });
      }
    } else if (
      operation.endsWith('.string.is') ||
      operation.endsWith('.string.isNot') ||
      operation.endsWith('.reference.is')
    ) {
      // A field index asked for equality: _equal and _excludes. (Plone's
      // _contains IS _equal — on a field index there is no substring to
      // contain — so Title and Description, which are text indexes, keep
      // their own branches above and everything else lands here.)
      //
      // _referenceIs takes a UID or a path and compares the index to the UID,
      // resolving a path to the thing at it first.
      const wanted = [].concat(value ?? []).map((v) => {
        if (!operation.endsWith('.reference.is')) return v;
        const asPath = String(v).split('::')[0];
        if (!asPath.includes('/')) return asPath;
        const raw = loadRawContentFromDisk(asPath) || getContent(asPath, getSessionId(req));
        return raw ? raw.UID || `${raw.id || asPath.split('/').pop()}-uid` : asPath;
      });
      const isNot = operation.endsWith('.string.isNot');
      allItems = allItems.filter((item) => {
        const have = [].concat(indexValue(item, index, getSessionId(req)) ?? []);
        const hit = wanted.some((w) => have.includes(w));
        return isNot ? !hit : hit;
      });
    } else if (operation.endsWith('.string.currentUser')) {
      // _currentUser compares the index to the authenticated user's id. Asked
      // by an anonymous visitor there is no id, and nothing can match it.
      const me = requestUser(req);
      allItems = allItems.filter(
        (item) => me !== null && [].concat(indexValue(item, index, getSessionId(req)) ?? []).includes(me),
      );
    } else if (operation.includes('showInactive')) {
      // Already applied where the items were gathered (inactiveShown): it is
      // one boolean for the whole query, not a filter on each item.
    } else if (operation.includes('boolean')) {
      // A boolean index (exclude_from_nav; a site's seo_noindex, kitconcept.seo's
      // "No Index"). Mirrors Plone's plone.app.querystring.operation.boolean.
      // {isFalse,isTrue}: an item without the field is False, as a site's
      // indexer makes it, so isFalse finds every item nobody ticked.
      const wantTrue = operation.includes('isTrue');
      allItems = allItems.filter((item) => (item[index] === true) === wantTrue);
      // Note: `review_state` and `Subject` selection.{any,all,none} are
      // handled generically above via `selectionFields` (which already
      // maps both indices), so we don't need explicit branches here.
    } else {
      // Never drop a criterion quietly. An ignored filter returns the whole
      // collection, which looks exactly like a filter that matched everything
      // — the failure mode that hid the missing Title branch above, and that
      // left one site's nine `string.path` listings unfiltered in every test
      // for as long as the warning was only a warning. A criterion this mock
      // cannot apply is now refused, as an operation the site does not have
      // already is: a gap fails a test instead of weakening it.
      unapplied.push(`'${index}' with operation '${operation}'`);
    }
  }

  if (unapplied.length > 0) {
    console.warn(`[MOCK-API] @querystring-search: cannot apply ${unapplied.join('; ')}`);
    return res.status(400).json({
      message: `Invalid query: this mock cannot apply ${unapplied.join('; ')}.`,
      type: 'BadRequest',
    });
  }

  // Apply depth limit from the path criterion's `::depth` suffix (parsed
  // into pathDepth above). `path::1` under /docs returns /docs/foo but
  // not /docs/foo/bar; a bare path is recursive (no limit).
  if (typeof pathDepth === 'number' && depthRoot !== null) {
    const rootSegments = depthRoot.split('/').filter(Boolean).length;
    const maxSegments = rootSegments + pathDepth;
    allItems = allItems.filter((item) => {
      const itemSegments = new URL(item['@id']).pathname.split('/').filter(Boolean).length;
      return itemSegments <= maxSegments;
    });
  }

  // Sort items. Plone's `sort_order: descending` reverses the whole result
  // sequence — tied items included — see catalogComparator.
  const comparator = catalogComparator(sort_on);
  if (comparator) {
    allItems.sort(comparator);
    if (sort_order === 'descending') allItems.reverse();
  } else if (!sort_on && searchedText) {
    // No sort named: Plone ranks a text search by relevance.
    allItems = rankByRelevance(searchedText, allItems, (item) =>
      searchableTextOf(getContent(new URL(item['@id']).pathname, getSessionId(req))),
    );
  }

  // A VISITOR's search returns only what a visitor may view.
  //
  // Plone's catalog applies the current user's permissions, so an anonymous
  // @querystring-search cannot return private content. This mock filtered
  // nothing, so a LISTING on a published page showed the draft's title to the
  // public — the same inconsistency as advertising a private page in the
  // navigation, which the content route has refused all along.
  //
  // Found by the public-site spec's listing test, which asks for the whole
  // subtree: the draft is in it, and the only reason it should not appear is
  // publication.
  allItems = allItems.filter((content) => mayView(content, getSessionId(req)));

  // Apply results limit (different from b_size which is for pagination)
  if (limit && limit > 0) {
    allItems = allItems.slice(0, limit);
  }

  const itemsTotal = allItems.length;

  // Apply paging
  const pagedItems = allItems.slice(b_start, b_start + b_size);

  // Format items for response
  const items = pagedItems.map((content) => formatSearchItem(content, baseUrl));

  const searchUrl = contextPath
    ? `${baseUrl}${contextPath}/@querystring-search`
    : `${baseUrl}/@querystring-search`;

  // ONLY when the results are actually batched. plone.restapi's
  // HypermediaBatch.links returns nothing when items_total <= b_size — "Don't
  // provide batching links if resultset isn't batched" — and Volto renders its
  // paging controls on `search?.batching &&`, so sending the key always put
  // paging under a single page of results.
  // Trimmed at the RESPONSE, not at formatSearchItem: the filtering and
  // sorting above read fields (Subject for facets, effective for sort) that the
  // caller may not have asked to see.
  res.json({
    '@id': searchUrl,
    items: items.map((item) => applyMetadataFields(item, req)),
    items_total: itemsTotal,
    ...(itemsTotal > b_size
      ? {
          batching: {
            '@id': searchUrl,
            first: `${searchUrl}?b_start=0`,
            last: `${searchUrl}?b_start=${Math.max(0, itemsTotal - b_size)}`,
            next:
              b_start + b_size < itemsTotal
                ? `${searchUrl}?b_start=${b_start + b_size}`
                : null,
            prev: b_start > 0 ? `${searchUrl}?b_start=${Math.max(0, b_start - b_size)}` : null,
          },
        }
      : {}),
  });
});

/**
 * GET /@search or /:path/@search
 * Search for content (used by ObjectBrowser)
 * Supports path.depth parameter to get children of a specific path
 * Supports path.query parameter to get a specific content item
 */
/**
 * The interfaces the catalog's object_provides index answers for here, each
 * with how an item shows it provides it. plone.restapi's volto.blocks behavior
 * registers IBlocks with no marker and no factory, so plone.behavior marks its
 * items with IBlocks itself; the editable-layout variant's interface extends
 * it. An item with blocks has `blocks_layout`.
 */
const PROVIDED_INTERFACES = {
  'plone.restapi.behaviors.IBlocks': (content) => content.blocks_layout !== undefined,
};

app.get('{/*path}/@search', (req, res) => {
  const searchPath = req.path.replace('/@search', '');
  // Set when this is a children-of-one-container search; see the position sort.
  let searchedContainer = null;

  // UID lookup — the index behind resolveuid. Real Plone's catalog answers
  // this and reflects unsaved-elsewhere edits made in the same session, so it
  // must read through getContent (session first) rather than straight off
  // disk, or a renamed document keeps reporting its old title.
  if (req.query.UID) {
    const uidPath = uidToPathMap[req.query.UID];
    const content = uidPath
      ? getContent(uidPath, getSessionId(req))
      : null;
    const found = content && mayView(content, getSessionId(req)) ? content : null;
    return res.json({
      '@id': `http://localhost:${PORT}${searchPath}/@search`,
      items: found
        ? [formatSearchItem(found, `http://localhost:${PORT}`)]
        : [],
      items_total: found ? 1 : 0,
    });
  }

  const pathDepth = req.query['path.depth'];
  const pathQuery = req.query['path.query'];
  const searchableText = req.query['SearchableText'];
  const titleQuery = req.query['Title'];
  const portalType = req.query['portal_type'];
  const baseUrl = `http://localhost:${PORT}`;

  let items;

  // Text queries: SearchableText (used by ObjectBrowser search input) and/or
  // the Title INDEX alone (`@search?Title=` — what a title autocomplete asks).
  // Plone 6.2 (plone.app.querystring 3.0.0) appends a wildcard to each word of
  // SearchableText and ANDs the parts — matchSearchableText replicates that on
  // title/description/id. The Title index is ZCTextIndex: whole words, with
  // optional right-truncation (`sea*`) — replicated on the title only.
  // block_types: plone.volto's KeywordIndex of every block's @type on a page,
  // container children included.
  const blockTypes = req.query.block_types === undefined ? null : [req.query.block_types].flat();
  const reviewStates = req.query.review_state === undefined ? null : [req.query.review_state].flat();
  // object_provides: the catalog's index of the interfaces an item provides.
  // Only those modelled here (PROVIDED_INTERFACES) can be asked for; any other
  // would match nothing, which reads as "no item provides it".
  const provides = req.query.object_provides === undefined ? null : [req.query.object_provides].flat();
  const unmodelled = (provides || []).filter((name) => !PROVIDED_INTERFACES[name]);
  if (unmodelled.length) {
    return res.status(400).json({
      type: 'BadRequest',
      message: `object_provides: the mock doesn't model ${unmodelled.join(', ')} (it models ${Object.keys(PROVIDED_INTERFACES).join(', ')})`,
    });
  }
  if (searchableText || titleQuery || blockTypes || reviewStates || provides) {
    // The site as this session has it, as Plone's catalog does: its own new
    // and edited pages included, by the text in their blocks too.
    items = allContentPaths(getSessionId(req))
      .filter((itemPath) => itemPath !== '/')
      .map((itemPath) => getContent(itemPath, getSessionId(req)))
      .filter((content) => content != null)
      .filter((content) => !blockTypes || blockTypesOf(content).some((t) => blockTypes.includes(t)))
      .filter((content) => !provides || provides.some((name) => PROVIDED_INTERFACES[name](content)))
      .filter((content) => !searchableText || matchSearchableText(searchableText, content, blocksSearchableText(content.blocks)))
      .map((content) => formatSearchItem(content, baseUrl));
    if (titleQuery) {
      items = items.filter((item) => matchTextIndex(titleQuery, item.title));
    }
    // Filter by portal_type if specified
    if (portalType) {
      const types = Array.isArray(portalType) ? portalType : [portalType];
      items = items.filter((item) => types.includes(item['@type']));
    }
    // The PATH criteria apply to a text search too. Plone ANDs every criterion
    // in a catalog query, so `path.query=/news&path.depth=1&SearchableText=x`
    // is "the direct children of /news that match x" — but this branch filtered
    // the whole site by text and dropped the path entirely.
    //
    // What that looked like: the contents view's filter box, which sends
    // exactly those three, answered with matches from DEEPER in the tree. The
    // folder it was listing had two children and typing a word that matched one
    // of them came back with two rows again — the child, plus a GRANDCHILD the
    // folder does not contain. The listing silently stopped being a listing of
    // that folder.
    //
    // Only when a scope was asked for: a bare `?SearchableText=` from the
    // object browser is a site-wide search, and `/news/@search` scopes to its
    // own context the way plone.restapi does.
    const scopeAsked = pathQuery !== undefined || pathDepth !== undefined;
    if (scopeAsked) {
      const asked = pathQuery
        ? (String(pathQuery).startsWith('http')
            ? new URL(String(pathQuery)).pathname
            : String(pathQuery)
          ).replace(/\/$/, '') || '/'
        : (searchPath || '/');
      const depth = pathDepth === undefined ? null : Number(pathDepth);
      const pathOf = (item) => {
        const id = String(item['@id'] || '');
        return (id.startsWith('http') ? new URL(id).pathname : id)
          .replace('/++api++', '')
          .replace(/\/$/, '') || '/';
      };
      items = items.filter((item) => {
        const itemPath = pathOf(item);
        if (depth === 0) return itemPath === asked;
        const inside =
          asked === '/' ? itemPath !== '/' : itemPath.startsWith(`${asked}/`);
        if (!inside) return false;
        if (depth === null) return true;
        const below = asked === '/' ? itemPath.slice(1) : itemPath.slice(asked.length + 1);
        return below.split('/').length <= depth;
      });
    }    // The catalog indexes review_state, so a search can be by that alone.
    if (reviewStates) items = items.filter((item) => reviewStates.includes(item.review_state));
  }
  // Handle path.query with path.depth=0 (exact match for specific content)
  else
  if (pathDepth === '0') {
    // The object itself: the one `path.query` names, or else the context the
    // search was asked at (`/page/@search?path.depth=0`), as Plone answers it.
    const target = pathQuery
      ? (String(pathQuery).startsWith('http') ? new URL(String(pathQuery)).pathname : String(pathQuery))
      : (searchPath || '/');
    // The catalog's: what this session created, moved or deleted included.
    const content = getContent(target, getSessionId(req));
    if (content) {
      items = [formatSearchItem(content, baseUrl)];
    } else {
      items = [];
    }
  } else if (pathDepth === '1') {
    // Get immediate children of the search path (used by ObjectBrowser)
    // Unlike navigation, search returns ALL content types (including Images, Files)
    // `path.query` names the folder to search, as Plone's catalog takes it;
    // without it the search is rooted at the request's own path. Ignoring it
    // meant a search told to look inside one language answered with the whole
    // site.
    const askedPath = pathQuery
      ? (String(pathQuery).startsWith('http')
          ? new URL(String(pathQuery)).pathname
          : String(pathQuery)
        ).replace(/\/$/, '') || '/'
      : null;
    const contextPath = (searchPath === '' || searchPath === '/') ? '/' : searchPath;
    const normalizedSearch = askedPath || contextPath;
    const searchDepth = normalizedSearch === '/' ? 0 : normalizedSearch.split('/').filter(Boolean).length;
    // The container whose children these are, for the position sort below: a
    // reorder in this session is kept per container (sessionOrder), and the
    // catalog's positions on disk know nothing about it.
    searchedContainer = normalizedSearch;

    // Direct children, from disk AND from anything this session created or
    // moved here. Enumerating contentDirMap alone would miss a page that was
    // just pasted in and would keep listing one that was cut away, which is
    // precisely what the contents view is for.
    const sessionPaths = Object.keys(sessionContent[getSessionId(req)] || {});
    const candidates = new Set([...Object.keys(contentDirMap), ...sessionPaths]);
    items = [...candidates]
      .filter((itemPath) => {
        if (itemPath === '/') return false;
        if (itemPath === normalizedSearch) return false;
        // Must be under the search path
        if (normalizedSearch !== '/' && !itemPath.startsWith(normalizedSearch + '/')) return false;
        // Must be exactly one level deeper
        const itemParts = itemPath.split('/').filter(Boolean);
        return itemParts.length === searchDepth + 1;
      })
      .map((itemPath) => getContent(itemPath, getSessionId(req)))
      // A dir with no parseable data.json (e.g. `templates/`) loads as null —
      // skip it, don't crash formatSearchItem (same guard as the no-depth branch).
      .filter((content) => content != null)
      .map((content) => formatSearchItem(content, baseUrl));

    // Honour an explicit ordering set via @order for this container. Items not
    // named in it keep their natural position after the ones that are.
    applySessionOrder(items, sessionOrder[getSessionId(req)]?.[normalizedSearch]);

    // For root searches, also include non-root mount points as virtual folders
    // so the object browser can navigate into them (e.g., _test_data)
    if (normalizedSearch === '/') {
      CONTENT_MOUNTS.forEach(({ mountPath }) => {
        if (mountPath === '/') return;
        const mountParts = mountPath.split('/').filter(Boolean);
        if (mountParts.length !== 1) return; // Only top-level mounts
        // Skip if already in contentDirMap (has its own data.json)
        if (contentDirMap[mountPath]) return;
        const { '@type': type, id, title, description, review_state, UID } = mountRootFolder(mountPath);
        items.push({
          '@id': `${baseUrl}${mountPath}`,
          '@type': type,
          id,
          title,
          description,
          review_state,
          UID,
          'is_folderish': true,
          'hasPreviewImage': false,
          'image_field': null,
          'image_scales': null,
        });
      });
    }

    // For non-root paths not in contentDirMap (e.g. mount points like /_test_data),
    // check if any content exists under this path and list children
    if (items.length === 0 && normalizedSearch !== '/' && !contentDirMap[normalizedSearch]) {
      const hasChildren = Object.keys(contentDirMap).some(p => p.startsWith(normalizedSearch + '/'));
      if (hasChildren) {
        items = Object.keys(contentDirMap)
          .filter((itemPath) => {
            if (itemPath === normalizedSearch) return false;
            if (!itemPath.startsWith(normalizedSearch + '/')) return false;
            const itemParts = itemPath.split('/').filter(Boolean);
            return itemParts.length === searchDepth + 1;
          })
          .map((itemPath) => loadContentFromDisk(itemPath))
          .filter((content) => content != null)
          .map((content) => formatSearchItem(content, baseUrl));
      }
    }
  } else {
    // No depth filter - return all content items from disk.
    items = Object.keys(contentDirMap)
      .filter((itemPath) => itemPath !== '/')
      .map((itemPath) => loadContentFromDisk(itemPath))
      .filter((content) => content != null)  // skip dirs with no parseable data.json
      .map((content) => formatSearchItem(content, baseUrl));
  }

  // The `Language` index, which is how Plone keeps the languages apart in the
  // CATALOG — language root folders and a navigation root per language
  // separate what is browsed; this separates what is found.
  // A search asks for one or more languages, '' being the items in none.
  // `Language=all` is not special in Plone 6 (LinguaPlone's opt-out has no
  // successor): it finds the items in a language called "all", none. A search
  // that covers every language leaves Language out. A search that says nothing about language is
  // left alone: every single-language spec in this suite is one of those, and
  // filtering them by a default would answer a question they never asked.
  // A search looks under where it was asked (`/news/@search`), or under the
  // folder `path.query` names: the path index, at its default depth, takes
  // that object and everything inside it. Depths 0 and 1 are scoped above.
  // Without this every other search answered with the whole site, so an MCP
  // search "only inside this section" was never held to its section here.
  if (pathDepth !== '0' && pathDepth !== '1') {
    const asked = pathQuery
      ? (String(pathQuery).startsWith('http') ? new URL(String(pathQuery)).pathname : String(pathQuery))
      : searchPath;
    const scope = asked.replace(/\/$/, '');
    if (scope) {
      items = items.filter((item) => {
        const itemPath = String(item['@id'] || '').replace(baseUrl, '') || '/';
        return itemPath === scope || itemPath.startsWith(`${scope}/`);
      });
    }
  }

  items = items.filter((item) => mayView(item, getSessionId(req)));

  // use_site_search_settings: plone.restapi narrows portal_type to the site's
  // user-friendly types (getUserFriendlyTypes), with or without a portal_type
  // in the query, so a type in types_not_searched is never a result.
  if (['1', 'true', 'True'].includes(String(req.query.use_site_search_settings))) {
    items = items.filter((item) => !TYPES_NOT_SEARCHED.has(item['@type']));
  }

  const languageQuery = req.query.Language;
  if (languageQuery !== undefined) {
    const wanted = Array.isArray(languageQuery) ? languageQuery : [languageQuery];
    const sessionId = getSessionId(req);
    items = items.filter((item) => {
      // An INDEX, not a returned field: a brain is filtered on the language
      // the object has, whatever metadata the result happens to carry —
      // plone.restapi's search summaries do not include it.
      const itemPath = String(item['@id'] || '').replace(baseUrl, '') || '/';
      return wanted.includes(catalogLanguageOf(itemPath, sessionId));
    });
  }

  // Boolean indexes in the query string (`?seo_noindex=false`), as the catalog
  // takes them: a site's sitemap leaves out no-index pages this way. A value
  // that is not a boolean is refused: ignored, it would answer with everything.
  // An item without the field is False, as for @querystring-search above.
  const sessionForBooleans = getSessionId(req);
  for (const index of BOOLEAN_INDEXES) {
    const raw = req.query[index];
    if (raw === undefined) continue;
    const want = BOOLEAN_VALUES[String(raw).toLowerCase()];
    if (want === undefined) {
      return res.status(400).json({ type: 'BadRequest', message: `${index}=${raw} is not a boolean` });
    }
    items = items.filter((item) => {
      const itemPath = String(item['@id'] || '').replace(baseUrl, '') || '/';
      const value = item[index] ?? getContent(itemPath, sessionForBooleans)?.[index];
      return (value === true) === want;
    });
  }

  // GET @search honours sort_on / sort_order, as the catalog does.
  //
  // It did not, so anything ordering a listing through this endpoint — the
  // contents view's "Rearrange by", above all — came back in whatever order
  // the items were assembled. Ascending and descending were byte-identical,
  // which is indistinguishable from a sort the ADMIN failed to send, and hid
  // the question of whether the admin sends it at all.
  //
  // getObjPositionInParent is the folder's own order. JSON content arrives in
  // it already (exportimport ordering), but markdown content does not: its
  // order is the folder's `order:` frontmatter, kept as each item's position,
  // so it is sorted on. An item the folder does not order goes last, as the
  // catalog puts an unpositioned item. Every other index sorts on the
  // metadata field of that name, and sort_order: descending reverses the
  // whole result, as in the querystring-search handler above.
  const sortOn = req.query.sort_on;
  if (!sortOn && searchableText) {
    // No sort named: Plone ranks a text search by relevance.
    items = rankByRelevance(searchableText, items, (item) =>
      searchableTextOf(getContent(new URL(item['@id']).pathname, getSessionId(req))),
    );
  }
  if (sortOn === 'getObjPositionInParent') {
    // A reorder made in THIS session wins, exactly as it does in the folder
    // listing and the menu (see formatNavItem's note). In Plone a reorder
    // rewrites the very positions this index sorts on, so a search that
    // answered from the disk order would report an order the site no longer
    // has — and it did, which is why the adapter could read a folder's
    // children through @search with no sort at all and nothing here noticed.
    const explicit = searchedContainer
      ? sessionOrder[getSessionId(req)]?.[searchedContainer]
      : null;
    if (explicit) {
      // Items the reorder does not name keep their natural position after the
      // ones it does, as an unpositioned item sorts last in the catalog.
      const rank = (item) =>
        explicit.indexOf(String(item['@id'] || '').split('/').filter(Boolean).pop());
      items = [...items].sort(
        (a, b) =>
          (rank(a) === -1 ? explicit.length : rank(a)) -
          (rank(b) === -1 ? explicit.length : rank(b)),
      );
    } else {
      const position = (item) => uidPositionMap[item.UID] ?? Number.MAX_SAFE_INTEGER;
      items = [...items].sort((a, b) => position(a) - position(b));
    }
  } else if (sortOn) {
    items = [...items].sort((a, b) => {
      const x = a[sortOn] ?? '';
      const y = b[sortOn] ?? '';
      if (typeof x === 'number' && typeof y === 'number') return x - y;
      return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
    });
  }
  if (req.query.sort_order === 'descending' || req.query.sort_order === 'reverse') {
    items = [...items].reverse();
  }

  const searchUrl = searchPath === '' || searchPath === '/'
    ? `${API_ORIGIN}/@search`
    : `${API_ORIGIN}${searchPath}/@search`;

  // A page of the results when one is asked for (b_start / b_size), with
  // items_total the whole, as plone.restapi batches. Unlike Plone there is no
  // default page of 25: callers here have always had every result.
  const total = items.length;
  if (req.query.b_size !== undefined || req.query.b_start !== undefined) {
    const start = Number(req.query.b_start ?? 0);
    const size = req.query.b_size !== undefined ? Number(req.query.b_size) : total;
    items = items.slice(start, start + size);
  }

  res.json({
    '@id': searchUrl,
    'items': items.map((item) => applyMetadataFields(item, req)),
    'items_total': total,
    'batching': {
      '@id': searchUrl,
      'first': `${searchUrl}?b_start=0`,
      'last': `${searchUrl}?b_start=0`,
      'next': null,
      'prev': null,
    },
  });
});

/*
 * There is no @contents endpoint here, and there is none in Plone.
 *
 * This file used to serve one. Nothing called it — not Volto, not an adapter,
 * not a test — and plone.restapi has no such service: a folder's children come
 * from @search with path.depth=1, which is what the contents view asks for.
 *
 * Removed rather than left dormant, because a route in this file reads as
 * evidence that Plone has one. That is precisely how the @order endpoint came
 * about: invented here, then an adapter was written against it and passed its
 * contract for two weeks while every real Plone 404'd. See
 * mock-serves-no-invented-endpoints.test.js, which now refuses to let a new
 * route in without saying where it comes from.
 */

/**
 * POST /:path/@submit-form
 * Form submission endpoint (collective.volto.formsupport)
 * Accepts { block_id, data: [{ field_id, label, value }] }
 */
// Submissions recorded in memory, keyed by `${contentPath}::${block_id}` —
// exactly how formsupport keys stored data (its records carry a `block_id` that
// the CSV export and clear service filter on), so two forms on a page keep
// separate result sets here too.
const formSubmissions = new Map();

const submissionKey = (contentPath, blockId) => `${contentPath}::${blockId || ''}`;

/**
 * Find a block by uid anywhere in a content item's block tree, top level or
 * nested in a container. Mirrors formsupport's get_block_data, which resolves
 * against a FLATTENED hierarchy and refuses anything that is not a form block.
 */
function findFormBlock(node, blockId) {
  const blocks = node && node.blocks;
  if (!blocks || typeof blocks !== 'object') return null;
  if (blocks[blockId]) {
    return blocks[blockId]['@type'] === 'form' ? blocks[blockId] : null;
  }
  for (const child of Object.values(blocks)) {
    const found = findFormBlock(child, blockId);
    if (found) return found;
  }
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * The field `validations` collective.volto.formsupport enforces.
 *
 * The real backend registers `Products.validation`'s base validators (minus
 * `inNumericRange`) as named utilities, plus four custom ones that take a
 * setting. This reproduces the four settable ones and the regex validators a
 * form is realistically authored with — enough that a test can prove a rule is
 * enforced SERVER-side, which is the whole point of moving these off our own
 * invented `minLength`/`maxLength`/`pattern` keys.
 *
 * Messages are the real ones. The backend strips the
 * `Validation failed(<id>): ` prefix its custom validators emit, so they read
 * as a continuation of the field's label.
 */
const FORM_VALIDATORS = {
  maxCharacters: (value, s) =>
    value.length > Number(s.characters)
      ? `is more than ${s.characters} characters long`
      : null,
  minCharacters: (value, s) =>
    value.length < Number(s.characters)
      ? `is less than ${s.characters} characters long`
      : null,
  maxWords: (value, s) =>
    (value.match(/\w+/g) || []).length > Number(s.words)
      ? `is more than ${s.words} words long`
      : null,
  minWords: (value, s) =>
    (value.match(/\w+/g) || []).length < Number(s.words)
      ? `is less than ${s.words} words long`
      : null,
  isEmail: (value) => (EMAIL_RE.test(value) ? null : 'is not a valid email address.'),
  isURL: (value) => (/^\w+:\/\/\S+$/.test(value) ? null : 'is not a valid url.'),
  isInt: (value) => (/^[+-]?\d+$/.test(value) ? null : 'is not an integer.'),
  isDecimal: (value) =>
    /^([+-]?)(?=\d|[.,]\d)\d*([.,]\d*)?([Ee][+-]?\d+)?$/.test(value)
      ? null
      : 'is not a decimal number.',
  isPrintable: (value) =>
    /^[a-zA-Z0-9\s]+$/.test(value) ? null : 'contains unprintable characters',
};

/**
 * The block-level catalogue the form serializer injects on GET: every settable
 * validator's parameter, keyed `<validatorId>-<settingName>`. The sidebar builds
 * the "Rule settings" widget from this, so it has to be present on the block the
 * editor loads, not just understood at submit time.
 */
const VALIDATION_SETTINGS_CATALOGUE = {
  'maxCharacters-characters': {
    validation_title: 'maxCharacters',
    title: 'characters',
    type: 'integer',
    default: 0,
  },
  'minCharacters-characters': {
    validation_title: 'minCharacters',
    title: 'characters',
    type: 'integer',
    default: 0,
  },
  'maxWords-words': {
    validation_title: 'maxWords',
    title: 'words',
    type: 'integer',
    default: 0,
  },
  'minWords-words': {
    validation_title: 'minWords',
    title: 'words',
    type: 'integer',
    default: 0,
  },
};

/**
 * Run a field's authored rules, exactly as @submit-form does: the field names
 * validators in `validations`, and their parameters live in a FLAT
 * `validationSettings` keyed `<validatorId>-<settingName>` which the backend
 * splits on the hyphen to rebuild `{validator: {setting: value}}`.
 *
 * Returns `{validatorId: message}` — the backend's per-field error shape.
 */
function runFieldValidations(field, value) {
  const names = Array.isArray(field.validations) ? field.validations : [];
  if (!names.length || !value) return null;
  const settings = {};
  for (const [key, val] of Object.entries(field.validationSettings || {})) {
    const [id, setting] = key.split('-');
    if (!id || !setting || !names.includes(id)) continue;
    (settings[id] = settings[id] || {})[setting] = val;
  }
  const errors = {};
  for (const name of names) {
    const validator = FORM_VALIDATORS[name];
    if (!validator) continue;
    const message = validator(String(value), settings[name] || {});
    if (message) errors[name] = message;
  }
  return Object.keys(errors).length ? errors : null;
}

/**
 * POST /:path/@submit-form
 * Form submission endpoint (collective.volto.formsupport).
 * Accepts { block_id, data: [{ field_id, label, value }], attachments, captcha }
 *
 * Records the submission so a test can assert on what the frontend actually
 * sent, and reproduces the checks formsupport really performs, so a broken
 * submission fails loudly here instead of silently succeeding:
 *
 *  - empty form data (no `data` entries and no attachments) -> 400, as
 *    collective.volto.formsupport's post adapter does;
 *  - the honeypot captcha -> 400 unless `captcha.value` is the empty string,
 *    matching HoneypotSupport.verify;
 *  - a token captcha (reCAPTCHA, hCaptcha, NoRobots) -> 400 with no
 *    `captcha.token`, and NoRobots' token must be its {id, id_check, value}
 *    JSON — the checks their verify() makes before calling out;
 *  - a `from` field whose value is not an address -> 400, matching
 *    validate_email_fields.
 *
 *  - a `block_id` that resolves to no form block -> 400, matching
 *    validate_form's `block_form_not_found_label`;
 *  - a form with neither `send` nor `store` -> 400, matching `missing_action`
 *    ("You need to set at least one form action between send and store"). This
 *    one is easy to author by accident and impossible to notice until a visitor
 *    tries to submit.
 *
 * The resolved block is also recorded as `block_found`, so a multi-form test can
 * assert the id pointed at the form it meant.
 */
const TOKEN_CAPTCHAS = new Set(['recaptcha', 'hcaptcha', 'hcaptcha_invisible', 'norobots-captcha']);

app.post('{/*path}/@submit-form', (req, res) => {
  const contentPath = req.path.replace(/\/@submit-form$/, '') || '/';
  const body = jsonBody(req);
  const blockId = body.block_id;
  const data = Array.isArray(body.data) ? body.data : [];
  const attachments = body.attachments || {};

  if (process.env.DEBUG) {
    console.log(`POST @submit-form: path=${contentPath} block=${blockId}`);
  }

  const content = loadRawContentFromDisk(contentPath);

  // @submit-form is a service on the page, so it needs View there: Plone
  // refuses an anonymous caller a page the public may not view, before it
  // looks at the submission. A frontend that wants authors to try a form
  // before publishing sends the editor's token with it.
  if (content && !isAuthenticated(req) && ANONYMOUS_HIDDEN_STATES.has(content.review_state)) {
    return res.status(401).json({
      type: 'Unauthorized',
      message: 'You are not authorized to access this resource.',
    });
  }

  const block = content ? findFormBlock(content, blockId) : null;

  if (!blockId) {
    return res.status(400).json({ type: 'BadRequest', message: 'Missing block_id' });
  }

  if (!block) {
    return res.status(400).json({
      type: 'BadRequest',
      message: `Block with @type "form" and id "${blockId}" not found in this context: ${contentPath}`,
    });
  }

  if (!block.store && !block.send) {
    return res.status(400).json({
      type: 'BadRequest',
      message:
        'You need to set at least one form action between "send" and "store".',
    });
  }

  if (data.length === 0 && Object.keys(attachments).length === 0) {
    return res.status(400).json({ type: 'BadRequest', message: 'Empty form data.' });
  }

  // formsupport looks the provider up by name — getMultiAdapter(name=
  // block.captcha) — and verifies with it. A name nothing registers ("none",
  // or a provider whose extra is not installed) raises ComponentLookupError,
  // and a registered one this site has not configured raises ValueError
  // (no keys / no questions): either way the submission is a 500.
  if (block.captcha && !CONFIGURED_CAPTCHAS.includes(block.captcha)) {
    return res.status(500).json({
      type: 'ComponentLookupError',
      message: `No captcha provider "${block.captcha}" is set up on this site.`,
    });
  }

  // The token-based providers, as their verify() checks before calling out:
  // no token is "No captcha token provided.", and NoRobots' token is the JSON
  // its widget builds ({id, id_check, value}), which verify() json.loads. The
  // third-party check (Google, hCaptcha) is not reproduced — a token that is
  // there is accepted.
  if (TOKEN_CAPTCHAS.has(block.captcha)) {
    const token = body.captcha && body.captcha.token;
    if (!token) {
      return res
        .status(400)
        .json({ type: 'BadRequest', message: 'No captcha token provided.' });
    }
    if (block.captcha === 'norobots-captcha') {
      let parsed = null;
      try {
        parsed = JSON.parse(token);
      } catch (e) {
        parsed = null;
      }
      if (!parsed || !parsed.id || !parsed.id_check || typeof parsed.value !== 'string') {
        return res.status(400).json({
          type: 'BadRequest',
          message: 'The code you entered was wrong, please enter the new one.',
        });
      }
    }
  }

  // HoneypotSupport.verify has two branches. A frontend that sends the
  // `captcha` object (volto-form-block) is checked on its `value`: missing or
  // not empty is refused. One that does not falls back to
  // found_honeypot(form, required=True) over the answers keyed by LABEL —
  // collective.honeypot's HONEYPOT_FIELD defaults to "protected_1", so the
  // trap must be there AND empty: missing is "misses required field", filled
  // is "has forbidden field".
  if (block.captcha === 'honeypot') {
    const captcha = body.captcha;
    const reject = () =>
      res.status(400).json({ type: 'BadRequest', message: 'Error submitting form.' });
    if (captcha) {
      if (typeof captcha.value !== 'string' || captcha.value !== '') return reject();
    } else {
      const honeypotId = (block.captcha_props || {}).id || 'protected_1';
      const trap = data.find((entry) => entry.label === honeypotId);
      if (!trap || String(trap.value || '') !== '') return reject();
    }
  }

  {
    const emailFields = (block.subblocks || [])
      .filter((f) => f && f.field_type === 'from')
      .map((f) => f.field_id);
    for (const entry of data) {
      if (emailFields.includes(entry.field_id) && entry.value) {
        if (!EMAIL_RE.test(String(entry.value))) {
          return res.status(400).json({
            type: 'BadRequest',
            message: `Email not valid in "${entry.label || entry.field_id}" field.`,
          });
        }
      }
    }
  }

  // The authored answer rules, as the backend (the formsupport fork) applies
  // them: each question's `rules`, read with the shared evaluator, or for a
  // question with none, its one show-when rule as before. A question
  // its show rules hide is not checked; a locked one takes no answer (a
  // browser sends nothing for a disabled control); a read-only one keeps its
  // stored value.
  {
    const byId = new Map(
      (block.subblocks || [])
        .filter((f) => f && f.field_id)
        .map((f) => [f.field_id, f]),
    );
    const answers = Object.fromEntries(data.map((e) => [e.field_id, e.value]));
    const errors = {};
    const answered = new Map(data.map((e) => [e.field_id, e.value]));
    for (const entry of data) {
      const field = byId.get(entry.field_id);
      if (!field) continue;
      const oldShowWhen = ['show_when_when', 'show_when_is', 'show_when_to'].some((key) => field[key]);
      if (field.rules && oldShowWhen) {
        throw new Error(`Question ${entry.field_id} has both a rules list and show_when fields`);
      }
      if (!field.rules) {
        // No rules list: the one show-when rule volto-form-block stores, read
        // as the backend always has. The trigger is matched by field_id; one
        // that wasn't submitted leaves the question shown.
        const when = field.show_when_when;
        if (when && when !== 'always' && answered.has(when)) {
          const target = String(answered.get(when) ?? '');
          const shown =
            field.show_when_is === 'value_is_not'
              ? target !== (field.show_when_to ?? '')
              : target === (field.show_when_to ?? '');
          if (!shown) continue;
        }
        const fieldErrors = runFieldValidations(field, entry.value);
        if (fieldErrors) errors[entry.field_id] = fieldErrors;
        continue;
      }
      const rules = field.rules;
      if (rulesHold(rules, 'show', answers) === false) continue;
      if (rulesHold(rules, 'lock', answers)) {
        errors[entry.field_id] = { locked: "This question can't be answered now" };
        continue;
      }
      if (rulesHold(rules, 'readonly', answers) && entry.value !== (field.value ?? '')) {
        errors[entry.field_id] = { readonly: "This answer can't be changed" };
        continue;
      }
      const fieldErrors = runFieldValidations(field, entry.value);
      if (fieldErrors) errors[entry.field_id] = fieldErrors;
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({ error: { type: 'Invalid', errors } });
    }
  }

  const key = submissionKey(contentPath, blockId);
  const record = {
    block_id: blockId,
    block_found: Boolean(block),
    data,
    attachments,
    captcha: body.captcha,
    received: formSubmissions.get(key) ? formSubmissions.get(key).length : 0,
  };
  formSubmissions.set(key, [...(formSubmissions.get(key) || []), record]);

  res.status(204).end();
});

/**
 * GET /:path/@form-data?block_id=...
 * Read back what was submitted — formsupport's own service, and how a test
 * asserts that a form posted what it was supposed to. Without `block_id` every
 * form on the page is returned.
 */
app.get('{/*path}/@form-data', (req, res) => {
  const contentPath = req.path.replace(/\/@form-data$/, '') || '/';
  const blockId = req.query.block_id;
  const items = [];
  for (const [key, records] of formSubmissions) {
    const [path_, block] = key.split('::');
    if (path_ !== contentPath) continue;
    if (blockId && block !== blockId) continue;
    items.push(...records);
  }
  // Stored submissions, not catalog brains: metadata_fields does not apply.
  res.json({ items, items_total: items.length });
});

/**
 * DELETE /:path/@form-data
 * Clear recorded submissions, so a test can start from a known state.
 */
app.delete('{/*path}/@form-data', (req, res) => {
  const contentPath = req.path.replace(/\/@form-data$/, '') || '/';
  for (const key of [...formSubmissions.keys()]) {
    if (key.split('::')[0] === contentPath) formSubmissions.delete(key);
  }
  res.status(204).end();
});


/**
 * Does `path` exist for ANYONE — on disk, or created in any session?
 *
 * For the shared stores only (locks). A read must never see another session's
 * content: that isolation is what lets the suite run in parallel against one
 * mock. But something shared by every user, as a lock is, cannot be refused
 * because the user asking happens not to be the one who made the page.
 */
function existsInAnySession(path, ownSessionId) {
  if (getContent(path, ownSessionId) !== null) return true;
  return Object.keys(sessionContent).some(
    (id) => getContent(path, id) !== null,
  );
}

/**
 * GET /:path/@lock — who holds this, if anyone.
 *
 * Two keys when nobody does, the full record when someone does. This route did
 * not exist, so nothing could read back what POST had written: the lock was
 * write-only, and a test could not tell a lock that was taken from one that was
 * quietly dropped.
 */
app.post('{/*path}/@lock', (req, res) => {
  const contentPath = req.path.replace(/\/@lock$/, '') || '/';
  const user = requestUser(req);
  if (!user) return res.status(401).json({ error: { type: 'Unauthorized', message: 'Locking needs a logged-in user.' } });
  // There has to be something to lock. Plone traverses to the object first, so
  // a lock on a path it does not have is a 404 — without this the mock invented
  // a lock on nothing and the adapter's own error path went untested.
  //
  // Asked of EVERY session, not the caller's. Content here is per session so one
  // test cannot see another's pages, but a lock is the page's and is shared, as
  // Plone keeps it — and the point of a lock is that a SECOND user meets it.
  // Asked of the caller's session alone, this 404'd the moment the second user
  // was a second session: the tests where one user holds a page another opens
  // (helpers/otherUser.ts, which creates the page as one user and locks it as
  // another) got an error body with no `creator` in it instead of the lock.
  if (!existsInAnySession(contentPath, getSessionId(req))) {
    return res.status(404).json({
      error: { type: 'NotFound', message: `No such resource: ${contentPath}` },
    });
  }
  const iterateLock = iterateLockOn(contentPath, getSessionId(req));
  if (iterateLock) return res.json(iterateLock);
  const body = jsonBody(req);
  // Plone's lock() leaves another user's lock as it is, and answers with it.
  if (!lockedAgainst(req, contentPath)) {
    // plone.restapi's lock_info: `time` in epoch seconds, `created` the same
    // to the second as ISO (with its Z), and the holder's name (their id here).
    const time = Date.now() / 1000;
    // Re-locking your own page REFRESHES it and keeps the token. Volto locks on
    // every entry into edit and sends content.lock.token as a Lock-Token header
    // on every write, so minting a new one here would invalidate the header an
    // already-open editor is still sending — a save refused for a lock the
    // saver holds.
    const held = lockOn(contentPath);
    locks[contentPath] = {
      locked: true,
      stealable: true,
      creator: user,
      creator_name: user,
      creator_url: `${req.protocol}://${req.get('host')}/author/${user}`,
      time,
      created: new Date(Math.floor(time) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      token: held?.token ?? `mock-lock-${Math.random().toString(36).slice(2)}`,
      timeout: body.timeout ?? 600
    };
  }
  res.json(lockOn(contentPath));
});

/**
 * DELETE /:path/@lock
 * Unlock content after editing. Only the holder unlocks, unless `force`
 * (Volto's "unlock" of a lock someone else left) says to.
 */
app.delete('{/*path}/@lock', (req, res) => {
  const contentPath = req.path.replace(/\/@lock$/, '') || '/';
  const iterateLock = iterateLockOn(contentPath, getSessionId(req));
  if (iterateLock) return res.json(iterateLock);
  if (!lockedAgainst(req, contentPath) || jsonBody(req).force) delete locks[contentPath];
  res.json(lockOn(contentPath) || UNLOCKED);
});

/**
 * GET /resolveuid/:uid
 * Resolve a UID to content - used by distribution content that references
 * other content via resolveuid/UID links
 */
app.get('{/*path}/resolveuid/:uid', (req, res) => {
  const uid = req.params.uid;
  const contentPath = uidToPathMap[uid];
  if (contentPath) {
    const content = getContent(contentPath, getSessionId(req));
    if (content) return res.json(content);
  }
  res.status(404).json({
    error: { type: 'NotFound', message: `UID not found: ${uid}` }
  });
});

/**
 * GET *\/@@images/*
 * Serve images for Plone image scales
 * URLs like: /test-image-1/@@images/image/preview
 * Serves actual image files from content directories if they exist,
 * otherwise falls back to placeholder SVGs.
 */
function findFirstImageFile(rootDir, maxDepth) {
  const imageExts = new Set(['.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp']);
  const stack = [{ dir: rootDir, depth: 0 }];
  while (stack.length) {
    const { dir, depth } = stack.pop();
    if (depth > maxDepth) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && imageExts.has(path.extname(entry.name).toLowerCase())) {
        return full;
      }
      if (entry.isDirectory()) {
        stack.push({ dir: full, depth: depth + 1 });
      }
    }
  }
  return null;
}

/**
 * A SCALE comes back at the scale's size, as Plone's does.
 *
 * Shared by every serving path, because each one that ignores the scale makes
 * the mock lie about image size on exactly the content it owns. A blank PNG at
 * the right dimensions, not a resize: the picture does not matter here, the
 * size does. SVG is excluded because it has no raster size, which is also why
 * real Plone serves it unscaled.
 *
 * At MODULE scope, taking the scale as an argument. It used to be a closure
 * inside the `@@images` handler while the SEPARATE `@@download` handler called
 * it too, so every download of a file's bytes died with
 * `ReferenceError: sendScaledIfAsked is not defined` — a 500 for the one route
 * that serves a File. Nothing noticed until a WordPress import asked for the
 * site's videos and was told each one was missing.
 */
function sendScaledIfAsked(res, imageFile, scale) {
  const ext = path.extname(imageFile).toLowerCase();
  if (!scale || ext === '.svg') return false;
  try {
    const source = imageSize(fs.readFileSync(imageFile));
    const target = scaledSize(source, scale);
    if (!target || (target.width === source.width && target.height === source.height)) {
      return false;
    }
    res.set('Content-Type', 'image/png');
    res.send(pngOfSize(target.width, target.height));
    return true;
  } catch {
    return false;   // unreadable header — serve the original bytes instead
  }
}

app.get('{/*path}/@@images{/*rest}', (req, res) => {
  // Extract content path and field name from URL. Serves the same image
  // file regardless of scale — the mock doesn't generate actual scales.
  // e.g., /images/test-image-1/@@images/image/preview
  // e.g., /block/grid-block/@@images/preview_image/large
  // e.g., /concepts/custom-blocks/@@images/image-800-1c983515.svg (listing expansion scale URL)
  // Match field name which may include hash suffix: image-800-1c983515.svg
  // Third group is the SCALE. The old pattern had only two groups and read
  // pathMatch[3], so `scale` was always undefined and every request fell back
  // to 'preview' — the scale name was never actually parsed.
  const pathMatch = req.path.match(/^(.+?)\/@@images\/([a-z_]+(?:-[\w.-]+)?)(?:\/([a-z0-9]+))?/i);
  const contentPath = pathMatch ? pathMatch[1] : '';
  // Strip hash suffix from field name (e.g., 'image-800-1c983515.svg' → 'image')
  const rawField = pathMatch ? pathMatch[2] : 'image';
  const fieldName = rawField.replace(/-\d+.*$/, '');
  const scale = pathMatch && pathMatch[3] ? pathMatch[3] : null;

  // A SCALE must come back at the scale's SIZE. This endpoint used to serve the
  // same bytes at every scale, so a frontend correctly asking for
  // `@@images/image/preview` got the 2400px original back and was
  // indistinguishable from one that asked for the original — which made any
  // check that measures image size meaningless against this mock.
  //
  // We synthesise a blank PNG at the right dimensions rather than resizing: the
  // picture does not matter here, the size does. SVG is excluded because it has
  // no raster size, which is also why real Plone serves it unscaled.
  //

  // Bytes uploaded in this session take precedence: they have no directory on
  // disk, so contentDirMap will never find them.
  const blob = sessionBlobs[`${getSessionId(req)}:${contentPath}:${fieldName}`];
  if (blob) {
    res.set('Content-Type', blob.mime);
    return res.send(blob.buffer);
  }
  // A markdown mount keeps the blob as an ordinary file beside the markdown
  // that references it, so there is nothing to resolve.
  if (markdownBlobs.has(contentPath)) {
    const file = markdownBlobs.get(contentPath);
    // Scale here too. This handler has THREE serving paths and each one that
    // ignores the scale makes the mock lie about image size on exactly the
    // content it owns — these docs fixtures live beside their markdown.
    if (sendScaledIfAsked(res, file, scale)) return;
    res.set('Content-Type', MARKDOWN_BLOB_MIME[path.extname(file).toLowerCase()]
      || 'application/octet-stream');
    res.sendFile(file, SEND_FILE_OPTIONS);
    return;
  }

  // Try to serve actual image file from content directory
  // Use contentDirMap to find actual directory for nested paths
  const dirInfo = contentDirMap[contentPath];
  const imageDir = dirInfo ? path.join(dirInfo.dirPath, fieldName) : null;

  const mimeTypes = {
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
  };
  const isImageExt = (ext) => ext in mimeTypes;
  const serveFile = (imageFile) => {
    if (sendScaledIfAsked(res, imageFile, scale)) return undefined;
    const ext = path.extname(imageFile).toLowerCase();
    res.set('Content-Type', mimeTypes[ext] || 'application/octet-stream');
    return res.sendFile(imageFile, SEND_FILE_OPTIONS);
  };

  // Distribution lead/preview image may reference ANOTHER content item's blob
  // via blob_path (e.g. a case study whose lead image points at /images/msc.png).
  // Resolve the blob_path through contentDirMap and serve the exact bytes, so
  // <item>/@@images/<field> works even when the bytes live under another item.
  if (dirInfo) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dirInfo.dirPath, 'data.json'), 'utf-8'));
      const bp = data[fieldName] && data[fieldName].blob_path;
      const sep = `/${fieldName}/`;
      const idx = bp ? bp.indexOf(sep) : -1;
      if (idx > 0) {
        const itemRel = bp.slice(0, idx);   // e.g. images/msc.png
        const within = bp.slice(idx + 1);   // e.g. image/<file>.png
        const tgt = contentDirMap['/' + itemRel];
        const blobFile = tgt ? path.join(tgt.dirPath, within) : null;
        if (blobFile && fs.existsSync(blobFile)) { serveFile(blobFile); return; }
      }
    } catch (e) { /* fall through to dir scan */ }
  }

  if (imageDir && fs.existsSync(imageDir)) {
    const files = fs.readdirSync(imageDir);
    if (files.length > 0) {
      serveFile(path.join(imageDir, files[0]));
      return;
    }
  }

  // Fallback for distribution-style content where preview_image is set via
  // blob_path. The actual bytes live in a nested image content item under
  // the data dir, e.g. <content>/<screenshot>.png/image/<file>.png.
  // Walk the dir tree and serve the first image file found (depth-limited).
  if (dirInfo && fs.existsSync(dirInfo.dirPath)) {
    const found = findFirstImageFile(dirInfo.dirPath, 3);
    if (found) {
      serveFile(found);
      return;
    }
  }

  res.status(404).json({
    error: { type: 'NotFound', message: `Image not found: ${req.path}` }
  });
});

// @@download — serves a content object's blob for any field directory (an
// Image's `image/`, a File's `file/`), the way Plone serves @@download/<field>.
app.get('{/*path}/@@download{/*rest}', (req, res) => {
  // e.g., /images/quadrant/@@download/image/quadrant.svg -> contentPath=/images/quadrant, fieldName=image
  const pathMatch = req.path.match(/^(.+?)\/@@download\/(\w+)(?:\/.*)?$/);
  const contentPath = pathMatch ? pathMatch[1] : '';
  const fieldName = pathMatch ? pathMatch[2] : 'image';

  // Bytes uploaded (or shared with a translation) in this session come first:
  // they have no directory on disk.
  const blob = sessionBlobs[`${getSessionId(req)}:${contentPath}:${fieldName}`];
  if (blob) {
    res.set('Content-Type', blob.mime);
    return res.send(blob.buffer);
  }

  // A markdown mount keeps the blob as an ordinary file beside its markdown, so
  // serve it directly — same as the @@images handler. Image blocks store their
  // src as `@@download/image/<file>`, so this path must resolve it too, not only
  // the distribution `<dir>/image/<file>` layout handled below.
  if (markdownBlobs.has(contentPath)) {
    const file = markdownBlobs.get(contentPath);
    // NO scaling on this route. `@@download/<field>/<filename>` serves what was
    // stored — its last segment is a FILENAME, not a scale; a frontend that
    // wants a scale asks `@@images`. This used to call the scaler with a
    // `scale` that belonged to the other handler's scope, which is what made
    // every download a 500.
    res.set('Content-Type', MARKDOWN_BLOB_MIME[path.extname(file).toLowerCase()]
      || 'application/octet-stream');
    res.sendFile(file, SEND_FILE_OPTIONS);
    return;
  }

  const dirInfo = contentDirMap[contentPath];
  const imageDir = dirInfo ? path.join(dirInfo.dirPath, fieldName) : null;

  if (imageDir && fs.existsSync(imageDir)) {
    const files = fs.readdirSync(imageDir);
    if (files.length > 0) {
      const imageFile = path.join(imageDir, files[0]);
      const ext = path.extname(files[0]).toLowerCase();
      const mimeTypes = {
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
        '.gif': 'image/gif', '.svg': 'image/svg+xml', '.webp': 'image/webp',
        // A File's blob is whatever was uploaded — this route serves any field
        // directory, not only images, and a video block's <video src> points
        // straight at it.
        '.mp4': 'video/mp4', '.webm': 'video/webm', '.ogg': 'video/ogg',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.pdf': 'application/pdf',
      };
      res.setHeader('Content-Type', mimeTypes[ext] || 'application/octet-stream');
      res.sendFile(imageFile, SEND_FILE_OPTIONS);
      return;
    }
  }

  res.status(404).json({
    error: { type: 'NotFound', message: `Download not found: ${req.path}` }
  });
});

/**
 * GET /<content-path-that-is-an-Image>
 *
 * Plone's Zope-traversal layer serves Image content items' blob bytes
 * directly at their plain content path (no /@@images/image suffix, no
 * ++api++ prefix, Accept != application/json). Frontend <img src> URLs
 * rely on this so image refs like `/company/about-us/screenshot.png`
 * resolve against the backend. The @@images handler above covers
 * explicit scale paths; this covers the implicit default-view case.
 */
app.get('/{*path}', (req, res, next) => {
  if (req.isApiRequest) return next();

  const dirInfo = contentDirMap[req.path];
  if (!dirInfo) return next();

  const dataFile = path.join(dirInfo.dirPath, 'data.json');
  if (!fs.existsSync(dataFile)) return next();

  let item;
  try { item = JSON.parse(fs.readFileSync(dataFile, 'utf8')); }
  catch { return next(); }
  if (item['@type'] !== 'Image') return next();

  // Image items store the blob in an `image/` subdirectory (same shape as
  // the @@images handler reads from). Serve whatever file is in there.
  const imageDir = path.join(dirInfo.dirPath, 'image');
  if (!fs.existsSync(imageDir)) return next();
  const files = fs.readdirSync(imageDir);
  if (files.length === 0) return next();

  const imageFile = path.join(imageDir, files[0]);
  const ext = path.extname(files[0]).toLowerCase();
  const mimeTypes = {
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
  };
  res.set('Content-Type', mimeTypes[ext] || 'application/octet-stream');
  res.sendFile(imageFile, SEND_FILE_OPTIONS);
});

/**
 * GET /:path
 * Get content by path (API requests only)
 * Frontend requests fall through to static file serving
 */
app.get('/{*path}', (req, res, next) => {
  // Only handle API requests (with ++api++ prefix)
  // Frontend requests should be handled by static file middleware
  if (!req.isApiRequest) {
    return next();
  }

  const urlPath = req.path;
  // Normalize: remove ++api++ prefix and strip trailing slash (except root)
  const cleanPath = (urlPath.replace('/++api++', '') || '/').replace(/\/+$/, '') || '/';
  const sessionId = getSessionId(req);

  // Debug logging for template/page requests
  if (cleanPath.includes('template') || cleanPath.includes('test-page')) {
    const hasInSession = sessionId && sessionContent[sessionId]?.[cleanPath];
    let contentPreview = '';
    if (hasInSession) {
      // Log content to verify edited value is present
      const sessionData = sessionContent[sessionId][cleanPath];
      const blockIds = sessionData?.blocks_layout?.items || Object.keys(sessionData?.blocks || {});
      const firstBlockId = blockIds[0];
      if (firstBlockId && sessionData?.blocks?.[firstBlockId]) {
        const val = JSON.stringify(sessionData.blocks[firstBlockId].value || '');
        contentPreview = ` firstBlock: ${val.substring(0, 150)}`;
      }
    }
    const logMsg = `[GET] ${cleanPath} sessionId: ${sessionId} inSession: ${!!hasInSession}${contentPreview}\n`;
    fs.appendFileSync('/tmp/mock-api-get.log', logMsg);
    console.log(logMsg);
  }

  // Reload content from disk to pick up changes during development.
  // Pass ?expand= so @components matches what the client requested
  // (real Plone behaviour: stub by default, expand only what's listed).
  const refusedSearch = searchOptionsRefused(parseExpandParams(req));
  if (refusedSearch.length) {
    return res.status(400).json({
      type: 'BadRequest',
      message: `the mock's search expansion answers only a depth-0 path search for full objects; not ${refusedSearch.join(', ')}`,
    });
  }
  const content = getContent(cleanPath, sessionId, parseExpand(req), parseExpandParams(req));

  if (content) {
    // Filter actions based on authentication
    const authenticated = isAuthenticated(req);
    if (!authenticated && parseExpand(req).includes('types')) return res.status(401).json(UNAUTHORIZED);
    // Plone refuses an anonymous reader content the public may not view: under
    // simple_publication_workflow, `private` (where a new page starts) and
    // `pending`. Serving it anyway let a frontend that fetched WITHOUT the
    // editor's token pass here and 401 on a real site.
    if (!authenticated && ANONYMOUS_HIDDEN_STATES.has(content.review_state)) {
      return res.status(401).json({
        type: 'Unauthorized',
        message: 'You are not authorized to access this resource.',
      });
    }
    const filteredContent = withViewableItems(
      filterActionsForAuth(content, authenticated),
      sessionId,
    );

    if (process.env.DEBUG) {
      console.log(`[DEBUG] Serving API content for ${cleanPath} (auth: ${authenticated})${sessionId ? ` (session: ${sessionId})` : ''}`);
      console.log(`[DEBUG] Query params:`, req.query);
      console.log(`[DEBUG] Response preview:`, JSON.stringify(filteredContent).substring(0, 500));
    }
    res.json(batchFolderItems(filteredContent, req.query));
  } else {
    // plone.app.redirector: moved content 302s (GET) to the new path, keeping
    // the ++api++ namespace. The frontend (ploneApi) upgrades this to a 301.
    const redirectTo = getRedirectTarget(cleanPath);
    if (redirectTo) {
      res.redirect(302, `http://localhost:${PORT}/++api++${redirectTo}`);
      return;
    }
    res.status(404).json({
      error: {
        type: 'NotFound',
        message: `Content not found: ${cleanPath}`,
      },
    });
  }
});

/**
 * Standard Plone fields that are "registered" in this mock world — common
 * dexterity/behavior fields a content type may legitimately expose. Used to
 * decide which top-level fields survive a PATCH (see dropUnregisteredFields).
 * Deliberately does NOT include `footer_blocks` / `header_blocks`: layout
 * regions now live as sub-keys of `blocks_layout`, not as separate fields.
 */
const STANDARD_REGISTERED_FIELDS = new Set([
  'title', 'description', 'blocks', 'blocks_layout', 'id', 'UID',
  'review_state', 'created', 'modified', 'effective', 'expires',
  'subjects', 'language', 'rights', 'relatedItems', 'preview_image',
  'exclude_from_nav', 'allow_discussion', 'layout', 'text',
  'contact_email', 'contact_name', 'contact_phone', 'event_url',
  'start', 'end', 'open_end', 'whole_day', 'location', 'image',
]);

/**
 * Mirror Plone's deserializer: keep only top-level keys that are registered
 * fields. A key survives if it is metadata (`@`-prefixed), already present on
 * the stored object (so it's clearly a real field of this type), or in the
 * standard registered set. Everything else is dropped, the same way a real
 * Plone backend ignores values for fields that don't exist on the schema.
 */
function dropUnregisteredFields(body, baseline) {
  const out = {};
  for (const [key, value] of Object.entries(body || {})) {
    if (
      key.startsWith('@') ||
      (baseline && Object.prototype.hasOwnProperty.call(baseline, key)) ||
      STANDARD_REGISTERED_FIELDS.has(key)
    ) {
      out[key] = value;
    } else {
      console.log(`[PATCH] dropping unregistered field: ${key}`);
    }
  }
  return out;
}

/**
 * What plone.restapi answers an edit: 204 with no body, unless the request
 * asks for the item back with `Prefer: return=representation` (checked on
 * Plone 6.2). Volto's saves do not ask, and read nothing from the answer.
 */
function answerEdit(req, res, item) {
  if (/return=representation/i.test(req.get('Prefer') || '')) return res.json(item());
  return res.status(204).send();
}

/**
 * PATCH /:path
 * Update content - persists to session storage for authenticated requests.
 * Default session ('_default') does NOT persist to ensure test isolation for
 * unauthenticated requests.
 */
app.patch('/{*path}', (req, res) => {
  const urlPath = req.path;
  const cleanPath = urlPath.replace('/++api++', '');
  const sessionId = getSessionId(req);
  const logMsg = `[PATCH] ${cleanPath} sessionId: ${sessionId}\n`;
  fs.appendFileSync('/tmp/mock-api-patch.log', logMsg);
  console.log(logMsg);

  // Plone refuses to change a page another user holds the lock on.
  // A page with a working copy out is locked, unless the save carries the token.
  const iterateLock = iterateLockOn(cleanPath.replace(/\/$/, '') || '/', sessionId);
  if (lockedAgainst(req, cleanPath.replace(/\/$/, '') || '/') || (iterateLock && req.get('Lock-Token') !== iterateLock.token)) {
    return res.status(403).json({ error: { type: 'Forbidden', message: 'Resource is locked.' } });
  }
  let body;
  try {
    body = jsonBody(req);
  } catch (err) {
    // plone.restapi's content update answers a body it cannot read with a 400.
    if (!(err instanceof DeserializationError)) throw err;
    return res.status(400).json({ error: { type: 'DeserializationError', message: err.message } });
  }

  // Reload content from disk to pick up changes during development
  const content = getContent(cleanPath, sessionId);

  // Changing the SHORT NAME renames the object, as Plone does: `id` is a real
  // field (plone.shortname), and a PATCH that changes it moves the content to a
  // new path — the old URL stops resolving and the new one starts. Storing the
  // new id on the old path would leave the page answering at a URL that no
  // longer matches its own id, and the menu would keep linking to the old one.
  if (content && body.id && body.id !== content.id) {
    const parent = cleanPath.split('/').slice(0, -1).join('/') || '';
    const renamedPath = `${parent}/${body.id}`;
    const renamed = { ...content, ...body, id: body.id };
    delete renamed.lock;
    setSessionContent(sessionId, renamedPath, renamed);
    if (!sessionDeletions[sessionId]) sessionDeletions[sessionId] = new Set();
    sessionDeletions[sessionId].add(cleanPath);
    if (renamed.UID) uidToPathMap[renamed.UID] = renamedPath;
    return answerEdit(req, res, () =>
      enrichContent(renamed, renamedPath, `http://localhost:${PORT}`, parseExpand(req), sessionId),
    );
  }

  // Reordering a folder's children is a PATCH on the CONTAINER carrying
  // `ordering`, not a call to any @order endpoint — that is what Volto's
  // contents view sends (actions/content: `data: { ordering: { obj_id, delta,
  // subset_ids } }`) and what plone.restapi accepts. The mock had an @order
  // route instead, which nothing calls, so dragging a row reordered the table
  // in the browser and told the backend nothing: reload and the old order was
  // back, and the site menu — which the order IS — never moved.
  if (content && body.ordering?.obj_id) {
    const { obj_id: objId, delta, subset_ids: subsetIds } = body.ordering;
    // plone.restapi's OrderingMixin.reorderItems raises BadRequest("Content
    // ordering is not supported by this resource") when getOrdering() is None —
    // an Image, a File, anything that holds no children. Accepting it here
    // recorded an order nobody could ever read back, so an adapter aiming a
    // reorder at the wrong object was told it had worked.
    if (content.is_folderish === false) {
      return res.status(400).json({
        error: {
          type: 'BadRequest',
          message: 'Content ordering is not supported by this resource',
        },
      });
    }
    const naturalIds = getFolderChildItems(cleanPath, `http://localhost:${PORT}`, sessionId)
      .map((item) => String(item['@id'] || '').split('/').filter(Boolean).pop())
      .filter(Boolean);
    const current = sessionOrder[sessionId]?.[cleanPath] || naturalIds;
    // Plone checks that the client is seeing the same order it is, and refuses
    // when it is not: a reorder computed against a stale table would move the
    // wrong row. The check is on the ORDER of the named ids, not their presence.
    if (Array.isArray(subsetIds) && subsetIds.length) {
      const positions = subsetIds.map((id) => current.indexOf(id));
      const mismatched =
        positions.some((i) => i === -1) ||
        positions.some((i, n) => n > 0 && i < positions[n - 1]);
      if (mismatched) {
        return res.status(400).json({
          error: { type: 'BadRequest', message: 'Client/server ordering mismatch' },
        });
      }
    }
    // A subset reorders only among the rows it names, leaving the rest put —
    // the contents view sends one when a filter is on.
    const scope = Array.isArray(subsetIds) && subsetIds.length ? subsetIds : current;
    const from = scope.indexOf(objId);
    if (from !== -1) {
      const moved = [...scope];
      moved.splice(from, 1);
      const to =
        delta === 'top'
          ? 0
          : delta === 'bottom'
            ? moved.length
            : Math.max(0, Math.min(moved.length, from + Number(delta)));
      moved.splice(to, 0, objId);
      const next =
        scope === current
          ? moved
          : current.map((id) => (subsetIds.includes(id) ? moved.shift() : id));
      if (!sessionOrder[sessionId]) sessionOrder[sessionId] = {};
      sessionOrder[sessionId][cleanPath] = next;
    }
  }

  // The OTHER key OrderingMixin reads: `sort` re-sorts every child, where
  // `ordering` moves one. That is the contents view's Rearrange menu (Volto's
  // sortContent sends `{sort: {on, order}}`), and resortAllItemsInContext is
  // what Plone does with it — catalog the children at depth 1 by `on`, reverse
  // the whole sequence for descending, then write each one's position. It was
  // missing here, and a missing branch in a PATCH is silent: the folder
  // answered 200 and came back in its old order, so Rearrange appeared to work
  // and changed nothing.
  //
  // PERSISTENT, like the move: a sort is not a query. Reload with no sort and
  // the children come back in the order that was written, which is what the
  // contents view's sort dropdown means.
  if (content && body.sort?.on) {
    const { on: sortOn, order: sortOrder } = body.sort;
    // resortAllItemsInContext refuses an unorderable context exactly as
    // reorderItems does — the same getOrdering() is None, the same BadRequest.
    if (content.is_folderish === false) {
      return res.status(400).json({
        error: {
          type: 'BadRequest',
          message: 'Content ordering is not supported by this resource',
        },
      });
    }
    if (!SORTABLE_INDEXES.has(sortOn)) {
      // ZCatalog raises rather than sorting by nothing; see catalogComparator.
      return res.status(500).json({
        error: {
          type: 'CatalogError',
          message: `Unknown sort_on index: '${sortOn}'`,
        },
      });
    }
    const children = getFolderChildItems(cleanPath, `http://localhost:${PORT}`, sessionId);
    const sorted = [...children].sort(catalogComparator(sortOn));
    if (sortOrder === 'descending' || sortOrder === 'reverse') sorted.reverse();
    if (!sessionOrder[sessionId]) sessionOrder[sessionId] = {};
    sessionOrder[sessionId][cleanPath] = sorted
      .map((item) => String(item['@id'] || '').split('/').filter(Boolean).pop())
      .filter(Boolean);
  }

  if (content) {
    // Version snapshot: the state BEFORE this edit becomes version N (like
    // CMFEditions). @history lists these; @history/<n> serves them; the
    // admin's compare view renders any two side by side.
    const versions = contentVersions.get(cleanPath) || [];
    versions.push({
      version: versions.length,
      time: new Date().toISOString(),
      content: JSON.parse(JSON.stringify(content)),
    });
    contentVersions.set(cleanPath, versions);
    // Emulate Plone's REST deserializer: only fields backed by a registered
    // dexterity field / behavior survive a save. Unknown top-level fields (e.g.
    // an ad-hoc `footer_blocks`) are silently dropped. This is WHY layout
    // regions must live as sub-keys of the registered `blocks_layout` dict —
    // they ride along inside a registered field and persist, whereas a separate
    // top-level region field would be discarded here.
    const persists = sessionId && sessionId !== '_default';
    // A file sent with new bytes is stored as Plone stores it, its bytes
    // apart (only for a session that keeps its edits).
    const registeredBody = persists
      ? storeEditedFiles(sessionId, cleanPath, dropUnregisteredFields(body, content), content)
      : dropUnregisteredFields(body, content);
    // Plone stamps `modified` on every save; a client comparing it before
    // saving (the agent API's version check) relies on that.
    const mergedContent = { ...content, ...registeredBody, modified: new Date().toISOString() };
    // A lock is not part of the page (Plone keeps it apart, and @lock is how it
    // changes). `content` is the page as GET shows it, its lock included: stored
    // with it, the page showed itself locked after its holder let go (inka#705).
    delete mergedContent.lock;

    // Persist to session storage for test verification when session is provided
    // Default session doesn't persist to maintain backward compatibility
    if (persists) {
      console.log(`[PATCH] Persisting to session: ${sessionId} path: ${cleanPath}`);
      setSessionContent(sessionId, cleanPath, mergedContent);
      copyLanguageIndependentEdit(sessionId, cleanPath, content['@type'], registeredBody);
      // Verify it was saved
      const verifyInSession = sessionContent[sessionId]?.[cleanPath] ? 'YES' : 'NO';
      const verifyMsg = `[PATCH VERIFY] ${cleanPath} in session: ${verifyInSession}\n`;
      fs.appendFileSync('/tmp/mock-api-patch.log', verifyMsg);
    } else {
      console.log(`[PATCH] NOT persisting (no session or default)`);
    }

    answerEdit(req, res, () => mergedContent);
  } else {
    res.status(404).json({
      error: {
        type: 'NotFound',
        message: `Content not found: ${cleanPath}`,
      },
    });
  }
});

app.use(renderUncaught);

// Start server only when run directly (not when imported)
let server;
if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  ready.catch((err) => {
    console.error(`[content-check] ${err.message}`);
    process.exit(1);
  });
  server = app.listen(PORT, () => {
    console.log(`Mock Plone API server running on http://localhost:${PORT}`);
    console.log(`Health endpoint: http://localhost:${PORT}/health`);
    console.log(`Content endpoints available:`);
    Object.keys(contentDirMap).forEach((urlPath) => {
      console.log(`  - http://localhost:${PORT}${urlPath}`);
    });
  });

  // Graceful shutdown
  process.on('SIGTERM', () => {
    console.log('SIGTERM received, shutting down gracefully');
    server.close(() => {
      console.log('Server closed');
      process.exit(0);
    });
  });
}

// Export for use by test frontend server or test harnesses
export { app,CONTENT_MOUNTS,getAllRedirects,getRedirectTarget,mountInternalRefs,ready,server,writeDistribution };
