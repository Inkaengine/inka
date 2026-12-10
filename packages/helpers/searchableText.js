import { getChildBlockEntries, getChildFields, templateIdsMatch } from './index.js';
import { SLATE_SCHEMA, joined, nodeText, regionsGuide, schemaOf, templateOwned } from './blockText.js';
import { getAllContainerFields } from './blockPath.js';
import { PAGE_BLOCK_UID, buildBlockPathMap, getBlockSchema } from './buildBlockPathMap.js';

/**
 * What a page is found by. plone.restapi's indexer visits every block in a block's `blocks` or
 * `data.blocks`, and reads each one's `searchableText` if it has one. So each block it visits
 * carries its own text, plus the text of whatever it can't reach: object lists (table cells,
 * form questions) and regions in any other object. Nothing is indexed twice. See the frontend
 * guide, "Search text".
 *
 * A block's own text: the fields a person writes, as the schema for that block resolves them
 * (translatableFieldIds, the same answer a translator gets), so a field it isn't showing is
 * left out. A block type that needs another order names its fields (`searchableFields` in its
 * config: plain data, because a frontend's config crosses the bridge as JSON).
 *
 * The format is the frontend's choice (`searchableTextFormat` in its settings):
 *   - 'text', the default: the words, as plone.restapi indexes them.
 *   - 'html': HTML that marks each field, so the same value is a translator's source (see the
 *     frontend guide, "Search text"): each field an element holding its text, with its path in
 *     the block (`data-field`, keys and list positions as JSON Pointer writes them); slate keeps
 *     its markup (`data-format="slate"`); a picked item's title is found but not translated. Its
 *     words (htmlText) are the text's. plone.restapi indexes searchableText as it is, so the
 *     backend needs an add-on that reads it as HTML.
 */
export const SEARCHABLE_TEXT_FORMATS = ['text', 'html'];

function formatOf(options) {
  const format = options.format ?? 'text';
  if (!SEARCHABLE_TEXT_FORMATS.includes(format)) {
    throw new Error(`searchableText format "${format}": not one of ${SEARCHABLE_TEXT_FORMATS.join(', ')}`);
  }
  return format;
}

// A copy with no search text at any depth: what follows sets it where it belongs. A slate
// block's `plaintext` goes too: restapi reads it when a block has no searchableText, and
// nothing keeps it up to date, so it could only be read as an old version.
const DERIVED = new Set(['searchableText', 'plaintext']);
function withoutText(value) {
  if (Array.isArray(value)) return value.map(withoutText);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (!DERIVED.has(key)) out[key] = withoutText(child);
  }
  return out;
}

// The blocks in a map, each with its text. Unlisted ones are left: they aren't on the page.
function withBlockTexts(container, options) {
  const blocks = { ...container.blocks };
  for (const field of getChildFields(container)) {
    if (field.regionPath || field.isObjectList) continue;
    for (const { id, block } of getChildBlockEntries(container, field)) {
      blocks[id] = withText(block, id, options);
    }
  }
  return { ...container, blocks };
}

function withText(block, id, options) {
  const type = block['@type'];
  if (type === 'empty') return block;
  const parts = [];
  regionsGuide(block, parts);
  nodeText(block, schemaOf(block, id, options), !templateOwned(block, options), options, parts, {
    namedFields: options.fieldsFor?.(type),
    visited: true,
  });
  // The HTML holds the guide to the block's containers too, words or none (guidePiece).
  const text = formatOf(options) === 'html'
    ? parts.filter((part) => part.guide || part.text.trim()).map((part) => part.html).join('')
    : joined(parts);
  let out = block;
  if (text) out = { ...out, searchableText: text };
  if (out.blocks?.constructor === Object) out = withBlockTexts(out, options);
  if (out.data?.blocks) out = { ...out, data: withBlockTexts(out.data, options) };
  return out;
}

