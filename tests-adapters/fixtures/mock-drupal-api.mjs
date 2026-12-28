/**
 * Mock Drupal, with the companion module the adapter needs.
 *
 * What it answers is held to a real Drupal, request by request, by
 * tests-adapters/contract/drupal-mock-parity.spec.ts. Do not teach this anything
 * from memory: ask it there first, and copy what the real one says.
 *
 * Two Drupal facts drive the design:
 *
 *  - Nodes are FLAT. Hierarchy comes from menu_link_content, per the design
 *    decision recorded in the spec (§8b). A node with no menu link has no
 *    place in the tree, so it surfaces in a virtual folder instead of
 *    vanishing.
 *  - A path alias is the document's URL and carries no structure. Moving a
 *    document re-parents its MENU LINK and must not rewrite the alias.
 */
import cors from 'cors';
import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
// ESM, not CommonJS, since @inka/mock-api's env-port is ESM now and a CJS
// module cannot require it. The vocabulary projection stays CommonJS and is
// imported by its default export, which is the one shape that interops.
import { requiredPort } from '@inka/mock-api/env-port';
import queryVocabulary from './query-vocabulary.cjs';

const { VOCABULARIES, projectQueryVocabulary } = queryVocabulary;

const app = express();

// Told which port to bind, never assuming one: 8791 was a default nobody had
// to set, so this mock came up there whatever the run had been configured to
// use — and whatever another checkout was already serving.
const PORT = requiredPort('PORT');
const BASE = `http://127.0.0.1:${PORT}`;

const SEED_PATH =
  process.env.SEED_PATH || path.join(import.meta.dirname, 'seed.json');

/** The most JSON:API gives at once, however many are asked for. */
const PAGE_MAX = 50;
const TITLE_MAX = 255;
/** Wrong passwords in a row after which Drupal stops listening to an account. */
const LOCKED_AFTER = 5;
const NODE_LINK = /^entity:node\/(\d+)$/;
const PARENT_PREFIX = 'menu_link_content:';
const IMAGE_TYPES = {
  png: 'image/png',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
const uuid = () => crypto.randomUUID();
/** A time as Drupal writes one. */
const stamp = (at = Date.now()) =>
  new Date(at).toISOString().replace(/\.\d+Z$/, '+00:00');

app.use(cors());
app.use(
  express.json({
    type: ['application/json', 'application/vnd.api+json'],
    limit: '50mb',
  }),
);
app.use(express.raw({ type: 'application/octet-stream', limit: '50mb' }));

// --- the site --------------------------------------------------------------
// The one tests-adapters/fixtures/drupal-app makes of a real Drupal.

const NODE_TYPES = {
  article: {
    title: 'Article',
    uuid: uuid(),
    fields: [
      ['promote', 'Promoted to front page', 'boolean'],
      ['body', 'Body', 'text_with_summary'],
      ['field_image', 'Image', 'image'],
    ],
  },
  page: {
    title: 'Basic page',
    uuid: uuid(),
    fields: [
      ['body', 'Body', 'text_with_summary'],
      ['field_hydra_blocks', 'Hydra blocks', 'string_long'],
      ['field_rating', 'Rating', 'integer'],
      ['field_summary', 'Summary', 'string'],
      ['field_topic', 'Topic', 'entity_reference', 'categories'],
    ],
  },
};
const IMAGE_MEDIA_TYPE = uuid();
const VOCABULARY = uuid();
const ADMIN_ROLE = uuid();

/** drupal-app/workflow.php: who there is once pages have a workflow. */
const WRITES = [
  'access content',
  'create page content',
  'create url aliases',
  'edit any page content',
  'view any unpublished content',
  'view latest version',
  'view all revisions',
  'use editorial transition create_new_draft',
];
const EDITS = [
  ...WRITES,
  'administer menu',
  'delete any page content',
  'use editorial transition archive',
  'use editorial transition archived_draft',
  'use editorial transition archived_published',
  'use editorial transition publish',
];

/** Drupal's own editorial workflow, as its recipe makes it. */
const STATES = {
  draft: { id: 'draft', label: 'Draft', published: false, replacesLive: false },
  published: {
    id: 'published',
    label: 'Published',
    published: true,
    replacesLive: true,
  },
  archived: {
    id: 'archived',
    label: 'Archived',
    published: false,
    replacesLive: true,
  },
};
const TRANSITIONS = [
  ['create_new_draft', 'Create New Draft', ['draft', 'published'], 'draft'],
  ['publish', 'Publish', ['draft', 'published'], 'published'],
  ['archive', 'Archive', ['published'], 'archived'],
  ['archived_draft', 'Restore to Draft', ['archived'], 'draft'],
  ['archived_published', 'Restore', ['archived'], 'published'],
].map(([id, label, from, to]) => ({ id, label, from, to }));

const seedSpec = () => JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));

// Read-only, so every site shares them.
const terms = (() => {
  const { generate, titlePrefix } = seedSpec().vocabularies.categories;
  const made = stamp();
  // TERMS: as many as the Drupal this is being compared with.
  return Array.from(
    { length: Number(process.env.TERMS ?? generate) },
    (_, i) => ({
      uuid: uuid(),
      tid: i + 1,
      name: `${titlePrefix}${i}`,
      changed: made,
    }),
  );
})();
const termByUuid = new Map(terms.map((term) => [term.uuid, term]));

