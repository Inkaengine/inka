/**
 * Which result fields can be mapped onto which block fields, and with which
 * conversion (a `convertFieldValue` targetType).
 *
 * One rule, read by the mapping widget (the targets it offers a source, and the
 * conversion it stores), the editor's load check of a config's mappings, and
 * the content check of a listing's stored mapping. A mapping it refuses would
 * make items the editor can't hold: a list in a text field, an image object in
 * a title, a date wrapped as a link.
 *
 * Pure, with no imports beyond its own package.
 */
import { ADDRESS_SOURCE } from './catalogAddress.js';

/** A source's declared `type` (sourceFields, the catalog) → the kind of value it gives. */
const KIND_OF_SOURCE_TYPE = {
  string: 'text',
  image: 'image',
  date: 'date',
  array: 'list',
  boolean: 'boolean',
};

/** The source `type`s a mapping widget may declare. */
export const SOURCE_TYPES = Object.keys(KIND_OF_SOURCE_TYPE);

/** The source `type` that gives values of a kind: a column's, once columnKind knows it. */
export function sourceTypeOfKind(kind) {
  const type = SOURCE_TYPES.find((name) => KIND_OF_SOURCE_TYPE[name] === kind);
  if (!type) throw new Error(`No source type gives a ${kind}.`);
  return type;
}

/** The catalog fields a linked page or listing result gives, by kind. */
export const CATALOG_SOURCE_KINDS = {
  [ADDRESS_SOURCE]: 'address',
  title: 'text',
  description: 'text',
  image: 'image',
  hasPreviewImage: 'boolean',
  Subject: 'list',
  created: 'date',
  modified: 'date',
  effective: 'date',
  expires: 'date',
  start: 'date',
  end: 'date',
};

/**
 * The kind of value a source gives. The address is its own kind (it can become
 * a link); otherwise its declared `type` says. A type with no conversion throws.
 */
export function sourceKind(source, sourceDef) {
  if (source === ADDRESS_SOURCE) return 'address';
  const kind = KIND_OF_SOURCE_TYPE[sourceDef?.type];
  if (!kind) {
    throw new Error(
      `Mapping source "${source}" has type ${JSON.stringify(sourceDef?.type)}, which Inka has no ` +
        `conversion for (${Object.keys(KIND_OF_SOURCE_TYPE).join(', ')}).`,
    );
  }
  return kind;
}

/**
 * The kind of value a content type's field gives, from its schema as Plone's
 * `@types/<type>` serves it; null when Inka has no conversion for it (rich
 * text, a number, an image, a list of anything but strings).
 */
export function kindOfContentField(def) {
  if (def.widget === 'date' || def.widget === 'datetime') return 'date';
  if (def.type === 'array') return def.items?.type === 'string' ? 'list' : null;
  if (def.type === 'boolean') return 'boolean';
  if (def.type === 'string' && def.widget !== 'richtext') return 'text';
  return null;
}

/**
 * The kind of value a site's own catalog column gives (one a mapping offers
 * through a vocabulary, as `plone.app.vocabularies.MetadataFields` names them).
 *
 * A column has no type of its own: the catalog fills it from the object
 * attribute of the same, exact name. So the field of that name says: on the
 * edited page's type first; else on the site's other types, since a column can
 * be filled by a few types only (an event's `start`). Types that hold it
 * differently are refused rather than guessed between; a column no type has a
 * field for is filled by an indexer, and is text.
 *
 * @param {string} column
 * @param {Object} site
 * @param {Object} site.contentTypes - type name → its `@types/<type>` schema
 * @param {string} site.pageType - the edited page's type
 * @returns {{ kind: string|null, problem?: string }}
 */
export function columnKind(column, site) {
  if (!site?.contentTypes) {
    throw new Error(`The kind of column "${column}" comes from the site's content types, and none were given.`);
  }
  const { contentTypes, pageType } = site;
  const fieldIn = (type) => contentTypes[type]?.properties?.[column];
  const typed = (type) => {
    const kind = kindOfContentField(fieldIn(type));
    return kind
      ? { kind }
      : { kind: null, problem: `"${column}" is a field of ${type} whose value Inka has no conversion for.` };
  };
  if (fieldIn(pageType)) return typed(pageType);
  const holders = Object.keys(contentTypes).filter(fieldIn);
  if (holders.length === 0) return { kind: 'text' };
  const kinds = new Map(holders.map((type) => [type, kindOfContentField(fieldIn(type))]));
  if (new Set(kinds.values()).size > 1) {
    const each = [...kinds].map(([type, kind]) => `${type} a ${kind ?? 'value Inka has no conversion for'}`).join(', ');
    return { kind: null, problem: `"${column}" holds different things on different types (${each}), so there is no telling what a result gives.` };
  }
  return typed(holders[0]);
}

