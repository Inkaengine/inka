/**
 * What "Make template" can make, and how each kind is saved: the frontend's
 * choice, sent in its settings (`templateKinds`) with the rest of its config,
 * per page. Inka has no folder or content type of its own, and gives none of
 * the values a meaning: how a frontend tells its kinds apart again (a content
 * type, a folder, a field) is its own business.
 *
 *   templateKinds: [
 *     { title: 'Snippet', create: { '@type': 'Snippet', folder: '/templates' } },
 *   ]
 *
 * `create` is what a new template of that kind gets: its content type
 * (`@type`), the folder it starts in (`folder`; the editor can save it
 * anywhere that takes the type) and any other fields of that type.
 * A frontend that names no kinds offers no Make template.
 */

/**
 * @param {Object} [settings] - the admin's config.settings
 * @returns {Array<{title: string, type: string, folder: string, fields: Object}>}
 */
export function templateKinds(settings) {
  const kinds = settings?.templateKinds;
  if (kinds === undefined) return [];
  if (!Array.isArray(kinds)) {
    throw new Error(`The frontend's templateKinds must be a list, got ${JSON.stringify(kinds)}`);
  }
  return kinds.map((kind) => {
    const { title, create = {} } = kind || {};
    if (typeof title !== 'string' || !title) {
      throw new Error(`A template kind needs a title: ${JSON.stringify(kind)}`);
    }
    const { '@type': type, folder, ...fields } = create;
    if (typeof type !== 'string' || !type) {
      throw new Error(`Template kind "${title}" needs the content type to save it as (create['@type']).`);
    }
    if (typeof folder !== 'string' || !folder) {
      throw new Error(`Template kind "${title}" needs the folder a new one starts in (create.folder).`);
    }
    return { title, type, folder: folder.replace(/\/+$/, '') || '/', fields };
  });
}