function buildSite({ workflow = false } = {}) {
  const person = (uid, name, permissions, role) => ({
    uid,
    uuid: uuid(),
    name,
    password: name,
    role,
    created: stamp(),
    can: permissions
      ? (permission) => permissions.includes(permission)
      : () => true,
  });
  const site = {
    workflow,
    nodes: new Map(),
    links: new Map(),
    files: new Map(),
    media: 0,
    // Drupal numbers each kind of thing, and versions and addresses beside them.
    last: { nid: 0, vid: 0, pid: 0, link: 0, fid: 0 },
    people: [
      person(1, 'admin', null, { id: ADMIN_ROLE, name: 'administrator' }),
      ...(workflow
        ? [
            person(2, 'writer', WRITES, { id: uuid(), name: 'writer' }),
            person(3, 'editor', EDITS, { id: uuid(), name: 'editor' }),
          ]
        : []),
    ],
    nobody: {
      uid: 0,
      uuid: uuid(),
      name: '',
      can: (permission) => permission === 'access content',
    },
    // name -> wrong passwords since the last right one
    failures: new Map(),
  };

  // The fixture, in DRUPAL's query vocabulary — index, operator and sort key
  // together, through the shared projection. A stored listing block holds what
  // its adapter advertised, and Drupal's path index is `menu_parent`, its
  // hierarchy living in menu links. See query-vocabulary.cjs.
  const documents = projectQueryVocabulary(
    seedSpec().documents,
    VOCABULARIES.drupal,
  )
    .filter((doc) => doc.path !== '/') // Drupal has no root document
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length);
  const start = Date.UTC(2026, 0, 1);
  const linkAt = new Map();
  documents.forEach((doc, i) => {
    const published = doc.state === 'published';
    const node = {
      uuid: uuid(),
      nid: ++site.last.nid,
      type: 'page',
      author: site.people[0],
      // No two alike, and one counts up as the other counts down, so an order
      // by date can only be right for the right reason.
      created: stamp(start - i * 60_000),
      alias: doc.path,
      pid: ++site.last.pid,
      draft: null,
      live: {
        vid: ++site.last.vid,
        by: site.people[0],
        at: stamp(),
        changed: stamp(start + i * 60_000),
        log: null,
        affected: true,
        title: doc.title,
        status: published,
        state: workflow ? (published ? 'published' : 'draft') : null,
        fields: {
          field_hydra_blocks: JSON.stringify({
            v: 1,
            blocks: doc.blocks ?? {},
            blocksLayout: doc.blocksLayout ?? { items: [] },
          }),
        },
      },
    };
    site.nodes.set(node.uuid, node);
    const link = {
      uuid: uuid(),
      number: ++site.last.link,
      title: doc.title,
      menu: 'main',
      uri: `entity:node/${node.nid}`,
      parent: linkAt.get(path.posix.dirname(doc.path)) ?? null,
      weight: 0,
      enabled: true,
    };
    site.links.set(link.uuid, link);
    linkAt.set(doc.path, link.uuid);
  });
  return site;
}

// --- whose site ------------------------------------------------------------
// A browser with a cookie has a site of its own, so parallel tests keep out of
// each other's way. Everybody without one is on the same site, signed in or not,
// as they are in a Drupal.
const SESSION_COOKIE = 'HYDRASESS';
const sites = new Map();

app.use((req, res, next) => {
  const named = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(
    req.headers.cookie ?? '',
  )?.[1];
  req.siteId = named ?? 'shared';
  if (!sites.has(req.siteId)) sites.set(req.siteId, buildSite());
  req.site = sites.get(req.siteId);
  if (!named) res.cookie(SESSION_COOKIE, uuid(), { path: '/', httpOnly: true });
  next();
});

/** Who is asking. A sign-in that does not check out leaves them a visitor. */
app.use((req, res, next) => {
  const { site } = req;
  const sent = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  req.who = site.nobody;
  if (sent) {
    const [name, password] = Buffer.from(sent, 'base64').toString().split(':');
    const person = site.people.find((each) => each.name === name);
    const failed = site.failures.get(name) ?? 0;
    // Locked is locked, to the right password too.
    if (person && failed < LOCKED_AFTER) {
      if (person.password === password) {
        site.failures.delete(name);
        req.who = person;
      } else {
        site.failures.set(name, failed + 1);
      }
    }
  }
  next();
});

const visiting = (req) => req.who === req.site.nobody;

// --- answers ---------------------------------------------------------------

const TITLES = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  500: 'Internal Server Error',
};

/** JSON:API's way of saying no. */
class Refusal extends Error {
  constructor(status, ...details) {
    super(details.join(' '));
    this.status = status;
    this.details = details;
  }
}
/** The companion module's. */
class ModuleRefusal extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
/** Drupal's own, where there is no such address: a page for people. */
class NoSuchPage extends Error {}

const jsonapi = (res, data, { status = 200, links = {}, meta } = {}) =>
  res
    .status(status)
    .type('application/vnd.api+json')
    .send(
      JSON.stringify({
        jsonapi: { version: '1.1' },
        data,
        links: { self: { href: `${BASE}${res.req.originalUrl}` }, ...links },
        ...(meta ? { meta } : {}),
      }),
    );

const reference = (type, id, number) => ({
  data: { type, id, meta: { drupal_internal__target_id: number } },
});

/** Drupal asks who has not signed in to, and tells who has why not. */
function forbid(req, reason) {
  return req.headers.authorization && req.method !== 'GET'
    ? new Refusal(403, reason)
    : new Refusal(401, 'No authentication credentials provided.');
}
function need(req, permission) {
  if (req.who.can(permission)) return;
  const reason = `The '${permission}' permission is required.`;
  throw visiting(req) ? forbid(req, reason) : new Refusal(403, reason);
}

