/**
 * Reading Drupal as a VISITOR — no adapter, no session.
 *
 * See the note in the Plone reader for why a public read is its own problem.
 *
 * OPTIONAL: thin wrappers over documented JSON:API requests, and over the
 * companion module's for what JSON:API cannot answer: which page is at an
 * address, and what a menu holds.
 */

/** The most JSON:API gives in one page, whatever is asked for. */
const PAGE_MAX = 50;

const descending = (order) => String(order).startsWith('desc');

const sortField = (sortOn) => (sortOn === 'sortable_title' ? 'title' : sortOn);

const byAttribute = (field, order) => (a, b) =>
  (descending(order) ? -1 : 1) *
  String(a.attributes[field]).localeCompare(String(b.attributes[field]), undefined, {
    numeric: true,
  });

/**
 * @param {object} options
 * @param {string} options.cmsBaseUrl
 * @param {typeof globalThis.fetch} [options.fetch]
 */
export function createPublicReader({ cmsBaseUrl, fetch: fetchImpl = globalThis.fetch }) {
  const base = cmsBaseUrl.replace(/\/+$/, '');
  const jsonApi = { headers: { Accept: 'application/vnd.api+json' } };

  /** The companion module's answer, or null when a visitor may not have it. */
  async function companion(route) {
    const res = await fetchImpl(`${base}/hydra/${route}`);
    return res.ok ? res.json() : null;
  }

  /** The node at an address, or null when a visitor cannot read one there. */
  async function nodeAt(path) {
    const found = await companion(`node?${new URLSearchParams({ path })}`);
    if (!found) return null;
    const res = await fetchImpl(
      `${base}/jsonapi/node/${found.type}/${found.id}`,
      jsonApi,
    );
    return res.ok ? (await res.json()).data : null;
  }

  /** Every page below this one in the menu, or null when there is no menu. */
  async function idsUnder(path) {
    const menu = await companion('menu/main');
    if (!menu) return null;
    const below = [];
    let level = menu.links.filter((link) => link.node?.path === path);
    while (level.length) {
      const parents = new Set(level.map((link) => link.id));
      level = menu.links.filter((link) => parents.has(link.parent));
      below.push(...level.flatMap((link) => (link.node ? [link.node.id] : [])));
    }
    return below;
  }

  return {
    /** A node's blocks, or null when it is not readable. */
    async blocks(path) {
      const node = await nodeAt(path);
      if (!node) return null;
      const raw = node.attributes?.field_hydra_blocks;
      if (!raw) return {};
      try {
        return JSON.parse(raw).blocks ?? {};
      } catch {
        return {};
      }
    },

    /**
     * A LISTING, as a visitor: published nodes under a path, optionally
     * narrowed by text.
     *
     * The SUBSET a public listing needs — a path scope, a text search, a sort
     * and a page — rather than the whole querystring language. A frontend
     * holds the stored query in the vocabulary THIS adapter's
     * `querystring.getIndexes` advertised (`menu_parent`, `title`), so there
     * is nothing to translate: building a query out of those names is this
     * CMS's own job and is done here, not in a shared builder. Anything this
     * cannot express must fail rather than be dropped, because a
     * listing that quietly ignored a criterion shows the wrong content with no
     * sign that anything went wrong.
     *
     * `filter[status]=1` is what makes it a VISITOR's listing: unpublished
     * nodes are readable to an editor and must not appear here.
     */
    async listing({ query = [], text, contextPath = '/', sortOn, sortOrder, start = 0, size = 25 } = {}) {
      const params = new URLSearchParams();
      params.set('filter[status]', '1');
      // The criteria arrive in DRUPAL's vocabulary, because that is what this
      // CMS's getIndexes advertises and therefore what a listing block stored.
      // Nothing is translated on the way in; this file knows what its own
      // index names mean, which is the only place that knowledge belongs.
      let scope = null;
      for (const { i, v } of query) {
        const value = Array.isArray(v) ? v[0] : v;
        if (i === 'menu_parent') {
          scope = String(value);
        } else if (i === 'title') {
          params.set('filter[t][condition][path]', 'title');
          params.set('filter[t][condition][operator]', 'CONTAINS');
          params.set('filter[t][condition][value]', String(value));
        } else {
          throw new Error(
            `drupal public listing: no read for the '${i}' index. It is one ` +
              `this adapter advertises, so add it here rather than dropping ` +
              `it — a listing that ignores a criterion shows the wrong ` +
              `content and looks right.`,
          );
        }
      }
      // No criteria at all means this page's own subtree, which is what Volto
      // shows for an unconfigured listing.
      if (scope === null) scope = contextPath;
      if (text) {
        params.set('filter[q][condition][path]', 'title');
        params.set('filter[q][condition][operator]', 'CONTAINS');
        params.set('filter[q][condition][value]', text);
      }
      if (sortOn) {
        params.set('sort', `${descending(sortOrder) ? '-' : ''}${sortField(sortOn)}`);
      }
      const listed = (nodes) =>
        nodes.map((node) => ({
          path: node.attributes.path?.alias ?? '',
          title: node.attributes.title,
        }));

      if (scope === '/') {
        params.set('page[offset]', String(start));
        params.set('page[limit]', String(size));
        const res = await fetchImpl(`${base}/jsonapi/node/page?${params}`, jsonApi);
        if (!res.ok) return null;
        const body = await res.json();
        return { items: listed(body.data), total: body.meta.count };
      }

      // The menu is what puts one page under another, and JSON:API cannot ask it.
      // So: the pages below this one by id, a request's worth at a time, and the
      // order and the page of results worked out here, over all of them.
      const ids = await idsUnder(scope);
      if (!ids) return null;
      const found = [];
      for (let at = 0; at < ids.length; at += PAGE_MAX) {
        const some = new URLSearchParams(params);
        some.set('filter[id][operator]', 'IN');
        some.set('page[limit]', String(PAGE_MAX));
        for (const id of ids.slice(at, at + PAGE_MAX)) {
          some.append('filter[id][value][]', id);
        }
        const res = await fetchImpl(`${base}/jsonapi/node/page?${some}`, jsonApi);
        if (!res.ok) return null;
        found.push(...(await res.json()).data);
      }
      const ordered = sortOn
        ? found.sort(byAttribute(sortField(sortOn), sortOrder))
        : ids.flatMap((id) => found.filter((node) => node.id === id));
      return { items: listed(ordered.slice(start, start + size)), total: found.length };
    },

    /**
     * Everything a frontend needs to RENDER the node, from one request.
     *
     * The same JSON:API read as `blocks`, keeping the title: a frontend draws
     * both, and an anonymous view has no adapter to ask for the rest.
     */
    async document(path) {
      const node = await nodeAt(path);
      if (!node) return null;
      let stored = { blocks: {}, blocks_layout: { items: [] } };
      try {
        stored = JSON.parse(node.attributes?.field_hydra_blocks ?? '{}');
      } catch {
        // Unparseable stored blocks are an empty page, not a failed read: the
        // node IS readable, which is what a visitor's frontend has to act on.
      }
      return {
        path,
        title: node.attributes?.title ?? '',
        blocks: stored.blocks ?? {},
        blocksLayout: stored.blocks_layout ?? stored.blocksLayout ?? { items: [] },
      };
    },

    /**
     * The menu, which in Drupal is the hierarchy — its nodes are flat, so
     * menu_link_content is where the tree lives.
     *
     * From the companion module: JSON:API answers a visitor asking for menu
     * links with an empty list, not a refusal.
     */
    async navigation() {
      const menu = await companion('menu/main');
      if (!menu) return null;
      return menu.links
        .filter((link) => !link.parent && link.enabled)
        .map((link) => ({ path: link.node?.path ?? '', title: link.title }));
    },
  };
}
