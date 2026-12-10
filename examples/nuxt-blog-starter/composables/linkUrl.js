/**
 * The address a link field holds, for a page on the site and an outside address
 * alike. Unset or empty is no link; anything that names no reference is
 * refused, not guessed at.
 *
 * Read in either shape, because both are stored: ONE reference object where the
 * field's picker selects one thing (`mode: 'link'`, `mode: 'image'`), a list
 * where it selects several (`mode: 'multiple'`). A field holding one link used
 * to store a list of one, from when the object browser was thought to give only
 * lists.
 */
export default function linkUrl(value) {
  if (value == null || (Array.isArray(value) && value.length === 0)) return '';
  const ref = Array.isArray(value) ? value[0] : value;
  if (typeof ref?.['@id'] !== 'string') {
    throw new Error(`a link is stored as {"@id": url}, got ${JSON.stringify(value)}`);
  }
  return ref['@id'];
}