const notConverted = (entityType, route = '') =>
  new Refusal(
    404,
    `The "entity" parameter was not converted for the path "/jsonapi/${entityType}/{entity}" ` +
      `(route name: "jsonapi.${entityType.replace('/', '--')}.individual${route}")`,
  );

// --- pages -----------------------------------------------------------------

const mayView = (who, node) =>
  node.live.status || who.can('view any unpublished content');

/** The version there is to edit: a draft newer than the live one, for who may see it. */
const seesDraft = (who) =>
  [
    'view all revisions',
    'view latest version',
    'view any unpublished content',
  ].every(who.can);
const latest = (who, node) =>
  node.draft && seesDraft(who) ? node.draft : node.live;

const moderated = (site, node) => site.workflow && node.type === 'page';
const transitionsFrom = (who, state) =>
  TRANSITIONS.filter(
    ({ id, from }) =>
      from.includes(state) && who.can(`use editorial transition ${id}`),
  );

/** Nobody may change a page they could not save in any state. */
const mayUpdate = (req, node, version) =>
  req.who.can(`edit any ${node.type} content`) &&
  (!moderated(req.site, node) ||
    transitionsFrom(req.who, version.state).length > 0);

const addressOf = (node) => node.alias ?? `/node/${node.nid}`;

/** The page at an address. Of two with the same one, Drupal takes the later. */
function nodeAt(site, at) {
  const nodes = [...site.nodes.values()];
  const [found] = nodes
    .filter((node) => node.alias === at)
    .sort((a, b) => b.pid - a.pid);
  return found ?? nodes.find((node) => `/node/${node.nid}` === at);
}

function nodeResource(req, node, version = node.live) {
  const { fields } = version;
  return {
    type: `node--${node.type}`,
    id: node.uuid,
    links: { self: { href: `${BASE}/jsonapi/node/${node.type}/${node.uuid}` } },
    attributes: {
      drupal_internal__nid: node.nid,
      drupal_internal__vid: version.vid,
      langcode: 'en',
      revision_timestamp: version.at,
      // For whoever may write one.
      ...(mayUpdate(req, node, version) ? { revision_log: version.log } : {}),
      status: version.status,
      title: version.title,
      created: node.created,
      changed: version.changed,
      promote: fields.promote ?? node.type === 'article',
      sticky: false,
      default_langcode: true,
      revision_translation_affected: version.affected,
      ...(moderated(req.site, node) ? { moderation_state: version.state } : {}),
      path: { alias: node.alias, pid: node.pid, langcode: 'en' },
      body: fields.body ?? null,
      ...(node.type === 'page'
        ? {
            field_hydra_blocks: fields.field_hydra_blocks ?? null,
            field_rating: fields.field_rating ?? null,
            field_summary: fields.field_summary ?? null,
          }
        : {}),
    },
    relationships: {
      node_type: reference(
        'node_type--node_type',
        NODE_TYPES[node.type].uuid,
        node.type,
      ),
      revision_uid: reference('user--user', version.by.uuid, version.by.uid),
      uid: reference('user--user', node.author.uuid, node.author.uid),
      ...(node.type === 'page'
        ? {
            // A field that takes several is always a list, empty or not.
            field_topic: {
              data: (fields.field_topic ?? []).map(
                (id) =>
                  reference(
                    'taxonomy_term--categories',
                    id,
                    termByUuid.get(id).tid,
                  ).data,
              ),
            },
          }
        : { field_image: { data: null } }),
    },
  };
}

// --- listings --------------------------------------------------------------

/** What a listing of pages can be filtered and sorted by, as the database holds it. */
const seconds = (time) => Date.parse(time) / 1000;
const NODE_COLUMNS = {
  id: (node) => node.uuid,
  drupal_internal__nid: (node) => node.nid,
  title: (node) => node.live.title,
  status: (node) => Number(node.live.status),
  created: (node) => seconds(node.created),
  changed: (node) => seconds(node.live.changed),
  field_hydra_blocks: (node) => node.live.fields.field_hydra_blocks,
  field_rating: (node) => node.live.fields.field_rating,
  field_summary: (node) => node.live.fields.field_summary,
  'field_topic.id': (node) => node.live.fields.field_topic ?? [],
  'node_type.meta.drupal_internal__target_id': (node) => node.type,
};
const TERM_COLUMNS = { id: (term) => term.uuid, name: (term) => term.name };

function column(columns, name) {
  if (columns[name]) return columns[name];
  // A reference is filtered on by something OF what it points at.
  if (Object.keys(columns).some((each) => each.startsWith(`${name}.`))) {
    throw new Refusal(
      400,
      `Invalid nested filtering. The field \`${name}\`, given in the path \`${name}\` ` +
        'is incomplete, it must end with one of the following specifiers: ' +
        '`id`, `meta.drupal_internal__target_id`.',
    );
  }
  throw new Refusal(
    400,
    `Invalid nested filtering. The field \`${name}\`, given in the path \`${name}\`, does not exist.`,
  );
}

// The database compares text without regard to case.
const folded = (value) =>
  typeof value === 'string' ? value.toLowerCase() : value;
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const alike =
  (test) =>
  (held, [wanted]) =>
    test(String(held), String(wanted));
const ordered =
  (test) =>
  (held, [wanted]) =>
    test(
      typeof held === 'number' ? held - Number(wanted) : compare(held, wanted),
    );
const one = (held, wanted) =>
  wanted.some((each) => String(held) === String(each));
