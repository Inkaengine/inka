import {
  BaseAdapter,
  AdapterError,
  resolveOrderPosition,
  VIEW_PREFIX,
  EXCLUDED_NODE,
  parseViewPath,
} from '@volto-hydra/hydra-adapters-core';

/**
 * Hydra adapter for vanilla WordPress — no plugin, no theme changes.
 *
 * Blocks live inside post_content as a Gutenberg-style HTML comment. WordPress
 * preserves it byte-for-byte on save (verified against WP latest) and renders
 * nothing for it on the public page, because the block type is not registered.
 * That is intentional: the reader-facing surface is the decoupled frontend.
 */

const BLOCK_MARKER = 'wp:hydra-blocks/document';

/** WP post status -> canonical lifecycle state. */
const STATE_MAP = {
  publish: 'published',
  draft: 'draft',
  pending: 'pending',
  private: 'private',
  future: 'scheduled',
};

/** Who can see a page in a status, from what WordPress says of the status. */
const whoSees = (status) => {
  if (status.slug === 'future') return 'Visitors can see it from its publishing date.';
  if (status.public) return 'Visitors can see it.';
  if (status.private) return 'Only people allowed to read private pages can see it.';
  return 'Visitors cannot see it.';
};

/**
 * WordPress does not assign a post_name to a draft until it is first published,
 * so a freshly created draft has NO slug and therefore no addressable path.
 * Hydra addresses content by path, so the adapter must supply one up front
 * rather than discover it later.
 */
export function slugify(title) {
  const slug = String(title)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) {
    throw new AdapterError(`Cannot derive a slug from title ${JSON.stringify(title)}`, {
      code: 'INVALID_TITLE',
    });
  }
  return slug;
}

/**
 * An ELEMENT, not a comment, because the public site has to be able to read it.
 *
 * The comment form is stripped twice over: kses removes HTML comments on save
 * for anyone without `unfiltered_html` (which is why the test seeder has to
 * call kses_remove_filters), and `do_blocks` drops an unregistered block type
 * on render. Measured against a real WordPress, a published page reached an
 * anonymous reader with `content.rendered` EMPTY — the editor looked right and
 * the site served nothing. The frontend reads the CMS directly, with no adapter
 * and no session, so that is fatal rather than cosmetic.
 *
 * A `data-` attribute on a div survives both, byte-identical. The escaping is
 * the whole risk: the payload is full of double quotes, so quoting the
 * attribute with single quotes and dropping the JSON in works right up until
 * someone types an apostrophe, and then the attribute ends early and the JSON
 * truncates. Hence real entity escaping, `&` first so the others are not
 * double-encoded.
 */
const BLOCKS_ATTR = 'data-hydra-blocks';

const escapeAttr = (text) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const unescapeAttr = (text) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');

export function serializeBlocks(blocks, blocksLayout) {
  const payload = JSON.stringify({ v: 1, blocks, blocksLayout });
  return `<div ${BLOCKS_ATTR}="${escapeAttr(payload)}"></div>`;
}

/**
 * Pull the blocks payload back out of post_content.
 *
 * Anything else in post_content is legacy content authored elsewhere; it is
 * preserved verbatim on write so Hydra never destroys work done in Gutenberg.
 */
export function parseBlocks(content) {
  // The element form first, then the comment a previous version wrote —
  // refusing to open a site edited before this changed would turn a storage
  // change into data loss.
  const element = new RegExp(`<div ${BLOCKS_ATTR}="([^"]*)"></div>`).exec(content);
  let json;
  let start;
  let end;
  if (element) {
    json = unescapeAttr(element[1]);
    start = element.index;
    end = element.index + element[0].length - 4;
  } else {
    start = content.indexOf(`<!-- ${BLOCK_MARKER} `);
    if (start === -1) {
      return { blocks: {}, blocksLayout: { items: [] }, legacy: content };
    }
    end = content.indexOf('/-->', start);
    if (end === -1) {
      throw new AdapterError('Unterminated hydra-blocks comment in post_content', {
        code: 'MALFORMED_CONTENT',
      });
    }
    json = content.slice(start + `<!-- ${BLOCK_MARKER} `.length, end).trim();
  }
  const parsed = JSON.parse(json);
  // PHP's json_encode cannot tell an empty map from an empty list, so a
  // document whose blocks were emptied comes back as [] rather than {}.
  // Everything downstream indexes blocks by id, so coerce it back.
  const asMap = (v) => (Array.isArray(v) && v.length === 0 ? {} : v);
  const legacy = (content.slice(0, start) + content.slice(end + 4)).trim();
  return {
    blocks: asMap(parsed.blocks) ?? {},
    blocksLayout: parsed.blocksLayout ?? { items: [] },
    legacy,
  };
}

/**
 * A date criterion as WordPress will accept it.
 *
 * `?after=` and `?before=` take ISO 8601 and 400 on anything else, while the
 * editor's date input produces a plain `2026-01-01` — so the criterion the
 * sidebar wrote was refused by the endpoint, as a 400 on /wp/v2/pages that
 * named no parameter.
 *
 * An unparseable value throws instead of being passed on: dropped, it would
 * widen the query, and a date filter that quietly matches everything looks
 * like a site with no recent content.
 */
function isoDateTime(value) {
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new AdapterError(
      `wordpress cannot read ${JSON.stringify(value)} as a date`,
      { code: 'BAD_REQUEST', status: 400 },
    );
  }
  return date.toISOString().replace(/\.\d{3}Z$/, '');
}

/**
 * WordPress's query operations: what each is called, and which input collects
 * its value.
 *
 * The ids are WordPress's own, the way the index names are. Nothing translates
 * them to another CMS's spelling — a criterion is stored as it was declared and
 * comes back here unchanged.
 *
 * Only operations WordPress can really serve appear below, and an index
 * advertises only the ones it can serve ITSELF: `?author_exclude` exists, so
 * author can be excluded; there is no equivalent for `status` or `post_type`,
 * so those offer "any of" alone. An index that advertised an exclusion
 * WordPress cannot do would put a filter in the sidebar that quietly returns
 * everything.
 *
 * `widget` names the input the admin draws (the shared half of the contract).
 */
const OPERATORS = {
  'selection.any': {
    title: 'Matches any of',
    widget: 'MultipleSelectionWidget',
  },
  'selection.none': {
    title: 'Matches none of',
    widget: 'MultipleSelectionWidget',
  },
  'string.contains': { title: 'Contains', widget: 'StringWidget' },
  // WordPress's hierarchy query is `?parent=<id>`: the pages DIRECTLY under
  // one page, not everything beneath it. The title says so, because that is
  // all the editor needs to know and no scope flag can be inferred from an id.
  'parent.is': { title: 'Directly under', widget: 'ReferenceWidget' },
  'date.after': { title: 'After', widget: 'DateWidget' },
  'date.before': { title: 'Before', widget: 'DateWidget' },
};

/**
 * The operators map for one index: its own operations, described.
 *
 * `widget` overrides the table for an index whose choices are looked up rather
 * than listed — a site's categories or its users can run to thousands, so the
 * input is a type-ahead against the index's vocabulary, not a multi-select of
 * everything.
 */
const operatorsFor = (ids, { widget } = {}) =>
  Object.fromEntries(
    ids.map((id) => [
      id,
      { ...OPERATORS[id], ...(widget ? { widget } : {}), operation: id },
    ]),
  );

/**
 * The fields of an edit form, and the REST arg each is kept in.
 *
 * Named here rather than read off the endpoint. That offers everything
 * WordPress or a plugin will take: `content`, which is where the blocks are
 * stored, the companion's own lock, and any field nothing here saves. A form
 * field that loses what is typed in it is worse than none.
 *
 * An excerpt is what every other CMS here calls a description: what a listing
 * says under the title. The public reader and the importer agree.
 */
const FORM_FIELDS = {
  title: { arg: 'title', title: 'Title' },
  description: { arg: 'excerpt', title: 'Excerpt', widget: 'textarea' },
};

/**
 * What a menu entry is called: its own label as it was typed, or, where it has
 * none, the title of the page it is for, which only `rendered` has.
 */
const placementTitle = (item) => item.title.raw || item.title.rendered;

/**
 * Where uploads are. WordPress keeps them in one flat library beside the pages,
 * so each is addressed by its id in a place no page can be.
 */
const MEDIA_PREFIX = '@@media';
const MEDIA_PATH = `/${MEDIA_PREFIX}`;

/** The upload a path is for; null when it is a path to anything else. */
const mediaIdOf = (path) =>
  path.startsWith(`${MEDIA_PATH}/`)
    ? Number(path.slice(MEDIA_PATH.length + 1))
    : null;

const formFieldsToPost = (data) =>
  Object.fromEntries(
    Object.entries(FORM_FIELDS)
      .filter(([name]) => data[name] !== undefined)
      .map(([name, { arg }]) => [arg, data[name]]),
  );

export class WordPressAdapter extends BaseAdapter {
  /**
   * `translations` is only meaningful once a plugin provides them: core
   * WordPress holds one language. Polylang and WPML both keep a separate POST
   * per language and relate them, which is the grouped kind — so that is the
   * default here, and it takes effect only when something reports more than one
   * language.
   */
  constructor({
    cmsBaseUrl,
    nonce,
    credentials,
    postType = 'pages',
    translations = 'grouped',
    // Whether the Hydra Companion plugin is installed (see
    // companion-plugin/). WordPress keeps real edit locks in `_edit_lock`, but
    // protected meta is unreachable over REST until something registers it, so
    // the operations exist only where that plugin does.
    //
    // OPT-IN, and never probed-and-assumed: advertising a lock field without
    // the operations behind it is worse than having neither, because Volto locks
    // on `content.lock !== undefined` alone and a failed lock blanks the loaded
    // content instead of just failing.
    locking = false,
    // Whether Polylang AND the companion plugin are installed.
    //
    // Separate from `translations`, which says what KIND of multilingual this
    // site is: Polylang keeps one post per language and relates them, so the
    // kind stays 'grouped'. This option says the operations exist at all.
    //
    // Polylang ships REST routes for the language LIST but none for a post's
    // language or its translation group, which is what the companion adds.
    multilingual = false,
  } = {}) {
    super({
      name: 'wordpress',
      capabilities: [
        'content',
        // This adapter runs its own sign-in, in the proxy frame: auth.begin
        // hands back a URL to open (WordPress's authorize-application page)
        // and auth.complete takes the credential straight from the popup, so
        // it never passes through the admin.
        //
        // Declared because the ADMIN has to know whether a signed-out session
        // has anywhere to go. It used to show the proxy's sign-in panel over
        // the whole screen whenever an adapter announced with no user — which
        // against Plone covered the admin's own login page with a panel whose
        // button could do nothing, auth.begin being unimplemented there.
        'adapter-sign-in',
        // NOT navigation-exclusion or navigation-title.
        //
        // "Hide from navigation" is a PLONE mechanism — a field on its content
        // type schema — and generalising it to every CMS was a mistake. WordPress
        // has no per-page equivalent to map, and inventing post meta for it meant
        // advertising a capability that was true only on sites running our own
        // plugin.
        //
        // WordPress expresses menu membership by which MENU a page is in, and a
        // menu is a separate curated view over the same content. That belongs to
        // the views model — a view selector in the contents view and the picker —
        // not to a flag on the document. See
        // superpowers/specs/2026-10-02-content-trees-and-menus-design.md
        // Only with the companion plugin — see the `locking` option.
        ...(locking ? ['locking'] : []),
        // Only with Polylang + the companion plugin — see `multilingual`.
        ...(multilingual ? ['multilingual'] : []),
        // WordPress core takes 25 requests per /batch/v1 call, and its
        // require-all-or-none mode is a real all-or-nothing promise — so unlike
        // the emulated floor, this adapter can honour `atomic`. See applyBatch.
        'batch-native',
        // WordPress keeps no back-reference index, but its REST `search` is a
        // LIKE over post_content — and our blocks live in the page content as a
        // comment, so the links inside them are searchable server-side. Same
        // shape as Drupal's CONTAINS filter, same boundary re-check after it.
        'link-integrity',
        'search-fulltext',
        // WordPress filters by parent, type and status server-side; tree.list
        // relies on it, so claiming otherwise would be false advertising.
        'search-filter',
        'vocabulary',
        'schema',
        'asset',
        'state',
        // Deliberately absent: per-content-permissions. Vanilla WordPress has
        // no per-post principal grants, so the sharing half of the panel must
        // hide rather than show something it cannot honour.
      ],
    });
    this.cmsBaseUrl = cmsBaseUrl;
    this.translationsMode = translations;
    // { username, appPassword } from WordPress's application-password flow.
    // Sent as Basic auth, which is how WordPress accepts a credential from a
    // client acting on behalf of a user — and unlike a cookie it works
    // cross-origin, which a proxy on another origin needs.
    this.credentials = credentials ?? null;
    this.nonce = nonce ?? null;
    this.postType = postType;
    this.locking = locking;
    this.multilingual = multilingual;
    // Session-stable SITE metadata: the content types, their field schemas and
    // the taxonomy list. See cachedMeta.
    this.metaCache = new Map();
    this.pathCache = new Map();
    // id -> {slug, parent}. Rebuilding a path walks the parent chain one
    // request per ancestor, and a listing repeats that walk for every sibling:
    // 20 posts under /news fetched /news 20 times. Cleared by any mutation,
    // since a move changes exactly this.
    this.ancestorCache = new Map();
    // type id -> REST base. 'page' is served at /wp/v2/pages, so a filter
    // carrying the type id built /wp/v2/page and 404'd.
    this.restBases = null;
  }