/**
 * What a block field holds, as a mapping target, or null when nothing can be
 * mapped onto it: a choice (a result's value need not be one of its tokens), a
 * region, an object, a number.
 */
export function targetKind(wrapped) {
  // Copy-from-target wraps a linked field, keeping the field itself here.
  const def = wrapped?.widget === 'copyFromTargetField' ? wrapped.baseWidget : wrapped;
  if (!def || def.choices || def.items?.choices || def.vocabulary) return null;
  if (def.widget === 'blocks_layout' || def.widget === 'object_list') return null;
  // `mode` says how many the author can pick, so it says what the target
  // holds: one image reference, one link, or several. 'multiple' is the
  // widget's own default, so an undeclared mode means several. Answering
  // 'link' for every non-image mode offered a multi field the conversion that
  // gives ONE reference, which would quietly reduce it to its first.
  // A schema's `return` beats the mode (storedLinkShape), as it does in
  // Volto's widget.
  if (def.widget === 'object_browser') {
    if (def.mode === 'image') return 'image_link';
    return storedLinkShape(undefined, def) === 'single' ? 'link' : 'links';
  }
  if (def.widget === 'url') return 'link';
  if (def.widget === 'image') return 'image';
  if (def.widget === 'slate' || def.type === 'slate') return 'slate';
  if (def.widget === 'textarea') return 'textarea';
  if (def.widget === 'date' || def.widget === 'datetime') return 'date';
  // Volto's free list widgets: a list of strings (one with choices is out above).
  if (def.widget === 'array' || def.widget === 'token') return 'list';
  if (def.widget) return null; // a widget this rule doesn't know: nothing offered
  if (def.type === 'boolean') return 'boolean';
  if (def.type === 'array') return 'list';
  if (def.type === 'string' || def.type === undefined) return 'string';
  return null;
}

/**
 * The conversion (a `convertFieldValue` targetType) a field's widget calls for,
 * or null when its value needs none. The one derivation: converting a block,
 * pulling from a linked page and storing a listing's mapping all use it.
 *
 * A `url` field holds the object-browser link list, `[{ '@id': url }]`, as the
 * editor's url widget writes it, so it takes `link`, like `object_browser`.
 *
 * @param {string} widget - The widget name from the schema field
 * @param {Object} fieldDef - The full field definition (to check mode, etc.)
 */
export function widgetToTargetType(widget, fieldDef, fieldName) {
  if (widget === 'object_browser') {
    // `mode` says how many the author can pick, so it says which type: one
    // image reference, one link, or several. 'multiple' is the widget's own
    // default, so an undeclared mode means several. A schema's `return` beats
    // the mode (storedLinkShape), as it does in Volto's widget.
    if (fieldDef?.mode === 'image') return 'image_link';
    return storedLinkShape(fieldName, fieldDef) === 'single' ? 'link' : 'links';
  }
  // An image widget stores what storedImageShape says (#880), as the editor
  // writes it: a plain url under a name the server resolves (`image`, its
  // image_field/image_scales beside it on the block), else ONE image
  // reference (`image_link`, its scales inside). The shape depends on the
  // field's name, so a caller that doesn't give it is refused.
  if (widget === 'image') {
    if (typeof fieldName !== 'string') {
      throw new Error('widgetToTargetType: an image widget\'s conversion depends on the field\'s name; none given');
    }
    const shape = storedImageShape(fieldName, fieldDef);
    if (shape === 'string') return 'image';
    if (shape === 'single') return 'image_link';
    return 'links';
  }
  if (widget === 'url') return 'link';
  if (widget === 'slate') return 'slate';
  if (widget === 'textarea') return 'textarea';
  return null;
}

const unwrap = (def) => (def?.widget === 'copyFromTargetField' ? def.baseWidget : def);