// The layouts the page's regions offer or force (`allowedLayouts`, by path), in every region
// at any depth: a template that is one frames the page, one an editor inserts is its content.
function forcedLayouts(page, blockPathMap, blocksConfig, intl) {
  const owners = [PAGE_BLOCK_UID, ...Object.keys(blockPathMap).filter((id) => id !== PAGE_BLOCK_UID && blockPathMap[id].path)];
  const layouts = new Set();
  for (const owner of owners) {
    for (const field of getAllContainerFields(owner, blockPathMap, page, blocksConfig, intl)) {
      for (const layout of field.allowedLayouts || []) if (typeof layout === 'string' && layout) layouts.add(layout);
    }
  }
  return [...layouts];
}

/**
 * What `withSearchableText` needs for a page, from a blocks config.
 *
 * @param {Object} blocksConfig - the site's block definitions
 * @param {Object} intl - { formatMessage }
 * @param {Object} page - the page, for rules that read it or a block's parent
 * @param {Object} [settings]
 * @param {'text'|'html'} [settings.format] - what to write: 'text' (the default) or 'html'
 * @param {function(string): string} [settings.templatePath] - a template id's path, for an id
 *   stored as a uid (`resolveuid/<uid>`), which a region's layouts don't name
 */
export function searchTextOptions(blocksConfig, intl, page, { format, templatePath = (id) => id } = {}) {
  const blockPathMap = buildBlockPathMap(page, blocksConfig, intl);
  // The ids a template's own blocks name it by: its path, or its uid as Plone stores a link.
  const ownIds = [page?.['@id'], page?.UID && `resolveuid/${page.UID}`].filter(Boolean);
  const layouts = forcedLayouts(page, blockPathMap, blocksConfig, intl);
  return {
    ownTemplate: (id) => !!id && ownIds.some((own) => templateIdsMatch(id, own)),
    layout: (id) => !!id && layouts.some((layout) => templateIdsMatch(templatePath(id), layout)),
    format: formatOf({ format }),
    schemaFor: (block, id) => {
      const type = block['@type'];
      if (!blocksConfig[type]) return type === 'slate' ? SLATE_SCHEMA : null;
      return getBlockSchema(type, intl, blocksConfig, block, page, id, blockPathMap) ?? (type === 'slate' ? SLATE_SCHEMA : {});
    },
    fieldsFor: (type) => blocksConfig[type]?.searchableFields,
  };
}

/**
 * The page with `searchableText` set on each block plone.restapi's indexer will visit. A block
 * with no text has none.
 *
 * @param {Object} formData - the page
 * @param {Object} options
 * @param {function(Object, string): Object|null} options.schemaFor - this block's resolved schema;
 *   null for a type nothing registers, which throws: we can't say what such a block holds
 * @param {function(string): string[]|undefined} [options.fieldsFor] - the fields a block type
 *   names for its text, in order, in place of the default
 * @param {'text'|'html'} [options.format] - 'text' (the default) or 'html'
 * @param {function(string): boolean} [options.ownTemplate] - whether a template id names this
 *   page: in a template's own document its blocks are its own, not left out as shared chrome
 * @param {function(string): boolean} [options.layout] - whether a template id is a layout of the
 *   page's regions: only a layout's locked blocks are left out; an inserted template's are the
 *   page's. Without it, every template's are left out
 * @returns {Object} a new page; the input is not changed
 */
export function withSearchableText(formData, options) {
  formatOf(options);
  return withBlockTexts({ ...formData, blocks: withoutText(formData.blocks) }, options);
}

// The elements that part words: HTML's block-level elements, and br. Any other element runs on
// with the text around it, so a bold syllable or a link stays inside its word.
const WORD_BREAKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'details', 'div', 'dl', 'dt',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr',
  'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'ul',
]);
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/**
 * The words of `searchableText` HTML, as the backend indexes them (collective.blockpagetranslator
 * reads it the same way): block elements and line breaks part words, other elements run on,
 * entities are decoded (numeric, and amp, lt, gt, quot, apos, nbsp), whitespace is one space.
 *
 * @param {string} html
 * @returns {string}
 */
export function htmlText(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g, (_, tag) => (WORD_BREAKS.has(tag.toLowerCase()) ? ' ' : ''))
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, ref) => {
      if (ref[0] !== '#') return NAMED[ref] ?? whole;
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return String.fromCodePoint(code);
    })
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}