const OPERATORS = {
  '=': one,
  '<>': (held, wanted) => !one(held, wanted),
  IN: one,
  'NOT IN': (held, wanted) => !one(held, wanted),
  '>': ordered((by) => by > 0),
  '>=': ordered((by) => by >= 0),
  '<': ordered((by) => by < 0),
  '<=': ordered((by) => by <= 0),
  CONTAINS: alike((held, wanted) => held.includes(wanted)),
  STARTS_WITH: alike((held, wanted) => held.startsWith(wanted)),
  ENDS_WITH: alike((held, wanted) => held.endsWith(wanted)),
};

/**
 * JSON:API's filters: `filter[title]=x`, `filter[title][operator]=…`, or a
 * condition with a name of its own, which can be in a group.
 */
function filtered(req, columns, all) {
  const groups = {};
  const conditions = [];
  for (const [key, entry] of Object.entries(req.query.filter ?? {})) {
    if (entry.group) {
      groups[key] = entry.group.conjunction;
      continue;
    }
    const given =
      typeof entry === 'string' ? { value: entry } : entry.condition ?? entry;
    const { path: name = key, operator = '=', value, memberOf } = given;
    const test = OPERATORS[operator];
    if (!test) {
      throw new Refusal(
        400,
        `The '${operator}' operator is not allowed in a filter parameter.`,
      );
    }
    // An address is computed, never stored, and Drupal falls over looking for it.
    if (name === 'path.alias') {
      throw new Refusal(500, 'Call to a member function isMultiple() on null');
    }
    const read = column(columns, name);
    const wanted = [value].flat().map(folded);
    conditions.push({
      memberOf,
      // Of a field that holds several, any one will do — for NOT IN as well. One
      // that holds nothing matches nothing.
      holds: (item) =>
        [read(item) ?? []].flat().some((held) => test(folded(held), wanted)),
    });
  }
  return all.filter((item) => {
    const loose = conditions.filter(({ memberOf }) => !memberOf);
    return (
      loose.every(({ holds }) => holds(item)) &&
      Object.entries(groups).every(([name, conjunction]) => {
        const members = conditions.filter(({ memberOf }) => memberOf === name);
        return conjunction === 'OR'
          ? members.some(({ holds }) => holds(item))
          : members.every(({ holds }) => holds(item));
      })
    );
  });
}

function sorted(req, columns, all) {
  const { sort } = req.query;
  if (!sort) return all;
  const down = sort.startsWith('-');
  const name = down ? sort.slice(1) : sort;
  if (name === 'path.alias') throw new Refusal(500, "'path' not found");
  const read = column(columns, name);
  const by = (a, b) => compare(folded(read(a)), folded(read(b)));
  return [...all].sort(down ? (a, b) => by(b, a) : by);
}

/** One page of a listing. */
function answerListing(req, res, all, toResource, visible = () => true) {
  const { limit = PAGE_MAX, offset = 0 } = req.query.page ?? {};
  const from = Number(offset);
  const size = Math.min(Number(limit), PAGE_MAX);
  const to = (start) => {
    const url = new URL(req.originalUrl, BASE);
    url.searchParams.set('page[offset]', String(start));
    url.searchParams.set('page[limit]', String(size));
    return { href: url.href };
  };
  jsonapi(
    res,
    all
      .slice(from, from + size)
      // What a person may not see goes AFTER the page is cut, and leaves it short.
      .filter(visible)
      .map(toResource),
    {
      links: {
        ...(from > 0
          ? { first: to(0), prev: to(Math.max(0, from - size)) }
          : {}),
        ...(from + size < all.length
          ? {
              next: to(from + size),
              last: to(Math.floor((all.length - 1) / size) * size),
            }
          : {}),
      },
      // The companion module's doing: a stock Drupal gives no count.
      meta: { count: all.length },
    },
  );
}

// --- the companion module --------------------------------------------------
// packages/hydra-adapters-drupal/companion-module, which every site needs.

app.use('/hydra', (req, res, next) => {
  // Drupal draws this one itself.
  if (req.headers.authorization && visiting(req)) {
    return res.status(401).type('html').send('<h1>Unauthorized</h1>');
  }
  next();
});

app.get('/hydra', (req, res) =>
  res.json({
    languages: ['en'],
    defaultLanguage: 'en',
    mediaTypes: ['audio', 'document', 'image', 'remote_video', 'video'],
  }),
);

app.get('/hydra/type', (req, res) =>
  res.json({
    types: Object.entries(NODE_TYPES).map(([id, { title }]) => ({
      id,
      title,
      addable: req.who.can(`create ${id} content`),
    })),
  }),
);

app.get('/hydra/type/:type/fields', (req, res) => {
  const type = NODE_TYPES[req.params.type];
  if (!type) {
    throw new ModuleRefusal(404, `No content type '${req.params.type}'.`);
  }
  res.json({
    fields: type.fields.map(([name, label, kind, vocabulary = null]) => ({
      name,
      label,
      type: kind,
      required: false,
      vocabulary,
    })),
  });
});

app.get('/hydra/node', (req, res) => {
  const { path: at } = req.query;
  const node = nodeAt(req.site, at);
  if (!node || !mayView(req.who, node)) {
    throw new ModuleRefusal(404, `Nothing at ${at}`);
  }
  res.json({
    id: node.uuid,
    type: node.type,
    draft: latest(req.who, node) !== node.live,
  });
});

const visibleNode = (req) => {
  const node = req.site.nodes.get(req.params.uuid);
  if (!node || !mayView(req.who, node)) {
    throw new ModuleRefusal(404, `No page '${req.params.uuid}'.`);
  }
  return node;
};

