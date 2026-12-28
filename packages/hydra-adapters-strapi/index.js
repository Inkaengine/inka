import {
  BaseAdapter,
  AdapterError,
  resolveOrderPosition,
  VIEW_PREFIX,
  EXCLUDED_NODE,
  parseViewPath,
} from '@volto-hydra/hydra-adapters-core';

/**
 * Strapi 5, over its REST API.
 *
 * Strapi is the first backend here with NO addressing of its own. Plone has a
 * content tree, WordPress has a page tree, Drupal at least has path aliases and
 * menu links — Strapi has none: "no URL concept in the data layer at all",
 * because a Strapi frontend decides its own URLs from whatever fields it likes.
 *
 * So the path↔document mapping is a CONVENTION this adapter is told about
 * (`collection` + `slugField`) rather than one it infers, the same way the
 * WordPress adapter is told its `postType`. An adapter that guessed would be
 * inventing a rule the CMS does not have.
 *
 * Blocks live in a JSON field, NOT in a dynamic zone, and that is deliberate.
 *
 * A dynamic zone looks like the natural home — an ordered array where each entry
 * carries its own `__component` type, which is structurally blocks + blocksLayout.
 * It is not, because Hydra's block model is RECURSIVE and OPEN: a columnsBlock
 * holds columns which hold slates, any type nesting any other, each level with its
 * own blocks_layout. A dynamic zone's component list is closed and flat — a real
 * create came back
 *
 *   __component must be one of the following values: blocks.slate, blocks.image
 *
 * and even a declared component has nowhere to put `data.blocks.c1.blocks.t1`.
 *
 * So Strapi stores what Drupal stores in a string_long field and WordPress in a
 * data-hydra-blocks element. The other adapters are not settling for opaque JSON;
 * it is the only representation that round-trips, and the contract is explicit
 * that the storage is adapter business as long as "what goes in comes back out".
 *
 * The cost is that the blocks are not editable in Strapi's own admin UI. A
 * dynamic zone would be, at the price of a block model Hydra cannot express.
 */
/**
 * Strapi's field types, as the admin's schema describes them.
 *
 * Exhaustive by intent: an unmapped type throws rather than being passed
 * through, because the admin renders an unrecognised description as a file
 * input — the WordPress raw/rendered bug, which served a file picker where the
 * title belonged.
 */
const STRAPI_FIELD_TYPES = {
  string: { type: 'string' },
  uid: { type: 'string' },
  email: { type: 'string' },
  password: { type: 'string', widget: 'password' },
  text: { type: 'string', widget: 'textarea' },
  richtext: { type: 'string', widget: 'richtext' },
  blocks: { type: 'string', widget: 'richtext' },
  enumeration: { type: 'string' },
  integer: { type: 'integer' },
  biginteger: { type: 'integer' },
  float: { type: 'number' },
  decimal: { type: 'number' },
  boolean: { type: 'boolean' },
  date: { type: 'string', widget: 'date' },
  time: { type: 'string', widget: 'time' },
  datetime: { type: 'string', widget: 'datetime' },
  timestamp: { type: 'string', widget: 'datetime' },
  json: { type: 'object' },
  media: { type: 'object', widget: 'file' },
  relation: { type: 'string', widget: 'reference' },
  component: { type: 'object' },
  dynamiczone: { type: 'array' },
};

/**
 * The types of field a form can edit here: a plain value, which is loaded and
 * saved as it is. Media, relations, components and rich text are not, and stay
 * off the form rather than losing what is put in them.
 */
const PLAIN_FIELD_TYPES = [
  'string',
  'email',
  'text',
  'enumeration',
  'integer',
  'biginteger',
  'float',
  'decimal',
  'boolean',
];

/**
 * Strapi's query operations: what each is called, and which input collects its
 * value. The ids are this adapter's own, like the index names, and nothing
 * translates them — behind them are Strapi's filter operators (`$containsi`,
 * `$eq`, `$null`, `$gte`).
 *
 * `parent.under` is named for what it does: the addressing map is walked, so a
 * location criterion really does match everything beneath a page, which is not
 * true of every CMS.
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
  'string.is': { title: 'Is', widget: 'StringWidget' },
  'parent.under': {
    title: 'Somewhere under',
    widget: 'ReferenceWidget',
  },
  'date.after': { title: 'After', widget: 'DateWidget' },
  'date.before': { title: 'Before', widget: 'DateWidget' },
};

/** The operators map for one index: its own operations, described. */
const operatorsFor = (ids) =>
  Object.fromEntries(ids.map((id) => [id, { ...OPERATORS[id], operation: id }]));

export class StrapiAdapter extends BaseAdapter {
  constructor({
    cmsBaseUrl,
    token,
    // Which collection type holds documents, and which field carries the path
    // segment. Strapi supplies neither by convention, so they are configuration.
    collection = 'page',
    collectionPlural = 'pages',
    slugField = 'slug',
    // The JSON field holding { blocks, blocksLayout }.
    blocksField = 'hydraBlocks',
    // Where a manual position lives. Strapi has no implicit ordering.
    orderField = 'sortOrder',
    // Which field keeps a page out of the navigation.
    //
    // This is Strapi's equivalent of Plone's exclude_from_nav, and it is a
    // CONVENTION this adapter is told about, like slug, parent, blocks and
    // order above — Strapi has no navigation concept of its own, so there is
    // nothing to discover and nothing native to bypass. That is what makes it
    // a different decision from the WordPress case, where inventing post meta
    // would have gone around nav_menu_item, a real feature of that CMS.
    navExcludeField = 'excludeFromNav',
    // Where this deployment's frontend serves the content, for the absolute
    // URLs reference.resolve has to hand back. Strapi itself serves no pages,
    // so there is nothing to discover: a deployment that has a frontend says
    // where, and one that has not gets Strapi's own origin, which at least
    // resolves.
    siteBaseUrl,
  } = {}) {
    super({
      name: 'strapi',
      capabilities: [
        // Each one is here because the contract suite proves it against a real
        // Strapi — advertising a capability the backend cannot honour is the
        // failure mode this suite exists to catch, and capabilities.spec
        // checks the converse too: an UNadvertised capability must answer
        // NOT_IMPLEMENTED rather than half work.
        'content',
        'search-filter',
        'schema',
        'asset',
        'reference',
        'vocabulary',
        // Two states, and the permissions half of PermissionsAndState.
        'state',
        // Substring over title and stored blocks; see the `search` case.
        'search-fulltext',
      ],
    });
    this.cmsBaseUrl = cmsBaseUrl?.replace(/\/+$/, '');
    this.token = token;
    this.collection = collection;
    this.collectionPlural = collectionPlural;
    this.slugField = slugField;
    this.blocksField = blocksField;
    this.orderField = orderField;
    this.navExcludeField = navExcludeField;
    this.siteBaseUrl = (siteBaseUrl ?? this.cmsBaseUrl)?.replace(/\/+$/, '');
  }

