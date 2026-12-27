/**
 * A row of Contents with its values said as the CMS says them: a page's
 * `status` of `publish` is "Published", which is the title its index has for it.
 *
 * @param {object} item - the row
 * @param {object} columns - what may be shown, by name (see columnsFromIndexes)
 */
export function asShown(item, columns) {
  const said = {};
  for (const [name, { titles }] of Object.entries(columns)) {
    // Volto's row draws Plone's state itself, from its id, with a colour.
    if (!titles || name === 'review_state' || !(name in item)) continue;
    const say = (value) => titles[value]?.title ?? value;
    said[name] = Array.isArray(item[name])
      ? item[name].map(say)
      : say(item[name]);
  }
  return { ...item, ...said };
}
