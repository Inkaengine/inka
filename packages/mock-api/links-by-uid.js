/**
 * Blocks with every link to an item stored by the item's uid
 * (`resolveuid/<uid>`), as Plone stores a link an editor saves.
 *
 * plone.restapi's block deserializer does it on save (its ResolveUID, Image
 * and Slate deserializers): a `url`, `href` or `preview_image` string at any
 * depth, any `{"@id": …}` (a picker's, a block's `@template`), and a
 * `{"@type": "URL", "value": …}`. plone.exportimport's import skips that
 * step and stores blocks as they are, so an export written with paths would
 * leave them paths: they would follow no move, and a translation could not
 * be pointed at the item's translation. A JSON export stores them by uid.
 *
 * As path2uid does, what follows the item stays after the uid: a view
 * (`/@@download/file`, a trailing `view`), a fragment, a query. A link to the
 * site root, to somewhere else or to nothing in the export is left as it is.
 */

const LINK_FIELDS = new Set(['url', 'href', 'preview_image']);
// A trailing Plone view, which names no item of its own.
const VIEWS = new Set(['view', 'download', 'image_view_fullscreen']);

/**
 * `url` stored by uid, or as it was when it is no path to an item `uidOf`
 * knows. `uidOf(path)` is the uid of the item at a site path, or undefined.
 */
export function linkByUid(url, uidOf) {
  if (!url.startsWith('/') || url.startsWith('//') || url === '/') return url;
  const cut = Math.min(...['#', '?', '/@@', '/++'].map((m) => url.indexOf(m)).filter((i) => i > 0), url.length);
  const rest = url.slice(cut);
  const path = decodeURIComponent(url.slice(0, cut)).replace(/\/+$/, '');
  const uid = uidOf(path);
  if (uid) return `resolveuid/${uid}${rest}`;
  const at = path.lastIndexOf('/');
  const head = path.slice(0, at);
  const last = path.slice(at + 1);
  const viewed = head && VIEWS.has(last) ? uidOf(head) : undefined;
  return viewed ? `resolveuid/${viewed}/${last}${rest}` : url;
}

/** A copy of `value` (a page's blocks) with every link stored by uid. */
export function linksByUid(value, uidOf, field = null) {
  if (typeof value === 'string') return LINK_FIELDS.has(field) ? linkByUid(value, uidOf) : value;
  if (Array.isArray(value)) return value.map((item) => linksByUid(item, uidOf, field));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '@id' && typeof item === 'string') out[key] = linkByUid(item, uidOf);
    else if (key === 'value' && value['@type'] === 'URL' && typeof item === 'string') out[key] = linkByUid(item, uidOf);
    else out[key] = linksByUid(item, uidOf, key);
  }
  return out;
}

/**
 * The reverse of `linkByUid`: `resolveuid/<uid>` back to the site path of the
 * item it names. `pathOf(uid)` is that path, or undefined for a uid the caller
 * does not know — then the link is left as it is, like any other string.
 *
 * What follows the uid followed the item (a view, a fragment, a query), so it
 * is simply kept: the forward direction appended it unchanged.
 */
export function linkByPath(url, pathOf) {
  const m = /^resolveuid\/([^/#?]+)(.*)$/.exec(url);
  if (!m) return url;
  const path = pathOf(m[1]);
  return path ? path + m[2] : url;
}

/** A copy of `value` (a page's blocks) with every link back to a site path. */
export function linksByPath(value, pathOf, field = null) {
  if (typeof value === 'string') return LINK_FIELDS.has(field) ? linkByPath(value, pathOf) : value;
  if (Array.isArray(value)) return value.map((item) => linksByPath(item, pathOf, field));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === '@id' && typeof item === 'string') out[key] = linkByPath(item, pathOf);
    else if (key === 'value' && value['@type'] === 'URL' && typeof item === 'string') out[key] = linkByPath(item, pathOf);
    else out[key] = linksByPath(item, pathOf, key);
  }
  return out;
}