  async init(ctx) {
    await super.init(ctx);
    this.cmsBaseUrl = ctx.cmsBaseUrl ?? this.cmsBaseUrl;
    if (!this.nonce) this.nonce = await this.fetchNonce();
  }

  /**
   * WordPress cookie auth is not sufficient for the REST API on its own; every
   * authenticated call needs a nonce. In a real frontend this comes from
   * wp_localize_script as window.wpApiSettings.nonce; admin-ajax is the
   * fallback when the page did not enqueue it.
   */
  async fetchNonce() {
    if (typeof window !== 'undefined' && window.wpApiSettings?.nonce) {
      return window.wpApiSettings.nonce;
    }
    const res = await fetch(
      `${this.cmsBaseUrl}/wp-admin/admin-ajax.php?action=rest-nonce`,
      { credentials: 'include' },
    );
    if (!res.ok) return null;
    return (await res.text()).trim();
  }

  /**
   * Pretty permalinks are not guaranteed to be on, and /wp-json 302s when they
   * are not. The rest_route query form always works.
   */
  url(route, params = {}) {
    const qs = new URLSearchParams({ rest_route: route, ...params });
    return `${this.cmsBaseUrl}/?${qs.toString()}`;
  }

  /**
   * See the Plone adapter. One extra concern here: requestJson records the
   * collection size in this.lastTotal from the X-WP-Total header, and callers
   * read it immediately afterwards. A cache hit does not re-run that
   * assignment, and an unrelated fetch in between would leave the wrong number
   * standing, so the total is cached WITH the body and restored on every hit.
   */
  async fetchJson(route, options = {}) {
    const method = options.method ?? 'GET';
    if (method !== 'GET') {
      this.invalidateReads();
      return this.requestJson(route, options);
    }
    const entry = await this.cachedRead(
      `GET ${this.scopeKey(route, options.params)}`,
      async () => {
        const body = await this.requestJson(route, options);
        return { body, lastTotal: this.lastTotal };
      },
    );
    this.lastTotal = entry.lastTotal;
    return entry.body;
  }

  /**
   * Read session-stable METADATA through a cache of its own.
   *
   * Content types, their field schemas and the taxonomy list describe the
   * SITE, not the content: editing a page cannot change them. So they are kept
   * apart from the read cache, which every write clears — otherwise saving a
   * block would throw away a schema that had not changed and buy back a round
   * trip for nothing.
   *
   * They are re-asked for constantly. The Toolbar fetches the types on mount
   * AND on every path change to build its "Add" menu, and the edit form asks
   * for a schema each time it mounts; on PHP-WASM that is about a second each.
   *
   * The PROMISE is cached, not the value, so concurrent callers share one
   * request. A failure is evicted rather than remembered — a schema that could
   * not be fetched once must not be permanently unavailable.
   *
   * Cleared when the credential changes: what a user may create, and which
   * fields they may see, depend on who they are.
   */
  async cachedMeta(key, run) {
    if (this.metaCache.has(key)) return this.metaCache.get(key);
    const pending = Promise.resolve().then(run);
    this.metaCache.set(key, pending);
    try {
      return await pending;
    } catch (err) {
      this.metaCache.delete(key);
      throw err;
    }
  }

  /**
   * The site's title and language. WordPress shows its settings only to people
   * who may change them, so everybody else is told by the companion plugin.
   */
  async siteSettings() {
    try {
      return await this.fetchJson('/wp/v2/settings');
    } catch (err) {
      if (err.code !== 'FORBIDDEN') throw err;
    }
    try {
      return await this.fetchJson('/hydra/v1/site');
    } catch (err) {
      if (err.code !== 'NOT_FOUND') throw err;
      throw new AdapterError(
        'Only an administrator may read the settings of this WordPress. ' +
          'Install the hydra-companion plugin so its editors can use Inka.',
        { code: 'FORBIDDEN', status: 403 },
      );
    }
  }

