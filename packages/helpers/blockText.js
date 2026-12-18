import { getChildBlockEntries, getChildFields, templateIdOf, translatableFieldIds } from './index.js';
import { isObjectListRegion, regionIdField } from './regionWidgets.js';
import { isFixed, isReadOnly } from './templateMembership.js';

/**
 * A block's text, as a person reads it: the fields a person writes, as the schema for that
 * block resolves them (translatableFieldIds, the same answer a translator gets), so a field it
 * isn't showing is left out, and the text of the blocks inside it. Search indexes it
 * (searchableText.js) and a rule measures it (fieldRules.js, `<field>@chars`).
 *
 * `options.schemaFor(block, id)` gives a block's resolved schema; `options.fieldsFor(type)` the
 * fields a block type names for its text, in order, in place of the default.
 */

// A part is a string, or a piece (a field's text, with its path and HTML; fieldPiece).
export const joined = (parts) =>
  parts.map((part) => (typeof part === 'string' ? part : part.text).trim()).filter(Boolean).join(' ');

// Slate's words. Its own shape says where one word can end: blocks (paragraphs, list
// items, lists) are separate words; inline content (text leaves, with any inline
// element between them) runs on, so a bold syllable stays inside its word. An element
// holding blocks is a block even after text: a list item holds its words and then the
// list nested under it.
function slateText(nodes) {
  if (!Array.isArray(nodes)) return '';
  const inline = nodes.some((node) => typeof node?.text === 'string');
  const parts = [];
  let run = '';
  for (const node of nodes) {
    if (typeof node?.text === 'string') run += node.text;
    else if (!inline || holdsBlocks(node)) {
      parts.push(run, slateText(node?.children));
      run = '';
    } else run += inlineText(node?.children);
  }
  parts.push(run);
  return joined(parts);
}

// Inline content, as it runs on: a space at a link's edge still parts two words.
const inlineText = (nodes) =>
  (Array.isArray(nodes) ? nodes : []).map((node) => (typeof node?.text === 'string' ? node.text : inlineText(node?.children))).join('');

// Blocks hold only elements; an inline element (a link, bold) holds text.
const holdsBlocks = (node) =>
  Array.isArray(node?.children) && node.children.length > 0
  && !node.children.some((child) => typeof child?.text === 'string');