app.get('/hydra/node/:uuid/state', (req, res) => {
  const { who, site } = req;
  const node = visibleNode(req);
  const version = latest(who, node);
  const isLive = version === node.live;
  const may = mayUpdate(req, node, version) && !(node.draft && isLive);
  const answer = {
    draft: !isLive,
    live: node.live.status,
    mayDelete: who.can(`delete any ${node.type} content`),
    mayUpdate: may,
    mayMove: may && isLive && who.can('create url aliases'),
    terms:
      may && node.type === 'page'
        ? [
            {
              name: 'field_topic',
              label: 'Topic',
              vocabulary: 'categories',
              many: true,
              holds: (version.fields.field_topic ?? []).map((id) => ({
                id,
                name: termByUuid.get(id).name,
              })),
            },
          ]
        : [],
  };
  if (!moderated(site, node)) {
    return res.json({
      ...answer,
      state: null,
      keeps: may,
      transitions: [],
      mayPublish: may && who.can('administer nodes'),
    });
  }
  const open = may ? transitionsFrom(who, version.state) : [];
  const away = open.filter(({ to }) => to !== version.state);
  res.json({
    ...answer,
    state: STATES[version.state],
    keeps: away.length < open.length,
    transitions: away.map(({ id, label, to }) => ({
      id,
      label,
      to: STATES[to],
    })),
    mayPublish: open.some(({ to }) => STATES[to].published),
  });
});

/** The version a save makes of the one before, or why there is none. */
function changed(req, node, before, sent, isNew) {
  const { who, site } = req;
  const { fields: known } = NODE_TYPES[node.type];
  const next = { ...before, fields: { ...before.fields } };
  const wrong = [];
  let alias;
  for (const [name, value] of Object.entries(sent)) {
    if (name === 'title') {
      next.title = value;
    } else if (name === 'status') {
      if (value !== before.status && !who.can('administer nodes')) {
        throw new ModuleRefusal(403, "You may not change 'Published'.");
      }
      next.status = value;
    } else if (name === 'path') {
      if (value.alias === node.alias) continue;
      if (!who.can('create url aliases')) {
        throw new ModuleRefusal(403, "You may not change 'URL alias'.");
      }
      alias = value.alias;
    } else if (name === 'moderation_state' && moderated(site, node)) {
      next.state = value;
    } else if (name === 'field_topic' && node.type === 'page') {
      const missing = value.find((id) => !termByUuid.has(id));
      if (missing) {
        throw new ModuleRefusal(
          422,
          `'${name}' has no taxonomy_term '${missing}'.`,
        );
      }
      next.fields[name] = value;
    } else if (known.some(([each]) => each === name)) {
      next.fields[name] = value;
      const [, label, kind] = known.find(([each]) => each === name);
      if (
        kind === 'integer' &&
        value !== null &&
        !/^-?\d+$/.test(String(value))
      ) {
        wrong.push(
          `${label}: This value should be of the correct primitive type.`,
        );
      }
    } else if (name !== 'revision_log') {
      throw new ModuleRefusal(422, `This page has no field '${name}'.`);
    }
  }
  if (!next.title) wrong.unshift('Title: This value should not be null.');
  if (String(next.title).length > TITLE_MAX) {
    wrong.unshift(`Title: may not be longer than ${TITLE_MAX} characters.`);
  }
  if (moderated(site, node)) {
    const step = TRANSITIONS.find(
      ({ from, to }) => from.includes(before.state) && to === next.state,
    );
    const [from, to] = [before.state, next.state].map(
      (id) => STATES[id]?.label ?? id,
    );
    if (!step) wrong.push(`Invalid state transition from ${from} to ${to}`);
    else if (!who.can(`use editorial transition ${step.id}`)) {
      wrong.push(`You do not have access to transition from ${from} to ${to}`);
    }
    next.status = STATES[next.state]?.published;
    // Drupal keeps one address for a page, and it is the live version's.
    if (alias !== undefined && !isNew && before === node.draft) {
      wrong.push(
        'You can only change the URL alias for the published version of this content.',
      );
    }
  }
  if (wrong.length) throw new ModuleRefusal(422, wrong.join(' '));

  const shows = ({ title, status, fields }) =>
    JSON.stringify([title, status, fields]);
  Object.assign(next, {
    vid: ++site.last.vid,
    by: who,
    at: stamp(),
    changed: stamp(),
    log: sent.revision_log ?? null,
    // Whether there is anything in it for a reader. Drupal has no word for no.
    affected: isNew || shows(next) !== shows(before) ? true : null,
  });
  if (alias !== undefined) {
    node.alias = alias;
    node.pid ??= ++site.last.pid;
  }
  // A draft takes the place of a page nobody can see yet, and waits beside one
  // they can.
  const waits =
    moderated(site, node) &&
    !isNew &&
    !STATES[next.state].replacesLive &&
    node.live.status;
  if (waits) node.draft = next;
  else Object.assign(node, { live: next, draft: null });
}

app.post('/hydra/node', (req, res) => {
  const { who, site } = req;
  const { type, fields } = req.body;
  if (!NODE_TYPES[type])
    throw new ModuleRefusal(422, `No content type '${type}'.`);
  if (!who.can(`create ${type} content`)) {
    throw new ModuleRefusal(403, `You may not add a page of type '${type}'.`);
  }
  const node = {
    uuid: uuid(),
    nid: site.last.nid + 1,
    type,
    author: who,
    created: stamp(),
    alias: null,
    pid: null,
    draft: null,
    live: null,
  };
  const blank = {
    status: false,
    state: moderated(site, node) ? 'draft' : null,
    fields: {},
  };
  changed(req, node, blank, fields, true);
  site.last.nid = node.nid;
  site.nodes.set(node.uuid, node);
  res.status(201).json({ id: node.uuid, nid: node.nid });
});

