/**
 * Every content type's schema, as Plone's `@types/<type>` serves it, by type
 * name: what a site's own catalog column holds (mappingConversions.columnKind)
 * comes from them. Loaded once per session and shared by the mapping widget
 * and the save check.
 *
 * One type's schema failing leaves that type out, and says which, rather than
 * failing them all: Plone answers 500 for a type whose schema plone.restapi
 * can't serialise (`@types/Collection` on Plone 6.2), and the save that
 * awaits this must not hang on a type it isn't saving. A type left out is
 * asked for again next time; the ones that loaded are kept. A failed list of
 * types is not kept either.
 */
import Api from '@plone/volto/helpers/Api/Api';

let pending = null;
// Schemas already loaded, kept while a type that failed is asked for again.
let loaded = {};

export function loadContentTypeSchemas() {
  if (!pending) {
    const api = new Api();
    pending = api.get('/@types').then(async (types) => {
      const wanted = types.filter((type) => !type.id || !loaded[type.id]);
      const results = await Promise.allSettled(
        wanted.map(async (type) => {
          if (!type.id) throw new Error(`@types lists a type with no id: ${JSON.stringify(type)}`);
          return [type.id, await api.get(`/@types/${encodeURIComponent(type.id)}`)];
        }),
      );
      const failed = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          const [id, schema] = result.value;
          loaded[id] = schema;
        } else {
          failed.push({ type: wanted[index].id ?? wanted[index]['@id'], reason: result.reason });
        }
      });
      if (failed.length) {
        console.warn(
          `Some content types' schemas could not be loaded, so they are left out: ${failed
            .map(({ type, reason }) => `${type} (${reason?.message ?? reason})`)
            .join(', ')}`,
        );
        // Asked for again next time: a failure may not last.
        pending = null;
      }
      const listed = new Set(types.map((type) => type.id));
      return Object.fromEntries(Object.entries(loaded).filter(([id]) => listed.has(id)));
    });
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}
