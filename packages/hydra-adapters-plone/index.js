import {
  BaseAdapter,
  AdapterError,
  VIEW_PREFIX,
  EXCLUDED_NODE,
  parseViewPath,
} from '@volto-hydra/hydra-adapters-core';

/**
 * Decode base64url without Node's Buffer.
 *
 * Adapters run in the BROWSER — that is the whole point of the inversion, so
 * credentials stay on the frontend's origin. Buffer is a Node global and does
 * not exist there; using it made whoami() throw, which failed adapter
 * registration silently and left the editor waiting for an ADAPTER_READY that
 * never came. atob is available in browsers and in Node 16+.
 */
function decodeBase64Url(segment) {
  const padded = segment
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(segment.length / 4) * 4, '=');
  const binary = atob(padded);
  // Percent-decoding round trip so multi-byte UTF-8 survives.
  return decodeURIComponent(
    Array.from(binary, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
  );
}

/** Plone serves its REST API under a ++api++ traversal prefix. */
const API_PREFIX = '/++api++';

/** Plone review_state -> canonical state. */
const STATE_MAP = { published: 'published', private: 'draft' };

/**
 * Whether a role is given on this page. Plone marks one held from elsewhere with
 * 'global' or 'acquired', which can't be changed here and must not be sent back
 * as if it were given here.
 */
const givenHere = (role) => role === true;

/** Whether a form's value is as it was offered, lists included. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Plone refuses a write to a locked page without the token its lock gave. */
const lockHeaders = (token) => (token ? { 'Lock-Token': token } : {});

export class PloneAdapter extends BaseAdapter {
  constructor({ cmsBaseUrl, authToken, getAuthToken } = {}) {
    super({
      name: 'plone',
      capabilities: [
        'content',
        // Plone speaks the REST dialect the admin's action creators emit, so
        // it can serve them verbatim. Advertising this keeps those requests on
        // the passthrough; adapters without it get them as semantic intents.
        'http-passthrough',
        // Plone answers ?expand=breadcrumbs,actions,types,navigation inside
        // the content response, so the admin's expander bundle rides along in
        // a request it was making anyway. Adapters without this still SERVE
        // expansion — the base class emulates it concurrently — but the admin
        // does not ask them to, because emulation cannot reduce request count
        // and Volto already caches most of the bundle in its store.
        'expand-native',
        // Plone's catalog answers both free-text queries and structured
        // path/type filters, so both are real here. Adapters over CMSes with
        // only one (Drupal without search_api, Strapi) must advertise only
        // the one they have.
        'search-fulltext',
        'search-filter',
        'vocabulary',
        'schema',
        'asset',
        'state',
        // The only one of the three that can say WHO, per document: local
        // roles assigned on an object and inherited down the tree.
        'per-content-permissions',
        'hierarchical-permissions',
        // plone.app.multilingual: one document per language, linked as a group.
        // Declared because the ADAPTER can serve the calls; whether a given
        // site has languages configured is a different question, and site.get
        // answers that one (`features.multilingual`). The admin needs both — it
        // will not ask an adapter that cannot serve these, and it will not offer
        // translations on a site with one language.
        'multilingual',
        // plone.app.linkintegrity keeps a relation catalogue of stored links, so
        // this CMS can answer what points AT a document — which is what a delete
        // warning needs. See reference.dependents.
        'link-integrity',
        // Plone has real edit locks (plone.locking), and `content.get` returns
        // the `lock` field that makes the admin ask for them. Advertising it is
        // the other half of returning that field — see the lock contract spec.
        'locking',
      ],
    });
    this.cmsBaseUrl = cmsBaseUrl;
    // In a browser the session rides on a cookie and this stays null. Node
    // callers (the contract suite) hand one in explicitly.
    this.authToken = authToken ?? null;
    // Resolved per request, not captured once: a frontend often has no token
    // at the moment it constructs the adapter (it arrives via URL param or
    // sessionStorage during bootstrap), and a stale null there silently
    // downgrades every later call to cookie auth.
    this.getAuthToken = getAuthToken ?? null;
  }

  /**
   * What a VISITOR asked a search block for, as Plone criteria.
   *
   * plone.app.querystring's own ids, because they are what this backend has
   * and what its content already stores. A path window carries its depth in
   * the VALUE, which is how Plone says "the children of" rather than
   * "everything under".
   */
  visitorCriteria({ text, filters = [], ranges = [], under } = {}) {
    const OP = 'plone.app.querystring.operation.';
    const criteria = [];
    if (text) {
      criteria.push({ i: 'SearchableText', o: `${OP}string.contains`, v: text });
    }
    for (const f of filters) {
      criteria.push({ i: f.i, o: `${OP}selection.any`, v: f.values });
    }
    for (const r of ranges) {
      if (r.from) criteria.push({ i: r.i, o: `${OP}date.largerThan`, v: r.from });
      if (r.to) criteria.push({ i: r.i, o: `${OP}date.lessThan`, v: r.to });
    }
    if (under) {
      criteria.push({
        i: 'path',
        o: `${OP}string.absolutePath`,
        // `path::depth` — the depth travels in the VALUE, which is how Plone
        // and Volto spell it (`.::1` is the current page's children). The
        // top-level `depth` on the request body is a different thing.
        v: under.depth ? `${under.path}::${under.depth}` : under.path,
      });
    }
    return criteria;
  }

  resolveToken() {
    return this.getAuthToken ? this.getAuthToken() : this.authToken;
  }

  async init(ctx) {
    await super.init(ctx);
    this.cmsBaseUrl = ctx.cmsBaseUrl ?? this.cmsBaseUrl;
  }

  url(path) {
    // Volto's formatUrl passes an already-absolute URL through untouched, so
    // callers can hand us one. Prefixing it would produce nonsense.
    if (path.startsWith('http://') || path.startsWith('https://')) return path;
    return `${this.cmsBaseUrl}${API_PREFIX}${path}`;
  }

  /**
   * Reads are served from the current scope; anything else clears it.
   *
   * Sits in front of requestJson so EVERY caller benefits, including the ones
   * that repeat a read indirectly — resolvePath and the ancestor walk repeat
   * the same lookups across different intents, and that is where most of the
   * duplication measured in the journey came from.
   */
  async fetchJson(path, options = {}) {
    const method = options.method ?? 'GET';
    if (method !== 'GET') {
      this.invalidateReads();
      return this.requestJson(path, options);
    }
    return this.cachedRead(`GET ${path}`, () => this.requestJson(path, options));
  }