  /**
   * The ONE place an HTTP request happens.
   *
   * Named requestJson because the contract's caching tests stub it to count real
   * round trips below the cache — `adapter.requestJson.bind(adapter)`. A cache
   * that bypassed this seam would be untestable.
   */
  /**
   * What a VISITOR asked a search block for, as Strapi criteria.
   *
   * Its own ids, executed by the loop below like any stored criterion. The
   * location window really is a window: the addressing map is walked, so
   * `depth: 1` is the direct children and no depth is everything beneath.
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
      criteria.push({
        i: 'parent',
        o: 'parent.under',
        v: under.depth ? `${under.path}::${under.depth}` : under.path,
      });
    }
    return criteria;
  }

  async requestJson(route, { method = 'GET', body, params } = {}) {
    const url = new URL(`${this.cmsBaseUrl}${route}`);
    for (const [key, value] of Object.entries(params ?? {})) {
      url.searchParams.set(key, String(value));
    }
    const res = await fetch(url, {
      method,
      headers: {
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 404) {
      throw new AdapterError(`Not found: ${route}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    if (res.status === 401 || res.status === 403) {
      throw new AdapterError(`Strapi refused ${route}`, {
        code: 'UNAUTHORIZED',
        status: res.status,
      });
    }
    if (!res.ok) {
      throw new AdapterError(
        `Strapi returned ${res.status} for ${route}: ${(await res.text()).slice(0, 300)}`,
        { code: 'ADAPTER_ERROR', status: res.status },
      );
    }
    if (res.status === 204) return null;
    return res.json();
  }

  /**
   * A read through the session cache; a write invalidates it.
   *
   * Same split every adapter here uses: GETs are retained until something writes,
   * because the admin re-reads the same document repeatedly while editing it.
   */
  async fetchJson(route, options = {}) {
    const method = options.method ?? 'GET';
    if (method !== 'GET') {
      this.invalidateReads();
      return this.requestJson(route, options);
    }
    return this.cachedRead(`GET ${this.scopeKey(route, options.params)}`, () =>
      this.requestJson(route, options),
    );
  }

