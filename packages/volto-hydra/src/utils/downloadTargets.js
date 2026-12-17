/**
 * What an item offers to download, for the link picker's Downloads level.
 *
 * A download link is `<item>/@@download/<field>`: Plone serves the field's file
 * as an attachment, and keeps an internal link to it working when the item
 * moves (it stores `resolveuid/<uid>/@@download/<field>`). Frontends already
 * read such an address as a download, and editors type it by hand, so the
 * picker makes the same address rather than a new kind of link.
 *
 * Which fields are downloads is the type schema's to say, never a list of type
 * names: every file field (`widget: "file"`, as plone.restapi describes a
 * NamedFile field), on any type, including a site's own types with several
 * files and no primary field. An image field counts only on an image type
 * (`settings.imageObjects`): on an Image the image is the item, on a page it is
 * a preview, which no one links to as a download.
 */

/**
 * The fields of a type that can be downloaded, in the order its form shows
 * them (fieldsets first, then any field no fieldset names).
 *
 * @param {object} schema - the type's schema, as @types/<type> serves it
 * @param {string} typeName
 * @param {string[]} imageTypes - settings.imageObjects
 * @returns {Array<{field: string, title: string}>}
 */
export function fileFieldsOf(schema, typeName, imageTypes) {
  const properties = schema.properties;
  const inFieldsets = (schema.fieldsets || []).flatMap((set) => set.fields);
  const ordered = [
    ...inFieldsets,
    ...Object.keys(properties).filter((name) => !inFieldsets.includes(name)),
  ];
  const isImageType = imageTypes.includes(typeName);
  return ordered
    .filter((name) => {
      const widget = properties[name]?.widget;
      return widget === 'file' || (widget === 'image' && isImageType);
    })
    .map((field) => ({ field, title: properties[field].title }));
}

/**
 * The downloads an item has: its file fields that hold a file.
 *
 * The address is made from the item's path and the field's name, not from the
 * serialized `download`, which is absolute in Plone and relative in places.
 *
 * @param {string} itemPath - the item's site path, e.g. `/reports/annual`
 * @param {object} content - the item, as the content API serves it
 * @param {object} schema - its type's schema
 * @param {string[]} imageTypes - settings.imageObjects
 * @returns {Array<{field: string, title: string, filename: string,
 *   contentType: string, size: number, url: string}>}
 */
export function downloadTargets(itemPath, content, schema, imageTypes) {
  return fileFieldsOf(schema, content['@type'], imageTypes)
    .filter(({ field }) => content[field])
    .map(({ field, title }) => ({
      field,
      title,
      filename: content[field].filename,
      contentType: content[field]['content-type'],
      size: content[field].size,
      url: `${itemPath}/@@download/${field}`,
    }));
}

const DOWNLOAD_URL = /^(.*)\/@@download\/([^/#?]+)$/;

/**
 * The item and field a download address names, or null for any other address
 * (a page, a page's fragment).
 *
 * @param {string} url - a site path
 * @returns {{item: string, field: string} | null}
 */
export function parseDownloadUrl(url) {
  const match = DOWNLOAD_URL.exec(url);
  return match ? { item: match[1], field: match[2] } : null;
}

/**
 * A size as Plone's catalog gives it (`getObjSize`): "19.5 KB", "1.2 MB".
 * A frontend shows it after a link to a file, as it does for a picked File.
 */
export function humanSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * What picking a download hands the link: its address, and the item details a
 * picked item carries (a link keeps them beside its address), with the file's
 * own type and size in place of the item's.
 *
 * @param {object} target - one of downloadTargets()
 * @param {object} content - the item
 */
export function downloadPick(target, content) {
  return {
    '@id': target.url,
    title: content.title,
    portal_type: content['@type'],
    mime_type: target.contentType,
    getObjSize: humanSize(target.size),
  };
}