app.patch('/hydra/node/:uuid', (req, res) => {
  const { who, site } = req;
  const node = visibleNode(req);
  const before = latest(who, node);
  if (node.draft && before === node.live) {
    throw new ModuleRefusal(
      403,
      'This page has a newer draft, which you may not see. Saving would lose it.',
    );
  }
  if (!mayUpdate(req, node, before)) {
    throw new ModuleRefusal(403, 'You may not change this page.');
  }
  if (moderated(site, node)) {
    const to = req.body.fields.moderation_state ?? before.state;
    if (!transitionsFrom(who, before.state).some((each) => each.to === to)) {
      const { label } = STATES[before.state];
      throw new ModuleRefusal(
        403,
        to === before.state
          ? `This page is '${label}', and you may not save changes to it as that. Save it with another state.`
          : `You may not take this page from '${label}' to '${to}'.`,
      );
    }
  }
  changed(req, node, before, req.body.fields, false);
  res.json({ id: node.uuid, nid: node.nid });
});

app.get('/hydra/menu/:menu', (req, res) => {
  const { who, site } = req;
  const { menu } = req.params;
  if (!['main', 'footer'].includes(menu)) throw new NoSuchPage();
  const links = [...site.links.values()]
    .filter((link) => link.menu === menu)
    .filter((link) => link.enabled || who.can('administer menu'))
    .map((link) => ({ link, node: nodeOf(site, link) }))
    .filter(({ node }) => !node || mayView(who, node))
    .sort(
      (a, b) =>
        a.link.weight - b.link.weight ||
        compare(folded(a.link.title), folded(b.link.title)),
    )
    .map(({ link, node }) => ({
      id: link.uuid,
      title: link.title,
      weight: link.weight,
      enabled: link.enabled,
      parent: link.parent,
      node: node
        ? { id: node.uuid, type: node.type, path: addressOf(node) }
        : null,
      url: node ? null : link.uri,
    }));
  res.json({ links, mayAdd: who.can('administer menu') });
});

// --- JSON:API: who is signed in --------------------------------------------

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.get('/jsonapi', (req, res) =>
  // Drupal names the current user here and nowhere else, and only to
  // themselves.
  jsonapi(res, [], {
    meta: visiting(req)
      ? undefined
      : {
          links: {
            me: {
              meta: { id: req.who.uuid },
              href: `${BASE}/jsonapi/user/user/${req.who.uuid}`,
            },
          },
        },
  }),
);

function userResource(req, person) {
  const runs = req.who.can('administer users');
  const base = { type: 'user--user', id: person.uuid };
  if (!person.uid || !(runs || person === req.who)) {
    return {
      ...base,
      attributes: { display_name: person.name || 'Anonymous' },
    };
  }
  return {
    ...base,
    attributes: {
      display_name: person.name,
      drupal_internal__uid: person.uid,
      langcode: 'en',
      preferred_langcode: 'en',
      preferred_admin_langcode: null,
      name: person.name,
      mail: `${person.name}@example.com`,
      timezone: 'UTC',
      created: person.created,
      changed: person.created,
      default_langcode: true,
      // Nobody is told this of themselves, their own roles included.
      ...(runs
        ? {
            status: true,
            access: person.created,
            login: stamp(0),
            init: `${person.name}@example.com`,
          }
        : {}),
    },
    relationships: {
      ...(runs
        ? {
            roles: {
              data: [
                reference(
                  'user_role--user_role',
                  person.role.id,
                  person.role.name,
                ).data,
              ],
            },
          }
        : {}),
      user_picture: { data: null },
    },
  };
}

app.get('/jsonapi/user/user', (req, res) =>
  // Anonymous is first, so the first row is nobody.
  answerListing(req, res, [req.site.nobody, ...req.site.people], (each) =>
    userResource(req, each),
  ),
);

app.get('/jsonapi/user/user/:uuid', (req, res) => {
  const person = req.site.people.find((each) => each.uuid === req.params.uuid);
  if (!person) throw notConverted('user/user');
  jsonapi(res, userResource(req, person));
});

// --- JSON:API: pages -------------------------------------------------------

app.get('/jsonapi/node/:type', (req, res) => {
  const { who, site } = req;
  const { type } = req.params;
  if (!NODE_TYPES[type]) throw new NoSuchPage();
  let list = [...site.nodes.values()].filter((node) => node.type === type);
  const visible = (node) => mayView(who, node);
  // A plain listing counts what a person may not see. One that looks at the
  // pages' fields leaves it out first.
  const plain =
    !req.query.filter &&
    /^-?drupal_internal__nid$|^$/.test(req.query.sort ?? '');
  if (!plain) list = list.filter(visible);
  list = sorted(req, NODE_COLUMNS, filtered(req, NODE_COLUMNS, list));
  answerListing(req, res, list, (node) => nodeResource(req, node), visible);
});

app.get('/jsonapi/node/:type/:uuid', (req, res) => {
  const { who, site } = req;
  const node = site.nodes.get(req.params.uuid);
  if (!node) throw notConverted(`node/${req.params.type}`);
  const working = req.query.resourceVersion === 'rel:working-copy';
  if (!mayView(who, node) || (working && node.draft && !seesDraft(who))) {
    throw new Refusal(401, 'No authentication credentials provided.');
  }
  jsonapi(
    res,
    nodeResource(req, node, working ? latest(who, node) : node.live),
  );
});