/**
 * The field NAMES whose plain string value plone.restapi resolves — and gives
 * `image_scales` to — all on its own: `ResolveUIDSerializerBase.fields`.
 *
 * This list is the whole reason a widget:image field's stored shape is not a
 * matter of taste. For a name in here, a bare string is resolved to the
 * image's URL and the scale table is attached beside it on the block. For any
 * OTHER name the string is left untouched: no resolution, no scales, so the
 * only form that survives a round trip is an object, whose `@id` is resolved
 * wherever it sits.
 */
export const SERVER_RESOLVED_STRING_FIELDS = new Set(['url', 'href', 'preview_image']);

const IMAGE_SHAPES = new Set(['string', 'single', 'multiple']);

const LINK_SHAPES = new Set(['single', 'multiple']);

/**
 * The shape an `object_browser` field stores: 'single' (one reference object)
 * or 'multiple' (a list of them).
 *
 * `mode` decides, because that is what decides how many the author can pick:
 * 'link' and 'image' are single pickers, 'multiple' is the multi one, and the
 * widget's own default is 'multiple'. A schema can say so outright with
 * `return`, which ObjectBrowserWidget already reads (:214-218).
 *
 * The list is not a reference-encoding convention -- it is the widget's own
 * SELECTION list, capped by maximumSelectionSize. A field that holds one link
 * inherited it from the widget, not from anything that needed a list, and two
 * readers here then assumed it unconditionally.
 */
export function storedLinkShape(fieldName, fieldDef) {
  const def = unwrap(fieldDef);
  const declared = def?.return;
  if (declared !== undefined) {
    if (!LINK_SHAPES.has(declared)) {
      throw new Error(
        `${fieldName}: return: ${JSON.stringify(declared)} is not a shape a link field stores ` +
          `(expected ${[...LINK_SHAPES].join(', ')})`,
      );
    }
    return declared;
  }
  return def?.mode === 'link' || def?.mode === 'image' ? 'single' : 'multiple';
}

/**
 * The references a link field's value names, as a list, whichever shape it is
 * stored in: one object, or a list of them.
 *
 * For READING: a reader wants the references, and which shape they arrived in
 * is the field's business. Asking every reader to know is how one field ends
 * up read two ways.
 *
 * A bare STRING names no reference here, and is deliberately not read as one.
 * It cost two bugs in one afternoon to learn that: a convenience conversion
 * from string to `{ '@id': … }` made the editor's validation accept a plain
 * string in a link field, and made _linkUrl stop refusing one -- both of which
 * existing tests were asserting against, because the link widget cannot edit a
 * string and a reader that tolerates one hides the data that needs fixing.
 */
