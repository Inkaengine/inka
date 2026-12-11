/**
 * The token a save is checked against: has this page changed since it was read?
 *
 * Ordinarily that is the page's modification date, which the CMS keeps for
 * every content item and which is exact and free. A Plone SITE ROOT is not a
 * content item, though — it has no Dublin Core dates at all (`modified` and
 * `created` both answer null) — and it is the homepage, so it is edited like
 * any other page. Reading `modified` there gave undefined, and the save then
 * refused with "read at 0, now undefined": the homepage could not be edited
 * through the agent API at all.
 *
 * The fallback is a digest of the page itself, so a change still shows up as a
 * different token. It is NOT a list of fields to hash: everything the page
 * holds is hashed, so a type's own fields, and any field added later, are
 * covered with nothing to keep up to date. Two kinds of key are subtracted,
 * each for what it IS rather than which type it is on:
 *
 *   ambient — moves for reasons that are not an edit to this page. A folder's
 *     `items`/`items_total` change when a child is added anywhere beneath it;
 *     `lock` flips whenever anyone opens the editor, the agent's own included,
 *     which would make every edit conflict with its own read.
 *
 *   derived — computed by the API on the way out and never stored.
 *     `image_scales` is generated on read, so a scale made between two reads
 *     would otherwise read as somebody having edited the page.
 *
 * Note this is not CMFEditions versioning: it is a concurrency token, and it
 * works whether or not a type has versioning turned on.
 */

/** Not this page's content: present in the answer, but not part of what was written. */
const AMBIENT = new Set([
  'items', 'items_total', 'parent', 'lock',
  'is_folderish', 'next_item', 'previous_item',
]);

/** Computed by the API on read, at any depth. */
const DERIVED = new Set(['image_scales']);

const withoutDerived = (value) => {
  if (Array.isArray(value)) return value.map(withoutDerived);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !DERIVED.has(key))
        .map(([key, held]) => [key, withoutDerived(held)]),
    );
  }
  return value;
};

/** The page as it was written to, in a form two reads agree on. */
const canonical = (content) => stable(
  Object.fromEntries(
    Object.entries(content)
      .filter(([key]) => !key.startsWith('@') && !AMBIENT.has(key))
      .map(([key, value]) => [key, withoutDerived(value)]),
  ),
);

/** JSON with every object's keys in order, so key order cannot shift the token. */
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * The version of a page as the CMS answers it: its modification date, or a
 * digest of the page when the CMS keeps no date for it (a site root).
 */
export async function versionOf(content) {
  if (content.modified) return content.modified;
  const bytes = new TextEncoder().encode(canonical(content));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex.slice(0, 16)}`;
}