app.delete('/jsonapi/node/:type/:uuid', (req, res) => {
  const { site } = req;
  const node = site.nodes.get(req.params.uuid);
  if (!node) throw notConverted(`node/${req.params.type}`, '.delete');
  need(req, `delete any ${node.type} content`);
  site.nodes.delete(node.uuid);
  for (const link of site.links.values()) {
    if (link.uri !== `entity:node/${node.nid}`) continue;
    site.links.delete(link.uuid);
    // What was under it moves up.
    for (const each of site.links.values()) {
      if (each.parent === link.uuid) each.parent = link.parent;
    }
  }
  res.status(204).send();
});

// --- JSON:API: tags --------------------------------------------------------

app.get('/jsonapi/taxonomy_term/:vocabulary', (req, res) => {
  if (req.params.vocabulary !== 'categories') throw new NoSuchPage();
  const type = 'taxonomy_term--categories';
  const editing = !visiting(req);
  const list = sorted(req, TERM_COLUMNS, filtered(req, TERM_COLUMNS, terms));
  answerListing(req, res, list, (term) => ({
    type,
    id: term.uuid,
    attributes: {
      drupal_internal__tid: term.tid,
      drupal_internal__revision_id: term.tid,
      langcode: 'en',
      revision_created: term.changed,
      ...(editing ? { revision_log_message: null } : {}),
      status: true,
      name: term.name,
      description: null,
      weight: 0,
      changed: term.changed,
      default_langcode: true,
      revision_translation_affected: true,
      path: { alias: null, pid: null, langcode: 'en' },
    },
    relationships: {
      vid: reference(
        'taxonomy_vocabulary--taxonomy_vocabulary',
        VOCABULARY,
        'categories',
      ),
      revision_user: { data: null },
      parent: {
        data: [{ type, id: 'virtual', meta: { links: { help: {} } } }],
      },
    },
  }));
});

// --- JSON:API: the menu ----------------------------------------------------
// Read through the companion module: JSON:API gives links only to whoever
// administers menus. One names its page by `link.uri`, and its parent by a
// plugin id, both plain strings.

function nodeOf(site, link) {
  const nid = Number(NODE_LINK.exec(link.uri)?.[1]);
  return [...site.nodes.values()].find((node) => node.nid === nid);
}

function linkResource(site, link) {
  const node = nodeOf(site, link);
  return {
    type: 'menu_link_content--menu_link_content',
    id: link.uuid,
    attributes: {
      drupal_internal__id: link.number,
      drupal_internal__revision_id: link.number,
      langcode: 'en',
      bundle: 'menu_link_content',
      revision_created: link.created,
      revision_log_message: null,
      enabled: link.enabled,
      title: link.title,
      description: null,
      menu_name: link.menu,
      link: {
        uri: link.uri,
        title: null,
        options: [],
        resolvable_uri: node ? addressOf(node) : link.uri,
      },
      external: false,
      rediscover: false,
      weight: link.weight,
      expanded: false,
      parent: link.parent ? `${PARENT_PREFIX}${link.parent}` : null,
      changed: link.created,
      default_langcode: true,
      revision_translation_affected: true,
    },
    relationships: { revision_user: { data: null } },
  };
}

/** What is sent changes, and what is not stays as it is. */
function writeLink(link, { menu_name: menu, link: to, parent, ...sent }) {
  if (menu !== undefined) link.menu = menu;
  if (to !== undefined) link.uri = to.uri;
  if (parent !== undefined) {
    link.parent = parent ? parent.slice(PARENT_PREFIX.length) : null;
  }
  for (const name of ['title', 'weight', 'enabled']) {
    if (sent[name] !== undefined) link[name] = sent[name];
  }
  link.created = stamp();
}

const LINKS = '/jsonapi/menu_link_content/menu_link_content';
app.post(LINKS, (req, res) => {
  const { site } = req;
  need(req, 'administer menu');
  const { attributes, relationships = {} } = req.body.data;
  for (const name of Object.keys(relationships)) {
    if (name !== 'revision_user') {
      throw new Refusal(
        422,
        `The attribute ${name} does not exist on the menu_link_content--menu_link_content resource type.`,
      );
    }
  }
  const missing = ['title', 'link'].filter((name) => !attributes[name]);
  if (missing.length) {
    throw new Refusal(
      422,
      ...missing.map((name) => `${name}: This value should not be null.`),
    );
  }
  const link = {
    uuid: uuid(),
    number: ++site.last.link,
    parent: null,
    weight: 0,
    enabled: true,
  };
  writeLink(link, attributes);
  site.links.set(link.uuid, link);
  jsonapi(res, linkResource(site, link), { status: 201 });
});

app.patch(`${LINKS}/:uuid`, (req, res) => {
  const { site } = req;
  const link = site.links.get(req.params.uuid);
  if (!link)
    throw notConverted('menu_link_content/menu_link_content', '.patch');
  need(req, 'administer menu');
  writeLink(link, req.body.data.attributes);
  jsonapi(res, linkResource(site, link));
});

// --- JSON:API: images ------------------------------------------------------
// An upload makes a FILE. The media item made of it is what has a name, a state
// and a place among the site's images.

const UPLOADERS = ['administer media', 'create media', 'create image media'];