// A string, slate, a list of strings, or what a block names from a picked item
// (`[{ '@id', title }]`).
export function fieldText(value) {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  if (value.every((node) => typeof node === 'string')) return value.join(' ');
  if (value.some((node) => typeof node?.title === 'string')) {
    return value.map((node) => node?.title ?? '').join(' ');
  }
  return slateText(value);
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const escapeText = (text) => String(text).replace(/[&<>]/g, (c) => ESCAPES[c]);
const escapeAttr = (text) => String(text).replace(/[&<>"]/g, (c) => ESCAPES[c]);

// A path as JSON Pointer writes one, without its leading slash: keys and indexes, a `~` and a
// `/` inside a key escaped (`~0`, `~1`).
const pointer = (path) => path.map((key) => String(key).replace(/~/g, '~0').replace(/\//g, '~1')).join('/');

// The tag a slate element is written as: what it is in HTML, so a translator reads its
// meaning. Anything else is a span when it runs on with text, a div when it holds blocks.
const SLATE_TAGS = {
  p: 'p', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h4', h5: 'h5', h6: 'h6', ul: 'ul', ol: 'ol', li: 'li',
  blockquote: 'blockquote', strong: 'strong', b: 'b', em: 'em', i: 'i', u: 'u', s: 's', del: 'del',
  sub: 'sub', sup: 'sup', code: 'code', link: 'a', a: 'a',
};

// Slate as HTML: its words and structure, nothing else. Each element is marked with its
// position in the value, in document order (`data-slate="<n>"`), and a text leaf with marks of
// its own with its position among the leaves (`data-slate-leaf="<n>"`): a reader takes what
// an element holds besides its children (a link's address, …) from the slate it writes into,
// which is the same slate, so the text changes only when the words or the structure do.
export function slateHtml(nodes, counters = { element: 0, leaf: 0 }) {
  if (!Array.isArray(nodes)) return '';
  return nodes.map((node) => {
    if (typeof node?.text === 'string') {
      const leaf = counters.leaf++;
      const marked = Object.keys(node).some((key) => key !== 'text');
      return marked
        ? `<span data-slate-leaf="${leaf}">${escapeText(node.text)}</span>`
        : escapeText(node.text);
    }
    if (!node || typeof node !== 'object') return '';
    const tag = SLATE_TAGS[node.type] ?? (holdsBlocks(node) ? 'div' : 'span');
    const element = counters.element++;
    return `<${tag} data-slate="${element}">${slateHtml(node.children, counters)}</${tag}>`;
  }).join('');
}

const isSlate = (value) =>
  Array.isArray(value) && value.length > 0
  && value.every((node) => node && typeof node === 'object' && (Array.isArray(node.children) || typeof node.text === 'string'));

/**
 * A field's text, with where it is and how a translator reads it: `{ path, text, html }`. The
 * HTML is an element holding the text, its path in the block in `data-field`; slate keeps its
 * markup (`data-format="slate"`); a picked item's title is the item's own, found but not
 * translated (`data-format="reference"`, `translate="no"`).
 *
 * `more` is additional attributes for each word of a list of words, paths written as
 * `data-field`'s (labelledAttributes).
 */
export function fieldPiece(value, path, more = '') {
  const field = `data-field="${escapeAttr(pointer(path))}"`;
  if (typeof value === 'string') {
    return { path, text: value, html: `<div ${field}${more}>${escapeText(value)}</div>` };
  }
  if (Array.isArray(value) && value.length && value.every((node) => typeof node === 'string')) {
    return {
      path,
      text: value.join(' '),
      html: value.map((item, i) => (item.trim() ? fieldPiece(item, [...path, i], more).html : '')).join(''),
    };
  }
  const text = fieldText(value);
  if (!text.trim()) return { path, text: '', html: '' };
  if (Array.isArray(value) && value.some((node) => typeof node?.title === 'string')) {
    return { path, text, html: `<div ${field} data-format="reference" translate="no">${escapeText(text)}</div>` };
  }
  if (isSlate(value)) {
    return { path, text, html: `<div ${field} data-format="slate">${slateHtml(value)}</div>` };
  }
  return { path, text, html: `<div ${field}>${escapeText(text)}</div>` };
}

// A block a layout owns: the layout frames every page using it, so it finds none of them. In
// the template's own document (`options.ownTemplate(id)`: the id names the document being read)
// its blocks are its own: a person writes them there, and a translator reads them. A template
// an editor inserts into a page's content (`options.layout(id)` false) is the page's content.
export function templateOwned(block, options) {
  if (!isFixed(block) || !isReadOnly(block)) return false;
  const id = templateIdOf(block);
  if (options?.ownTemplate?.(id)) return false;
  return options?.layout ? options.layout(id) : true;
}

export function schemaOf(block, id, options) {
  const schema = options.schemaFor(block, id);
  if (!schema) {
    throw new Error(`Block text: no schema for block type "${block['@type']}"`);
  }
  return schema;
}

// The text of a block no visit will reach, and of everything in it.
function unreachedBlockText(block, id, options, parts, path = []) {
  const type = block['@type'];
  if (type === 'empty') return;
  regionsGuide(block, parts, path);
  nodeText(block, schemaOf(block, id, options), !templateOwned(block, options), options, parts, {
    namedFields: options.fieldsFor?.(type),
    path,
  });
}

// A block, or an object or item inside one. `own` is whether its fields are the page's; its
// children decide for themselves. `visited` is a node whose regions restapi walks itself.
// `path` is where the node is in the block whose text this is: each field is pushed as a
// piece (fieldPiece) at its own path.
export function nodeText(node, schema, own, options, parts, { idField, namedFields, visited, path = [] } = {}) {
  const properties = schema.properties || {};
  if (own) {
    const fields = namedFields?.filter((id) => id in properties) ?? translatableFieldIds(schema);
    for (const id of fields) {
      if (id !== idField) parts.push(fieldPiece(node[id], [...path, id], labelledAttributes(properties[id], path)));
    }
  }
  for (const [field, def] of Object.entries(properties)) {
    if (def?.widget === 'object' && def.schema) {
      if (node[field]) {
        nodeText(node[field], def.schema, own, options, parts, {
          visited: visited && field === 'data',
          path: [...path, field],
        });
      }
    } else if (def?.widget === 'object_list') {
      objectListText(node, field, def, own, options, parts, path);
    } else if (def?.widget === 'blocks_layout' && !visited) {
      regionText(node, field, options, parts, path);
    }
  }
  // Regions the schema doesn't declare (a container's default `items`). Its objects'
  // are reached through the objects above.
  for (const field of getChildFields(node)) {
    if (!field.regionPath && !(field.region in properties) && !visited) {
      regionText(node, field.region, options, parts, path);
    }
  }
}

/**
 * A list of words that are values as well as words (a form's plain options: each is the answer
 * it submits): its schema's `multilingual_options.labels` names the field, beside it, its
 * translation's `{ label, value }` go in, and `switch` a field turned on to use them. Said on
 * each word for a reader with no schema, as `data-format` says how a field is read.
 */
function labelledAttributes(def, path) {
  const { labels, switch: on } = def?.multilingual_options ?? {};
  if (def?.type !== 'array' || !labels) return '';
  const at = (field) => escapeAttr(pointer([...path, field]));
  return ` data-labels="${at(labels)}"${on ? ` data-switch="${at(on)}"` : ''}`;
}

// A region's blocks are in the node's `blocks`, under their keys.
export function regionText(node, region, options, parts, path = []) {
  for (const { id, block } of getChildBlockEntries(node, { region })) {
    unreachedBlockText(block, id, options, parts, [...path, 'blocks', id]);
  }
}


// An object list's items are reached by position, not by their ids: a reader needs no schema.
function objectListText(node, field, def, own, options, parts, path = []) {
  const items = node[field] || [];
  // A list nothing keys has no ids to give.
  if (items.length && def.idField) parts.push(guidePiece('list', [...path, field], def.idField));
  for (const [index, item] of items.entries()) {
    const at = [...path, field, index];
    const type = item[def.typeField || '@type'];
    if (type) unreachedBlockText({ ...item, '@type': type }, item[regionIdField(def, `field "${field}"`)], options, parts, at);
    else if (def.schema) {
      regionsGuide(item, parts, at);
      nodeText(item, def.schema, own, options, parts, { idField: def.idField, path: at });
    } else throw new Error(`Block text: no type or schema for an item of "${field}"`);
  }
}

/**
 * A container, named for a reader with no schema: one that gives a translation's blocks new ids,
 * at every depth, as Inka's Translate does (cloneBlocksForTranslation). It has no words.
 *   - `regions`: the object at `path` holds `blocks`, and every list in its `blocks_layout`
 *     names keys of them.
 *   - `list`: the array at `path` is an object list, its items keyed by `idField`.
 */
export function guidePiece(kind, path, idField) {
  const at = escapeAttr(pointer(path));
  const html = kind === 'list'
    ? `<div data-list="${at}" data-id-field="${escapeAttr(idField)}"></div>`
    : `<div data-regions="${at}"></div>`;
  return { path, text: '', html, guide: true };
}

// The objects in a block holding its regions, the block's own and any in its objects, found
// from the data as the container API finds them (getChildFields).
export function regionsGuide(block, parts, path = []) {
  const holders = new Set();
  for (const field of getChildFields(block)) {
    if (field.isObjectList) continue;
    const at = [...path, ...(field.regionPath || [])];
    const key = pointer(at);
    if (holders.has(key)) continue;
    holders.add(key);
    parts.push(guidePiece('regions', at));
  }
}

// Inka holds the core text block's schema, not a frontend's config.
export const SLATE_SCHEMA = { properties: { value: { widget: 'slate' } } };

/**
 * The text of one field of a block. A region (blocks_layout or object_list) is the text of
 * everything in it, at any depth, a space between blocks; any other field is its own text,
 * whole: a textarea keeps its line breaks, slate's paragraphs are a space apart.
 *
 * @param {Object} node - the block
 * @param {string} field - the field's name
 * @param {Object|undefined} def - the field's definition, when the block's schema is known
 * @param {Object} options - as for nodeText: `schemaFor`, and optionally `fieldsFor`
 * @returns {string}
 */
export function fieldTextOf(node, field, def, options) {
  const parts = [];
  if (isObjectListRegion(def)) {
    objectListText(node, field, def, !templateOwned(node, options), options, parts);
  } else if (def?.widget === 'blocks_layout' || Array.isArray(node?.blocks_layout?.[field])) {
    regionText(node, field, options, parts);
  } else {
    return fieldText(node?.[field]);
  }
  return joined(parts);
}