  async requestJson(route, { method = 'GET', body, params = {} } = {}) {
    const headers = { Accept: 'application/json', ...this.authHeaders() };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(this.url(route, params), {
      method,
      // With an explicit nonce we must NOT also send cookies: a wildcard
      // Access-Control-Allow-Origin makes the browser reject a credentialled
      // cross-origin request outright, surfacing only as "Failed to fetch".
      // Same bug the Plone and Drupal adapters had.
      credentials: this.nonce || this.credentials ? 'omit' : 'include',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 401 || res.status === 403) {
      // 403 is two answers. A stale nonce is a session to renew, like a 401.
      // Anything else is somebody signed in who may not do this, and asking
      // them to sign in again would not help: WordPress says why not.
      const said = await res.json();
      if (res.status === 401 || said.code === 'rest_cookie_invalid_nonce') {
        throw new AdapterError('Unauthorized', {
          code: 'UNAUTHORIZED',
          status: 401,
        });
      }
      throw new AdapterError(said.message, { code: 'FORBIDDEN', status: 403 });
    }
    if (res.status === 404) {
      throw new AdapterError(`Not found: ${route}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    if (!res.ok) {
      throw new AdapterError(`WordPress returned ${res.status} for ${route}`, {
        code: 'SERVER_ERROR',
        status: res.status,
      });
    }
    // X-WP-Total carries the unpaginated count; without it a caller cannot
    // tell "25 results" from "25 of 10000".
    this.lastTotal = Number(res.headers.get('X-WP-Total') ?? '0');
    const text = await res.text();
    return text.length === 0 ? null : JSON.parse(text);
  }

  /**
   * The page WordPress is set to show at `/`. Its settings are for
   * administrators, so the companion plugin says which (publicRead.js asks it
   * the same). A site showing its latest posts there has no page to edit.
   */
  async frontPageId() {
    const { front_page: page } = await this.cachedMeta('front-page', () =>
      this.fetchJson('/hydra/v1/front-page'),
    );
    if (!page) {
      throw new AdapterError('This WordPress shows no page at /', {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    return page.id;
  }

  /** Whether there is a page at `/`. */
  async hasFrontPage() {
    try {
      await this.frontPageId();
      return true;
    } catch (err) {
      if (err?.code !== 'NOT_FOUND') throw err;
      return false;
    }
  }

  /** The screens WordPress has for the person and the site. */
  ownScreens() {
    return [
      {
        // Your own account belongs to the CMS that holds it. Changing a
        // password or an email is not something to reimplement here, and
        // the admin has no credentials to do it with anyway.
        id: 'preferences',
        title: 'Your profile',
        url: `${this.cmsBaseUrl}/wp-admin/profile.php`,
        category: 'user',
        // Answers the admin's own Profile screen, which against
        // WordPress would PATCH endpoints that do not exist.
        panel: 'profile',
      },
      {
        id: 'wp-settings',
        title: 'Site settings',
        url: `${this.cmsBaseUrl}/wp-admin/options-general.php`,
        category: 'site',
        target: 'window',
        // Answers Site Setup.
        panel: 'site-setup',
      },
    ];
  }

  /**
   * WordPress addresses content by id, Hydra by path. Pages carry a slug and a
   * parent, so a path is resolved a segment at a time down the tree — which
   * also means "/news/first-post" cannot collide with a different "first-post"
   * elsewhere.
   */
  async resolvePath(path) {
    if (path === '/' || path === '') return this.frontPageId();
    if (this.pathCache.has(path)) return this.pathCache.get(path);

    const segments = path.split('/').filter(Boolean);

    // ONE request for every slug in the path, resolved in memory.
    //
    // This walked the tree a segment at a time, which is a full round trip per
    // segment — and against WordPress-on-WASM a round trip is ~1.1s regardless
    // of payload, so a two-segment path cost two seconds before any real work
    // began. WordPress accepts a slug list, so the whole chain arrives at once
    // and the parent pointers are matched here.
    //
    // The disambiguation is unchanged: each segment must sit under the previous
    // one, so "/news/first-post" still cannot match a different "first-post"
    // elsewhere in the tree.
    const PER_PAGE = 100;
    const candidates = await this.fetchJson(`/wp/v2/${this.postType}`, {
      params: {
        slug: segments.join(','),
        per_page: String(PER_PAGE),
        ...(this.authenticated ? { status: 'any' } : {}),
        // id, slug and parent are all a path resolution needs. Without this the
        // response carries every field of every candidate — content included —
        // to answer a question about three of them.
        _fields: 'id,slug,parent',
      },
    });

    // A full page means there may be more candidates we cannot see, and picking
    // from a truncated set could resolve to the WRONG page — a site with fifty
    // "about" pages in different branches would not necessarily have ours in
    // the first hundred. Fall back to the walk, which is slower but cannot be
    // fooled: it asks for one slug under one specific parent at a time.
    if ((candidates?.length ?? 0) >= PER_PAGE) {
      return this.resolvePathByWalking(path, segments);
    }

    let parent = 0;
    let id = null;
    let walked = '';
    for (const slug of segments) {
      const hit = (candidates ?? []).find(
        (c) => c.slug === slug && (c.parent ?? 0) === parent,
      );
      if (!hit) {
        throw new AdapterError(`Not found: ${path}`, {
          code: 'NOT_FOUND',
          status: 404,
        });
      }
      id = hit.id;
      parent = id;

      // Every ancestor was resolved on the way past, so cache them too rather
      // than making the next lookup pay for the same walk.
      walked = `${walked}/${slug}`;
      this.pathCache.set(walked, hit.id);
      this.ancestorCache.set(hit.id, { slug: hit.slug, parent: hit.parent });
    }
    this.pathCache.set(path, id);
    return id;
  }

  /**
   * One request per segment, each scoped to the parent found by the last.
   *
   * Slower, but it cannot be defeated by slug collisions at any scale, because
   * it never has to choose between candidates: the CMS is asked for this slug
   * under this parent. Kept as the fallback for when the single-query form
   * cannot prove it saw every candidate.
   */
  async resolvePathByWalking(path, segments) {
    let parent = 0;
    let id = null;
    let walked = '';
    for (const slug of segments) {
      const matches = await this.fetchJson(`/wp/v2/${this.postType}`, {
        params: {
          slug,
          parent: String(parent),
          // Editor-only; a visitor resolves published paths. See `authenticated`.
          ...(this.authenticated ? { status: 'any' } : {}),
          _fields: 'id,slug,parent',
        },
      });
      if (!matches || matches.length === 0) {
        throw new AdapterError(`Not found: ${path}`, {
          code: 'NOT_FOUND',
          status: 404,
        });
      }
      id = matches[0].id;
      parent = id;
      walked = `${walked}/${slug}`;
      this.pathCache.set(walked, id);
      this.ancestorCache.set(id, { slug: matches[0].slug, parent: matches[0].parent });
    }
    this.pathCache.set(path, id);
    return id;
  }

  /** Walk parent ids up to the root, collecting slugs, so a path can be rebuilt. */
  async ancestryOf(post) {
    const chain = await this.ancestorChain(post);
    return chain.map((entry) => entry.path.split('/').pop());
  }

  /**
   * The ancestors of a post, root-first, as { path, post } pairs.
   *
   * Same single walk as ancestryOf, but it keeps the posts it fetched instead
   * of throwing them away and letting the caller fetch them again. The walk
   * itself is irreducibly sequential — a post names only its immediate parent
   * — but it is the only part that has to be.
   */
  async ancestorChain(post) {
    const chain = [];
    let parentId = post.parent;
    while (parentId) {
      let entry = this.ancestorCache.get(parentId);
      if (!entry) {
        const parent = await this.fetchJson(
          `/wp/v2/${this.postType}/${parentId}`,
          { params: { context: 'edit' } },
        );
        entry = { slug: parent.slug, parent: parent.parent, post: parent };
        this.ancestorCache.set(parentId, entry);
      }
      chain.unshift({ id: parentId, entry });
      parentId = entry.parent;
    }

    // resolvePath populates this cache from a _fields=id,slug,parent query to
    // keep path resolution cheap, so an entry can legitimately arrive without
    // its post. Those fetches are independent once the chain is known, so they
    // go out together instead of one per level.
    await Promise.all(
      chain
        .filter(({ entry }) => !entry.post)
        .map(async ({ id, entry }) => {
          entry.post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
            params: { context: 'edit' },
          });
          this.ancestorCache.set(id, entry);
        }),
    );

    return chain.map(({ entry }, i) => ({
      path: `/${chain.slice(0, i + 1).map((e) => e.entry.slug).join('/')}`,
      post: entry.post,
    }));
  }

  /**
   * REST base for a post type id, e.g. page -> pages.
   *
   * Returns null for a type this site does not have. Filtering by a
   * non-existent type has no results by definition, and guessing an endpoint
   * from the id turns that into a 404 the caller cannot distinguish from a
   * broken request.
   */
  /**
   * What a VISITOR asked a search block for, as WordPress criteria.
   *
   * Its own operation ids, so the loop below executes them like any stored
   * criterion. A location window is `?parent=`, which is the pages DIRECTLY
   * under one page: asked for anything deeper, this refuses rather than
   * quietly returning the children and calling it a subtree.
   */
  visitorCriteria({ text, filters = [], ranges = [], under } = {}) {
    const criteria = [];
    if (text) criteria.push({ i: 'title', o: 'string.contains', v: text });
    for (const f of filters) {
      criteria.push({ i: f.i, o: 'selection.any', v: f.values });
    }
    for (const r of ranges) {
      if (r.from) criteria.push({ i: r.i, o: 'date.after', v: r.from });
      if (r.to) criteria.push({ i: r.i, o: 'date.before', v: r.to });
    }
    if (under) {
      if (under.depth !== undefined && under.depth !== 1) {
        throw new AdapterError(
          `wordpress can list the pages directly under ${under.path}, not ${under.depth} levels of them`,
          { code: 'BAD_REQUEST', status: 400 },
        );
      }
      criteria.push({ i: 'parent', o: 'parent.is', v: under.path });
    }
    return criteria;
  }

  /**
   * Turn a vocabulary's tokens into the ids WordPress filters by.
   *
   * `vocabulary.get` answers with SLUGS, because a slug is the name a human
   * recognises and the one that survives a re-import — but `?categories=` and
   * `?author=` take numeric ids and silently ignore anything else. A criterion
   * stored from the facet picker therefore has to be resolved before the query
   * goes out, or the filter does nothing.
   *
   * An unknown slug throws rather than being dropped: dropping it widens the
   * query, so a facet on a deleted term would quietly return everything.
   */
  async resolveTokens(name, values) {
    const ids = [];
    const slugs = [];
    for (const v of values) {
      if (/^\d+$/.test(String(v))) ids.push(String(v));
      else slugs.push(String(v));
    }
    if (!slugs.length) return ids;
    const found = await this.fetchJson(`/wp/v2/${encodeURIComponent(name)}`, {
      params: { slug: slugs.join(','), per_page: '100' },
    });
    const bySlug = new Map((found ?? []).map((t) => [t.slug, t.id]));
    for (const slug of slugs) {
      const id = bySlug.get(slug);
      if (id === undefined) {
        throw new AdapterError(`wordpress has no '${slug}' in ${name}`, {
          code: 'BAD_REQUEST',
          status: 400,
        });
      }
      ids.push(String(id));
    }
    return ids;
  }

  async restBaseFor(typeId) {
    if (!this.restBases) {
      const types = await this.cachedMeta('types', () => this.fetchJson('/wp/v2/types'));
      this.restBases = new Map(
        Object.entries(types ?? {}).map(([id, t]) => [id, t.rest_base ?? id]),
      );
    }
    return this.restBases.get(typeId) ?? null;
  }

  pathFor(post, ancestry) {
    return `/${[...ancestry, post.slug].join('/')}`;
  }

  /**
   * The document's path, without walking the tree when WordPress already knows.
   *
   * The canonical model addresses content by path, and WordPress is the only
   * one of the three CMSes that does not store one: Plone's path IS its
   * address, Drupal carries path.alias as a field, and WordPress derives a
   * permalink from the parent chain. So every id -> path cost an ancestor walk,
   * once PER ITEM in a listing — a genuine N+1 that the cache only hid until
   * the next mutation cleared it.
   *
   * `link` is that permalink, already in the response: no request at all.
   *
   * Except for drafts. Unpublished content has no public URL, so WordPress
   * returns ?page_id=N instead of a path, and those still have to be walked.
   * That is a real asymmetry of the CMS, not something to paper over — the
   * model wants a path for every document, published or not.
   */
  async pathOfPost(post) {
    const link = typeof post?.link === 'string' ? post.link : '';
    if (link && !link.includes('?')) {
      const { pathname } = new URL(link, this.cmsBaseUrl);
      const path = pathname.replace(/\/+$/, '');
      if (path) {
        this.pathCache.set(path, post.id);
        return path;
      }
    }
    // Draft, or a site without pretty permalinks: fall back to the walk.
    return this.pathFor(post, await this.ancestryOf(post));
  }

  toDocument(post, path) {
    // `raw` for an editor, `rendered` for a visitor: context=edit is what
    // produces raw, and a visitor may not ask for it. The blocks survive
    // rendering because they ride in a data-hydra-blocks ELEMENT rather than a
    // block comment — see publicRead.js, which parses exactly this.
    const raw = post.content?.raw ?? post.content?.rendered ?? '';
    const { blocks, blocksLayout, legacy } = parseBlocks(raw);
    return {
      id: String(post.id),
      path,
      type: post.type,
      title: post.title?.raw ?? post.title?.rendered ?? '',
      blocks,
      blocksLayout,
      fields: {
        legacyContent: legacy,
        // Only `raw` is what the author wrote. `rendered` is what WordPress
        // makes up from the body when there is no excerpt, and saving that back
        // would turn it into one.
        ...(post.excerpt?.raw !== undefined
          ? { description: post.excerpt.raw }
          : {}),
        slug: post.slug,
        link: post.link,
        // From the companion plugin's rest field, on the same read as the
        // content — so there is no window where the document is loaded but
        // whether someone else holds it is not yet known.
        //
        // Omitted entirely when locking is off, which the contract requires:
        // a lock field sends the admin after operations this adapter would not
        // have.
        ...(this.locking && post.hydra_lock != null
          ? { lock: post.hydra_lock }
          : {}),
      },
      state: STATE_MAP[post.status] ?? post.status,
      columns: { status: post.status, modified: post.modified },
      _adapter: { raw: post },
    };
  }

  /** The menu term for a view's slug. */
  async menuForView(menu) {
    const menus = await this.fetchJson('/wp/v2/menus', {
      params: { per_page: '100' },
    });
    const found = (menus ?? []).find((m) => m.slug === menu);
    if (!found) {
      throw new AdapterError(`wordpress: no menu named ${menu}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    return found;
  }

  /**
   * A menu's nodes, as CONTENT.
   *
   * A node is a PLACEMENT that may reference content — its identity is the
   * placement, not the page, which is what makes "the same page twice" a
   * non-question. Per-placement properties live here, which is where WordPress
   * already keeps them: two placements of one page can carry two different
   * labels, as `title` does below.
   *
   * `reference` is the content path, resolved so a caller never has to turn an
   * object_id into a path itself. The picker must take the stored value from
   * HERE and never from the browse location — a synthetic path that escaped into
   * stored data would look right in the editor and break on the public site.
   */
  async listPlacements({ menu, excluded, placementId }) {
    const term = await this.menuForView(menu);
    const items = await this.fetchJson('/wp/v2/menu-items', {
      params: {
        menus: String(term.id),
        per_page: '100',
        // An UNPUBLISHED menu item is WordPress's own "in the menu's definition
        // but not in the menu" — wp_get_nav_menu_items asks for published only,
        // and so does WPGraphQL. That is what the Excluded node holds.
        status: excluded ? 'draft' : 'publish',
        context: 'edit',
      },
    });

    const wantedParent = placementId ?? 0;
    const children = (items ?? [])
      .filter((item) => Number(item.parent ?? 0) === Number(wantedParent))
      .sort((a, b) => (a.menu_order ?? 0) - (b.menu_order ?? 0));

    // ONE request for every referenced page, rather than one per placement.
    const pageIds = [
      ...new Set(
        children
          .filter((item) => item.type === 'post_type')
          .map((item) => Number(item.object_id))
          .filter(Boolean),
      ),
    ];
    const pathById = new Map();
    if (pageIds.length) {
      const posts = await this.fetchJson(`/wp/v2/${this.postType}`, {
        params: {
          include: pageIds.join(','),
          per_page: String(pageIds.length),
          status: 'any',
          context: 'edit',
        },
      });
      for (const post of posts ?? []) {
        pathById.set(Number(post.id), await this.pathOfPost(post));
      }
    }

    const base = excluded
      ? `/${VIEW_PREFIX}/${menu}/${EXCLUDED_NODE}`
      : `/${VIEW_PREFIX}/${menu}`;

    const nodes = children.map((item) => ({
      id: String(item.id),
      path: `${base}/${item.id}`,
      // "link" is not a type, it is the ABSENCE of a reference.
      type: item.type === 'post_type' ? 'placement' : 'link',
      title: placementTitle(item),
      blocks: {},
      blocksLayout: { items: [] },
      fields: {
        reference: pathById.get(Number(item.object_id)) ?? null,
        url: item.url ?? null,
      },
      state: STATE_MAP[item.status] ?? item.status,
      _adapter: { raw: item },
    }));

    // The bucket is offered at the view's ROOT, so what was taken out of the
    // menu is discoverable in the menu rather than only through the picker.
    // Not selectable: it is a bucket, not content.
    if (!excluded && !placementId) {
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

  /**
   * Move a placement into or out of the Excluded node.
   *
   * Membership is a MOVE, which is why content.delete can mean "destroy this" in
   * every view. Here it is the menu item's own publish status — the page is never
   * touched either way.
   */
  async movePlacement(fromView, toView, args) {
    if (!fromView || !fromView.rest) {
      throw new AdapterError(
        `wordpress: ${args.path} is not something in a menu view`,
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    if (!toView || toView.menu !== fromView.menu) {
      throw new AdapterError(
        'wordpress: a menu placement can only move within its own menu; to ' +
          'put a page in a different menu, add it there and remove it here',
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    const placementId = Number(fromView.rest);
    const items = await this.menuItems(toView.menu);
    // What is under it goes with it, in or out of the menu: an entry whose
    // parent a visitor cannot see is drawn at the menu's top level.
    const moving = [placementId];
    for (const id of moving) {
      moving.push(
        ...items.filter((item) => Number(item.parent) === id).map((i) => i.id),
      );
    }
    const parent = toView.rest ? Number(toView.rest) : 0;
    if (moving.includes(parent)) {
      throw new AdapterError('Cannot move a menu entry inside itself', {
        code: 'INVALID_MOVE',
        status: 400,
      });
    }
    const status = toView.excluded ? 'draft' : 'publish';
    const last = Math.max(...items.map((item) => Number(item.menu_order)));
    for (const id of moving) {
      await this.fetchJson(`/wp/v2/menu-items/${id}`, {
        method: 'POST',
        body: {
          status,
          ...(id === placementId ? { parent, menu_order: last + 1 } : {}),
        },
      });
    }
    const base = toView.excluded
      ? `/${VIEW_PREFIX}/${toView.menu}/${EXCLUDED_NODE}`
      : `/${VIEW_PREFIX}/${toView.menu}`;
    return { path: `${base}/${placementId}`, id: String(placementId) };
  }

  /** One upload, as content. */
  mediaDocument(media, path) {
    const isImage = media.mime_type.startsWith('image/');
    const sizes = media.media_details?.sizes ?? {};
    return {
      id: String(media.id),
      path,
      type: media.type,
      title: media.title.raw ?? media.title.rendered,
      blocks: {},
      blocksLayout: { items: [] },
      // `url` is what the image widget reads back after an upload (see
      // assetToPlone); source_url is already absolute, which is the
      // requirement — an <img src> cannot resolve a CMS-relative path.
      fields: {
        link: media.source_url,
        url: media.source_url,
        // The name it was stored under, which WordPress makes unique.
        filename: media.source_url.split('/').pop(),
        contentType: media.mime_type,
        created: `${media.date_gmt}Z`,
        alt: media.alt_text,
        // Something small to know it by. A small image has no smaller size.
        preview: isImage
          ? (sizes.thumbnail?.source_url ?? media.source_url)
          : null,
        // WordPress's OWN sizes, in WordPress's terms, for whatever renders
        // this later. The frontend ships with this adapter, so it can read
        // them; nothing in the admin looks inside (it rewrites a relative
        // `download`, and every url here is already absolute).
        //
        // Not mapped onto Plone's scale names: that would put WordPress in
        // a shared helper and hand the frontend a dialect its backend does
        // not speak — the mistake the index vocabulary used to make.
        scales: Object.fromEntries(
          Object.entries(sizes).map(([name, size]) => [
            name,
            {
              source_url: size.source_url,
              width: size.width,
              height: size.height,
            },
          ]),
        ),
      },
      state: 'published',
      _adapter: { raw: media },
    };
  }

  /** The uploads, newest first, or those a search finds. */
  async listMedia({ query, contentType, start = 0, limit = 50 }) {
    const found = await this.fetchJson('/wp/v2/media', {
      params: {
        context: 'edit',
        per_page: String(limit),
        offset: String(start),
        orderby: 'date',
        order: 'desc',
        ...(query ? { search: query } : {}),
        ...(contentType ? { media_type: contentType } : {}),
      },
    });
    const total = this.lastTotal;
    return {
      items: found.map((media) =>
        this.mediaDocument(media, `${MEDIA_PATH}/${media.id}`),
      ),
      total,
    };
  }

  /** Everything in a menu, and everything taken out of it, in order. */
  async menuItems(menu) {
    const term = await this.menuForView(menu);
    const items = await this.fetchJson('/wp/v2/menu-items', {
      params: {
        menus: String(term.id),
        per_page: '100',
        status: 'publish,draft',
        context: 'edit',
      },
    });
    return items.sort((a, b) => a.menu_order - b.menu_order);
  }

  /** Move an entry among those beside it. The menu's order, not the pages'. */
  async orderPlacement(view, args) {
    const items = await this.menuItems(view.menu);
    const placement = items.find((item) => item.id === Number(view.rest));
    if (!placement) {
      throw new AdapterError(`wordpress: no menu entry at ${args.path}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    const beside = items.filter(
      (item) =>
        item.parent === placement.parent && item.status === placement.status,
    );
    const rest = beside.filter((item) => item !== placement);
    const index = resolveOrderPosition({
      targetIndex: args.targetIndex,
      delta: args.delta,
      from: beside.indexOf(placement),
      count: rest.length,
    });
    rest.splice(index, 0, placement);
    // The same positions, dealt out again: nothing outside this run moves.
    const positions = new Set(beside.map((item) => item.menu_order));
    const slots =
      positions.size === beside.length
        ? [...positions]
        : beside.map((_, i) => i + 1);
    for (const [i, item] of rest.entries()) {
      if (item.menu_order === slots[i]) continue;
      await this.fetchJson(`/wp/v2/menu-items/${item.id}`, {
        method: 'POST',
        body: { menu_order: slots[i] },
      });
    }
    return null;
  }

  /**
   * Add a placement to a menu.
   *
   * `data.reference` is a CONTENT path; the page itself is untouched. Appended
   * last, because a position the caller did not ask for is not ours to invent.
   */
  async addPlacement({ menu, placementId }, data) {
    const term = await this.menuForView(menu);
    const reference = data.reference ?? data.path;
    // A node with a URL and no reference is an EXTERNAL LINK — "link" is not a
    // type, it is the absence of a reference. WordPress calls it a `custom` menu
    // item, which is its own object holding a url and a label and pointing at no
    // post at all.
    const url = data.url ?? null;
    if (!reference && !url) {
      throw new AdapterError(
        'wordpress: a menu node needs either a reference to content or a url',
        { code: 'BAD_REQUEST', status: 400 },
      );
    }
    const pageId = reference ? await this.resolvePath(reference) : null;

    const existing = await this.menuItems(menu);
    const lastOrder = Math.max(0, ...existing.map((item) => item.menu_order));

    const created = await this.fetchJson('/wp/v2/menu-items', {
      method: 'POST',
      body: {
        menus: term.id,
        title: data.title ?? undefined,
        ...(reference
          ? {
              type: 'post_type',
              object: this.postType === 'pages' ? 'page' : this.postType,
              object_id: pageId,
            }
          : { type: 'custom', url }),
        parent: placementId ?? 0,
        menu_order: lastOrder + 1,
        status: 'publish',
      },
    });

    return {
      id: String(created.id),
      path: `/${VIEW_PREFIX}/${menu}/${created.id}`,
      type: reference ? 'placement' : 'link',
      title: placementTitle(created),
      blocks: {},
      blocksLayout: { items: [] },
      fields: { reference: reference ?? null, url: created.url ?? url },
      state: STATE_MAP[created.status] ?? created.status,
      _adapter: { raw: created },
    };
  }

  /**
   * A post's Polylang translation group, via the companion plugin.
   */
  async translationGroup(id) {
    try {
      const body = await this.fetchJson(`/hydra/v1/translations/${id}`);
      return body.items ?? [];
    } catch (err) {
      if (err?.status === 404 && /rest_no_route/.test(err?.message ?? '')) {
        throw new AdapterError(
          'wordpress: multilingual was enabled but Polylang or the Hydra ' +
            'Companion plugin is not installed, so WordPress has no ' +
            'translation group to report',
          { code: 'NOT_IMPLEMENTED', status: 501 },
        );
      }
      throw err;
    }
  }

  async whoami() {
    return this.dispatch('auth.whoami', {});
  }

  /**
   * WordPress's pre-publish panel, as data.
   */
  /** A page's fields and blocks, as WordPress is sent them. */
  async postBody(id, data) {
    const body = formFieldsToPost(data);
    if (data.blocks !== undefined) {
      const current = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
        params: { context: 'edit' },
      });
      const { legacy } = parseBlocks(current.content?.raw ?? '');
      const serialized = serializeBlocks(
        data.blocks,
        data.blocksLayout ?? { items: [] },
      );
      body.content = legacy ? `${serialized}\n${legacy}` : serialized;
    }
    return body;
  }

  /**
   * One write. WordPress has no transition call: state, schedule and
   * visibility are fields on the post, beside its title and content. Which is
   * the same reason its pre-publish panel exists — this IS the transition.
   */
  async saveWithTransition({ path, data, transition }) {
    const id = await this.resolvePath(path);
    const forms = await this.transitionForms(path);
    const form = this.offeredTransition(forms, transition.id);
    this.assertDeclared(transition.data, form.schema, transition.id);
    const asked = transition.data ?? {};
    // The edits it is saved with may have set the same thing, so an answer left
    // as it was offered is not one.
    const changed = (name) =>
      asked[name] !== undefined &&
      JSON.stringify(asked[name]) !== JSON.stringify(form.data[name]);

    const body = await this.postBody(id, data);
    if (transition.id !== 'update') {
      body.status = transition.id;
    }
    if (asked.date && changed('date')) body.date = asked.date;
    if (asked.slug && changed('slug')) body.slug = asked.slug;
    for (const [name, { taxonomy }] of Object.entries(form.schema.properties)) {
      if (taxonomy && changed(name)) body[name] = asked[name].map(Number);
    }
    // An empty password is sent too: clearing it is how you make a protected
    // post public again.
    if (changed('visibility') || changed('password')) {
      const { visibility, password } = { ...form.data, ...asked };
      body.password = visibility === 'password' ? password : '';
    }

    const saved = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
      method: 'POST',
      body,
    });
    // The session has to follow a page that moved.
    if (!body.slug) return null;
    return { redirect: await this.pathOfPost(saved) };
  }

  /** This site's statuses, a plugin's among them, by slug. */
  async statuses() {
    return this.cachedRead('statuses', () =>
      this.fetchJson('/wp/v2/statuses', {
        // A visitor may not ask for more than the public ones.
        params: this.authenticated ? { context: 'edit' } : {},
      }),
    );
  }

  /**
   * The statuses this person can put a page in. WordPress has no workflow to
   * ask: any status can follow any other, and what limits it is the right to
   * publish, which it answers for each page.
   */
  async statusesFor(post) {
    const mayPublish = this.mayPublish(post);
    return Object.values(await this.statuses()).filter(
      (status) =>
        status.slug !== post.status &&
        // Publishing with a date to come is how a page is scheduled.
        status.slug !== 'future' &&
        isAboutPages(status) &&
        (mayPublish || !(status.public || status.private)),
    );
  }

  /**
   * WordPress answers "may this user publish this post" per object, in the
   * edit-context response: the presence of wp:action-publish IS the answer. A
   * Contributor holds edit_posts without publish_posts.
   */
  mayPublish(post) {
    return Boolean(post._links?.['https://api.w.org/action-publish']);
  }

  /** The hundred terms used most, and any other of these the post has. */
  async termsFor(base, ids) {
    const read = (params) =>
      this.fetchJson(`/wp/v2/${base}`, {
        params: { per_page: '100', _fields: 'id,name', ...params },
      });
    const most = await this.cachedRead(`terms:${base}`, () =>
      read({ orderby: 'count', order: 'desc' }),
    );
    const others = ids.filter((id) => !most.some((term) => term.id === id));
    if (!others.length) return most;
    return [...most, ...(await read({ include: others.join(',') }))];
  }

  /**
   * A field per taxonomy this post type has: its tags and categories, and
   * whatever a plugin registers. Pages have none unless the site gives them one.
   */
  async termFields(post) {
    const taxonomies = await this.cachedMeta('taxonomies', () =>
      this.fetchJson('/wp/v2/taxonomies'),
    );
    const properties = {};
    const data = {};
    for (const { name, types, rest_base: base } of Object.values(taxonomies)) {
      if (!types.includes(post.type) || post[base] === undefined) continue;
      const terms = await this.termsFor(base, post[base]);
      properties[base] = {
        title: name,
        type: 'array',
        choices: terms.map(({ id, name: term }) => [String(id), term]),
        taxonomy: true,
      };
      data[base] = post[base].map(String);
    }
    return { properties, data };
  }

  async transitionForms(path) {
    const id = await this.resolvePath(path);
    const post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
      params: { context: 'edit' },
    });

    // This is WordPress's pre-publish panel, as data. It was never a
    // special case worth hardcoding in the admin — it is just what this
    // CMS asks for when you publish, the way Plone asks for effective and
    // expiration dates.
    const fields = {
      date: {
        title: 'Publish',
        description:
          'Leave empty to publish immediately. A future date schedules it — the post stays invisible until then.',
        type: 'string',
        widget: 'datetime',
      },
      visibility: {
        title: 'Visibility',
        description:
          'Password-protected is visible to anyone who has the password.',
        type: 'string',
        choices: [
          ['public', 'Public'],
          ['password', 'Password protected'],
        ],
      },
      password: {
        title: 'Password',
        description: 'Used only when visibility is password-protected.',
        type: 'string',
      },
      slug: {
        title: 'URL slug',
        description: 'The last part of this post\u2019s address.',
        type: 'string',
        onePage: true,
      },
    };
    const terms = await this.termFields(post);
    const current = {
      date: post.status === 'future' ? post.date : '',
      visibility: post.password ? 'password' : 'public',
      password: post.password ?? '',
      slug: post.slug,
      ...terms.data,
    };
    const form = (properties, data) => {
      const names = Object.keys(properties);
      return {
        schema: {
          fieldsets: names.length
            ? [{ id: 'default', title: 'Default', fields: names }]
            : [],
          properties,
          required: [],
        },
        data: Object.fromEntries(names.map((name) => [name, data[name]])),
      };
    };

    const forms = {};
    for (const status of await this.statusesFor(post)) {
      // Only becoming visible asks anything. Taking it away from an audience
      // has nothing to configure.
      forms[status.slug] = form(
        status.public ? { ...fields, ...terms.properties } : {},
        current,
      );
    }

    // Staying as it is. Published, or about to be, that has a date and an
    // audience.
    const { slug } = fields;
    const reaches = ['publish', 'future'].includes(post.status);
    forms.update = form(
      reaches
        ? {
            ...fields,
            ...terms.properties,
            date: {
              ...fields.date,
              description: 'A future date takes it off the site until then.',
            },
          }
        : { slug, ...terms.properties },
      { ...current, date: post.date },
    );
    return forms;
  }

  async dispatch(intent, args) {
    return this.dispatchWithInvalidation(intent, args, () =>
      this.withAuthRetry(() => this.dispatchOnce(intent, args)),
    );
  }

  /**
   * How this adapter proves who it is, wherever it makes a request.
   *
   * Centralised because it was not: requestJson learned to send the
   * application password while asset.upload — a hand-built fetch with its own
   * headers — kept sending only a nonce. Uploads then went out anonymous and
   * came back 401, which surfaced as an image that never rendered rather than
   * as an auth failure.
   */
  /**
   * Is this adapter holding a credential?
   *
   * `status=any` and `context=edit` are the two parameters WordPress refuses
   * to an anonymous caller — measured: `status=any` answers
   * 400 "Status is forbidden", and `context=edit` demands a session. The
   * adapter sent both unconditionally, so a frontend reading its CMS with no
   * credential — which is every PUBLIC page view — could not resolve a path at
   * all, let alone read one. publicRead.js in this package says the same thing
   * in its header and was written for frontends doing it by hand; the adapter
   * never offered the mode.
   *
   * A visitor therefore asks for neither, which also means the right answer to
   * "is this draft readable": no, because `status` defaults to publish.
   */
  get authenticated() {
    return Boolean(this.credentials || this.nonce);
  }

  /** The read parameters only a credentialled caller may send. */
  get editorReadParams() {
    return this.authenticated ? { status: 'any', context: 'edit' } : {};
  }

  authHeaders() {
    return {
      ...(this.nonce ? { 'X-WP-Nonce': this.nonce } : {}),
      ...(this.credentials ? { Authorization: this.basicAuth() } : {}),
    };
  }

  /** Basic auth from an application password. */
  basicAuth() {
    const { username, appPassword } = this.credentials;
    // Application passwords are issued with spaces for readability; WordPress
    // accepts them either way, but stripping keeps the header canonical.
    const raw = `${username}:${String(appPassword).replace(/\s+/g, '')}`;
    const bytes = new TextEncoder().encode(raw);
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return `Basic ${btoa(binary)}`;
  }

  /**
   * A batch WordPress can promise, or none at all.
   *
   * /batch/v1 (core, 5.6+) takes up to 25 requests per call, and its
   * `require-all-or-none` validation pre-flights every one and applies nothing if
   * any would fail. That is exactly `atomic`, which the emulated floor cannot
   * offer — so this is where the capability earns its name.
   *
   * It is NOT used for ordinary batches, and that is deliberate: with default
   * validation WordPress attempts every request even after one fails, so a
   * grouped non-atomic batch could not keep the floor's promise that nothing
   * after the failure ran. A caller who did not ask for atomicity gets the
   * sequential floor, whose semantics are exact.
   *
   * Only all-`content.update` batches are grouped. A create's id is not known
   * until it returns, and an upload is multipart — batching those would need the
   * responses of earlier requests, which one call cannot provide. Anything mixed
   * goes to the floor rather than being half-grouped.
   */
  async applyBatch(args = {}) {
    const operations = args.operations ?? [];
    const groupable =
      args.atomic &&
      operations.length > 0 &&
      operations.every((op) => op?.intent === 'content.update');
    if (!groupable) return super.applyBatch(args);

    // Preparation is reads, so it may run concurrently: resolve each path, and
    // fetch current content only where blocks are being written (content.update
    // preserves legacy markup alongside them).
    const requests = await Promise.all(
      operations.map(async ({ args: opArgs }) => {
        const id = await this.resolvePath(opArgs.path);
        const body = await this.postBody(id, opArgs.data);
        return { method: 'POST', path: `/wp/v2/${this.postType}/${id}`, body };
      }),
    );

    // Chunked at 25, the endpoint's own limit. More than one chunk means the
    // all-or-none promise holds WITHIN each chunk and not across them, so that is
    // said out loud rather than left for a caller to discover.
    if (requests.length > 25) {
      throw new AdapterError(
        `WordPress applies at most 25 requests atomically (asked for ` +
          `${requests.length}). Split the batch, or drop atomic and handle ` +
          `failedIndex.`,
        { code: 'BATCH_TOO_LARGE', status: 400 },
      );
    }

    const answer = await this.fetchJson('/batch/v1', {
      method: 'POST',
      body: { validation: 'require-all-or-none', requests },
    });
    const failed = (answer?.responses ?? []).findIndex(
      (r) => r && r.status >= 400,
    );
    if (answer?.failed || failed !== -1) {
      const error = new AdapterError(
        `WordPress applied none of the ${requests.length} operations: ` +
          `pre-flight rejected operation ${failed === -1 ? '(unknown)' : failed}`,
        { code: 'BATCH_REJECTED', status: 400 },
      );
      error.failedIndex = failed === -1 ? undefined : failed;
      error.applied = 0;
      throw error;
    }
    return { results: (answer?.responses ?? []).map(() => null) };
  }

  /**
   * Signing out has to drop the NONCE as well as the credential.
   *
   * BaseAdapter.logout clears authToken, credentials and csrfToken — enough for a
   * bearer-token CMS, where forgetting the token is the whole of it. WordPress
   * authenticates a session with a cookie plus this nonce, and every request
   * sends `X-WP-Nonce: this.nonce`, so a logout that left it set kept presenting
   * a working session: whoami still answered as the signed-in user afterwards.
   *
   * That is the shared-machine case the contract warns about — the admin looks
   * signed out while the credential that reaches content still works — and it was
   * failing in CI unseen, because the contract step piped vitest through tee and
   * reported tee's exit status.
   */
  async logout() {
    await super.logout();
    this.nonce = null;
  }

  async dispatchOnce(intent, args) {
    switch (intent) {
      case 'content.get': {
        const id = await this.resolvePath(args.path);
        const post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          params: this.editorReadParams,
        });
        return this.withContext(
          this.toDocument(post, args.path),
          args.path,
          args.expand,
        );
      }

      case 'content.update': {
        const mediaId = mediaIdOf(args.path);
        if (mediaId) {
          const { title, alt } = args.data;
          await this.fetchJson(`/wp/v2/media/${mediaId}`, {
            method: 'POST',
            body: {
              ...(title !== undefined ? { title } : {}),
              ...(alt !== undefined ? { alt_text: alt } : {}),
            },
          });
          return null;
        }

        const placement = parseViewPath(args.path);
        if (placement) {
          // Its label. The page it is for keeps its own title.
          await this.fetchJson(`/wp/v2/menu-items/${Number(placement.rest)}`, {
            method: 'POST',
            body: { title: args.data.title },
          });
          return null;
        }

        if (args.transition) return this.saveWithTransition(args);

        const id = await this.resolvePath(args.path);
        const body = await this.postBody(id, args.data);
        await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          method: 'POST',
          body,
        });
        return null;
      }

      case 'content.create': {
        const intoView = parseViewPath(args.parentPath);
        if (intoView) {
          return this.addPlacement(
            { menu: intoView.menu, placementId: intoView.rest ? Number(intoView.rest) : null },
            args.data ?? {},
          );
        }

        const parentId =
          args.parentPath === '/' ? 0 : await this.resolvePath(args.parentPath);
        const post = await this.fetchJson(`/wp/v2/${this.postType}`, {
          method: 'POST',
          body: {
            ...formFieldsToPost(args.data),
            // Explicit: a draft would otherwise have no slug at all, and the
            // document would not be addressable by path until published. The
            // id the caller asked for comes before the title: an importer
            // recreating a tree addresses the document by it next.
            slug: args.data.slug ?? args.data.id ?? slugify(args.data.title),
            status: 'draft',
            parent: parentId,
            content: serializeBlocks(
              args.data.blocks ?? {},
              args.data.blocksLayout ?? { items: [] },
            ),
          },
        });
        if (!post.slug) {
          throw new AdapterError(
            `WordPress created post ${post.id} with no slug; it has no addressable path`,
            { code: 'NO_SLUG' },
          );
        }
        const parentSegments =
          args.parentPath === '/'
            ? []
            : args.parentPath.split('/').filter(Boolean);
        return this.toDocument(post, this.pathFor(post, parentSegments));
      }

      case 'content.delete': {
        const mediaId = mediaIdOf(args.path);
        if (mediaId) {
          // WordPress has no trash for uploads, and refuses without `force`.
          await this.fetchJson(`/wp/v2/media/${mediaId}`, {
            method: 'DELETE',
            params: { force: 'true' },
          });
          return null;
        }

        const placement = parseViewPath(args.path);
        if (placement) {
          const placementId = placement.rest ? Number(placement.rest) : null;
          if (!placementId) {
            throw new AdapterError(
              `wordpress: ${args.path} is a view, not something in it`,
              { code: 'BAD_REQUEST', status: 400 },
            );
          }
          // UNLINK, never delete. Removing a page from a menu must leave the page
          // alone — that is the whole difference between tidying a menu and
          // losing a page, and it is what `remove: 'unlink'` means on the view.
          await this.fetchJson(`/wp/v2/menu-items/${placementId}`, {
            method: 'DELETE',
            params: { force: 'true' },
          });
          return null;
        }

        const id = await this.resolvePath(args.path);
        await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          method: 'DELETE',
          params: { force: 'true' },
        });
        // Same reasoning as content.move: the deleted post and anything under
        // it are stale, nothing else is.
        for (const cached of [...this.pathCache.keys()]) {
          if (cached === args.path || cached.startsWith(`${args.path}/`)) {
            this.pathCache.delete(cached);
          }
        }
        this.ancestorCache.delete(id);
        return null;
      }

      case 'state.get': {
        if (args.path === '/' && !(await this.hasFrontPage())) {
          // Nothing to edit or publish, but the pages are listed under it.
          return {
            state: null,
            transitions: [],
            effective: {
              canEdit: false,
              canPublish: false,
              canDelete: false,
              canShare: false,
              canComment: false,
            },
            shareEntries: null,
            actions: [
              { id: 'folderContents', title: 'Contents', category: 'object' },
              ...this.ownScreens(),
            ],
          };
        }

        const id = await this.resolvePath(args.path);
        const post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          params: { context: 'edit' },
        });
        const status = (await this.statuses())[post.status];
        return {
          state: {
            name: STATE_MAP[post.status] ?? post.status,
            label: status.name,
            description: whoSees(status),
          },
          transitions: (await this.statusesFor(post)).map((to) => ({
            id: to.slug,
            label: `Change to ${to.name}`,
            description: whoSees(to),
            targetState: STATE_MAP[to.slug] ?? to.slug,
          })),
          effective: {
            canEdit: true,
            canPublish: this.mayPublish(post),
            canDelete: true,
            canShare: false,
            canComment: post.comment_status === 'open',
          },
          // Vanilla WordPress has no per-post grants; the sharing half of the
          // panel hides on this rather than showing an empty list.
          shareEntries: null,

          // Screens WordPress would rather show itself.
          //
          // These are not reimplementations waiting to be written: wp-admin
          // already has a settings page and an editor, and the user is
          // logged into it in their own browser. Delegating means no second
          // login and no second implementation.
          //
          // All open in a new window. wp-admin sends
          // X-Frame-Options: SAMEORIGIN, and a Hydra admin is never on the
          // CMS's origin, so an inline frame would come back blank with
          // nothing to tell the user.
          actions: [
            {
              id: 'wp-edit-native',
              title: 'Edit in WordPress',
              url: `${this.cmsBaseUrl}/wp-admin/post.php?post=${id}&action=edit`,
              category: 'object',
              target: 'window',
            },
            ...this.ownScreens(),
          ],
        };
      }

      case 'state.getForms':
        return this.transitionForms(args.path);

      case 'state.transition':
        return this.saveWithTransition({
          path: args.path,
          data: {},
          transition: args,
        });

      case 'auth.logout':
        return this.logout();

      // The ways in, beside the credential this adapter already holds.
      //
      // WordPress authenticates this adapter with an application password, and
      // core exposes no list of login providers over the REST API.
      // An empty list is the real answer, not a gap: the admin renders no
      // extra buttons and shows its form, which is exactly right. It is
      // answered rather than left unimplemented because the admin asks every
      // adapter the same question, and an adapter that cannot be asked sends
      // it back to guessing.
      case 'auth.loginOptions':
        return { options: [] };

      case 'auth.loginWithOption':
        throw new AdapterError(
          `This site offers no sign-in option '${args.id}'`,
          { code: 'NOT_FOUND', status: 404 },
        );

      case 'auth.whoami': {
        const me = await this.fetchJson('/wp/v2/users/me', {
          params: { context: 'edit' },
        });
        return {
          id: String(me.id),
          // The LOGIN, which is what a lock names its holder by. The slug is
          // the login made fit for an address: not the same for Jane.Smith.
          username: me.username,
          fullname: me.name,
          email: me.email,
          roles: me.roles ?? [],
        };
      }

      case 'reference.dependents': {
        // WordPress indexes no back-references, but it does not need to: our
        // blocks ride inside post_content as a comment, and REST `search` is a
        // LIKE over post_content — so the server does the scanning. Same shape
        // as Drupal's CONTAINS filter, and the same re-check afterwards.
        //
        // resolvePath first, so a path that does not exist is NOT_FOUND rather
        // than an empty list: "nothing links to it" must not be the answer to a
        // typo, which is the one answer a delete dialog must never give.
        const mediaId = mediaIdOf(args.path);
        const id = mediaId ?? (await this.resolvePath(args.path));
        const self = await this.fetchJson(
          `/wp/v2/${mediaId ? 'media' : this.postType}/${id}`,
          { params: { context: 'edit' } },
        );
        // An upload is used by its file's address, whatever the site's own is.
        // A page by both encodings a link here can carry: the path an author
        // picks, and the ?page_id= form that survives a slug change.
        const needles = mediaId
          ? [new URL(self.source_url).pathname]
          : [await this.pathOfPost(self), `?page_id=${id}`];

        const byId = new Map();
        for (const needle of needles) {
          const found = await this.fetchJson(`/wp/v2/${this.postType}`, {
            params: {
              search: needle,
              status: 'any',
              context: 'edit',
              per_page: '100',
            },
          });
          for (const candidate of found ?? []) {
            if (candidate.id === id) continue;
            // `search` is a substring match, so /about also matches /about-us,
            // and /news matches /news/first-post — which would make a link to a
            // CHILD look like a link to its parent and teach editors to dismiss
            // the warning. Re-check with a boundary that excludes a path
            // separator too, without knowing any block's shape.
            const content = candidate.content?.raw ?? '';
            const bounded = new RegExp(
              `${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w\\-/])`,
            );
            if (!bounded.test(content)) continue;
            byId.set(candidate.id, {
              id: String(candidate.id),
              path: await this.pathOfPost(candidate),
              title: candidate.title?.raw ?? candidate.title?.rendered ?? '',
            });
          }
        }
        return { references: [...byId.values()] };
      }

      case 'search': {
        if (args.path === MEDIA_PATH) return this.listMedia(args);

        // Scoped, when a scope was asked for. This ignored `args.path`
        // altogether, so the contents view's filter box — which filters the
        // folder it is listing — answered with matches from anywhere on the
        // site, and the listing stopped being a listing of that folder.
        //
        // `?parent=` is WordPress's own answer for one level down. A deeper
        // scope has no query of its own here, so the matches are kept by their
        // path: the result set is a page of search hits, not a crawl.
        const scopeId =
          args.path && args.depth === 1
            ? await this.resolvePath(String(args.path)).catch(() => null)
            : null;
        if (args.path && args.depth === 1 && scopeId === null) {
          return { items: [], total: 0 };
        }
        const posts = await this.fetchJson(`/wp/v2/${this.postType}`, {
          params: {
            search: args.query ?? '',
            status: 'any',
            context: 'edit',
            per_page: String(args.limit ?? 25),
            ...(scopeId !== null ? { parent: String(scopeId) } : {}),
          },
        });
        const total = this.lastTotal;
        const items = [];
        for (const post of posts) {
          const path = await this.pathOfPost(post);
          if (args.path && args.depth !== 1 && !path.startsWith(`${args.path}/`)) {
            continue;
          }
          items.push(this.toDocument(post, path));
        }
        return { items, total: args.path ? items.length : total };
      }

      case 'tree.list': {
        if (args.parent === MEDIA_PATH) return this.listMedia({});

        const view = parseViewPath(args.parent);
        if (view) {
          return this.listPlacements({
            menu: view.menu,
            excluded: view.excluded,
            placementId: view.rest ? Number(view.rest) : null,
          });
        }

        const parentId =
          args.parent === '/' ? 0 : await this.resolvePath(args.parent);
        const posts = await this.fetchJson(`/wp/v2/${this.postType}`, {
          params: {
            parent: String(parentId),
            ...this.editorReadParams,
            per_page: '100',
            // menu_order is the folder's OWN order — without it the ordering
            // set by content.order is invisible. An explicit sort replaces it,
            // named as an index the admin uses and mapped to WordPress's own
            // orderby; WordPress can do this itself, so unlike Drupal's
            // menu-derived tree there is nothing to sort client-side.
            orderby: args.sortOn ? orderByFor(args.sortOn) : 'menu_order',
            order: String(args.sortOrder ?? '').startsWith('desc')
              ? 'desc'
              : 'asc',
          },
        });
        const parentSegments =
          args.parent === '/' ? [] : args.parent.split('/').filter(Boolean);
        return {
          items: posts.map((p) => this.toDocument(p, this.pathFor(p, parentSegments))),
          total: this.lastTotal,
        };
      }

      case 'breadcrumbs.get': {
        const id = await this.resolvePath(args.path);
        const post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          params: { context: 'edit' },
        });
        // Canonical breadcrumbs are the ancestors below the root, root-first,
        // including the document itself — matching the Plone adapter.
        //
        // The walk up already fetched every ancestor, so build the documents
        // from what it returns. This used to re-resolve and re-fetch each
        // ancestor path the walk had just visited: two extra round trips per
        // level, at ~1.1s each, for posts already in hand.
        const chain = await this.ancestorChain(post);
        const items = chain.map((entry) =>
          this.toDocument(entry.post, entry.path),
        );
        items.push(this.toDocument(post, args.path));
        return { items };
      }

      case 'content.lock':
      case 'content.unlock': {
        const id = await this.resolvePath(args.path);
        const taking = intent === 'content.lock';
        try {
          return await this.fetchJson(`/hydra/v1/lock/${id}`, {
            method: taking ? 'POST' : 'DELETE',
            body: taking && args.force ? { force: true } : undefined,
          });
        } catch (err) {
          // Distinguish "the plugin is not there" from "the post is not there".
          // Both arrive as 404, and the first is a deployment mistake that would
          // otherwise read as a missing document.
          if (err?.status === 404 && /rest_no_route/.test(err?.message ?? '')) {
            throw new AdapterError(
              'wordpress: locking was enabled but the Hydra Companion plugin ' +
                'is not installed, so WordPress exposes no lock over REST',
              { code: 'NOT_IMPLEMENTED', status: 501 },
            );
          }
          throw err;
        }
      }

      case 'translations.get': {
        const id = await this.resolvePath(args.path);
        const items = await this.translationGroup(id);
        return { items: items.map(({ language, path }) => ({ language, path })) };
      }

      case 'translations.locate': {
        // Where the CMS says the translation belongs, which is not a guess the
        // caller should make. Polylang has no per-language folder — one post per
        // language, related — so there is no /de/ branch to nest under, and the
        // answer is beside the translation of this document's PARENT where one
        // exists.
        const id = await this.resolvePath(args.path);
        const post = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          params: { context: 'edit' },
        });
        const parentId = Number(post.parent ?? 0);
        if (!parentId) return { path: '/' };

        const siblings = await this.translationGroup(parentId);
        const translated = siblings.find((t) => t.language === args.language);
        // No translated parent yet: the root, rather than nesting the
        // translation under a parent in the wrong language.
        return { path: translated?.path || '/' };
      }

      case 'translations.create': {
        const sourceId = await this.resolvePath(args.sourcePath);
        const created = await this.dispatch('content.create', {
          parentPath: args.parentPath,
          data: args.data,
        });
        // LINKING is the whole point. Without it this is a loose page that merely
        // looks like a translation, which is exactly the failure the contract
        // warns about — the editor finds out after typing a page.
        await this.fetchJson(`/hydra/v1/translations/${sourceId}/link`, {
          method: 'POST',
          body: { language: args.language, target_id: Number(created.id) },
        });
        return created;
      }

      case 'navigation.get': {
        // A VISITOR reads this too — it is the public site's menu — so the
        // editor-only parameters come off for an anonymous caller, which also
        // keeps unpublished pages out of a visitor's navigation.
        const posts = await this.fetchJson(`/wp/v2/${this.postType}`, {
          params: { parent: '0', ...this.editorReadParams, per_page: '100' },
        });
        // Sorted HERE, by menu_order then title, rather than asking WordPress for
        // orderby=menu_order. The ordering itself is the point: menu_order is
        // what content.order writes. But asking the REST API to do it broke the
        // journey's link picker, reproducibly. Title breaks the tie, because
        // every page starts at menu_order 0.
        posts.sort(
          (a, b) =>
            (a.menu_order ?? 0) - (b.menu_order ?? 0) ||
            String(a.title?.rendered ?? a.title?.raw ?? '').localeCompare(
              String(b.title?.rendered ?? b.title?.raw ?? ''),
            ),
        );
        return {
          // THE PAGE TREE — the main hierarchy.
          //
          // Drupal's navigation.get reads menu links because its nodes are FLAT, so
          // a menu is its only hierarchy. WordPress pages form a tree, and that
          // tree is what its navigation is built from (wp_list_pages, the page-list
          // block, a theme with no menu assigned).
          //
          // A curated nav MENU is a separate view over the same content, not this.
          items: posts.map((post) => this.toDocument(post, `/${post.slug}`)),
        };
      }

      case 'vocabulary.get': {
        const params = {
          per_page: String(args.limit ?? 25),
          // WordPress filters terms server-side; pulling 10k back to filter
          // here would make type-ahead unusable.
          ...(args.title ? { search: args.title } : {}),
        };
        const terms = await this.fetchJson(
          `/wp/v2/${encodeURIComponent(args.name)}`,
          { params },
        );
        return {
          items: terms.map((t) => ({ token: t.slug, title: t.name })),
          total: this.lastTotal,
        };
      }

      case 'types.getSchema': {
        // The type endpoint describes the post type, not its fields; the field
        // schema comes from an OPTIONS request on the collection.
        const type = await this.cachedMeta(`type:${args.type}`, () =>
          this.fetchJson(`/wp/v2/types/${args.type}`),
        );
        // Cached like the type itself: the field schema is a property of the
        // SITE. The edit form asks for it on every mount, and this was the one
        // call issued twice in a single picker interaction.
        const described = await this.cachedMeta(
          `schema:${type.rest_base}`,
          async () => {
            const res = await fetch(this.url(`/wp/v2/${type.rest_base}`), {
              method: 'OPTIONS',
              // With an explicit nonce we must NOT also send cookies: a
              // wildcard Access-Control-Allow-Origin makes the browser reject
              // a credentialled cross-origin request outright, surfacing only
              // as "Failed to fetch". Same bug the Plone and Drupal adapters
              // had.
              credentials: this.nonce || this.credentials ? 'omit' : 'include',
              headers: this.authHeaders(),
            });
            return res.json();
          },
        );

        // The fields this adapter loads and saves (FORM_FIELDS), where this post
        // type has them. Its POST endpoint's args say whether it does.
        const readShape = described.schema?.properties ?? {};
        const writable =
          described.endpoints?.find((e) => (e.methods ?? []).includes('POST'))
            ?.args ?? {};

        const properties = Object.fromEntries(
          Object.entries(FORM_FIELDS)
            .filter(([, { arg }]) => arg in writable)
            .map(([name, { arg, title, widget }]) => [
              name,
              {
                title,
                description: readShape[arg].description,
                type: 'string',
                ...(widget ? { widget } : {}),
              },
            ]),
        );
        // The blocks fields are part of the schema even though WordPress has
        // no idea they exist: this adapter stores them in post_content (see
        // serializeBlocks) and content.get returns them, so they are as
        // writable as any other field.
        //
        // Declaring them is not cosmetic. The admin decides whether a type can
        // be edited VISUALLY by looking for a property whose name ends in
        // "blocks"; finding none, it drops out of visual mode, unmounts the
        // preview iframe and re-initialises the sidebar as a plain field form.
        // Because the schema arrives after the content it depends on, that
        // happened seconds into the session — tearing down an open object
        // browser mid-navigation, whose listing then arrived to a component
        // that no longer existed.
        const withBlocks = {
          ...properties,
          blocks: { title: 'Blocks', type: 'object' },
          blocks_layout: { title: 'Blocks layout', type: 'object' },
        };
        return {
          properties: withBlocks,
          fieldsets: [
            {
              id: 'default',
              title: 'Default',
              fields: Object.keys(properties),
            },
            // Where the form knows to take them out: the canvas edits these.
            {
              id: 'layout',
              title: 'Layout',
              fields: ['blocks', 'blocks_layout'],
            },
          ],
          required: Object.entries(FORM_FIELDS)
            .filter(([, { arg }]) => writable[arg]?.required === true)
            .map(([name]) => name),
        };
      }

      case 'asset.upload': {
        const binary = Uint8Array.from(atob(args.data), (c) => c.charCodeAt(0));
        const res = await fetch(this.url('/wp/v2/media'), {
          method: 'POST',
          // With an explicit nonce we must NOT also send cookies: a wildcard
      // Access-Control-Allow-Origin makes the browser reject a credentialled
      // cross-origin request outright, surfacing only as "Failed to fetch".
      // Same bug the Plone and Drupal adapters had.
      credentials: this.nonce || this.credentials ? 'omit' : 'include',
          headers: {
            ...this.authHeaders(),
            'Content-Type': args.contentType,
            'Content-Disposition': `attachment; filename="${args.filename}"`,
          },
          body: binary,
        });
        if (!res.ok) {
          // Say what the CMS said. A status on its own is unactionable: this
          // one surfaced as a bare "Upload failed: 500" and cost several runs
          // of guessing, while WordPress had a reason it was willing to give.
          const detail = await res.text().catch(() => '');
          throw new AdapterError(
            `Upload failed: ${res.status}${detail ? ` — ${detail.slice(0, 400)}` : ''}`,
            { code: 'UPLOAD_FAILED', status: res.status, data: detail },
          );
        }
        const media = await res.json();
        return this.mediaDocument(media, `/${media.slug}`);
      }

      case 'asset.imageUrl': {
        // Callers address assets by path, like any other document. WordPress
        // media is flat, so the path is just the attachment slug.
        const slug = (args.path ?? '').replace(/^\//, '');
        const matches = await this.fetchJson('/wp/v2/media', {
          params: { slug, context: 'edit' },
        });
        const media = matches?.[0];
        if (!media) {
          throw new AdapterError(`No media at ${args.path}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        // WordPress only generates a named size when the original is larger
        // than it, so a small image legitimately has none. The original is
        // always a valid rendition, so fall back to it rather than failing a
        // request the CMS can actually satisfy.
        const sizes = media.media_details?.sizes ?? {};
        const size = sizes[args.scale] ?? sizes.full;
        if (size?.source_url) return size.source_url;
        if (media.source_url) return media.source_url;
        throw new AdapterError(
          `Media ${media.id} has no retrievable image URL`,
          { code: 'NOT_FOUND', status: 404 },
        );
      }

      case 'content.move': {
        const fromView = parseViewPath(args.path);
        const toView = parseViewPath(args.targetParentPath);
        if (fromView || toView) {
          return this.movePlacement(fromView, toView, args);
        }

        if (
          args.targetParentPath === args.path ||
          args.targetParentPath.startsWith(`${args.path}/`)
        ) {
          throw new AdapterError('Cannot move a document inside itself', {
            code: 'INVALID_MOVE',
            status: 400,
          });
        }
        const id = await this.resolvePath(args.path);
        const parentId =
          args.targetParentPath === '/'
            ? 0
            : await this.resolvePath(args.targetParentPath);

        // A WordPress page's location IS its parent pointer, so descendants
        // follow for free — their own parent pointers are untouched and the
        // path is derived from the chain. The post id never changes, which is
        // what keeps stored links resolving.
        const moved = await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
          method: 'POST',
          body: { parent: parentId },
          params: { context: 'edit' },
        });

        // Only the moved subtree is wrong — invalidate exactly that.
        //
        // Clearing both maps wholesale was correct but ruinously broad: every
        // later lookup re-walked the tree at a full request per hop, and with
        // ~1.1s per request under PHP-WASM it put every move test within a few
        // seconds of the 30s limit, so whichever landed worst failed.
        //
        // A move re-parents ONE post. Paths at or under its old location are
        // stale; every other cached path still holds. In the ancestor map,
        // which is id -> {slug, parent}, only the moved post's own entry
        // changes — its descendants still have the same parent, namely it.
        for (const cached of [...this.pathCache.keys()]) {
          if (cached === args.path || cached.startsWith(`${args.path}/`)) {
            this.pathCache.delete(cached);
          }
        }
        this.ancestorCache.delete(id);

        const segments = args.path.split('/').filter(Boolean);
        const slug = segments[segments.length - 1];
        const destPath =
          args.targetParentPath === '/'
            ? `/${slug}`
            : `${args.targetParentPath}/${slug}`;

        // Built from the response we already have, not re-fetched by path.
        // content.get here would resolve destPath a segment at a time, fetch
        // the post again and re-walk its ancestors — around five requests to
        // rediscover what the write just returned. At ~1.1s each that was most
        // of the cost of a move.
        this.pathCache.set(destPath, id);
        return this.toDocument(moved, destPath);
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
        // WordPress has no duplicate route in the REST API — the "Duplicate
        // Post" everyone knows is a plugin — so the copy is a create carrying
        // the original's title and body. WordPress assigns the slug and
        // deduplicates it itself (first-post-2), which is why the path comes
        // back from the create rather than being predicted here.
        const source = await this.dispatchOnce('content.get', {
          path: args.path,
        });
        return this.dispatchOnce('content.create', {
          parentPath: args.targetParentPath,
          data: {
            type: source.type,
            title: source.title,
            blocks: source.blocks,
            blocksLayout: source.blocksLayout,
          },
        });
      }

      case 'content.sort': {
        // Persistent: the children are read in the order asked for and their
        // menu_order rewritten, so a later listing with no sort returns them
        // this way. That is what the contents view's sort means — a CMS that
        // only sorted the response would forget it on the next read.
        const children = await this.dispatchOnce('tree.list', {
          parent: args.path,
          sortOn: args.sortOn,
          sortOrder: args.sortOrder,
        });
        for (const [index, child] of children.items.entries()) {
          await this.dispatchOnce('content.order', {
            path: child.path,
            targetIndex: index,
          });
        }
        return null;
      }

      case 'content.order': {
        const placement = parseViewPath(args.path);
        if (placement) return this.orderPlacement(placement, args);

        const id = await this.resolvePath(args.path);

        // resolvePath cached this post's parent on the way past, so the
        // separate fetch it used to do is redundant. The post itself is one of
        // the siblings fetched below.
        //
        // `?? 0` was WRONG here: a cold ancestorCache — which is what resolvePath
        // leaves when it answers from pathCache alone, as it does for any path
        // seen before — made every post look top-level, so the siblings fetched
        // below were the ROOT pages. A nested page was then "Not found among
        // siblings", and one that happened to be among them would have silently
        // reordered the wrong run of pages.
        const cached = this.ancestorCache.get(id);
        const parentId =
          cached?.parent ??
          Number(
            (
              await this.fetchJson(`/wp/v2/${this.postType}/${id}`, {
                params: { context: 'edit' },
              })
            ).parent ?? 0,
          );

        // Renumber ALL the siblings, not just this one.
        //
        // WordPress orders pages by menu_order, and every page starts at 0. So
        // writing menu_order on one post alone leaves it tied with its
        // siblings, WordPress breaks the tie however it likes, and the move
        // silently does nothing — "reorder draft-post to the front" returned
        // first-post still leading. A position is only meaningful relative to
        // the others, so the whole run has to be given distinct, ordered
        // values.
        const siblings = await this.fetchJson(`/wp/v2/${this.postType}`, {
          params: {
            parent: String(parentId),
            per_page: '100',
            orderby: 'menu_order',
            order: 'asc',
            status: 'any',
            context: 'edit',
          },
        });

        const post = (siblings ?? []).find((s) => s.id === id);
        if (!post) {
          throw new AdapterError(`Not found among siblings: ${args.path}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }

        const rest = (siblings ?? []).filter((s) => s.id !== id);
        const index = resolveOrderPosition({
          targetIndex: args.targetIndex,
          delta: args.delta,
          from: (siblings ?? []).findIndex((s) => s.id === id),
          count: rest.length,
        });
        const ordered = [...rest.slice(0, index), post, ...rest.slice(index)];

        // ONE request for every renumbering, via WordPress core's batch
        // endpoint (5.6+). The writes are independent — each sets a different
        // post's menu_order — so there is nothing to serialise, and at ~1.1s
        // per round trip issuing them one at a time was most of what a reorder
        // cost. Batch caps at 25 per call, so long sibling runs are chunked.
        const writes = ordered
          .map((sibling, i) => ({ sibling, i }))
          .filter(({ sibling, i }) => sibling.menu_order !== i)
          .map(({ sibling, i }) => ({
            method: 'POST',
            path: `/wp/v2/${this.postType}/${sibling.id}`,
            body: { menu_order: i },
          }));

        for (let start = 0; start < writes.length; start += 25) {
          await this.fetchJson('/batch/v1', {
            method: 'POST',
            body: { requests: writes.slice(start, start + 25) },
          });
        }

        // NOT clearing the path caches. Ordering changes menu_order, which
        // affects neither slugs nor parents, so every cached path is still
        // correct. Clearing them made the following tree.list re-resolve every
        // ancestor at a full request each, which is what pushed this test past
        // the 30s limit — invalidating more than changed is not free when a
        // request costs a second.
        return null;
      }

      // WordPress keeps this in its settings endpoint. `language` is a WP
      // locale ('en_US'), and the admin wants a language tag, so the region is
      // dropped — 'en_US' and 'en_GB' are both English as far as choosing the
      // interface language goes.
      //
      // `multilingual: false` is the honest answer for core WordPress: holding
      // a page in two languages needs a plugin (Polylang, WPML), and until this
      // adapter detects one, offering to create a translation would offer
      // something that cannot exist.
      case 'site.get': {
        const { title, language } = await this.siteSettings();
        let defaultLanguage = language.split(/[_-]/)[0];
        let languages = [defaultLanguage];

        if (this.multilingual) {
          // DETECTED, not declared. Polylang's own route is the only thing that
          // knows which languages a site has, and `features.multilingual` has
          // to describe this site rather than the plugin: a site with Polylang
          // installed and one language configured still cannot hold a
          // translation, and offering one would waste the editor's work.
          const list = await this.fetchJson('/pll/v1/languages');
          if (!Array.isArray(list) || list.length === 0) {
            throw new AdapterError(
              'wordpress: multilingual was enabled but Polylang reports no ' +
                'languages, so no translation could be created or linked',
              { code: 'NOT_IMPLEMENTED', status: 501 },
            );
          }
          languages = list.map((l) => l.slug);
          defaultLanguage =
            list.find((l) => l.is_default)?.slug ?? languages[0];
        }

        // The views this CMS offers. The admin needs them to put a selector at the
        // root of the breadcrumb; nothing here invents a hierarchy WordPress does
        // not have.
        //
        // `ordered` says WHOSE order it is, which matters because a WordPress menu
        // carries its own positions while Plone's menu view IS the content tree —
        // "move up in the menu" would silently rearrange pages there.
        // `allowsLabels` is what navigation-title should have been: a property of
        // the view, since a menu item carries its own title and a page cannot.
        const menus = await this.fetchJson('/wp/v2/menus', {
          params: { per_page: '100' },
        });

        return {
          defaultLanguage,
          languages,
          ...(title ? { title } : {}),
          views: [
            {
              id: 'content',
              title: 'Pages',
              shape: 'hierarchy',
              main: true,
              prefix: '',
              ordered: 'own',
              holdsContent: true,
              remove: 'delete',
            },
            {
              id: 'media',
              title: 'Media',
              shape: 'collection',
              prefix: MEDIA_PREFIX,
              ordered: 'date',
              holdsAssets: true,
              remove: 'delete',
            },
            ...(menus ?? []).map((menu) => ({
              id: `menu:${menu.slug}`,
              title: menu.name,
              shape: 'hierarchy',
              prefix: `${VIEW_PREFIX}/${menu.slug}`,
              ordered: 'own',
              holdsContent: true,
              allowsLinks: true,
              allowsLabels: true,
              // UNLINK: removing a page from a menu must leave the page alone.
              remove: 'unlink',
            })),
          ],
          // The KIND is structural and does not depend on today's
          // configuration; whether this site can actually hold a translation
          // does. Polylang keeps one post per language and relates them, which
          // is the grouped kind.
          features: {
            multilingual: languages.length > 1,
            translations: this.translationsMode,
          },
        };
      }

      case 'querystring.getIndexes': {
        // Discovered from the live site, not a hardcoded list. A WordPress
        // install's queryable fields ARE its registered post types and
        // taxonomies, which differ per site — a shop has product/category, a
        // magazine has article/section. Hardcoding "categories and tags"
        // would offer a query builder that does not describe this site, which
        // is exactly as useless as offering Plone's portal_type here.
        const [types, taxonomies, statuses] = await Promise.all([
          this.cachedMeta('types', () => this.fetchJson('/wp/v2/types')),
          this.cachedMeta('taxonomies', () => this.fetchJson('/wp/v2/taxonomies')),
          this.statuses(),
        ]);

        const indexes = {
          title: {
            title: 'Title',
            type: 'string',
            description: 'Words in the title or body',
            group: 'Metadata',
            enabled: true,
            sortable: true,
            operations: ['string.contains'],
            operators: operatorsFor(['string.contains']),
          },
          post_type: {
            title: 'Type',
            type: 'string',
            description: 'Content type',
            group: 'Metadata',
            enabled: true,
            sortable: false,
            // No exclusion: /wp/v2/<type> IS the type, so a query reads one
            // collection. "None of these types" is not a WordPress query.
            operations: ['selection.any'],
            operators: operatorsFor(['selection.any']),
            values: Object.fromEntries(
              Object.entries(types).map(([id, t]) => [id, { title: t.name }]),
            ),
          },
          parent: {
            title: 'Location',
            type: 'string',
            description: 'Parent page',
            group: 'Metadata',
            enabled: true,
            sortable: false,
            operations: ['parent.is'],
            operators: operatorsFor(['parent.is']),
          },
          status: {
            title: 'State',
            // Shown as a column by default: see the contract.
            column: true,
            type: 'string',
            description: 'Publication status',
            group: 'Metadata',
            enabled: true,
            sortable: false,
            // `?status=` takes a list; there is no status_exclude.
            operations: ['selection.any'],
            operators: operatorsFor(['selection.any']),
            values: Object.fromEntries(
              Object.values(statuses)
                // A visitor is told less of each: only the public ones, and
                // not that they are.
                .filter((s) => !this.authenticated || isAboutPages(s))
                .map(({ slug, name }) => [slug, { title: name }]),
            ),
          },
          author: {
            title: 'Author',
            type: 'string',
            group: 'Metadata',
            enabled: true,
            sortable: false,
            // `?author=` and `?author_exclude=` both exist.
            operations: ['selection.any', 'selection.none'],
            operators: operatorsFor(['selection.any', 'selection.none'], {
              widget: 'autocomplete',
            }),
            // Looked up rather than listed: a site can have thousands of
            // users, and an index that offered a selection with nothing to
            // select drew an empty picker — the editor could open the facet
            // and not tell whether the site had no authors or the adapter had
            // not said.
            vocabulary: 'users',
          },
          modified: {
            title: 'Last edited',
            // Shown as a column by default: see the contract.
            column: true,
            type: 'date',
            description: 'When the content was last changed',
            group: 'Dates',
            enabled: true,
            // WordPress accepts orderby=modified already; it simply was not
            // offered, so the query builder had no way to sort by it.
            sortable: true,
            // `?modified_after=` / `?modified_before=`. The old declaration
            // said `date.lessThan`, which nothing here executed: the criterion
            // became `?modified=<date>`, a parameter WordPress drops, so the
            // listing came back unfiltered and nothing reported it.
            operations: ['date.after', 'date.before'],
            operators: operatorsFor(['date.after', 'date.before']),
          },
          date: {
            title: 'Date',
            type: 'date',
            group: 'Dates',
            enabled: true,
            sortable: true,
            // `?after=` / `?before=`, WordPress's own date window.
            operations: ['date.after', 'date.before'],
            operators: operatorsFor(['date.after', 'date.before']),
          },
        };

        // One index per registered taxonomy, with its terms as values, so a
        // custom taxonomy shows up in the query builder without any change
        // here.
        // The post type this adapter reads, as the types registry names it:
        // `pages` is the REST base, `page` is the type.
        const queriedType =
          Object.entries(types).find(
            ([, t]) => (t.rest_base ?? '') === this.postType,
          )?.[0] ?? this.postType;

        for (const [id, tax] of Object.entries(taxonomies)) {
          if (tax.visibility && tax.visibility.public === false) continue;
          // Only taxonomies registered FOR this post type. `?categories=` on
          // /wp/v2/pages is a 400 — pages are not categorised — so declaring
          // every taxonomy put facets in the search block that could not be
          // applied at all, and a visitor ticking one got an error rather than
          // a narrower list.
          if (Array.isArray(tax.types) && !tax.types.includes(queriedType)) {
            continue;
          }
          indexes[tax.rest_base ?? id] = {
            title: tax.name,
            // A page holds a LIST of terms, so a column drawn from one joins
            // them. Typed here rather than left out: this fixture's pages
            // carry no taxonomies, so nothing would have reported it, and a
            // site whose pages do would have drawn its terms run together.
            type: 'array',
            description: tax.description || undefined,
            group: 'Categorization',
            enabled: true,
            sortable: false,
            // `?<rest_base>=` and `?<rest_base>_exclude=`, which is why this
            // index is keyed by the taxonomy's REST base rather than its id:
            // the queryable name is `categories`, not `category`.
            operations: ['selection.any', 'selection.none'],
            operators: operatorsFor(['selection.any', 'selection.none'], {
              widget: 'autocomplete',
            }),
            // The terms are looked up by this name — `vocabulary.get` reads
            // /wp/v2/<rest_base> — rather than sent inline: a site's tags run
            // to thousands, which is why Plone does the same for its keywords.
            vocabulary: tax.rest_base ?? id,
          };
        }

        // WHAT WORDPRESS WILL ORDER A PAGE COLLECTION BY, in its own names.
        // A separate vocabulary from the queryable indexes, as it is in Plone:
        // `menu_order` is sortable and is not something you can filter on.
        //
        // Only keys WordPress really accepts in `orderby` — advertising one it
        // rejects puts an item in the editor's sort menu that does nothing, and
        // nothing reports it.
        const sortable_indexes = {
          menu_order: { title: 'Position in parent' },
          title: { title: 'Title' },
          date: { title: 'Publication date' },
          modified: { title: 'Last modified' },
          id: { title: 'ID' },
        };
        return { indexes, sortable_indexes };
      }

      case 'querystringSearch': {

        // Refused here, not translated: see assertSortable. The admin's

        // menus are built from what this adapter advertises.

        await this.assertSortable(args.sortOn);
        const params = {
          status: 'any',
          context: 'edit',
          per_page: String(args.limit ?? 25),
        };
        let postType = this.postType;

        for (const criterion of [
          ...(args.query ?? []),
          ...this.visitorCriteria(args),
        ]) {
          const value = Array.isArray(criterion.v) ? criterion.v : [criterion.v];
          // The operation is honoured, not ignored. It used to be: this
          // switched on the INDEX alone, so `selection.none` on a taxonomy
          // filtered exactly like `selection.any` — a sidebar that said
          // "matches none of" and returned the posts that matched. An
          // operation this adapter did not advertise for this index is refused
          // here for the same reason an unadvertised sort key is: the sidebar
          // is built from what this adapter says it can do.
          const op = criterion.o;
          const refuse = () => {
            throw new AdapterError(
              `wordpress cannot apply '${op}' to '${criterion.i}'`,
              { code: 'BAD_REQUEST', status: 400 },
            );
          };
          switch (criterion.i) {
            case 'post_type':
              if (op !== 'selection.any') refuse();
              postType = await this.restBaseFor(String(value[0]));
              if (postType === null) return { items: [], total: 0 };
              break;
            case 'parent':
              if (op !== 'parent.is') refuse();
              params.parent = String(
                await this.resolvePath(String(value[0])).catch(() => 0),
              );
              break;
            case 'status':
              if (op !== 'selection.any') refuse();
              params.status = value.join(',');
              break;
            case 'author': {
              const ids = (await this.resolveTokens('users', value)).join(',');
              if (op === 'selection.any') params.author = ids;
              else if (op === 'selection.none') params.author_exclude = ids;
              else refuse();
              break;
            }
            case 'title':
              if (op !== 'string.contains') refuse();
              // WordPress has no title query param — setting one is silently
              // ignored and the endpoint returns everything, which reads as a
              // filter that works. ?search= is the real one.
              params.search = String(value[0]);
              break;
            case 'modified':
              if (op === 'date.after') {
                params.modified_after = isoDateTime(value[0]);
              } else if (op === 'date.before') {
                params.modified_before = isoDateTime(value[0]);
              } else refuse();
              break;
            case 'date':
              if (op === 'date.after') params.after = isoDateTime(value[0]);
              else if (op === 'date.before') params.before = isoDateTime(value[0]);
              else refuse();
              break;
            default: {
              // A taxonomy index, keyed by its REST base: `?categories=` takes
              // a term list, `?categories_exclude=` the other way round — both
              // by id, so the picker's slugs are resolved first.
              const terms = (
                await this.resolveTokens(criterion.i, value)
              ).join(',');
              if (op === 'selection.any') params[criterion.i] = terms;
              else if (op === 'selection.none')
                params[`${criterion.i}_exclude`] = terms;
              else refuse();
            }
          }
        }

        await this.assertSortable(args.sortOn);
        if (args.sortOn) params.orderby = orderByFor(args.sortOn);
        if (args.sortOrder) {
          // WordPress accepts only asc|desc and 400s on anything else. The
          // canonical value is Plone's long form ("descending"), which passed
          // straight through and made every sorted query fail — as a 400 on
          // /wp/v2/pages, which says nothing about the parameter at fault.
          params.order = String(args.sortOrder).startsWith('desc') ? 'desc' : 'asc';
        }

        const posts = await this.fetchJson(`/wp/v2/${postType}`, { params });
        const total = this.lastTotal;
        const items = [];
        for (const post of posts ?? []) {
          items.push(
            this.toDocument(post, await this.pathOfPost(post)),
          );
        }
        return { items, total };
      }

      case 'reference.resolve': {
        // WordPress has no resolveuid. The post id IS stable across renames
        // and moves, but the permalink is not — so the id is what gets stored
        // and the link is resolved fresh on every render.
        const post = await this.fetchJson(
          `/wp/v2/${this.postType}/${args.id}`,
          { params: { context: 'edit' } },
        );
        const ancestry = await this.ancestryOf(post);
        return {
          id: String(post.id),
          path: this.pathFor(post, ancestry),
          url: post.link,
          title: post.title?.raw ?? post.title?.rendered ?? '',
        };
      }

      /**
       * Where to send the user to authorise this application.
       *
       * WordPress ships this flow in core: the user lands on their OWN login
       * page, approves by name, and WordPress redirects to success_url with a
       * freshly minted application password. The admin never sees a password,
       * and the credential is per-application and revocable from the user's
       * profile.
       *
       * Gated behind HTTPS by core (wp_is_application_passwords_available), so
       * over plain http this page 501s unless a site opts in.
       */
      case 'auth.begin': {
        const url = new URL('/wp-admin/authorize-application.php', this.cmsBaseUrl);
        url.searchParams.set('app_name', args?.appName ?? 'Hydra');
        if (args?.successUrl) url.searchParams.set('success_url', args.successUrl);
        return { url: url.href };
      }

      /**
       * Turn what WordPress handed back into a usable credential.
       *
       * The callback carries user_login and password as query parameters.
       * Parsing them is the ADAPTER's job — the shape is WordPress's, and the
       * admin neither knows nor needs to know it.
       */
      case 'auth.complete': {
        const username = args?.params?.user_login;
        const appPassword = args?.params?.password;
        if (!username || !appPassword) {
          throw new AdapterError('WordPress returned no application password', {
            code: 'AUTH_FAILED',
            status: 400,
          });
        }
        this.credentials = { username, appPassword };
        this.nonce = null; // the credential supersedes any cookie session
        this.invalidateReads();
        // A different user may create different types and see different
        // fields, so the site metadata is no longer known to be right.
        this.metaCache.clear();
        this.restBases = null;
        return this.dispatchOnce('auth.whoami', {});
      }

      case 'types.list': {
        const types = await this.cachedMeta('types', () => this.fetchJson('/wp/v2/types'));
        // Under a parent, only a HIERARCHICAL type can be created: a WordPress
        // post has no parent field, so creating one "inside" a page silently
        // produces a document that is not there.
        const underParent = Boolean(args?.path && args.path !== '/');
        return {
          items: Object.entries(types)
            .filter(([id]) => isContentType(id))
            .map(([id, t]) => ({
              id,
              title: t.name,
              addable: underParent ? Boolean(t.hierarchical) : true,
            })),
        };
      }

      default:
        return super.dispatch(intent, args);
    }
  }
}

export default WordPressAdapter;

/**
 * Is this post type something an editor authors, or WordPress plumbing?
 *
 * /wp/v2/types lists everything registered with show_in_rest, which includes
 * attachments (handled by asset.upload, not content.create), menu items, and
 * the wp_* types backing the block editor — templates, patterns, navigation,
 * font families. Offering those in the admin's add menu invites creating a
 * document that is not a document.
 */
function isContentType(id) {
  return id !== 'attachment' && id !== 'nav_menu_item' && !id.startsWith('wp_');
}

/**
 * What WordPress will actually accept in `orderby` for a page collection.
 *
 * No translation table any more. The admin's menus are built from this
 * adapter's own `sortable_indexes`, so the names that arrive are WordPress's;
 * anything else is refused by `assertSortable` before it gets here.
 *
 * This used to map six PLONE index names onto WordPress fields, and — worse —
 * substitute `menu_order` for anything unrecognised. A sort WordPress cannot
 * perform then looked exactly like one it could: the editor picked
 * "publication date" and got the folder's own order, silently.
 */
const WP_ORDERBY = new Set([
  'author',
  'date',
  'id',
  'include',
  'modified',
  'parent',
  'relevance',
  'slug',
  'include_slugs',
  'title',
  'menu_order',
]);

/**
 * One that is not public, private or protected says nothing of who sees a page:
 * the trash, or a shop's order statuses.
 */
const isAboutPages = (status) =>
  status.public || status.private || status.protected;

function orderByFor(index) {
  if (WP_ORDERBY.has(index)) return index;
  throw new AdapterError(
    `wordpress cannot order a page collection by '${index}'. WordPress ` +
      `accepts: ${[...WP_ORDERBY].join(', ')}.`,
    { code: 'BAD_REQUEST', status: 400 },
  );
}