app.post('/jsonapi/media/image/field_media_image', (req, res) => {
  const { who, site } = req;
  const type = req.headers['content-type'];
  if (type !== 'application/octet-stream') {
    throw new Refusal(
      415,
      `No route found that matches "Content-Type: ${type}"`,
    );
  }
  if (!UPLOADERS.some(who.can)) {
    const reason =
      'The current user is not permitted to upload a file for this field. ' +
      `The following permissions are required: ${UPLOADERS.map((each) => `'${each}'`).join(' OR ')}.`;
    throw visiting(req) ? forbid(req, reason) : new Refusal(403, reason);
  }
  const name = /filename="([^"]+)"/.exec(
    req.headers['content-disposition'] ?? '',
  )?.[1];
  if (!name) {
    throw new Refusal(
      400,
      '"Content-Disposition" header is required. A file name in the format "filename=FILENAME" must be provided.',
    );
  }
  const { name: stem, ext } = path.parse(name);
  const mime = IMAGE_TYPES[ext.slice(1).toLowerCase()];
  if (!mime) {
    throw new Refusal(
      422,
      'Unprocessable Entity: file validation failed.\n' +
        'Only files with the following extensions are allowed: png gif jpg jpeg webp.',
    );
  }
  const folder = stamp().slice(0, 7);
  const taken = new Set([...site.files.values()].map((file) => file.url));
  const urlOf = (as) => `/sites/default/files/${folder}/${as}`;
  // A name already in use gets a number.
  let filename = name;
  for (let i = 0; taken.has(urlOf(filename)); i++)
    filename = `${stem}_${i}${ext}`;
  const file = {
    uuid: uuid(),
    fid: ++site.last.fid,
    url: urlOf(filename),
    mime,
    bytes: req.body,
  };
  site.files.set(file.uuid, file);
  jsonapi(
    res,
    {
      type: 'file--file',
      id: file.uuid,
      attributes: {
        drupal_internal__fid: file.fid,
        langcode: 'en',
        filename,
        uri: { value: `public://${folder}/${filename}`, url: file.url },
        filemime: mime,
        filesize: file.bytes.length,
        // Drupal's until something uses it.
        status: false,
        created: stamp(),
        changed: stamp(),
      },
      relationships: { uid: reference('user--user', who.uuid, who.uid) },
    },
    { status: 201 },
  );
});

/** A PNG says how big it is near its start. Of any other kind this does not know. */
const sizeOf = ({ mime, bytes }) =>
  mime === 'image/png'
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : { width: null, height: null };

app.post('/jsonapi/media/image', (req, res) => {
  const { who, site } = req;
  if (!UPLOADERS.some(who.can)) {
    const reason = `The following permissions are required: ${UPLOADERS.map((each) => `'${each}'`).join(' OR ')}.`;
    throw visiting(req) ? forbid(req, reason) : new Refusal(403, reason);
  }
  const { attributes, relationships = {} } = req.body.data;
  const file = site.files.get(relationships.field_media_image?.data.id);
  if (!file) {
    throw new Refusal(422, 'field_media_image: This value should not be null.');
  }
  const number = ++site.media;
  const image = {
    data: {
      type: 'file--file',
      id: file.uuid,
      meta: {
        alt: null,
        title: null,
        ...sizeOf(file),
        drupal_internal__target_id: file.fid,
      },
    },
  };
  jsonapi(
    res,
    {
      type: 'media--image',
      id: uuid(),
      attributes: {
        drupal_internal__mid: number,
        drupal_internal__vid: number,
        langcode: 'en',
        revision_created: stamp(),
        revision_log_message: null,
        status: attributes.status,
        name: attributes.name,
        created: stamp(),
        changed: stamp(),
        default_langcode: true,
        revision_translation_affected: true,
        path: { alias: null, pid: null, langcode: 'en' },
      },
      relationships: {
        bundle: reference('media_type--media_type', IMAGE_MEDIA_TYPE, 'image'),
        revision_user: { data: null },
        thumbnail: image,
        uid: reference('user--user', who.uuid, who.uid),
        field_media_image: image,
      },
    },
    { status: 201 },
  );
});

app.get('/sites/default/files/*', (req, res) => {
  const file = [...req.site.files.values()].find(
    (each) => each.url === req.path,
  );
  if (!file) throw new NoSuchPage();
  res.type(file.mime).send(file.bytes);
});

// --- test control ----------------------------------------------------------

/** The caller's site as it was seeded, with an editorial workflow if asked. */
app.post('/_reset', (req, res) => {
  const site = buildSite({ workflow: req.body?.workflow });
  sites.set(req.siteId, site);
  res.json({
    status: 'reseeded',
    nodes: site.nodes.size,
    links: site.links.size,
  });
});

app.use(() => {
  throw new NoSuchPage();
});

app.use((err, req, res, next) => {
  if (err instanceof ModuleRefusal) {
    return res.status(err.status).json({ message: err.message });
  }
  if (err instanceof Refusal) {
    const { status, details } = err;
    return res
      .status(status)
      .type('application/vnd.api+json')
      .send(
        JSON.stringify({
          jsonapi: { version: '1.1' },
          errors: details.map((detail) => ({
            title: TITLES[status],
            status: String(status),
            detail,
          })),
        }),
      );
  }
  if (err instanceof NoSuchPage) {
    return res.status(404).type('html').send('<h1>Page not found</h1>');
  }
  // Not something a Drupal says: this mock is wrong, or was asked for something
  // it has not been taught.
  next(err);
});

app.listen(PORT, () => {
  console.log(`Mock Drupal on ${BASE}`);
});