  /**
   * @param {string} path
   * @param {Object} [options]
   * @param {Array<[string, Blob]>} [options.attach] - files to send, as a form
   * @param {boolean} [options.checkUrl] - refuse, with the new address, when
   *   the CMS answered for another one: the page moved, and its editor should
   *   be on it, not on the address it left
   */
  async requestJson(
    path,
    { method = 'GET', body, headers = {}, attach = [], checkUrl = false } = {},
  ) {
    const form = attach.length > 0 ? new FormData() : null;
    for (const [field, file] of attach) form.append(field, file);
    const token = this.resolveToken();
    const auth = token ? { Authorization: `Bearer ${token}` } : {};
    const res = await fetch(this.url(path), {
      method,
      // NEVER credentials, token or no token.
      //
      // A wildcard Access-Control-Allow-Origin — what a dev CMS, and this
      // repo's own mock, send — makes the browser reject a credentialled
      // cross-origin request outright. This used to send them whenever there
      // was no token, on the reasoning that cookie auth is the same-origin
      // case. It is not: the adapter runs in the proxy frame, which the
      // FRONTEND serves, so it is cross-origin to the CMS in every deployment.
      // There is no same-origin case to serve.
      //
      // So the branch only ever fired where it did harm — the anonymous reads
      // before sign-in. Driving the real GDS frontend's proxy against the mock,
      // `@site` and the registration read were both blocked, and nothing said
      // so: whoami's failure resolved as "no user", so the frame reported
      // "needs sign-in" when the truth was "could not reach the CMS".
      credentials: 'omit',
      headers: {
        Accept: 'application/json',
        // A form's type names its boundary, which only the browser knows.
        ...(form ? {} : { 'Content-Type': 'application/json' }),
        ...auth,
        ...headers,
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    });

    const address = (url) => url.split('?')[0];
    if (checkUrl && res.redirected && address(res.url) !== address(this.url(path))) {
      throw new AdapterError(`${path} has moved to ${res.url}`, {
        code: 'MOVED',
        status: 301,
        data: { url: res.url },
      });
    }

    if (res.status === 401) {
      throw new AdapterError('Unauthorized', {
        code: 'UNAUTHORIZED',
        status: 401,
      });
    }
    if (res.status === 404) {
      throw new AdapterError(`Not found: ${path}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    if (!res.ok) {
      // WITH what Plone said, not just the number it said it with.
      //
      // plone.restapi puts a sentence in every error body — "Resource is
      // locked." for a save against someone else's lock — and that sentence is
      // the only thing that tells an editor, or an agent, what to do about it.
      // Thrown away, every refusal read as "Plone returned 403", which names
      // the status and explains nothing: the MCP tool that promises "a save the
      // CMS refuses says why" had nothing to say.
      //
      // BOTH shapes Plone says it in. A handled refusal nests —
      // `{"error": {"type", "message"}}` — and an UNHANDLED exception comes
      // back flat: `{"type": "AttributeError", "message": "'dict' object has
      // no attribute 'startswith'"}`. Reading only the nested one left the
      // flat one as "Plone returned 500", which is the case an author actually
      // hits: the editor's apology for a failed save quotes what the CMS said,
      // and had only the number to quote.
      const body = await res
        .text()
        .then((text) => {
          try {
            return JSON.parse(text);
          } catch {
            return null;
          }
        })
        .catch(() => null);
      const said = body?.error?.message ?? body?.message ?? '';
      throw new AdapterError(
        said
          ? `${said} (Plone returned ${res.status} for ${path})`
          : `Plone returned ${res.status} for ${path}`,
        // The parsed body travels as `data`, the field the bridge carries to
        // the admin, so whoever words the failure keeps the CMS's own type.
        { code: 'SERVER_ERROR', status: res.status, data: body ?? undefined },
      );
    }
    if (res.status === 204) return null;
    const text = await res.text();
    // Plone answers in JSON, except where it was asked for a file (the URL
    // Management screen's CSV).
    if (res.headers.get('Content-Type')?.startsWith('text/csv')) return text;
    return text.length === 0 ? null : JSON.parse(text);
  }

  /**
   * Plone's @id is an absolute URL; the canonical shape wants a CMS-relative
   * path so nothing downstream has to know where the CMS lives.
   */
  toPath(atId) {
    const u = new URL(atId);
    const p = u.pathname.replace(API_PREFIX, '');
    return p === '' ? '/' : p;
  }

  /**
   * Where @copy or @move says the document ended up, as a path.
   *
   * plone.restapi answers `[{source, target}]` with ABSOLUTE URLs — it formats
   * them from absolute_url() — and the id in `target` is not always the id that
   * went in: a copy into a container that already has that id becomes
   * copy_of_<id>. So the reply is the only reliable answer, and it has to be
   * reduced to a path like everything else the adapter returns.
   */
  copymoveTarget(result) {
    const target = Array.isArray(result) ? result[0]?.target : null;
    if (!target) return null;
    return /^https?:/.test(target) ? this.toPath(target) : target;
  }

/* eslint-disable no-dupe-class-members */
  /** A node in a menu view, which in Plone IS the document. */
  toPlacement(menu, contentPath, title, excluded) {
    const base = excluded
      ? `/${VIEW_PREFIX}/${menu}/${EXCLUDED_NODE}`
      : `/${VIEW_PREFIX}/${menu}`;
    return {
      id: contentPath,
      path: `${base}${contentPath}`,
      type: 'placement',
      title,
      blocks: {},
      blocksLayout: { items: [] },
      // The node and the content are the same object here, so a node always has
      // a reference and it is itself — including a Link, whose URL field is the
      // payload rather than a separate kind of node.
      fields: { reference: contentPath, url: null },
      state: 'published',
      _adapter: { raw: null },
    };
  }

  /**
   * A menu view's nodes.
   *
   * The menu IS `@navigation`, which already honours `exclude_from_nav` — so the
   * authenticated listing and what a visitor is served come from one place rather
   * than two that have to agree.
   *
   * The Excluded node is the complement WITHIN this container: children that
   * `@navigation` left out. Bounded by the tree, because in Plone every document
   * is in it.
   */
  async listPlacements({ menu, excluded, rest }) {
    const base = rest ? `/${rest}` : '';
    const nav = await this.fetchJson(`${base}/@navigation`);
    const inMenu = new Map(
      (nav?.items ?? []).map((item) => [this.toPath(item['@id']), item.title]),
    );

    if (!excluded) {
      const nodes = [...inMenu].map(([path, title]) =>
        this.toPlacement(menu, path, title, false),
      );
      if (!rest) {
        // Offered at the view's ROOT, so what was taken out of the menu is
        // discoverable in the menu rather than only through the picker. Not
        // selectable: it is a bucket, not content.
        nodes.push({
          id: EXCLUDED_NODE,
          path: `/${VIEW_PREFIX}/${menu}/${EXCLUDED_NODE}`,
          type: 'bucket',
          title: 'Not in this menu',
          blocks: {},
          blocksLayout: { items: [] },
          fields: { reference: null, url: null },
          state: 'private',
          _adapter: { raw: null },
        });
      }
      return { items: nodes };
    }

    const listing = await this.dispatchOnce('tree.list', {
      parent: base || '/',
    });
    return {
      items: (listing.items ?? [])
        // Assets are not menu candidates, and @navigation leaves them out — so
        // counting them as "excluded" would report them as taken out of a menu
        // they were never eligible for.
        .filter((doc) => !['Image', 'File'].includes(doc.type))
        .filter((doc) => !inMenu.has(doc.path))
        .map((doc) => this.toPlacement(menu, doc.path, doc.title, true)),
    };
  }

  /**
   * Move a document into or out of the menu view's Excluded node.
   *
   * `exclude_from_nav` is the mapping. The document itself never moves: it keeps
   * its place in the content tree and stays readable by anyone holding its
   * address, which is what makes this a different claim from unpublishing.
   */
  async movePlacement(fromView, toView, args) {
    if (!fromView || !fromView.rest) {
      throw new AdapterError(
        `plone: ${args.path} is not something in a menu view`,
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    if (!toView || toView.menu !== fromView.menu) {
      throw new AdapterError(
        'plone: a document can only move within its own menu view; its place ' +
          'in the content tree is the main view\'s business',
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    await this.fetchJson(`/${fromView.rest}`, {
      method: 'PATCH',
      body: { exclude_from_nav: Boolean(toView.excluded) },
    });
    const base = toView.excluded
      ? `/${VIEW_PREFIX}/${toView.menu}/${EXCLUDED_NODE}`
      : `/${VIEW_PREFIX}/${toView.menu}`;
    return { path: `${base}/${fromView.rest}` };
  }

  toDocument(raw) {
    const {
      '@id': atId,
      '@type': type,
      UID,
      title,
      language,
      blocks,
      blocks_layout: blocksLayout,
      review_state: reviewState,
      ...fields
    } = raw;

    return {
      id: String(UID ?? atId),
      path: this.toPath(atId),
      type,
      title,
      language: language?.token,
      blocks: blocks ?? {},
      blocksLayout: blocksLayout ?? { items: [] },
      fields,
      state: STATE_MAP[reviewState] ?? reviewState,
      _adapter: { raw },
    };
  }

  /**
   * Plone has no "current user" endpoint: the session's user id lives in the
   * JWT's `sub` claim and is then looked up via /@users/{id}. This mirrors
   * what Volto itself does.
   */
  subjectFromToken() {
    const token = this.resolveToken();
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(decodeBase64Url(parts[1])).sub ?? null;
  }

  /**
   * Plone's login providers, as canonical options.
   *
   * `passwordFree` is the one judgement here, and it is the adapter's to make:
   * it maps Plone's vocabulary (plone.demoeditor registers the `demo` plugin,
   * which signs in with no password at all) onto what the admin needs to know
   * — can I press this myself, or must I send the user's browser somewhere.
   * The admin cannot be asked to recognise plugin names, and nothing else in
   * the chain knows what `demo` means.
   *
   * `endpoint` is kept beside it rather than derived: the CMS says where its
   * provider lives, and guessing `/@login-<id>` would work for the one
   * provider we know and break for any other.
   *
   * An unauthenticated read, deliberately: this is the question asked BEFORE
   * there is a session, and Plone answers it to anonymous callers.
   */
  async loginOptions() {
    const raw = await this.fetchJson('/@login');
    return (raw?.options ?? []).map((option) => ({
      id: option.id,
      title: option.title,
      passwordFree: option.plugin === 'demo',
      endpoint: option.url,
    }));
  }

  toUser(raw) {
    return {
      id: String(raw.id),
      username: raw.username ?? raw.id,
      fullname: raw.fullname,
      email: raw.email,
      roles: raw.roles ?? [],
    };
  }

  async whoami() {
    return this.dispatch('auth.whoami', {});
  }

  /**
   * Search results and navigation items are "brains" — partial documents with
   * no blocks. Normalise them to the same canonical Document shape so callers
   * never branch on where a result came from.
   */
  toBrief(raw) {
    return {
      id: String(raw.UID ?? raw['@id']),
      path: this.toPath(raw['@id']),
      type: raw['@type'],
      title: raw.title,
      blocks: {},
      blocksLayout: { items: [] },
      fields: raw,
      state: STATE_MAP[raw.review_state] ?? raw.review_state,
      columns: Object.fromEntries(
        [...PLONE_DEFAULT_COLUMNS].map((name) => [name, raw[name]]),
      ),
      _adapter: { raw },
    };
  }

  /**
   * What each choice in the state menu asks, as fields: who has access, how the
   * page is listed, and its dates. Curated, not "everything the endpoints take":
   * the moment something becomes visible is the moment its address and whether it
   * is listed matter, and Plone burying short name in a metadata accordion is
   * why nobody sets it until the URL is already wrong.
   */
  formOf(properties, data) {
    return {
      schema: {
        fieldsets: [
          { id: 'default', title: 'Default', fields: Object.keys(properties) },
        ],
        properties,
        required: [],
      },
      data,
    };
  }

  /** The page's own fields: its address, its tags, and whether menus list it. */
  listingFields(doc) {
    return {
      properties: {
        id: {
          title: 'Short name',
          description:
            'The last part of this item\u2019s address. Changing it after people have linked here breaks those links.',
          type: 'string',
          onePage: true,
        },
        subjects: {
          title: 'Tags',
          type: 'array',
          vocabulary: { '@id': 'plone.app.vocabularies.Keywords' },
        },
        exclude_from_nav: {
          title: 'Exclude from navigation',
          description:
            'Still readable by anyone who has the address \u2014 just not listed in menus.',
          type: 'boolean',
        },
      },
      data: {
        id: doc.id,
        subjects: doc.subjects,
        exclude_from_nav: Boolean(doc.exclude_from_nav),
      },
    };
  }

  /** Its dates, which a transition can set and so can an edit. */
  dateFields(doc) {
    return {
      properties: {
        effective: {
          title: 'Publishing date',
          description:
            'Before this date the item stays invisible even once published \u2014 the state alone is not the whole story.',
          type: 'string',
          widget: 'datetime',
        },
        expires: {
          title: 'Expiration date',
          description: 'After this date the item stops being visible.',
          type: 'string',
          widget: 'datetime',
        },
      },
      data: { effective: doc.effective, expires: doc.expires },
    };
  }

  /** Whose it is. Not about when it is seen, so asked only when it stays as it is. */
  ownerFields(doc) {
    return {
      properties: {
        creators: {
          title: 'Creators',
          description: 'The first one listed is the principal creator.',
          type: 'array',
        },
        rights: {
          title: 'Rights',
          description: 'Copyright statement or other rights information.',
          type: 'string',
          widget: 'textarea',
        },
      },
      data: { creators: doc.creators, rights: doc.rights },
    };
  }

  /**
   * Sharing, transposed.
   *
   * Plone's @sharing is entry-major — `entries[].roles` is a {Role: bool} map,
   * the grid. Role-major is what the dialog needs, so one field per role with
   * the principals holding it, and back again on write (`share`). See
   * tests-adapters/fixtures/plone/sharing_folder_get.resp.
   */
  async sharingFields(path) {
    const sharing = await this.fetchJson(`${path}/@sharing`);
    const properties = {};
    const data = {};
    for (const role of sharing.available_roles) {
      properties[role.id] = {
        // Plone already writes the phrase: "Can view", "Can edit", "Can add".
        title: role.title,
        description: `The ${role.id} role, local to this item. Exactly what it permits varies by state, and Plone does not expose that mapping over REST.`,
        type: 'array',
        vocabulary: 'principals',
        choices: sharing.entries.map((e) => [e.id, e.title]),
      };
      data[role.id] = sharing.entries
        .filter((e) => givenHere(e.roles[role.id]))
        .map((e) => e.id);
    }
    properties.inherit = {
      title: 'Inherit permissions from parent',
      description:
        'People given access to the folder this is in have it here too.',
      type: 'boolean',
    };
    data.inherit = sharing.inherit;
    return { properties, data };
  }

  /**
   * Write what a form changed of who has access. Role-major fields become
   * Plone's entry-major {Role: bool} maps. A role the form did not send stays as
   * it is, and so does anyone nothing changed for.
   */
  async share(path, form, d) {
    if (!('inherit' in form.data)) return;
    const sharing = await this.fetchJson(`${path}/@sharing`);
    const roles = sharing.available_roles.map((r) => r.id);
    const known = new Map(sharing.entries.map((e) => [e.id, e]));
    const holds = (role, id) => givenHere(known.get(id)?.roles[role]);
    const named = new Set([
      ...known.keys(),
      ...roles.flatMap((role) => d[role] ?? []),
    ]);
    const entries = [];
    for (const id of named) {
      const now = Object.fromEntries(
        roles.map((role) => [role, d[role]?.includes(id) ?? holds(role, id)]),
      );
      if (roles.every((role) => now[role] === holds(role, id))) continue;
      const type = known.get(id)?.type ?? (await this.principalType(path, id));
      entries.push({ id, type, roles: now });
    }

    const inherit = d.inherit ?? sharing.inherit;
    if (entries.length || inherit !== sharing.inherit) {
      await this.fetchJson(`${path}/@sharing`, {
        method: 'POST',
        body: { entries, inherit },
      });
    }
  }

  /** The people and groups `typed` finds, whom a role could be given to on `path`. */
  async findPrincipals(path, typed) {
    const { entries } = await this.fetchJson(
      `${path}/@sharing?${new URLSearchParams({ search: typed })}`,
    );
    // Plone answers with those already listed too, whatever was typed.
    const wanted = typed.toLowerCase();
    return entries.filter((e) =>
      [e.id, e.login, e.title].some((name) => name?.toLowerCase().includes(wanted)),
    );
  }

  /** Whether `id` is a user or a group: Plone keeps a role given to the wrong one, for nobody. */
  async principalType(path, id) {
    const found = (await this.findPrincipals(path, id)).find((e) => e.id === id);
    if (!found) {
      throw new AdapterError(`There is no user or group '${id}' on this site`, {
        code: 'BAD_REQUEST',
        status: 400,
      });
    }
    return found.type;
  }

  /**
   * Save what a transition's form changed on the page itself. Nothing when
   * nothing did: a save is a version in the page's history.
   *
   * @param {string[]} names - the form's fields that are the page's own
   * @param {Object} was - the form's data as it was offered
   * @returns {Promise<{redirect: string}|null>} where the page went, if it moved
   */
  async savePageFields(path, names, data, was, lockToken) {
    const fields = Object.fromEntries(
      names
        .filter((name) => data[name] !== undefined && !same(data[name], was[name]))
        .map((name) => [name, data[name]]),
    );
    if (!Object.keys(fields).length) return null;
    await this.fetchJson(path, {
      method: 'PATCH',
      body: fields,
      headers: lockHeaders(lockToken),
    });
    // The session has to follow a page that moved.
    if (!fields.id) return null;
    return { redirect: `${path.slice(0, path.lastIndexOf('/'))}/${fields.id}` };
  }

  async transitionForms(path) {
    const { transitions, effective } = await this.dispatch('state.get', { path });
    const doc = await this.fetchJson(path);

    // Offered only to whom Plone would take them from. A form for something the
    // CMS then refuses is a menu that argues with itself.
    const none = { properties: {}, data: {} };
    const access = effective.canShare ? await this.sharingFields(path) : none;
    const listing = effective.canEdit ? this.listingFields(doc) : none;
    const dates = this.dateFields(doc);
    const form = (...parts) =>
      this.formOf(
        Object.assign({}, ...parts.map((part) => part.properties)),
        Object.assign({}, ...parts.map((part) => part.data)),
      );
    // comment, effective, expires and include_children are what POST
    // @workflow/<id> takes, from Plone's own recorded example:
    // tests-adapters/fixtures/plone/workflow_post_with_body.req.
    const recorded = {
      properties: {
        comment: {
          title: 'Comment',
          description: 'Recorded in this item\u2019s workflow history.',
          type: 'string',
          widget: 'textarea',
        },
        include_children: {
          title: 'Include contained items',
          description: 'Apply the same change to everything inside this item.',
          type: 'boolean',
        },
      },
      data: {},
    };

    const forms = {};
    for (const { id, relocates } of transitions) {
      // Working copies take no body at all (neither PATCH nor DELETE
      // @workingcopy does), so there is nothing to ask.
      if (relocates) forms[id] = { schema: { fieldsets: [], properties: {}, required: [] }, data: {} };
      // The address and menus matter most when a page becomes visible, and Plone
      // does not say which of a site's transitions do that.
      else forms[id] = form(access, dates, listing, recorded);
    }

    // Staying in the state it is in, and changing what matters there: an
    // already-published document has no publish transition to do it from.
    if (effective.canShare || effective.canEdit) {
      forms.update = form(
        access,
        ...(effective.canEdit ? [dates, listing, this.ownerFields(doc)] : []),
      );
    }
    return forms;
  }

  async dispatch(intent, args) {
    return this.dispatchWithInvalidation(intent, args, () =>
      this.withAuthRetry(() => this.dispatchOnce(intent, args)),
    );
  }

  /**
   * A create body, Plone's way round.
   *
   * Every field the caller sent, not a hand-picked few: a create carries a body
   * — translating a page posts the original's blocks with it — plus whatever the
   * add form collected. Naming a few keys here meant blocks were accepted and
   * dropped, so a translation was created empty behind a 201 that said it had
   * worked. Drupal and WordPress already build from `data.blocks`; this is the
   * same contract, spelled `blocks_layout`.
   */
  toCreateBody(data) {
    const { type, blocksLayout, ...fields } = data;
    return {
      '@type': type,
      ...fields,
      ...(blocksLayout ? { blocks_layout: blocksLayout } : {}),
    };
  }

  async dispatchOnce(intent, args) {
    switch (intent) {
      case 'http': {
        const { op, data, headers, params, attach, checkUrl } = args;
        const method = op === 'del' ? 'DELETE' : op.toUpperCase();
        const query = new URLSearchParams(params ?? {}).toString();
        const path = query
          ? `${args.path}${args.path.includes('?') ? '&' : '?'}${query}`
          : args.path;
        const request = () =>
          this.requestJson(path, { method, body: data, headers, attach, checkUrl });
        // Past the read cache: these are the admin's own requests, and Volto
        // keeps its own store — when it asks again it means it (the template
        // re-fetch on unlock exists to replace a stale copy). Writes are
        // invalidated around by dispatchWithInvalidation already.
        return method === 'GET' ? this.readWithRetry(request) : request();
      }

      case 'content.get': {
        // Plone can expand natively, but only over its own @components set.
        // Emulating uniformly keeps one code path and one tested behaviour;
        // the native fast path is a later optimisation, not a correctness fix.
        const doc = this.toDocument(await this.fetchJson(args.path));
        return this.withContext(doc, args.path, args.expand);
      }

      case 'content.update': {
        if (args.transition) return this.saveWithTransition(args);
        const body = { ...args.data };
        if (body.blocksLayout) {
          body.blocks_layout = body.blocksLayout;
          delete body.blocksLayout;
        }
        await this.fetchJson(args.path, {
          method: 'PATCH',
          body,
          headers: lockHeaders(args.lockToken),
        });
        return null;
      }

      case 'content.create': {
        const intoView = parseViewPath(args.parentPath);
        if (intoView) {
          const url = args.data?.url ?? null;
          if (!url) {
            // Nothing to create for a page. In Plone the node IS the content, so
            // every document is already in this view's tree — either in the menu
            // or in its Excluded node — and putting one back is a MOVE.
            throw new AdapterError(
              'plone: every document is already in the navigation view; move it ' +
                `out of ${EXCLUDED_NODE} to put it back in the menu`,
              { code: 'NOT_IMPLEMENTED', status: 501 },
            );
          }
          // An EXTERNAL LINK, though, is a real `Link` document here. That is
          // consistent rather than contradictory: in Plone everything in a tree is
          // content, so its Link is a node referencing itself whose URL field is
          // the payload. Created in the container the view is rooted at.
          const container = intoView.rest ? `/${intoView.rest}` : '';
          const raw = await this.fetchJson(container || '/', {
            method: 'POST',
            body: {
              '@type': 'Link',
              title: args.data?.title,
              remoteUrl: url,
            },
          });
          const created = this.toDocument(raw);
          return {
            ...this.toPlacement(
              intoView.menu,
              created.path,
              created.title,
              false,
            ),
            type: 'link',
            fields: { reference: created.path, url },
          };
        }

        const raw = await this.fetchJson(args.parentPath, {
          method: 'POST',
          body: this.toCreateBody(args.data),
        });
        return this.toDocument(raw);
      }

      // Translating is one call here: Plone takes the relationship ON the
      // create, and plone.app.multilingual joins the group from it. The
      // sequence a grouped CMS without that would need — create, then link —
      // is the adapter's business, not the admin's.
      case 'translations.create': {
        const raw = await this.fetchJson(args.parentPath, {
          method: 'POST',
          body: {
            ...this.toCreateBody(args.data),
            // A path; plone.app.multilingual's own examples use a UID, and
            // restapi resolves either.
            translation_of: args.sourcePath,
            language: args.language,
          },
        });
        return this.toDocument(raw);
      }

      case 'content.delete': {
        const placement = parseViewPath(args.path);
        if (placement) {
          // REFUSED, with the content path to use instead.
          //
          // In Plone the node and the content are the same object, so deleting
          // here would destroy the page — the one thing an editor tidying a menu
          // never means. Taking something out of the menu is a move into the
          // view's Excluded node; deleting the document is the main view's job,
          // where the path says plainly what is about to be destroyed.
          throw new AdapterError(
            `plone: ${args.path} is this document's place in a menu, not a ` +
              `separate object — deleting it would delete the page. Move it to ` +
              `${EXCLUDED_NODE} to take it out of the menu, or delete ` +
              `/${placement.rest} in the main view.`,
            { code: 'BAD_REQUEST', status: 400 },
          );
        }

        await this.fetchJson(args.path, { method: 'DELETE' });
        return null;
      }

      /**
       * Plone's own lock endpoint, as plone.restapi serves it: POST takes the
       * lock, DELETE releases it, and both answer with the lock as it now
       * stands — `{locked, stealable, creator, created, token, …}`, or the bare
       * `{locked: false, stealable: true}` when nothing holds it.
       *
       * Returned verbatim because the admin merges it straight onto
       * `content.lock`, and because every field here is one a second editor
       * needs: who holds it, since when, and whether it can be stolen. There is
       * nothing to canonicalise that would not just be this with fewer answers.
       */
      case 'content.lock':
        return this.fetchJson(`${args.path}/@lock`, { method: 'POST' });

      case 'content.unlock':
        return this.fetchJson(`${args.path}/@lock`, {
          method: 'DELETE',
          // `force` is how a lock held by someone else is stolen; the CMS
          // decides whether to allow it, which is why it is passed on rather
          // than judged here.
          body: args.force ? { force: true } : undefined,
        });

      case 'auth.logout':
        return this.logout();

      // The ways in, as this CMS offers them. plone.restapi lists them from
      // ILoginProviders at GET @login: a demo editor (plone.demoeditor), an
      // SSO provider, whatever the site has installed beside the password
      // form. Canonicalised here because the admin must not have to know
      // Plone's plugin names to render a button.
      case 'auth.loginOptions':
        return { options: await this.loginOptions() };

      // Press one of them.
      //
      // Only an option that needs no password can be pressed from here; the
      // rest send the user's BROWSER somewhere (an SSO redirect), which an
      // adapter cannot do on their behalf. Saying so names the limit instead
      // of failing as if the option did not exist.
      case 'auth.loginWithOption': {
        const options = await this.loginOptions();
        const option = options.find((o) => o.id === args.id);
        if (!option) {
          throw new AdapterError(
            `This site offers no sign-in option '${args.id}'`,
            { code: 'NOT_FOUND', status: 404 },
          );
        }
        if (!option.passwordFree) {
          throw new AdapterError(
            `Sign-in option '${args.id}' has to be opened in the browser, ` +
              `not pressed by the adapter`,
            { code: 'NOT_IMPLEMENTED', status: 501 },
          );
        }
        // No body: that is the whole point of a password-free sign-in. The
        // token becomes THIS adapter's session, or signing in would succeed
        // and change nothing about what the CMS answers.
        const { token } = await this.fetchJson(option.endpoint, {
          method: 'POST',
        });
        if (!token) {
          throw new AdapterError(
            `Sign-in option '${args.id}' returned no token`,
            { code: 'UNAUTHORIZED', status: 401 },
          );
        }
        this.authToken = token;
        this.getAuthToken = null;
        // Everything read while anonymous came back as an anonymous visitor
        // sees it; none of it is right for the session that just started.
        this.invalidateReads();
        return { token };
      }

      case 'auth.whoami': {
        const sub = this.subjectFromToken();
        if (!sub) {
          throw new AdapterError('No session token to identify the user', {
            code: 'UNAUTHORIZED',
            status: 401,
          });
        }
        return this.toUser(
          await this.fetchJson(`/@users/${encodeURIComponent(sub)}`),
        );
      }

      case 'asset.upload': {
        const raw = await this.fetchJson(args.parentPath, {
          method: 'POST',
          body: {
            '@type': 'Image',
            title: args.title ?? args.filename,
            image: {
              data: args.data,
              encoding: 'base64',
              'content-type': args.contentType,
              filename: args.filename,
            },
          },
        });
        // An uploaded asset carries the ABSOLUTE url it can be fetched at.
        //
        // Everything else in this contract travels as a path, because the
        // admin resolves paths itself. An image cannot: it ends up in an
        // <img src>, and a CMS-relative path there resolves against whichever
        // origin happens to render it — the admin's, which then 404s. Same
        // rule asset.imageUrl states; the widget reads this one straight after
        // the upload, before anything asks for a scale.
        const doc = this.toDocument(raw);
        return {
          ...doc,
          fields: {
            ...doc.fields,
            url: raw.image?.download ?? raw['@id'],
            filename: raw.image?.filename ?? args.filename,
          },
        };
      }

      case 'asset.imageUrl': {
        // Scale URLs are published by the CMS on the document itself; deriving
        // them by string-building would bake in Plone's @@images convention
        // and silently break the moment a scale is renamed.
        const doc = await this.fetchJson(args.path);
        const field = doc[args.field];
        if (!field) {
          throw new AdapterError(
            `No field '${args.field}' on ${args.path}`,
            { code: 'NOT_FOUND', status: 404 },
          );
        }
        const scale = field.scales?.[args.scale];
        if (!scale) {
          throw new AdapterError(
            `No scale '${args.scale}' for ${args.path}/${args.field}`,
            { code: 'NOT_FOUND', status: 404 },
          );
        }
        return scale.download;
      }

      case 'types.list': {
        const raw = await this.fetchJson('/@types');
        return {
          items: (raw ?? []).map((t) => ({
            // Plone identifies a type by the last segment of its @id; there is
            // no separate id field on the listing entries.
            id: decodeURIComponent(t['@id'].split('/').pop()),
            title: t.title,
            addable: t.addable === true,
          })),
        };
      }

      case 'types.getSchema': {
        const raw = await this.fetchJson(
          `/@types/${encodeURIComponent(args.type)}`,
        );
        return {
          fieldsets: raw.fieldsets ?? [],
          properties: raw.properties ?? {},
          required: raw.required ?? [],
        };
      }

      case 'vocabulary.get': {
        if (args.name === 'principals') {
          const items = await this.findPrincipals(args.path ?? '', args.title ?? '');
          return {
            items: items.map((e) => ({ token: e.id, title: e.title })),
            total: items.length,
          };
        }
        const params = new URLSearchParams();
        // Filter and batch server-side. Pulling the whole vocabulary back and
        // narrowing it here would work on a 3-term list and fall over on a
        // real taxonomy.
        if (args.title) params.set('title', args.title);
        if (args.limit) params.set('b_size', String(args.limit));
        const qs = params.toString();
        const raw = await this.fetchJson(
          `/@vocabularies/${encodeURIComponent(args.name)}${qs ? `?${qs}` : ''}`,
        );
        return {
          items: (raw.items ?? []).map((i) => ({
            token: i.token,
            title: i.title,
          })),
          total: raw.items_total ?? (raw.items ?? []).length,
        };
      }

      case 'content.move': {
        const fromView = parseViewPath(args.path);
        const toView = parseViewPath(args.targetParentPath);
        if (fromView || toView) {
          return this.movePlacement(fromView, toView, args);
        }

        // plone.restapi posts to the TARGET container with the source in the
        // body; the object keeps its UID, which is what makes every stored
        // link to it survive the move.
        if (
          args.targetParentPath === args.path ||
          args.targetParentPath.startsWith(`${args.path}/`)
        ) {
          throw new AdapterError('Cannot move a document inside itself', {
            code: 'INVALID_MOVE',
            status: 400,
          });
        }
        const result = await this.fetchJson(`${args.targetParentPath}/@move`, {
          method: 'POST',
          body: { source: args.path },
        });
        const id = args.path.split('/').filter(Boolean).pop();
        const destPath =
          this.copymoveTarget(result) ??
          `${args.targetParentPath === '/' ? '' : args.targetParentPath}/${id}`;
        return this.dispatchOnce('content.get', { path: destPath });
      }

      case 'content.order': {
        const segments = args.path.split('/').filter(Boolean);
        const objId = segments.pop();
        const parentPath = `/${segments.join('/')}` || '/';
        // A PATCH on the CONTAINER, which is what plone.restapi accepts: its
        // deserializer takes `ordering` on the folder (see its OrderingMixin).
        // This posted to `/@order`, an endpoint plone.restapi does not have —
        // only our mock did, which is why the contract stayed green while a real
        // Plone would have 404'd every reorder.
        const order = (delta) =>
          this.fetchJson(parentPath, {
            method: 'PATCH',
            body: { ordering: { obj_id: objId, delta } },
          });

        // A step is what @order takes natively, so it needs no listing at all.
        if (args.delta !== undefined) {
          await order(Number(args.delta));
          return null;
        }
        // The two ends are named positions here too.
        if (args.targetIndex === 0) {
          await order('top');
          return null;
        }
        if (args.targetIndex === -1) {
          await order('bottom');
          return null;
        }
        // Any other slot is a step from wherever it is now, which only the
        // current order can say. Previously EVERY index that was not 0 was
        // treated as 'bottom', so "third" quietly meant "last".
        const siblings = await this.dispatchOnce('tree.list', {
          parent: parentPath,
        });
        const paths = siblings.items.map((item) => item.path);
        const from = paths.indexOf(args.path);
        if (from === -1) {
          throw new AdapterError(`Not found among its siblings: ${args.path}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        const to =
          args.targetIndex < 0
            ? Math.max(0, paths.length + args.targetIndex)
            : Math.min(args.targetIndex, paths.length - 1);
        if (to !== from) await order(to - from);
        return null;
      }

      // Native: plone.restapi takes a sort on a folder PATCH and renumbers the
      // children itself.
      case 'content.sort': {
        await this.fetchJson(args.path, {
          method: 'PATCH',
          body: { sort: { on: args.sortOn, order: args.sortOrder } },
        });
        return null;
      }

      case 'content.copy': {
        if (
          args.targetParentPath === args.path ||
          args.targetParentPath.startsWith(`${args.path}/`)
        ) {
          throw new AdapterError('Cannot copy a document inside itself', {
            code: 'INVALID_MOVE',
            status: 400,
          });
        }
        // Same shape as @move — the target container, source in the body — and
        // the same answer: a list of {source, target}. The copy is a new object
        // with a new UID, and Plone picks the id, adding copy_of_ when it
        // clashes, so the reply's target is the only reliable place to look.
        const result = await this.fetchJson(`${args.targetParentPath}/@copy`, {
          method: 'POST',
          body: { source: args.path },
        });
        const destPath = this.copymoveTarget(result);
        if (!destPath) {
          throw new AdapterError(
            `Plone copied ${args.path} but did not say where to`,
            { code: 'UNEXPECTED_RESPONSE', status: 502 },
          );
        }
        return this.dispatchOnce('content.get', { path: destPath });
      }

      // Plone's own @site, in canonical terms. It is the one CMS here that
      // already answers this question in this shape, which is why the admin
      // used to read it directly — and why nothing noticed the read had no
      // route once the admin stopped talking to a CMS itself.
      case 'site.get': {
        const site = await this.fetchJson('/@site');
        const defaultLanguage = site?.['plone.default_language'] ?? 'en';
        return {
          defaultLanguage,
          languages: site?.['plone.available_languages']?.length
            ? site['plone.available_languages']
            : [defaultLanguage],
          ...(site?.['plone.site_title']
            ? { title: site['plone.site_title'] }
            : {}),
          // The views this CMS offers.
          //
          // Plone's menu is a VIEW over the content tree, and membership of it is
          // `exclude_from_nav` — the field is the mapping, not a capability every
          // CMS ought to have.
          //
          // `ordered: 'main'` because this view IS the content tree: reordering
          // within the menu reorders the content, which is the whole point of the
          // gesture here and is NOT true of a WordPress or Drupal menu, where the
          // menu carries its own positions. `allowsLabels: false` because Plone
          // has nowhere to put a per-menu label — which is what navigation-title
          // should have been.
          views: [
            {
              id: 'content',
              title: 'Contents',
              shape: 'hierarchy',
              main: true,
              prefix: '',
              ordered: 'own',
              holdsContent: true,
              remove: 'delete',
            },
            {
              id: 'menu:navigation',
              title: 'Navigation',
              shape: 'hierarchy',
              prefix: `${VIEW_PREFIX}/navigation`,
              ordered: 'main',
              holdsContent: true,
              allowsLinks: true,
              allowsLabels: false,
              remove: 'unlink',
            },
          ],
          features: {
            multilingual: Boolean(site?.features?.multilingual),
            // plone.app.multilingual links separate documents into a group, so
            // linking an existing page into one and detaching it are both
            // metadata on objects that survive either way.
            translations: 'grouped',
          },
        };
      }

      // plone.app.multilingual's own endpoints, in canonical terms.
      case 'translations.get': {
        const raw = await this.fetchJson(`${args.path}/@translations`);
        return {
          items: (raw?.items ?? []).map((item) => ({
            language: item.language,
            path: this.toPath(item['@id']),
            ...(item.title ? { title: item.title } : {}),
          })),
        };
      }

      case 'translations.link': {
        // Plone takes the document to bring into the group as `id`, and it
        // accepts a path.
        await this.requestJson(`${args.path}/@translations`, {
          method: 'POST',
          body: { id: args.target },
        });
        return {};
      }

      case 'translations.unlink': {
        // A language, not a path: the group holds one item per language.
        await this.requestJson(`${args.path}/@translations`, {
          method: 'DELETE',
          body: { language: args.language },
        });
        return {};
      }

      case 'translations.locate': {
        const raw = await this.fetchJson(
          `${args.path}/@translation-locator?target_language=${encodeURIComponent(
            args.language,
          )}`,
        );
        return { path: this.toPath(raw?.['@id']) };
      }

      case 'reference.dependents': {
        // Two steps because @linkintegrity speaks UIDs and every intent here
        // speaks paths: read the document (which 404s honestly if the path is
        // wrong — "nothing links here" must not be the answer to a typo), then
        // ask what points at its uid.
        const doc = await this.dispatchOnce('content.get', { path: args.path });
        const answer = await this.fetchJson(
          `/@linkintegrity?uids=${encodeURIComponent(doc.id)}`,
        );
        const entry = Array.isArray(answer) ? answer[0] : null;
        // An empty array is what plone.restapi returns when linkintegrity is not
        // installed at all. Reporting that as "nothing links here" would be the
        // reassuring lie this intent exists to avoid.
        if (!entry) {
          throw new AdapterError(
            'Plone answered no link-integrity record, which means the feature is ' +
              'not installed — not that nothing links to this document.',
            { code: 'NOT_IMPLEMENTED', status: 501 },
          );
        }
        return {
          references: (entry.breaches ?? []).map((source) => ({
            id: source.UID ?? this.toPath(source['@id']),
            path: this.toPath(source['@id']),
            title: source.title,
          })),
        };
      }

      case 'querystring.getIndexes': {
        const raw = await this.fetchJson('/@querystring');
        const indexes = {};
        for (const [name, index] of Object.entries(raw.indexes ?? {})) {
          indexes[name] = {
            title: index.title,
            description: index.description,
            group: index.group,
            enabled: index.enabled !== false,
            sortable: index.sortable === true,
            // Plone's own operation ids, and Plone's own answer about each
            // one: its title and WHICH WIDGET collects its value. Forwarded,
            // not translated. plone.app.querystring is a registry, so this
            // describes THIS site — an add-on's operation, or the
            // elasticsearch fork's `string.search`, arrives here the same way
            // the stock ones do. It is also what the content stores, so a
            // criterion written years ago still matches an advertised id.
            operations: index.operations ?? [],
            operators: index.operators ?? {},
            values: index.values,
            // The vocabulary a selection index draws its choices from. Dropped
            // here once, which cost the query builder its value pickers — a
            // criterion on review_state offered a free-text box instead of the
            // states.
            vocabulary: index.vocabulary,
            // What KIND of value the index holds, for a caller drawing it as a
            // column: a date is formatted, a boolean becomes a tick, a list is
            // joined. Volto kept a table of Plone index names to answer this;
            // it belongs here, because it is knowledge about PLONE.
            type: ploneIndexType(name, index),
            // Shown as a column by default. These are the three Volto
            // hard-coded for every backend; here they are PLONE's choice,
            // which is the only backend they ever described.
            column: PLONE_DEFAULT_COLUMNS.has(name),
          };
        }
        // Plone's own sort keys, passed through rather than derived from the
        // indexes above. They are a DIFFERENT vocabulary: the queryable index
        // is `Title` while the sort key is `sortable_title`, and
        // `getObjPositionInParent` is a sort key that is no queryable index at
        // all. Deriving one from the other would silently rename half of them.
        return { indexes, sortable_indexes: raw.sortable_indexes };
      }

      case 'querystringSearch': {

        // Refused here, not translated: see assertSortable. The admin's

        // menus are built from what this adapter advertises.

        await this.assertSortable(args.sortOn);
        // The block's stored criteria, plus what the visitor asked for in
        // Plone's own spelling. See visitorCriteria.
        const criteria = [...(args.query ?? []), ...this.visitorCriteria(args)];
        const raw = await this.fetchJson('/@querystring-search', {
          method: 'POST',
          body: {
            // NO criteria means everything, and Plone has to be told so.
            //
            // @querystring-search refuses an empty query outright — 400, "No
            // query supplied" — where the canonical intent means what it says:
            // a listing that names no criteria lists what there is. A listing
            // block just dropped on a page is exactly that, and against a real
            // Plone it answered with an error instead of the site's content.
            //
            // Said as a path criterion on the site root, which is how Plone
            // spells "anywhere". Translating the CMS's dialect is this
            // adapter's whole job; the alternative is every caller knowing
            // that this one backend needs a criterion it did not ask for.
            query: criteria.length
              ? criteria
              : [
                  {
                    i: 'path',
                    o: 'plone.app.querystring.operation.string.absolutePath',
                    v: '/',
                  },
                ],
            ...(args.sortOn ? { sort_on: args.sortOn } : {}),
            ...(args.sortOrder ? { sort_order: args.sortOrder } : {}),
            ...(args.limit ? { b_size: args.limit } : {}),
          },
        });
        return {
          items: (raw.items ?? []).map((i) => this.toBrief(i)),
          total: raw.items_total ?? (raw.items ?? []).length,
          batching: raw.batching,
        };
      }

      case 'reference.resolve': {
        // Plone's own answer to this is resolveuid: store the UID, look up the
        // current path at render time. The catalog is the index that makes it
        // cheap.
        const raw = await this.fetchJson(
          `/@search?UID=${encodeURIComponent(args.id)}`,
        );
        const hit = (raw.items ?? [])[0];
        if (!hit) {
          throw new AdapterError(`No document with id ${args.id}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        return {
          id: args.id,
          path: this.toPath(hit['@id']),
          url: hit['@id'],
          title: hit.title,
        };
      }

      case 'search': {
        const params = new URLSearchParams();
        if (args.query) params.set('SearchableText', args.query);
        if (args.path) params.set('path.query', args.path);
        // The depth belongs WITH the path: `path.query` alone is everything
        // below it, and the contents view's filter box asks for one level.
        if (args.path && args.depth !== undefined) {
          params.set('path.depth', String(args.depth));
        }
        if (args.limit) params.set('b_size', String(args.limit));
        // ASK for the UID. A catalog summary carries the six fields
        // plone.restapi defaults to plus whatever plone.volto adds, and UID is
        // in neither — it arrives only when metadata_fields requests it. toBrief
        // reads raw.UID for the document's id, so without this every listed
        // document's id was its URL against a real Plone, while our mock (which
        // used to send every field unasked) showed a proper id.
        for (const name of BRIEF_FIELDS) params.append('metadata_fields', name);
        const raw = await this.fetchJson(
          `${args.path ?? ''}/@search?${params.toString()}`,
        );
        return {
          items: (raw.items ?? []).map((i) => this.toBrief(i)),
          total: raw.items_total ?? 0,
          batching: raw.batching,
        };
      }

      case 'tree.list': {
        const view = parseViewPath(args.parent);
        if (view) return this.listPlacements(view);

        // plone.restapi's @search is context-scoped: searching on /news
        // restricts to that subtree, and path.depth=1 narrows it to direct
        // children. Passing path.query on an unscoped /@search is NOT
        // equivalent — the context is what bounds the subtree.
        const base = args.parent === '/' ? '' : args.parent;
        // IN THE FOLDER'S OWN ORDER, which is what getObjPositionInParent is.
        //
        // Without a sort the catalog answers in whatever order it happens to
        // hold, which is NOT the order an editor arranged. Against a real Plone
        // this listing simply did not show a reorder: content.order PATCHes the
        // container and Plone renumbers the children (verified: 204, and the
        // folder's own `items` come back in the new order), while this read
        // kept answering in the old one. So a drag in the contents view
        // appeared to do nothing, every time, and content.order's whole
        // contract read as broken when only its read-back was.
        //
        // Invisible against the mock, which sorted this index from the
        // positions on disk and ignored a reorder made in the session — the
        // same shape as the @order incident this adapter already carries a
        // note about: the write was corrected and the read was never checked.
        // metadata_fields for the same reason as search above: toBrief reads
        // them, and a default summary does not carry them.
        const raw = await this.fetchJson(
          `${base}/@search?path.depth=1&sort_on=getObjPositionInParent` +
            BRIEF_FIELDS.map((name) => `&metadata_fields=${name}`).join(''),
        );
        return {
          items: (raw.items ?? []).map((i) => this.toBrief(i)),
          total: raw.items_total ?? 0,
        };
      }

      case 'state.get': {
        const [wf, actions] = await Promise.all([
          this.fetchJson(`${args.path}/@workflow`),
          this.fetchJson(`${args.path}/@actions`),
        ]);

        const object = actions.object ?? [];
        const has = (id) => object.some((a) => a.id === id);

        // Anonymous gets history/transitions with no `state` key at all (see
        // live_workflow_anon.json), and so does an editor of something with no
        // workflow, such as the site root. Only the editor may edit it: anyone
        // else has a session that is not what we think it is — say so rather
        // than invent a review state.
        if (!wf.state && !has('edit')) {
          throw new AdapterError('plone: @workflow returned no state', {
            code: 'UNAUTHORIZED',
            status: 401,
          });
        }

        // Categories matter: plone.restapi's own recorded example
        // (actions_get.resp) puts delete/cut/copy/rename in object_buttons and
        // view/edit/folderContents/history/local_roles in object. Reading
        // `delete` from `object` found nothing on a real Plone — it only
        // worked here because our mock had put it in the wrong category.
        const buttons = actions.object_buttons ?? [];
        const hasButton = (id) => buttons.some((a) => a.id === id);
        // The site's own workflow, in its own words. Deliberately no targetState
        // and no description: @workflow gives neither, and an id does not say
        // who will see the page. On an intranet, `publish` is for staff.
        const transitions = (wf.transitions ?? []).map((t) => ({
          id: t['@id'].split('/').pop(),
          label: t.title,
        }));

        // Checking out a copy IS a state change — the document gains a draft
        // that only its author sees, while the published version stays put —
        // so it belongs in the same list rather than on its own screen.
        //
        // Whether it is possible is already in the actions we just fetched,
        // which is where Volto's own buttons read it from. No extra request.
        if (hasButton('iterate_checkout')) {
          transitions.push({
            id: 'checkout',
            label: 'Work on a draft copy',
            description: 'This page stays as it is until you publish the copy.',
            relocates: true,
            edits: 'copied',
          });
        }
        if (hasButton('iterate_checkin')) {
          transitions.push({
            id: 'checkin',
            label: 'Publish the draft',
            description: 'It replaces the page it is a copy of.',
            relocates: true,
          });
          transitions.push({
            id: 'cancel-checkout',
            label: 'Discard the draft',
            description: 'The page it is a copy of stays as it is.',
            relocates: true,
            edits: 'discarded',
          });
        }

        return {
          state: wf.state
            ? { name: wf.state.id, label: wf.state.title }
            : null,
          transitions,
          effective: {
            canEdit: has('edit'),
            canPublish: transitions.some((t) => t.id === 'publish'),
            canDelete: hasButton('delete'),
            canShare: has('sharing') || has('local_roles'),
            canComment: has('discussion'),
          },
        };
      }

      case 'state.getForms':
        return this.transitionForms(args.path);

      case 'state.transition': {
        const forms = await this.transitionForms(args.path);
        this.assertDeclared(args.data, this.offeredTransition(forms, args.id).schema, args.id);
        const d = args.data ?? {};

        const form = forms[args.id];

        // First, while the page is still in the state its sharing was offered in.
        await this.share(args.path, form, d);

        if (args.id === 'update') {
          return this.savePageFields(
            args.path,
            ['id', 'subjects', 'exclude_from_nav', 'effective', 'expires', 'creators', 'rights'],
            d,
            form.data,
            args.lockToken,
          );
        }

        if (args.id === 'checkout') {
          const copy = await this.fetchJson(`${args.path}/@workingcopy`, {
            method: 'POST',
          });
          // The copy lives at a DIFFERENT path, and the point of checking one
          // out is to work on it — so the transition says where the session
          // should go. Leaving the user on the original would show them the
          // published version while their draft sat elsewhere unedited.
          return { redirect: this.toPath(copy['@id']) };
        }
        if (args.id === 'checkin' || args.id === 'cancel-checkout') {
          // ASKED FIRST, while the copy still exists.
          //
          // plone.restapi answers a PATCH or DELETE of @workingcopy with 204
          // and no body, so reading the baseline off that reply read nothing
          // at all. The `?.` chain then turned "I was never told" into "there
          // is nowhere to go", the transition returned no redirect, and the
          // editor was left on the copy's path — which the same transition had
          // just destroyed, so the next read 404'd.
          const { working_copy_of: baseline } = await this.fetchJson(
            `${args.path}/@workingcopy`,
          );
          if (!baseline?.['@id']) {
            throw new AdapterError(
              `${args.path} is not a working copy: nothing to ${args.id}`,
              { code: 'CONFLICT', status: 409 },
            );
          }
          await this.fetchJson(`${args.path}/@workingcopy`, {
            method: args.id === 'checkin' ? 'PATCH' : 'DELETE',
          });
          // Applying or discarding a draft ends the draft, so the session goes
          // back to the document it was a copy of.
          return { redirect: this.toPath(baseline['@id']) };
        }

        const body = {};
        for (const field of ['comment', 'effective', 'expires', 'include_children']) {
          if (d[field] !== undefined && d[field] !== form.data[field]) {
            body[field] = d[field];
          }
        }
        await this.fetchJson(`${args.path}/@workflow/${args.id}`, {
          method: 'POST',
          body,
        });

        // The document's own fields go in a second write, because @workflow
        // does not take them. Transition first so this one addresses a path
        // that still exists: renaming changes it.
        return this.savePageFields(
          args.path,
          ['id', 'subjects', 'exclude_from_nav'],
          d,
          form.data,
          args.lockToken,
        );
      }

      case 'breadcrumbs.get': {
        const raw = await this.fetchJson(`${args.path}/@breadcrumbs`);
        // Canonical breadcrumbs are the ancestors BELOW the site root. Plone
        // has a root document to point at; WordPress and Drupal do not, so a
        // root entry could not mean the same thing across adapters.
        const items = (raw.items ?? [])
          .map((i) => this.toBrief(i))
          .filter((i) => i.path !== '/');
        return { items };
      }

      case 'navigation.get': {
        const base = args.path === '/' ? '' : (args.path ?? '');
        const raw = await this.fetchJson(`${base}/@navigation`);
        return { items: (raw.items ?? []).map((i) => this.toBrief(i)) };
      }

      default:
        return super.dispatch(intent, args);
    }
  }
}

/**
 * What kind of value a Plone index holds.
 *
 * Mostly readable from the OPERATIONS Plone advertises for it — a date index
 * offers date comparisons, a boolean index offers `isTrue`/`isFalse` — which
 * keeps this honest as plone.app.querystring gains indexes.
 *
 * Reads Plone's OWN operation names, the long
 * `plone.app.querystring.operation.date.lessThan` form, which is what this
 * adapter advertises: the form carries the kind as a path segment, which is
 * what makes this readable at all.
 *
 * The exception is the multi-valued ones. `Subject` (a page's keywords) and
 * `portal_type` (one token) advertise exactly the same `selection.any`, so
 * nothing in the response distinguishes a list from a single value; those are
 * named. Drawn as a string, a list renders as its items run together, with
 * nothing to say it is wrong.
 */
const PLONE_DEFAULT_COLUMNS = new Set(['review_state', 'modified', 'effective']);
/** What toBrief reads of a catalog result that has to be asked for. */
const BRIEF_FIELDS = ['UID', ...PLONE_DEFAULT_COLUMNS];
const PLONE_MULTI_VALUED = new Set(['Subject']);
const PLONE_NUMERIC = new Set(['total_comments']);

function ploneIndexType(name, index) {
  if (PLONE_MULTI_VALUED.has(name)) return 'array';
  if (PLONE_NUMERIC.has(name)) return 'number';
  const operations = index.operations ?? [];
  const has = (kind) =>
    operations.some((op) => String(op).includes(`.${kind}.`));
  if (has('date')) return 'date';
  if (has('boolean')) return 'boolean';
  return 'string';
}

export default PloneAdapter;