export function linkRefs(value) {
  if (value === null || value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.filter(
    (item) => !!item && typeof item === 'object' && !Array.isArray(item)
      && typeof item['@id'] === 'string',
  );
}

/**
 * The shape a `widget: 'image'` field stores: 'string', 'single' (one object)
 * or 'multiple' (a list of them).
 *
 * Derived from the field's NAME, because that is what the server's own rule
 * keys on (SERVER_RESOLVED_STRING_FIELDS). A schema can say so explicitly with
 * `return`, the same option ObjectBrowserWidget already takes, for a field
 * whose consumer knows better than the name does.
 *
 * Why it matters beyond scales: Volto's image block REQUIRES the string.
 * restapi's ImageBlockDeserializer calls `path2uid(block["url"])` with no type
 * check, so an object there raises AttributeError and every save of that page
 * returns 500 — an outage that took 63 pages of a production site with it.
 *
 * @param {string} fieldName - the field's name in the block schema
 * @param {Object} fieldDef - its definition (unwrapped if copy-from-target)
 */
export function storedImageShape(fieldName, fieldDef) {
  const declared = unwrap(fieldDef)?.return;
  if (declared !== undefined) {
    if (!IMAGE_SHAPES.has(declared)) {
      throw new Error(
        `${fieldName}: return: ${JSON.stringify(declared)} is not a shape anything stores ` +
          `(expected ${[...IMAGE_SHAPES].join(', ')})`,
      );
    }
    return declared;
  }
  // A single reference, not a list of one. `multiple` exists for a field that
  // really holds several; nothing here does, and a selection list wrapping one
  // image was only ever the picker's own value shape leaking into storage.
  return SERVER_RESOLVED_STRING_FIELDS.has(fieldName) ? 'string' : 'single';
}

/**
 * `url` as the given shape stores it, with `title` beside it where the shape
 * has room for one. An absent title is left out rather than stored as
 * undefined: the object is content, and a key with no value reads as one.
 */
export function imageValueInShape(shape, url, title) {
  if (shape === 'string') return url;
  const entry = title === undefined ? { '@id': url } : { '@id': url, title };
  return shape === 'single' ? entry : [entry];
}

/**
 * The address a field holds, read at the shape its SCHEMA declares -- the
 * inverse of `imageValueInShape`. One shape, one way to read it: no sniffing,
 * because the declaration already said which it is.
 *
 * A value that is not in its declared shape reads as absent. That is
 * deliberate: the shape checks (blockFieldErrors, the content validator, block
 * sanity) are what report a wrong shape, and a reader that quietly accepted any
 * shape is how a field could hold two different ones for a week without anyone
 * noticing.
 */
export function urlInShape(shape, value) {
  if (value == null) return undefined;
  if (shape === 'string') return typeof value === 'string' && value !== '' ? value : undefined;
  const entry = shape === 'single' ? value : Array.isArray(value) ? value[0] : undefined;
  const id = entry == null || typeof entry !== 'object' ? undefined : entry['@id'];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/**
 * The whole `onChange(id, value, meta)` call for an image field, as
 * `[value, meta]`.
 *
 * Where the metadata goes follows the shape, and is not a free choice either.
 * `image_field` and `image_scales` beside the field (onChange's third
 * argument, which imageMetadata.js puts on the block, as core's
 * Blocks/Image/Edit.jsx:30-35 does) only mean anything where the server
 * resolves the block-level value -- the three names in
 * SERVER_RESOLVED_STRING_FIELDS. Under any other name they would sit next to a
 * value the server never resolved, describing nothing. There the metadata goes
 * INSIDE the object, which is where the serializer puts it on the way back.
 *
 * A pending reference (pendingImages.js) travels the same way: withUploaded
 * recurses, so a ref at `@id` has the uploaded image's URL put in its place
 * and its scales set inside that same object.
 *
 * @param {'string'|'single'|'multiple'} shape - from storedImageShape()
 * @param {string} url - the image's URL, path, or pending ref
 * @param {Object} [meta] - `{ title, image_field, image_scales }`, any absent
 */
export function imageOnChangeArgs(shape, url, meta) {
  const present = Object.fromEntries(
    Object.entries(meta ?? {}).filter(([, value]) => value !== undefined),
  );
  if (shape === 'string') {
    return [url, Object.keys(present).length ? present : undefined];
  }
  const entry = { '@id': url, ...present };
  return [shape === 'single' ? entry : [entry], undefined];
}

/**
 * kind → target kind → the conversions that give a value the field holds.
 * Every one is named: a listing stores its mapping, and its renderer, which
 * has no schema, converts by what is stored, so no entry may leave it out. An
 * image is always `image_link`: `image` reduces a result's image object to its
 * `@id` (the page's address), and `link` drops its scales.
 */
const ACCEPTED = {
  address: {
    link: ['link'], links: ['links'],
    string: ['string'], textarea: ['textarea'], slate: ['slate'],
  },
  text: { string: ['string'], textarea: ['textarea'], slate: ['slate'] },
  image: {
    image_link: ['image_link'], image: ['image_link'],
    link: ['image_link'], links: ['image_link'],
  },
  date: { date: ['string'], string: ['string'], textarea: ['textarea'] },
  list: { list: ['array'], string: ['string'], textarea: ['textarea'], slate: ['slate'] },
  boolean: { boolean: ['boolean'] },
};

/** Whether a source of `kind`, converted as `conversion`, gives what `def` holds. */
export function isAccepted(kind, def, conversion) {
  const target = targetKind(def);
  return Boolean(conversion && target && ACCEPTED[kind]?.[target]?.includes(conversion));
}

/**
 * The conversion to record for a source of `kind` mapped onto `def`: the one
 * its widget calls for, when that gives what the field holds; else the one the
 * source needs (a list into text is joined: `string`). undefined: nothing makes
 * it fit, so it isn't offered.
 */
export function conversionFor(kind, def, fieldName) {
  const field = unwrap(def);
  const derived = widgetToTargetType(field?.widget, field, fieldName);
  if (isAccepted(kind, def, derived)) return derived;
  return ACCEPTED[kind]?.[targetKind(def)]?.[0];
}