  /**
   * Walk a path down the parent relation, a query per segment.
   *
   * Strapi ships no hierarchy and "no URL concept in the data layer at all", so a
   * tree is a modelling choice: a `parent` self-relation, declared in the content
   * type. Drupal does the equivalent by borrowing its tree from menu links.
   *
   * One request per segment rather than a deep `populate` chain: Strapi's populate
   * nests explicitly (`populate[parent][populate][parent]…`), so an arbitrary-depth
   * path cannot be expressed as a single populate and a fixed depth would silently
   * truncate.
   */
  async entryForPath(path) {
    const segments = String(path ?? '').split('/').filter(Boolean);
    if (segments.length === 0) {
      throw new AdapterError('strapi: there is no root document', {
        code: 'NOT_FOUND',
        status: 404,
      });
    }

    let parent = null;
    let entry = null;
    for (const segment of segments) {
      const params = {
        [`filters[${this.slugField}][$eq]`]: segment,
        'pagination[pageSize]': '1',
        // The DRAFT version, which every document has — a published one simply
        // has a published version too. Without this the adapter reads only
        // published documents and a draft is a 404 to the editor, which is the
        // opposite of what an editing client needs.
        status: this.readStatus,
      };
      if (parent) {
        params['filters[parent][documentId][$eq]'] = parent;
      } else {
        // Root level: no parent. Without this a child slug would match at the
        // top and the path would resolve to the wrong document.
        params['filters[parent][id][$null]'] = 'true';
      }
      const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
        params,
      });
      entry = payload?.data?.[0];
      if (!entry) {
        throw new AdapterError(`Not found: ${path}`, {
          code: 'NOT_FOUND',
          status: 404,
        });
      }
      parent = entry.documentId;
    }
    return entry;
  }

  /**
   * Every document's path, computed once.
   *
   * Strapi stores no path — the class comment says why — so there is no index
   * to delegate a path query to, and no result can be addressed without
   * knowing its ancestors. Both needs are the same read: fetch the whole
   * collection's (documentId, slug, parent) and compute paths in memory.
   *
   * Only the three addressing fields, so this stays cheap relative to the real
   * query that follows it; and it goes through fetchJson, so a listing that
   * runs several queries in one request pays for it once.
   */
  async addressingMap() {
    const entries = new Map();
    for (let page = 1; ; page += 1) {
      const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
        params: {
          // `draft` means "every document, as the editor sees it" — a listing
          // in the admin must show unpublished pages, and a path lookup that
          // skipped them would make a draft unaddressable.
          status: this.readStatus,
          'fields[0]': this.slugField,
          'populate[parent][fields][0]': 'documentId',
          'pagination[page]': String(page),
          'pagination[pageSize]': '100',
        },
      });
      for (const entry of payload?.data ?? []) {
        entries.set(entry.documentId, {
          slug: entry[this.slugField],
          parent: entry.parent?.documentId ?? null,
        });
      }
      const pagination = payload?.meta?.pagination;
      if (!pagination || page >= pagination.pageCount) break;
    }

    const paths = new Map();
    const pathOf = (documentId, seen) => {
      if (paths.has(documentId)) return paths.get(documentId);
      const entry = entries.get(documentId);
      // A parent outside the fetched set, or a cycle: either means the stored
      // tree is not a tree, and guessing a path for it would put a document at
      // an address nothing else agrees on.
      if (!entry) return null;
      if (seen.has(documentId)) {
        throw new AdapterError(
          `Strapi parent chain cycles at ${documentId}`,
          { code: 'ADAPTER_ERROR', status: 500 },
        );
      }
      seen.add(documentId);
      const parentPath = entry.parent ? pathOf(entry.parent, seen) : '';
      if (parentPath === null) return null;
      const path = `${parentPath}/${entry.slug}`;
      paths.set(documentId, path);
      return path;
    };
    for (const documentId of entries.keys()) pathOf(documentId, new Set());
    return paths;
  }

  /**
   * The native field an index name refers to.
   *
   * The admin's sort menu is still hardcoded to Plone's index names — see the
   * WordPress adapter's note on the same translation — so `ModificationDate`
   * arrives for what Strapi calls `updatedAt`. Anything else is passed
   * through: it is most likely already native, having come from the query
   * builder, and Strapi rejects a field it cannot sort by, which is louder
   * than quietly returning an unsorted list.
   */
  /**
   * The Strapi field to sort by, which is the name as given.
   *
   * A Plone-name map lived here for the same reason the other adapters had
   * one: Volto's contents view hard-coded six index names. Those menus are
   * built from `sortable_indexes` now, so what arrives is Strapi's own field,
   * and `assertSortable` refuses anything this adapter never advertised.
   */
  sortField(sortOn) {
    return sortOn;
  }

  /**
   * Fill in whether each document is published.
   *
   * Strapi 5 keeps a draft and a published VARIANT of every document, and the
   * draft's own publishedAt is always null — a document that is published
   * still reads as null in the draft it is edited through. So `publishedAt`
   * off a draft read says nothing about the workflow state, and the only
   * honest answer comes from asking whether a published variant exists.
   *
   * One query for the whole set, not one per document: the admin lists before
   * it reads, and a per-row request would make a contents view of fifty pages
   * fifty round trips.
   */
  async withPublishedState(entries) {
    const ids = entries.map((entry) => entry.documentId).filter(Boolean);
    if (!ids.length) return entries;
    const params = {
      status: 'published',
      'fields[0]': 'publishedAt',
      'pagination[pageSize]': String(ids.length),
    };
    ids.forEach((id, n) => {
      params[`filters[documentId][$in][${n}]`] = id;
    });
    const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
      params,
    });
    const published = new Map(
      (payload?.data ?? []).map((entry) => [entry.documentId, entry.publishedAt]),
    );
    return entries.map((entry) => ({
      ...entry,
      publishedAt: published.get(entry.documentId) ?? null,
    }));
  }

  /**
   * The workflow half of Strapi, which is two states and nothing else.
   *
   * `effective` is the other half, and it is the question the admin asks far
   * more often: @actions routes to this intent, and Volto derives the Edit and
   * Contents buttons from these flags. A CMS with no workflow still has to
   * answer it — which is why this is implemented rather than left to reject,
   * and why journey-strapi could not render a listing until it was.
   */
  permissionsAndState(entry) {
    const published = Boolean(entry.publishedAt);
    return {
      state: published
        ? { name: 'published', label: 'Published', description: 'Visitors can see it.' }
        : { name: 'draft', label: 'Draft', description: 'Visitors cannot see it.' },
      transitions: published
        ? [{ id: 'unpublish', label: 'Unpublish', description: 'Takes it off the site.', targetState: 'draft' }]
        : [{ id: 'publish', label: 'Publish', description: 'Visitors can see it.', targetState: 'published' }],
      effective: {
        // What an API TOKEN may do, which is all or nothing: Strapi's
        // per-token scope is set in its own admin and is not readable over the
        // content API, so there is nothing finer to report. A restricted
        // token's write fails at the CMS, loudly, rather than being predicted
        // wrongly here.
        canEdit: true,
        canPublish: true,
        canDelete: true,
        // Strapi's roles and permissions govern its OWN admin users and the
        // public role; there are no per-document grants to show, so the
        // sharing half of the panel hides rather than showing an empty list.
        canShare: false,
        canComment: false,
      },
      shareEntries: null,

      // Screens Strapi owns.
      //
      // The account belongs to the CMS that holds it: an API token cannot
      // change a password or an email, and reimplementing a profile the
      // adapter has no credential for would be a form that cannot submit.
      // Strapi's own admin has one, and the editor is signed into it.
      actions: [
        {
          id: 'preferences',
          title: 'Your profile',
          url: `${this.cmsBaseUrl}/admin/me`,
          category: 'user',
          // Answers the admin's OWN profile screen, which against Strapi
          // would PATCH Plone endpoints that do not exist.
          panel: 'profile',
        },
      ],
    };
  }

  /**
   * A field per relation to a list of terms: its tags, categories, whatever
   * this site files its pages under.
   *
   * Strapi has no taxonomy, only collections a page points at. One counts when
   * its entries have a `title`, which is what `vocabulary.get` finds them by. A
   * relation the other side owns one-to-one or one-to-many is left alone, as
   * setting it takes the entry from another page.
   */
  async termFields(entry) {
    const { attributes } = await this.contentType(this.collection);
    const properties = {};
    for (const [name, { type, relation, target, mappedBy, inversedBy }] of Object.entries(attributes)) {
      if (type !== 'relation' || this.isStructuralField(name)) continue;
      // `api::<name>.<name>` is a collection of the site's; the rest are
      // Strapi's own, its admin users among them.
      const [, collection] = /^api::([^.]+)\.\1$/.exec(target ?? '') ?? [];
      if (!collection || collection === this.collection) continue;
      if (relation.startsWith('oneTo') && (mappedBy || inversedBy)) continue;
      const terms = await this.contentType(collection);
      if (!terms.attributes.title) continue;
      properties[name] = {
        title: name,
        type: relation.endsWith('ToMany') ? 'array' : 'string',
        vocabulary: terms.info.pluralName,
      };
    }
    const names = Object.keys(properties);
    if (!names.length) return { properties, data: {} };

    // Strapi leaves relations out unless asked for each.
    const { data: held } = await this.fetchJson(
      `/api/${this.collectionPlural}/${entry.documentId}`,
      {
        params: {
          status: this.readStatus,
          ...Object.fromEntries(
            names.map((name) => [`populate[${name}][fields][0]`, 'title']),
          ),
        },
      },
    );
    const data = {};
    for (const name of names) {
      const many = properties[name].type === 'array';
      const terms = (many ? held[name] : [held[name]]).filter(Boolean);
      const ids = terms.map(({ documentId }) => documentId);
      properties[name].choices = terms.map((term) => [term.documentId, term.title]);
      data[name] = many ? ids : (ids[0] ?? null);
    }
    return { properties, data };
  }

  /**
   * What each transition asks for before it fires.
   *
   * Publishing in Strapi takes no arguments of its own — no date, no grants —
   * so it asks only for the page's terms, as staying as it is does. Taking a
   * page off the site asks nothing.
   */
  async transitionForms(entry) {
    const { properties, data } = await this.termFields(entry);
    const form = (fields, values) => ({
      schema: {
        fieldsets: [
          { id: 'default', title: 'Default', fields: Object.keys(fields) },
        ],
        properties: fields,
        required: [],
      },
      data: values,
    });
    const terms = form(properties, data);
    const forms = Object.fromEntries(
      this.permissionsAndState(entry).transitions.map(({ id }) => [
        id,
        id === 'publish' ? terms : form({}, {}),
      ]),
    );
    return Object.keys(properties).length ? { ...forms, update: terms } : forms;
  }

  /**
   * A path segment for a new document.
   *
   * Every other CMS here does this for us — WordPress sanitises its `slug`,
   * Plone normalises an id, Drupal builds an alias — because every other CMS
   * knows it is addressing content. Strapi's slug is a plain string field, a
   * convention this adapter was told about, so the work is the adapter's.
   *
   * Without it the raw TITLE becomes the segment: journey-strapi created
   * "Probe 1791449544951" and got the path "/news/Probe 1791449544951", which
   * reads back through the adapter perfectly and is not a URL anyone can
   * navigate to. Six admin specs failed waiting for a URL that never came.
   *
   * Non-ASCII is KEPT, only lowercased and de-spaced. Stripping it would turn
   * a Chinese or Greek title into an empty slug, and a percent-encoded path is
   * something browsers have handled for decades.
   */
  async slugFor(data, parentPath) {
    const explicit = data?.slug ?? data?.id;
    const base = this.slugify(explicit ?? data?.title ?? '');
    if (!base) {
      throw new AdapterError(
        'strapi: cannot derive a path segment from this title — pass an explicit slug',
        { code: 'BAD_REQUEST', status: 400 },
      );
    }
    // An explicit slug is the caller's decision and is taken as given; a
    // DERIVED one must not silently collide, because Strapi enforces no
    // sibling uniqueness and two documents at one path make the second
    // unreachable — entryForPath would always answer with the first.
    if (explicit) return base;
    const taken = new Set(
      (await this.siblingsOf(parentPath ?? '/')).map(
        (entry) => entry[this.slugField],
      ),
    );
    if (!taken.has(base)) return base;
    // Numbered, the way WordPress and Plone both number a duplicate.
    for (let n = 1; ; n += 1) {
      const candidate = `${base}-${n}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  /** Lowercase, de-spaced, and stripped of what breaks a path. */
  slugify(value) {
    return String(value)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      // Everything with a meaning in a URL, plus the quotes and brackets that
      // make a path a guessing game.
      .replace(/[/\\?#%&=+:;"'<>[\]{}|^`~!*()$@,.]/g, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  /**
   * Fields the edit form must NOT offer.
   *
   * Each one is already somebody else's intent, and a widget for it would let
   * an editor write a value that another part of the admin owns:
   *
   *   slug            addressing — content.create derives it, content.move changes it
   *   parent/children hierarchy — content.move
   *   sortOrder       sibling order — content.order
   *   excludeFromNav  menu membership — content.move into the view's Excluded node
   *   publishedAt     lifecycle — state.transition
   *   createdAt/…     timestamps nobody sets by hand
   *   hydraBlocks     storage for the canonical `blocks` fields added below
   *
   * The WordPress adapter filters the same class of field for the same reason:
   * rendering them puts widgets on screen for values nobody can change there.
   */
  isStructuralField(name) {
    return [
      this.slugField,
      this.blocksField,
      this.orderField,
      this.navExcludeField,
      'parent',
      'children',
      'publishedAt',
      'createdAt',
      'updatedAt',
      'createdBy',
      'updatedBy',
      'locale',
      'localizations',
    ].includes(name);
  }

  /**
   * Which VARIANT of a document a read should ask for.
   *
   * `draft` means "the version an editor is working on", and asking for it is
   * what lets the admin see unpublished pages at all. But it is NOT
   * permission-gated beyond the collection's own find permission — measured: an
   * anonymous GET of `?status=draft` on a collection the public role can read
   * returns the unpublished document, title and body and all, while the same
   * request without `status` returns nothing.
   *
   * So a credential-less adapter must not ask. The same adapter class serves
   * the admin (holding an API token) and a PUBLIC frontend (holding nothing) —
   * the public-site spec caught this by rendering /news/draft-post to a visitor
   * and getting "Draft Post".
   *
   * Holding a token is the right test because the content API has no other
   * credential: without one you ARE the public role, whatever the token's own
   * scope turns out to be.
   */
  get readStatus() {
    return this.token ? 'draft' : 'published';
  }

  /** Prefix a provider-relative media URL with the CMS origin. */
  absoluteUrl(url) {
    // Strapi's LOCAL upload provider returns site-relative URLs; a remote one
    // (S3, Cloudinary) returns absolute ones. The admin puts this straight in
    // an <img src> and cannot resolve a CMS-relative path against its own
    // origin, so the relative case has to be completed here.
    return /^https?:\/\//.test(url) ? url : `${this.cmsBaseUrl}${url}`;
  }

  /**
   * A media-library file as a canonical Document.
   *
   * The file's own URL is its path. Media has no place in the content tree, so
   * there is no tree path to give it, and the URL is the one address Strapi
   * guarantees is unique and resolvable — which is what fileForPath reads back.
   */
  assetToDocument(file) {
    const url = this.absoluteUrl(file.url);
    return {
      id: String(file.id),
      path: file.url,
      type: 'file',
      title: file.name,
      blocks: {},
      blocksLayout: { items: [] },
      // `url` is what the image widget reads back after an upload; `link` is
      // its equivalent in the other adapters. Both absolute.
      fields: { link: url, url, filename: file.name },
      state: 'published',
      _adapter: { raw: file },
    };
  }

  /** The media-library file addressed by a path from assetToDocument. */
  async fileForPath(path) {
    const files = await this.fetchJson('/api/upload/files', {
      params: { 'filters[url][$eq]': path },
    });
    // /api/upload/files is a plugin route and answers with a bare array, not
    // the { data, meta } envelope the content API uses.
    const file = files?.[0];
    if (!file) {
      throw new AdapterError(`No file at ${path}`, {
        code: 'NOT_FOUND',
        status: 404,
      });
    }
    return file;
  }

  /**
   * Is this page in the navigation?
   *
   * As a filter rather than a post-filter, because the public frontend reads
   * the menu with the same query and an admin that filtered in memory would
   * show a menu no visitor sees.
   *
   * `$ne true` would not do: a row created before this field existed holds
   * NULL, and SQL's `NULL != true` is NULL, so every such page would vanish
   * from the navigation. Unset means "not excluded", which is what this says.
   */
  navFilter(params = {}) {
    return {
      ...params,
      [`filters[$or][0][${this.navExcludeField}][$null]`]: 'true',
      [`filters[$or][1][${this.navExcludeField}][$eq]`]: 'false',
    };
  }

  /**
   * A node in a menu view, which in Strapi IS the document.
   *
   * One hierarchy, as in Plone: the placement and the content are the same
   * object, so a node always carries a reference and it is itself. The node's
   * own path is synthetic and must never be mistaken for the content's —
   * `content.get` refuses one.
   */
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
      fields: { reference: contentPath, url: null },
      state: 'published',
      _adapter: { raw: null },
    };
  }

  /**
   * A menu view's nodes.
   *
   * Both halves come from ONE query over the same container, differing only in
   * the exclusion filter — so what the editor is shown and what a visitor is
   * served cannot drift apart, which two sources would allow.
   */
  async listPlacements({ menu, excluded, rest }) {
    const parentPath = rest ? `/${rest}` : '/';
    const parent =
      parentPath === '/'
        ? null
        : (await this.entryForPath(parentPath)).documentId;
    const params = {
      status: this.readStatus,
      'pagination[pageSize]': '100',
      sort: `${this.orderField}:asc,title:asc`,
    };
    if (parent) {
      params['filters[parent][documentId][$eq]'] = parent;
    } else {
      params['filters[parent][id][$null]'] = 'true';
    }
    const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
      params: excluded
        ? {
            ...params,
            [`filters[${this.navExcludeField}][$eq]`]: 'true',
          }
        : this.navFilter(params),
    });
    const base = parentPath === '/' ? '' : parentPath;
    const nodes = (payload?.data ?? []).map((entry) =>
      this.toPlacement(
        menu,
        `${base}/${entry[this.slugField]}`,
        entry.title,
        excluded,
      ),
    );

    if (!excluded && !rest) {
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

  /**
   * Move a document into or out of the menu view's Excluded node.
   *
   * The document itself never moves: it keeps its place in the one hierarchy
   * and stays readable by anyone holding its address, which is what makes this
   * a different claim from unpublishing it.
   */
  async movePlacement(fromView, toView, args) {
    if (!fromView || !fromView.rest) {
      throw new AdapterError(
        `strapi: ${args.path} is not something in a menu view`,
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    if (!toView || toView.menu !== fromView.menu) {
      throw new AdapterError(
        'strapi: a document can only move within its own menu view; its place ' +
          "in the one hierarchy is the main view's business",
        { code: 'INVALID_MOVE', status: 400 },
      );
    }
    await this.write(await this.entryWithState(`/${fromView.rest}`), {
      [this.navExcludeField]: Boolean(toView.excluded),
    });
    const base = toView.excluded
      ? `/${VIEW_PREFIX}/${toView.menu}/${EXCLUDED_NODE}`
      : `/${VIEW_PREFIX}/${toView.menu}`;
    return { path: `${base}/${fromView.rest}` };
  }

  /** The children of a container, in their stored order. */
  async siblingsOf(parentPath) {
    const parent =
      parentPath && parentPath !== '/'
        ? (await this.entryForPath(parentPath)).documentId
        : null;
    const params = {
      'pagination[pageSize]': '100',
      status: this.readStatus,
      sort: `${this.orderField}:asc,title:asc`,
      ...(parent
        ? { 'filters[parent][documentId][$eq]': parent }
        : { 'filters[parent][id][$null]': 'true' }),
    };
    const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
      params,
    });
    return payload?.data ?? [];
  }

  /**
   * Write to a document, leaving its state as it is.
   *
   * Strapi publishes on ANY write that does not say otherwise: `status`
   * defaults to `published`, and an update with that is an update and then a
   * publish. So saving, moving or reordering a draft put it on the site.
   *
   * @param {object} entry - as `withPublishedState` gave it
   */
  async write(entry, data) {
    return this.fetchJson(
      `/api/${this.collectionPlural}/${entry.documentId}`,
      {
        method: 'PUT',
        params: { status: entry.publishedAt ? 'published' : 'draft' },
        body: { data },
      },
    );
  }

  /** The document at a path, and whether it is published. */
  async entryWithState(path) {
    const [entry] = await this.withPublishedState([
      await this.entryForPath(path),
    ]);
    return entry;
  }

  /** Give a run of documents distinct, ascending positions. */
  async renumber(entries) {
    const known = await this.withPublishedState(entries);
    for (const [index, entry] of known.entries()) {
      await this.write(entry, { [this.orderField]: index + 1 });
    }
  }

  /**
   * The stored { blocks, blocksLayout } for an entry.
   *
   * Strapi returns a json field already parsed, and the uids are dict keys, so
   * they are whatever the admin minted — the adapter neither mints nor rewrites
   * them. That is the whole point: the admin owns block identity.
   */
  decodeBlocks(entry) {
    const stored = entry?.[this.blocksField];
    if (!stored || typeof stored !== 'object') {
      return { blocks: {}, blocksLayout: { items: [] } };
    }
    return {
      blocks: stored.blocks ?? {},
      blocksLayout: stored.blocksLayout ?? { items: [] },
    };
  }

  /** Stored verbatim. Nesting and uids survive because nothing reshapes them. */
  encodeBlocks(blocks = {}, blocksLayout = { items: [] }) {
    return { blocks, blocksLayout };
  }

  contentType(name) {
    return this.fetchJson(`/api/hydra/schema/${name}`);
  }

  /** What a form sent for the plain fields, which `types.getSchema` offers. */
  async plainFields(data) {
    const { title, blocks, blocksLayout, ...others } = data;
    const plain = title === undefined ? {} : { title };
    if (Object.keys(others).length === 0) return plain;
    const { attributes } = await this.contentType(this.collection);
    for (const [name, value] of Object.entries(others)) {
      if (this.isStructuralField(name)) continue;
      if (!PLAIN_FIELD_TYPES.includes(attributes[name]?.type)) continue;
      plain[name] = value;
    }
    return plain;
  }

  toDocument(entry, path) {
    const { blocks, blocksLayout } = this.decodeBlocks(entry);
    return {
      // documentId, not the numeric id: Strapi 5 addresses documents by it and it
      // is stable across the draft and published variants of one document.
      id: entry.documentId,
      path,
      type: this.collection,
      title: entry.title,
      blocks,
      blocksLayout,
      fields: {
        ...Object.fromEntries(
          Object.entries(entry).filter(
            ([name, value]) =>
              !this.isStructuralField(name) &&
              !['id', 'documentId', 'title'].includes(name) &&
              typeof value !== 'object',
          ),
        ),
        slug: entry[this.slugField],
      },
      // publishedAt is Strapi's whole workflow, and withPublishedState is what
      // makes it mean anything: null means this document has no published
      // variant. 'draft' rather than Plone's 'private' because that is what
      // the state IS here — Strapi has no permission-bearing states, just the
      // two variants.
      state: entry.publishedAt ? 'published' : 'draft',
      columns: { publishedAt: entry.publishedAt, updatedAt: entry.updatedAt },
      _adapter: { raw: entry },
    };
  }

  /**
   * The same identity the intent reports.
   *
   * The base returns null, and the admin reads this method rather than the
   * intent in some places — two answers to one question is how a toolbar comes
   * to show nobody signed in while every read succeeds.
   */
  async whoami() {
    return this.dispatchOnce('auth.whoami', {});
  }

  /**
   * Invalidation and auth-retry come from the base class, as in every other
   * adapter: the switch itself must not know about either.
   */
  async dispatch(intent, args) {
    return this.dispatchWithInvalidation(intent, args, () =>
      this.withAuthRetry(() => this.dispatchOnce(intent, args)),
    );
  }

  async dispatchOnce(intent, args) {
    switch (intent) {
      case 'content.get': {
        // A view path is NOT content, and must not resolve to something
        // plausible: a synthetic path that escaped into stored data would
        // otherwise reach the published site looking like a real reference.
        if (parseViewPath(args.path)) {
          throw new AdapterError(
            `strapi: ${args.path} is a node in a view, not content — read it ` +
              `by its reference`,
            { code: 'BAD_REQUEST', status: 400 },
          );
        }
        const [entry] = await this.withPublishedState([
          await this.entryForPath(args.path),
        ]);
        return this.withContext(
          this.toDocument(entry, args.path),
          args.path,
          args.expand,
        );
      }

      case 'content.create': {
        const parent =
          args.parentPath && args.parentPath !== '/'
            ? (await this.entryForPath(args.parentPath)).documentId
            : null;
        const slug = await this.slugFor(args.data, args.parentPath);
        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          method: 'POST',
          // A new page is a draft until someone publishes it. See `write`.
          params: { status: 'draft' },
          body: {
            data: {
              ...(await this.plainFields(args.data)),
              [this.slugField]: slug,
              ...(parent ? { parent } : {}),
              [this.blocksField]: this.encodeBlocks(
                args.data?.blocks,
                args.data?.blocksLayout,
              ),
            },
          },
        });
        const base = args.parentPath === '/' ? '' : (args.parentPath ?? '');
        return this.toDocument(payload.data, `${base}/${slug}`);
      }

      case 'content.update': {
        if (args.transition) return this.saveWithTransition(args);
        const entry = await this.entryWithState(args.path);
        const data = await this.plainFields(args.data);
        if (args.data?.blocks !== undefined) {
          data[this.blocksField] = this.encodeBlocks(
            args.data.blocks,
            args.data.blocksLayout,
          );
        }
        const payload = await this.write(entry, data);
        return this.toDocument(payload.data, args.path);
      }

      case 'content.delete': {
        const entry = await this.entryForPath(args.path);
        await this.fetchJson(
          `/api/${this.collectionPlural}/${entry.documentId}`,
          { method: 'DELETE' },
        );
        return null;
      }

      case 'site.get': {
        // Strapi has no site object. What it does have is a locale list from the
        // i18n plugin when that is installed; without it there is exactly one.
        return {
          defaultLanguage: 'en',
          languages: ['en'],
          features: { multilingual: false, translations: 'grouped' },
          // Two views over ONE hierarchy, which is the Plone shape rather than
          // the WordPress one: Strapi has a single tree, and that tree IS the
          // navigation — `navigation.get` is built from it and a visitor reads
          // it directly.
          //
          // So `ordered: 'main'` on the menu, as in Plone: reordering within
          // the menu reorders the content, because there is only one order to
          // change. A WordPress or Drupal menu carries its own positions and
          // says 'own'.
          //
          // `allowsLinks: false` because the fixture's collection has no url
          // field — an external link in a Strapi menu is a content-model
          // decision for the deployment, not something the adapter can assume.
          views: [
            {
              id: 'content',
              title: 'Content',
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
              allowsLinks: false,
              allowsLabels: false,
              remove: 'unlink',
            },
          ],
        };
      }

      case 'types.list':
        // One collection type, named by configuration. Strapi's real type list
        // lives behind /api/content-type-builder, which needs an admin role — so
        // discovering it is a deployment question, not something to assume here.
        return {
          items: [{ id: this.collection, title: this.collection, addable: true }],
        };

      case 'tree.list': {
        const view = parseViewPath(args.parent);
        if (view) return this.listPlacements(view);

        const parent =
          args.parent && args.parent !== '/'
            ? (await this.entryForPath(args.parent)).documentId
            : null;
        const params = {
          'pagination[pageSize]': '100',
          status: this.readStatus,
          sort: `${this.orderField}:asc,title:asc`,
        };
        if (parent) {
          params['filters[parent][documentId][$eq]'] = parent;
        } else {
          params['filters[parent][id][$null]'] = 'true';
        }
        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          params,
        });
        const base = args.parent && args.parent !== '/' ? args.parent : '';
        const entries = await this.withPublishedState(payload?.data ?? []);
        return {
          items: entries.map((entry) =>
            this.toDocument(entry, `${base}/${entry[this.slugField]}`),
          ),
        };
      }

      case 'navigation.get': {
        // The top of the one hierarchy, minus what has been taken out of the
        // menu. Built with the SAME filter a visitor's read uses, so the admin
        // cannot show a menu the public site does not have.
        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          params: this.navFilter({
            status: this.readStatus,
            'pagination[pageSize]': '100',
            'filters[parent][id][$null]': 'true',
            sort: `${this.orderField}:asc,title:asc`,
          }),
        });
        const entries = await this.withPublishedState(payload?.data ?? []);
        return {
          items: entries.map((entry) =>
            this.toDocument(entry, `/${entry[this.slugField]}`),
          ),
        };
      }

      case 'breadcrumbs.get': {
        // Built from the path rather than by walking parents upward: the walk
        // already resolved every ancestor on the way down, and Strapi cannot
        // populate an arbitrary-depth parent chain in one request anyway.
        const segments = String(args.path ?? '').split('/').filter(Boolean);
        const items = [];
        for (let depth = 1; depth <= segments.length; depth += 1) {
          const path = `/${segments.slice(0, depth).join('/')}`;
          const entry = await this.entryForPath(path);
          items.push({ path, title: entry.title });
        }
        return { items };
      }

      case 'content.move': {
        const fromView = parseViewPath(args.path);
        const toView = parseViewPath(args.targetParentPath);
        if (fromView || toView) {
          return this.movePlacement(fromView, toView, args);
        }

        const entry = await this.entryWithState(args.path);
        const target =
          args.targetParentPath && args.targetParentPath !== '/'
            ? (await this.entryForPath(args.targetParentPath)).documentId
            : null;
        if (target === entry.documentId) {
          throw new AdapterError('Cannot move a document inside itself', {
            code: 'INVALID_MOVE',
            status: 400,
          });
        }
        const payload = await this.write(entry, { parent: target });
        const base =
          args.targetParentPath === '/' ? '' : (args.targetParentPath ?? '');
        return this.toDocument(
          payload.data,
          `${base}/${entry[this.slugField]}`,
        );
      }

      case 'content.copy': {
        // Same containment check as content.move. A copy into its own subtree
        // would recurse while it copied — the children it is about to read
        // include the copy it just made.
        if (
          args.targetParentPath === args.path ||
          String(args.targetParentPath ?? '').startsWith(`${args.path}/`)
        ) {
          throw new AdapterError('Cannot copy a document inside itself', {
            code: 'INVALID_MOVE',
            status: 400,
          });
        }

        const entry = await this.entryForPath(args.path);
        const target =
          args.targetParentPath && args.targetParentPath !== '/'
            ? (await this.entryForPath(args.targetParentPath)).documentId
            : null;
        // Strapi has no copy action, so this is a read plus a create. The slug is
        // reused where it can be — a copy into a different parent keeps its name,
        // and only a copy alongside the original needs a new one.
        const siblings = await this.fetchJson(`/api/${this.collectionPlural}`, {
          params: {
            [`filters[${this.slugField}][$eq]`]: entry[this.slugField],
            ...(target
              ? { 'filters[parent][documentId][$eq]': target }
              : { 'filters[parent][id][$null]': 'true' }),
            status: this.readStatus,
          },
        });
        const taken = (siblings?.data ?? []).length > 0;
        const slug = taken
          ? `copy_of_${entry[this.slugField]}`
          : entry[this.slugField];
        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          method: 'POST',
          params: { status: 'draft' },
          body: {
            data: {
              title: entry.title,
              [this.slugField]: slug,
              ...(target ? { parent: target } : {}),
              [this.blocksField]: entry[this.blocksField] ?? {
                blocks: {},
                blocksLayout: { items: [] },
              },
            },
          },
        });
        const base =
          args.targetParentPath === '/' ? '' : (args.targetParentPath ?? '');
        return this.toDocument(payload.data, `${base}/${slug}`);
      }

      case 'content.order': {
        const entry = await this.entryForPath(args.path);
        const parentPath = args.path.split('/').slice(0, -1).join('/') || '/';
        const siblings = await this.siblingsOf(parentPath);

        const mine = siblings.findIndex((s) => s.documentId === entry.documentId);
        if (mine < 0) {
          throw new AdapterError(`Not found among siblings: ${args.path}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        const rest = siblings.filter((s) => s.documentId !== entry.documentId);
        const index = resolveOrderPosition({
          targetIndex: args.targetIndex,
          delta: args.delta,
          from: mine,
          // The run WITHOUT the moved document, which is the list the position
          // indexes into. Passing the full length puts 'to the bottom' one past
          // the end.
          count: rest.length,
        });
        rest.splice(index, 0, entry);

        // Renumber the WHOLE run, not just the moved document. Every page starts
        // at sortOrder 0, so writing one position alone leaves it tied and the
        // move silently does nothing.
        await this.renumber(rest);
        return null;
      }

      case 'content.sort': {
        const children = await this.siblingsOf(args.parent ?? args.path ?? '/');
        const field = args.sortOn === 'title' ? 'title' : args.sortOn;
        const sorted = [...children].sort((a, b) => {
          const left = String(a[field] ?? '');
          const right = String(b[field] ?? '');
          return left.localeCompare(right);
        });
        if (String(args.sortOrder ?? '').startsWith('desc')) sorted.reverse();
        // PERSISTED, not just a sorted answer: the contract requires a later
        // tree.list with no sort to come back in the order that was written.
        await this.renumber(sorted);
        return null;
      }

      case 'querystring.getIndexes':
        // The fields THIS collection can be queried on, named as Strapi names
        // them. Four are Strapi's own and present on every collection; the
        // fifth is the configured slug field, which is addressing, not content.
        return {
          indexes: {
            collection: {
              title: 'Type',
              type: 'string',
              description: 'Content type',
              group: 'Metadata',
              enabled: true,
              // Strapi has no cross-collection query: one request reads one
              // collection, so there is nothing to order BY type.
              sortable: false,
              operations: ['selection.any', 'selection.none'],
              operators: operatorsFor(['selection.any', 'selection.none']),
              values: { [this.collection]: { title: this.collection } },
            },
            title: {
              title: 'Title',
              type: 'string',
              description: 'Words in the title',
              group: 'Metadata',
              enabled: true,
              sortable: true,
              operations: ['string.contains', 'string.is'],
              operators: operatorsFor(['string.contains', 'string.is']),
            },
            parent: {
              title: 'Location',
              type: 'string',
              description: 'Somewhere under this page',
              group: 'Metadata',
              enabled: true,
              sortable: false,
              operations: ['parent.under'],
              operators: operatorsFor(['parent.under']),
            },
            publishedAt: {
              title: 'Published',
              // Shown as a column by default: see the contract.
              column: true,
              type: 'date',
              description: 'Whether the document is published',
              group: 'Metadata',
              enabled: true,
              sortable: true,
              operations: ['selection.any'],
              operators: operatorsFor(['selection.any']),
              // The two it can be. Strapi's whole workflow is one nullable
              // timestamp, and the query below compares against these names —
              // but they were never declared, so the facet drew a multi-select
              // with nothing in it and no criterion could be built by hand.
              values: {
                published: { title: 'Published' },
                draft: { title: 'Draft' },
              },
            },
            updatedAt: {
              title: 'Last edited',
              // Shown as a column by default: see the contract.
              column: true,
              type: 'date',
              description: 'When the document was last saved',
              group: 'Dates',
              enabled: true,
              sortable: true,
              // A real date window, not a relative one: the old declaration
              // said `date.afterRelativeDate`, which no branch below executed,
              // so the criterion fell through to "Strapi has no index" — or,
              // worse, read as a filter the editor could set and nothing honoured.
              operations: ['date.after', 'date.before'],
              operators: operatorsFor(['date.after', 'date.before']),
            },
          },
          // WHAT STRAPI WILL SORT A COLLECTION BY, in its own field names. A
          // separate vocabulary from the queryable indexes, as in Plone.
          //
          // publishedAt is NOT here although it is a queryable index: on the
          // draft variant it is always null, so ordering by it puts every
          // document on the same key and the sort does nothing. An editor
          // offered it would be picking a sort that cannot work.
          sortable_indexes: {
            title: { title: 'Title' },
            updatedAt: { title: 'Last edited' },
            createdAt: { title: 'Created on' },
            documentId: { title: 'ID' },
          },
        };

      case 'search': {
        // What the admin's contents FILTER box asks for, routed to this intent
        // by intentRouter — which is why a listing that would not narrow was
        // the first thing journey-strapi found after the state crash.
        //
        // Strapi has no full-text index, and this is not pretending to be one:
        // it is a case-insensitive substring match over the title and the
        // stored blocks, which is the same shape core Drupal's "full text"
        // takes (title plus block content via filter groups).
        //
        // The blocks half matches the stored JSON as TEXT, so a query naming a
        // block type matches structure rather than prose. Coarse, and the same
        // coarseness Drupal's has; a deployment wanting real relevance adds a
        // search plugin and this intent can defer to it.
        const query = String(args.query ?? '').trim();
        if (!query) {
          // Not "everything": an empty filter box is a listing, and the router
          // sends tree.list for that. A search for nothing reaching here means
          // a caller lost its query, which is worth saying.
          throw new AdapterError('strapi: search needs a query', {
            code: 'BAD_REQUEST',
            status: 400,
          });
        }
        const paths = await this.addressingMap();
        const params = {
          status: this.readStatus,
          'pagination[page]': '1',
          'pagination[pageSize]': String(args.limit ?? 100),
          'filters[$or][0][title][$containsi]': query,
          [`filters[$or][1][${this.blocksField}][$containsi]`]: query,
        };
        if (args.path && args.path !== '/') {
          const root = String(args.path).replace(/\/$/, '');
          // The depth belongs with the path: the contents view's filter box
          // asks for one level, because it is filtering the folder it lists,
          // and the whole subtree answered with grandchildren the folder does
          // not contain. The page itself is never a result of searching INSIDE
          // it.
          const within = (path) => {
            if (!path.startsWith(`${root}/`)) return false;
            if (args.depth === undefined) return true;
            return path.slice(root.length + 1).split('/').length <= args.depth;
          };
          const under = [...paths.entries()]
            .filter(([, path]) => within(path))
            .map(([documentId]) => documentId);
          if (!under.length) return { items: [], total: 0 };
          under.forEach((id, n) => {
            params[`filters[documentId][$in][${n}]`] = id;
          });
        }
        if (args.sortOn) {
          params.sort = `${this.sortField(args.sortOn)}:${
            args.sortOrder === 'descending' ? 'desc' : 'asc'
          }`;
        }
        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          params,
        });
        const found = await this.withPublishedState(payload?.data ?? []);
        return {
          items: found.map((entry) =>
            this.toDocument(entry, paths.get(entry.documentId)),
          ),
          total: payload?.meta?.pagination?.total ?? 0,
        };
      }

      case 'querystringSearch': {

        // Refused here, not translated: see assertSortable. The admin's

        // menus are built from what this adapter advertises.

        await this.assertSortable(args.sortOn);
        // Paths come from the addressing map whatever the query, because a
        // result with no path is not addressable; so a path filter costs
        // nothing extra and is applied here rather than delegated.
        const paths = await this.addressingMap();
        const params = {
          status: this.readStatus,
          'pagination[page]': '1',
          'pagination[pageSize]': String(args.limit ?? 100),
        };
        let candidates = null;

        for (const criterion of [
          ...(args.query ?? []),
          ...this.visitorCriteria(args),
        ]) {
          const { i: index, o: operation, v: value } = criterion;
          const values = Array.isArray(value) ? value : [value];
          if (index === 'collection') {
            if (operation !== 'selection.any' && operation !== 'selection.none') {
              throw new AdapterError(
                `Strapi cannot apply '${operation}' to the type index`,
                { code: 'BAD_REQUEST', status: 400 },
              );
            }
            const wanted = values.includes(this.collection);
            // One request reads one collection, so a type query is answered
            // by whether THIS collection is in the set — not by a filter.
            if (operation === 'selection.any' ? !wanted : wanted) {
              return { items: [], total: 0 };
            }
          } else if (index === 'parent') {
            if (operation !== 'parent.under') {
              throw new AdapterError(
                `Strapi cannot apply '${operation}' to the location index`,
                { code: 'BAD_REQUEST', status: 400 },
              );
            }
            // `<path>::<depth>` limits how deep the window reaches, the way
            // Plone's path query carries a depth: `::1` is the direct children.
            // Without it the whole subtree matches, which is what this index's
            // title promises.
            const [rawRoot, rawDepth] = String(values[0] ?? '').split('::');
            const root = rawRoot.replace(/\/$/, '');
            const depth = rawDepth ? Number(rawDepth) : undefined;
            const within = (path) => {
              // The page itself belongs to the whole-subtree answer but not to
              // "what is IN this page": a listing that included its own page
              // would show the reader the page they are on.
              if (!path.startsWith(`${root}/`)) {
                return path === root && depth === undefined;
              }
              if (depth === undefined) return true;
              return path.slice(root.length + 1).split('/').length <= depth;
            };
            const under = [...paths.entries()]
              .filter(([, path]) => within(path))
              .map(([documentId]) => documentId);
            candidates = candidates
              ? candidates.filter((id) => under.includes(id))
              : under;
          } else if (index === 'title') {
            if (operation === 'string.contains') {
              params['filters[title][$containsi]'] = String(values[0] ?? '');
            } else if (operation === 'string.is') {
              params['filters[title][$eq]'] = String(values[0] ?? '');
            } else {
              throw new AdapterError(
                `Strapi cannot apply '${operation}' to the title index`,
                { code: 'BAD_REQUEST', status: 400 },
              );
            }
          } else if (index === 'updatedAt') {
            if (operation === 'date.after') {
              params['filters[updatedAt][$gte]'] = String(values[0] ?? '');
            } else if (operation === 'date.before') {
              params['filters[updatedAt][$lte]'] = String(values[0] ?? '');
            } else {
              throw new AdapterError(
                `Strapi cannot apply '${operation}' to the updatedAt index`,
                { code: 'BAD_REQUEST', status: 400 },
              );
            }
          } else if (index === 'publishedAt') {
            // Strapi's whole workflow is one nullable timestamp.
            params['filters[publishedAt][$null]'] = values.includes('published')
              ? 'false'
              : 'true';
          } else {
            // Not a field this collection has. Answering with the unfiltered
            // collection would make a query builder look like it worked.
            throw new AdapterError(`Strapi has no '${index}' index`, {
              code: 'BAD_REQUEST',
              status: 400,
            });
          }
        }

        if (candidates) {
          if (!candidates.length) return { items: [], total: 0 };
          candidates.forEach((id, n) => {
            params[`filters[documentId][$in][${n}]`] = id;
          });
        }
        if (args.sortOn) {
          params.sort = `${this.sortField(args.sortOn)}:${
            args.sortOrder === 'descending' ? 'desc' : 'asc'
          }`;
        }

        const payload = await this.fetchJson(`/api/${this.collectionPlural}`, {
          params,
        });
        const found = await this.withPublishedState(payload?.data ?? []);
        return {
          items: found.map((entry) =>
            this.toDocument(entry, paths.get(entry.documentId)),
          ),
          // The whole matching set, not the page: a listing block renders
          // "showing N of TOTAL", and reporting the page size there makes
          // every truncated listing claim it is complete.
          total: payload?.meta?.pagination?.total ?? 0,
        };
      }

      case 'types.getSchema': {
        const payload = await this.contentType(args.type);
        const { attributes } = payload;
        const properties = {};
        const required = [];
        for (const [name, attribute] of Object.entries(attributes)) {
          if (this.isStructuralField(name)) continue;
          const canonical = STRAPI_FIELD_TYPES[attribute.type];
          if (!canonical) {
            // Loudly, because the alternative is an add form with a widget
            // that cannot store what it collects. A new field type is a
            // mapping to decide, not a shape to guess.
            throw new AdapterError(
              `Strapi field '${name}' has type '${attribute.type}', which this adapter has no canonical mapping for`,
              { code: 'ADAPTER_ERROR', status: 500 },
            );
          }
          if (!PLAIN_FIELD_TYPES.includes(attribute.type)) continue;
          properties[name] = {
            title: name === 'title' ? 'Title' : name,
            ...canonical,
            ...(attribute.enum
              ? { choices: attribute.enum.map((value) => [value, value]) }
              : {}),
          };
          if (attribute.required) required.push(name);
        }
        // The blocks fields, which Strapi has never heard of: this adapter
        // keeps them in a JSON column and content.get returns them, so they
        // are as writable as any other field.
        //
        // Declaring them is not cosmetic — the WordPress adapter says the same
        // at more length. The admin decides whether a type is editable
        // VISUALLY by looking for a property whose name ends in "blocks", and
        // Strapi's own column is `hydraBlocks`, which is storage rather than
        // the canonical field. Without these two the add form came up with no
        // block editor, nothing to save, and journey-strapi sat waiting for a
        // URL while the audit log showed the schema fetched and no create ever
        // dispatched.
        const withBlocks = {
          ...properties,
          blocks: { title: 'Blocks', type: 'object' },
          blocks_layout: { title: 'Blocks layout', type: 'object' },
        };
        return {
          title: payload?.info?.displayName ?? args.type,
          // One fieldset of fields: Strapi has no field grouping of its own, and
          // inventing groups would put a layout decision in the adapter.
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
          properties: withBlocks,
          required,
        };
      }

      case 'vocabulary.get': {
        // A Strapi "vocabulary" is just another collection — a flat one you
        // point a relation at — so the name IS its API route segment, the same
        // convention as `collectionPlural` for content. An unknown name is a
        // route Strapi does not serve, which requestJson turns into NOT_FOUND.
        const params = {
          'fields[0]': 'title',
          'pagination[page]': '1',
          'pagination[pageSize]': String(args.limit ?? 25),
          sort: 'title:asc',
        };
        // Server-side, which is the whole property under test: ten thousand
        // terms filtered in the admin's memory is a type-ahead that stops
        // working long before anyone notices why.
        if (args.title) params['filters[title][$containsi]'] = args.title;
        if (args.token) params['filters[documentId][$eq]'] = args.token;
        const payload = await this.fetchJson(`/api/${args.name}`, { params });
        return {
          items: (payload?.data ?? []).map((term) => ({
            token: term.documentId,
            title: term.title,
          })),
          total: payload?.meta?.pagination?.total ?? 0,
        };
      }

      case 'state.get':
        return this.permissionsAndState(await this.entryWithState(args.path));

      case 'state.getForms':
        return this.transitionForms(await this.entryWithState(args.path));

      case 'state.transition': {
        const entry = await this.entryWithState(args.path);
        const forms = await this.transitionForms(entry);
        // Both from the base class, and both about the same failure: a
        // transition that writes nothing and reports success. WordPress sent
        // `status: undefined`, got a 200, and left a whole import unpublished.
        const form = this.offeredTransition(forms, args.id);
        this.assertDeclared(args.data, form.schema, args.id);

        if (args.id === 'publish') {
          await this.fetchJson(
            `/api/${this.collectionPlural}/${entry.documentId}`,
            {
              method: 'PUT',
              params: { status: 'published' },
              body: { data: args.data ?? {} },
            },
          );
          return null;
        }
        if (args.id === 'update') {
          if (Object.keys(args.data ?? {}).length) {
            await this.write(entry, args.data);
          }
          return null;
        }
        // Unpublishing needs the companion route: Strapi's content API has no
        // counterpart to publishing — `?status=draft` answers 200 and leaves
        // the published variant in place, and there is no unpublish action.
        // A 404 here means the deployment has no companion, which is a
        // deployment fact worth saying out loud rather than a retraction that
        // quietly did nothing.
        await this.fetchJson(
          `/api/hydra/unpublish/${this.collection}/${entry.documentId}`,
          { method: 'POST', body: {} },
        );
        return null;
      }

      case 'reference.resolve': {
        // A documentId survives a rename, which is the whole point of storing
        // one: Strapi's documentId is stable for the life of the document
        // while slug, title and therefore path are not.
        const payload = await this.fetchJson(
          `/api/${this.collectionPlural}/${args.id}`,
          { params: { status: this.readStatus } },
        );
        const entry = payload?.data;
        if (!entry) {
          throw new AdapterError(`No document ${args.id}`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        const path = (await this.addressingMap()).get(entry.documentId);
        if (!path) {
          throw new AdapterError(
            `Document ${args.id} has no resolvable path`,
            { code: 'NOT_FOUND', status: 404 },
          );
        }
        return {
          id: entry.documentId,
          path,
          title: entry.title,
          // Strapi serves no pages, so it has no public URL for a document to
          // offer — the class comment says why. siteBaseUrl is where this
          // deployment's frontend answers; without one configured the only
          // origin the adapter knows of is Strapi's own.
          url: `${this.siteBaseUrl}${path}`,
        };
      }

      case 'asset.upload': {
        // Strapi's media library is a plugin with its own flat store, not part
        // of the content collection — so an upload has no parent, exactly as in
        // WordPress. parentPath is accepted and ignored, which is what the
        // contract's comment says it expects of such a CMS.
        const binary = Uint8Array.from(atob(args.data), (c) => c.charCodeAt(0));
        const form = new FormData();
        form.append(
          'files',
          new Blob([binary], { type: args.contentType }),
          args.filename,
        );
        // Not through requestJson: that one is JSON in and JSON out, and
        // setting Content-Type by hand on a multipart body loses the boundary
        // that undici generates. Uploads are outside the read cache anyway.
        const res = await fetch(`${this.cmsBaseUrl}/api/upload`, {
          method: 'POST',
          headers: {
            ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
          },
          body: form,
        });
        if (!res.ok) {
          // Say what Strapi said: its upload errors name the reason (size
          // limit, refused mime type, provider misconfiguration) and a bare
          // status is unactionable.
          const detail = await res.text().catch(() => '');
          throw new AdapterError(
            `Upload failed: ${res.status}${detail ? ` \u2014 ${detail.slice(0, 400)}` : ''}`,
            { code: 'UPLOAD_FAILED', status: res.status, data: detail },
          );
        }
        // One file per `files` part, but the endpoint always answers with an
        // array. Reading [0] of an empty one would hand back `undefined` as a
        // document, so check.
        const uploaded = (await res.json())?.[0];
        if (!uploaded) {
          throw new AdapterError('Strapi accepted the upload but returned no file', {
            code: 'UPLOAD_FAILED',
            status: 502,
          });
        }
        this.invalidateReads();
        return this.assetToDocument(uploaded);
      }

      case 'asset.imageUrl': {
        const file = await this.fileForPath(args.path);
        // Strapi generates a responsive format only when the original is
        // larger than that breakpoint, so a small image legitimately has none.
        // The original is always a valid rendition of itself, so serve it
        // rather than failing a request the CMS can satisfy.
        const format = file.formats?.[args.scale];
        const url = format?.url ?? file.url;
        if (!url) {
          throw new AdapterError(`File ${file.id} has no retrievable URL`, {
            code: 'NOT_FOUND',
            status: 404,
          });
        }
        return this.absoluteUrl(url);
      }

      // The ways in, beside the credential this adapter already holds.
      //
      // Strapi authenticates this adapter with an API token, and the content
      // API advertises no login providers; the users-permissions plugin's
      // sign-in is a JWT exchange, not an option a site offers a visitor.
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
        // An API token is not a user. Strapi's /api/users/me belongs to the
        // users-permissions plugin and answers for a JWT session, so a token-based
        // client has no identity to report beyond the token itself — which is the
        // honest answer, and it still lets the admin show WHO is editing.
        // The probe has to be a request only a CREDENTIAL can make. The
        // collection itself is not one: this fixture grants the public role
        // find/findOne so the public-read tests can be answered honestly, so
        // reading it proves nothing about the token. The companion schema
        // route is behind Strapi's default auth, which is exactly the
        // question being asked.
        const res = await fetch(
          `${this.cmsBaseUrl}/api/hydra/schema/${this.collection}`,
          {
            headers: this.token
              ? { Authorization: `Bearer ${this.token}` }
              : {},
            method: 'HEAD',
          },
        );
        if (res.status === 401 || res.status === 403) {
          throw new AdapterError('strapi: the API token was rejected', {
            code: 'UNAUTHORIZED',
            status: res.status,
          });
        }
        return { id: 'api-token', username: 'api-token', roles: ['full-access'] };
      }

      case 'auth.logout':
        // There is no session to end server-side — an API token is revoked in
        // Strapi's own admin, not over the content API — so the credential is
        // dropped HERE, which is the part that matters: what makes a logout a
        // logout is that this client can no longer read as that user. Leaving
        // the token in place would leave a working credential behind a UI that
        // says it signed out.
        this.token = null;
        this.invalidateReads();
        return null;

      default:
        return super.dispatch(intent, args);
    }
  }
}
