/**
 * What a text (slate) link keeps of the item it was picked from, stored beside
 * its address as `data.item`: `{ type: 'link', data: { url, item } }`.
 *
 * A frontend draws a link from it the way the item asks — a file's type and
 * size after a link to it, say — without fetching the item again. It is a
 * snapshot from when the link was picked.
 *
 * Everything the catalog returned is kept (the object browser asks for
 * metadata_fields: '_all'), so metadata a site adds later (a page count) comes
 * through with no change here. Two kinds of field are left out:
 *  - where the item is: `data.url` is the link's only address. Plone turns an
 *    internal one into a resolveuid when it is saved; a copy here would not
 *    be, and would go stale when the item moves.
 *  - who made it: people are not the link's business.
 */

/** The item's address, in any of the forms the catalog gives it. */
const ADDRESS_FIELDS = new Set(['@id', 'getURL', 'getPath', 'getRemoteUrl']);

/** Creators, contributors, authors, commentators and their e-mail. */
const PERSON_FIELD = /creator|contributor|author|commentator|email/i;

export function linkItemSnapshot(item) {
  return Object.fromEntries(
    Object.entries(item).filter(
      ([key]) => !ADDRESS_FIELDS.has(key) && !PERSON_FIELD.test(key),
    ),
  );
}

/**
 * What a link field (an object_browser widget) keeps of the item picked for
 * it, as Volto's ObjectBrowserWidget stores it on a pick: the catalog entry
 * the object browser's search returned (metadata_fields: '_all'), or only the
 * field's `selectedItemAttrs` with `@id` and `title`. A single picker stores
 * this; a multiple one a list of them.
 *
 * Markdown writes the link alone, and loading puts this snapshot back, from
 * the same function, so a link named in Markdown deploys as one picked in the
 * editor. A test pins it to the widget, which is Volto's own code.
 */
export function objectBrowserSnapshot(item, { selectedItemAttrs } = {}) {
  if (typeof item?.['@id'] !== 'string') {
    throw new Error(`a picked item names what it links to by @id, got ${JSON.stringify(item)}`);
  }
  if (!selectedItemAttrs) return { ...item };
  const keep = new Set([...selectedItemAttrs, '@id', 'title']);
  return Object.fromEntries(Object.entries(item).filter(([key]) => keep.has(key)));
}

/**
 * What the image widget keeps of a picked image beside its address: its title,
 * the field its scales are under and the scales themselves, from the catalog
 * entry the object browser's search returned. imageOnChangeArgs puts it inside
 * the reference (or beside a plain string). Loading Markdown puts back the same,
 * from this function, so a frontend knows which scales exist rather than
 * guessing.
 */
export function imagePickMeta(item) {
  return {
    title: item?.title,
    image_field: item?.image_field || 'image',
    image_scales: item?.image_scales,
  };
}
