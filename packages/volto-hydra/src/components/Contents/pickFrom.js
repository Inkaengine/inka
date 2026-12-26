/**
 * Choosing from a site's spaces: which of them a picker offers, and what it
 * stores. A space's paths are only for browsing, so none is ever stored.
 */
import { plonify } from '@volto-hydra/helpers';
import { spacesOf } from './spaces';

/** None is the pages alone, as the picker has always been. */
export const pickableSpaces = (
  siteData,
  { mode, selectableTypes = [], onlyFolderishSelectable, pagesOnly },
) => {
  const spaces = spacesOf(siteData);
  // An image is an upload, and where those have a space no page is one.
  if (mode === 'image') return spaces.filter((space) => space.holdsAssets);
  // A field that names the types it takes means pages.
  if (
    mode !== 'link' ||
    selectableTypes.length ||
    onlyFolderishSelectable ||
    pagesOnly
  ) {
    return [];
  }
  return spaces;
};

export const isImageFile = (file) =>
  file.fields.contentType.startsWith('image/');

/** An upload, as the picker's fields keep one: what uploading it gives. */
export const pickOfFile = (file) => {
  const asset = plonify('asset.upload', file);
  if (!isImageFile(file)) {
    return { '@id': asset['@id'], '@type': 'File', title: asset.title };
  }
  return { ...asset, image_field: 'image', image_scales: { image: [asset.image] } };
};

/**
 * A menu entry leads to a page (`reference`, to be read) or to an address
 * (`item`). One that does neither is a heading, and cannot be picked.
 */
export const pickOfEntry = ({ title, fields: { reference, url } }) => {
  if (reference) return { reference };
  return url ? { item: { '@id': url, '@type': 'Link', title } } : null;
};
