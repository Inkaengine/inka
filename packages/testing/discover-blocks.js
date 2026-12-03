/**
 * Crawls a Plone REST API to discover one example of each (block @type, variation) pair.
 *
 * Used by globalSetup to write .discovered-blocks.json, which the
 * block-sanity spec reads at module load time to parametrize tests.
 *
 * Works against any Plone API (mock or real) — no filesystem access needed.
 * When blocksConfig (schemas) is provided, also discovers object_list sub-blocks.
 *
 * @typedef {{ blockType: string, variation: string, blockId: string, pagePath: string, blockData: Object, isListing: boolean }} DiscoveredBlock
 */

import { isObjectListRegion, regionIdField } from '@volto-hydra/helpers/regionWidgets.js';
import { isFixed, isReadOnly, slotOf, templateIdOf } from '@volto-hydra/helpers/templateMembership.js';

/**
 * Build a map of blockType → { fieldName → idField } for object_list fields.
 * A list region with no idField throws (regionIdField): none is assumed.
 * @param {Object} blocksConfig - Block schemas from initBridge INIT message
 * @returns {Map<string, Map<string, string>>}
 */
function buildObjectListFieldsMap(blocksConfig) {
  const map = new Map();
  for (const [blockType, blockDef] of Object.entries(blocksConfig || {})) {
    const props = blockDef?.blockSchema?.properties;
    if (!props) continue;
    for (const [fieldName, fieldDef] of Object.entries(props)) {
      if (isObjectListRegion(fieldDef)) {
        if (!map.has(blockType)) map.set(blockType, new Map());
        map.get(blockType).set(fieldName, regionIdField(fieldDef, `block "${blockType}" field "${fieldName}"`));
      }
    }
  }
  return map;
}

/**
 * Build a map of (parentType, field) → allowedBlocks[] for every container
 * field that declares allowedBlocks (object_list subblocks + blocks_layout
 * child containers). Sanity coverage needs one content example per
 * (parentType, field, subType) tuple.
 * @param {Object} blocksConfig - Block schemas from initBridge INIT message
 * @returns {Array<{parentType: string, field: string, allowedBlocks: string[]}>}
 */
function buildAllowedBlocksList(blocksConfig) {
  const out = [];
  for (const [blockType, blockDef] of Object.entries(blocksConfig || {})) {
    const props = blockDef?.blockSchema?.properties;
    if (!props) continue;
    for (const [fieldName, fieldDef] of Object.entries(props)) {
      const widget = fieldDef?.widget;
      if (widget !== 'object_list' && widget !== 'blocks_layout') continue;
      const allowedBlocks = fieldDef?.allowedBlocks;
      if (!Array.isArray(allowedBlocks) || allowedBlocks.length === 0) continue;
      out.push({ parentType: blockType, field: fieldName, allowedBlocks });
    }
  }
  return out;
}

/**
 * The field whose value names the @type of the items a listing/grid renders.
 * A listing declares it on `schemaEnhancer.inheritSchemaFrom.typeField` (it has
 * no blocks field); a grid declares `itemTypeField` on its blocks_layout /
 * object_list field. The value that field holds MUST be a registered block type
 * — expandListingBlocks stamps it onto every expanded item's `@type`, so a value
 * that isn't a real block type makes every result render as "Unimplemented".
 * Returns the field name, or null when the block renders no dynamic items.
 */
function itemTypeFieldOf(blockDef) {
  const tf = blockDef?.schemaEnhancer?.inheritSchemaFrom?.typeField;
  if (tf) return tf;
  const props = blockDef?.blockSchema?.properties || {};
  for (const def of Object.values(props)) {
    if (def && typeof def === 'object' && def.itemTypeField) return def.itemTypeField;
  }
  return null;
}

/**
 * Every region a block type declares: a `blocks_layout` field, or an
 * `object_list` whose items hold blocks (subBlocks !== false) — the same test as
 * isRegionField() in packages/helpers/regionWidgets.js. A block that declares
 * no region field but restricts its children (allowedBlocks / defaultBlockType
 * on the block itself) has the default `items` region.
 *
 * What an emptied region gets is NOT decided here: the sanity test empties each
 * one with the admin's own code (ensureEmptyBlockIfEmpty, via the mock parent),
 * which seeds the default type, the single allowed type, or an `@type: "empty"`
 * placeholder when the region names neither. Checking every region covers all
 * three, without a second copy of that rule.
 * @returns {Array<{parentType: string, field: string}>}
 */
function regionFields(blocksConfig) {
  const out = [];
  for (const [blockType, blockDef] of Object.entries(blocksConfig || {})) {
    const props = blockDef?.blockSchema?.properties || {};
    const fields = Object.entries(props)
      .filter(([, def]) => def?.widget === 'blocks_layout' || (def?.widget === 'object_list' && def.subBlocks !== false))
      .map(([name]) => name);
    if (!fields.length && (blockDef?.allowedBlocks || blockDef?.defaultBlockType)) fields.push('items');
    for (const field of fields) out.push({ parentType: blockType, field });
  }
  return out;
}

/**
 * Does this block hold blocks in this region? A blocks_layout region lists them
 * in `blocks_layout[field]` (or `field.items`); an object_list region is the
 * array itself.
 */
function holdsBlocksIn(blockData, field) {
  const data = blockData || {};
  const list = data.blocks_layout?.[field] ?? data[field];
  const items = Array.isArray(list) ? list : list?.items;
  return Array.isArray(items) && items.length > 0;
}

/**
 * A template's locked block, which an editor can't empty: the empty-region
 * sweep passes over it. A block in a template's open slot carries the
 * template's id but is the page's own, emptied like any other block.
 */
function isLockedExample(b) {
  return !!(isReadOnly(b.blockData) || /\/templates\//.test(b.pagePath));
}

/**
 * A case for each region that some container fills and no kept example does.
 *
 * Discovery keeps a rich and a simple example per type, and the empty-region
 * sweep chooses among the kept cases only. A region one container alone fills —
 * a layout's right sidebar when every other example uses the left — would be
 * emptied on an example that doesn't draw it. That container is rendered too.
 *
 * @param kept - the cases discovery kept
 * @param holders - a map of containers kept as a region's holder
 *   (offerRegionHolder). Each ENTRY says which region it fills (`field`), so
 *   the key is only an identity here and is never read: it used to be
 *   "blockType|field" and parsed back, which made the join's separator part of
 *   this function's contract with its callers and its tests.
 */
function regionHolderCases(kept, holders) {
  const added = [];
  // Only an example the sweep can empty covers a region: a template's locked
  // instance filling it is passed over there (buildEmptyRegionCases).
  const covered = (type, field) =>
    [...kept, ...added].some((b) => b.blockType === type && !isLockedExample(b) && holdsBlocksIn(b.blockData, field));
  for (const example of holders.values()) {
    if (covered(example.blockType, example.field)) continue;
    added.push({ ...example, kind: `holds:${example.field}` });
  }
  return added;
}

/**
 * Each block once, as it was first found: one found as a sample AND as a
 * sub-type's filler is one render, and that render walks everything inside it.
 * A block is its page and its id: ids are unique on a page, not across pages
 * (two fixtures can both call their search "search-block").
 *
 * @param {Array<{pagePath: string, blockId: string}>} entries in the order found
 */
function oncePerBlock(entries) {
  const byBlock = new Map();
  for (const entry of entries) {
    const key = `${entry.pagePath} ${entry.blockId}`;
    if (!byBlock.has(key)) byBlock.set(key, entry);
  }
  return [...byBlock.values()];
}

/**
 * Offer a container that fills a region as that region's holder (see
 * regionHolderCases). The first one met is kept, unless it is locked and this
 * one is not: the sweep passes over a locked example, and every layout
 * template's own instance fills its rail and tends to be met first.
 *
 * @param holders - "blockType|field" -> the holder kept so far
 */
function offerRegionHolder(holders, key, candidate) {
  const kept = holders.get(key);
  if (!kept || (isLockedExample(kept) && !isLockedExample(candidate))) holders.set(key, candidate);
}

/**
 * Pair each region with a real discovered container example, so the sanity test
 * has a page and block to load and empty. Regions whose container has no content
 * example anywhere are skipped (nothing to empty). Plus one case for the PAGE's
 * own regions (field `*`: every region the page has), on a page with no template
 * content — a template's regions hold locked blocks an editor can't empty.
 * @param {Object} blocksConfig
 * @param {DiscoveredBlock[]} blocks - discoverBlocks() output
 * @returns {Array<{parentType: string, field: string, pagePath: string, blockId: string}>}
 */
function buildEmptyRegionCases(blocksConfig, blocks) {
  // Prefer an example an editor can empty (see isLockedExample).
  // A page holding template content at all, open slots included.
  const isTemplated = (b) => !!(templateIdOf(b.blockData) || isLockedExample(b));
  // Then an example with blocks in THIS region: a container may draw only some
  // of its regions (a layout whose setting picks the left or the right
  // sidebar), and one that has content in a region draws it. Emptying a region
  // its example doesn't draw checks nothing but that setting.
  const holds = (b, field) => holdsBlocksIn(b.blockData, field);
  const rank = (b, field) => (isLockedExample(b) ? 0 : 2) + (holds(b, field) ? 1 : 0);
  const cases = [];
  for (const { parentType, field } of regionFields(blocksConfig)) {
    let example;
    for (const b of blocks || []) {
      if (b.blockType !== parentType) continue;
      if (!example || rank(b, field) > rank(example, field)) example = b;
    }
    if (!example) continue;
    cases.push({ parentType, field, pagePath: example.pagePath, blockId: example.blockId });
  }
  // A page holding template content — by the same test as the examples above: a
  // definition need not name itself, so a templateId alone misses one. The site
  // root is passed over too: it's the one page a site's own layout tends to own.
  const templated = new Set((blocks || []).filter(isTemplated).map((b) => b.pagePath));
  const plainPage = [...new Set((blocks || []).map((b) => b.pagePath))]
    .filter(Boolean)
    .sort()
    .find((p) => !templated.has(p) && p !== '/');
  if (plainPage) cases.push({ parentType: 'page', field: '*', pagePath: plainPage, blockId: '_page' });
  return cases;
}

/**
 * Everything that can be wrong about a listing inside a container.
 *
 * A listing has no presentation of its own: the container decides what its query
 * results become, through the item type chosen on the listing and that type's
 * `fieldMappings['@default']` recipe. Three things therefore have to line up,
 * and none of them is checked by an example of the container, or of the
 * listing, alone:
 *
 *  1. `no-example` — the container ALLOWS a listing and no content puts one
 *     there, so the pairing is never rendered by anything.
 *  2. `pinned-type-not-allowed` — the listing's type field pins a value (a
 *     `choices` entry, or a `default` with no `blocksField` tying it to the
 *     container) that the container does not allow. A default WITH
 *     `blocksField` is resolved against the container's allowed types, so it
 *     is a preference, not a pin.
 *     The container then imposes its own type at render while the listing's
 *     stored field mapping was computed for the pinned one.
 *  3. `item-type-without-default-mapping` — the container allows an item type
 *     that has no `@default` recipe, so a listing can never populate it.
 *
 * (2) is the one that shipped. A listing pinned `default: 'link'` and sat in a
 * grid whose allowedBlocks are card/contentBlock; the mapping was computed for
 * a link (`Title → Text`) and the grid rendered cards, which have no `text`.
 * Every result came out blank — right count, right type, right place, no
 * content — and every test stayed green.
 *
 * A "listing" is recognised by CONFIG, not by name: a block whose
 * `inheritSchemaFrom` recipe declares a `mappingField` turns query results into
 * items of another type. True of any frontend, not just the one this was found
 * on.
 *
 * @param {Object} blocksConfig
 * @param {DiscoveredBlock[]} blocks - discoverBlocks() output
 * @returns {Array<{kind: string, parentType: string, field: string, listingType: string, itemType?: string}>}
 */
function collectListingContainerIssues(blocksConfig, blocks) {
  const listingTypes = new Set();
  for (const [blockType, blockDef] of Object.entries(blocksConfig || {})) {
    if (blockDef?.schemaEnhancer?.inheritSchemaFrom?.mappingField) {
      listingTypes.add(blockType);
    }
  }
  if (listingTypes.size === 0) return [];

  const hasDefaultMapping = (type) =>
    Boolean(blocksConfig?.[type]?.fieldMappings?.['@default']);

  // What each container example actually contains, per field.
  const seen = new Set(); // `${parentType}\u0000${field}\u0000${childType}`
  for (const b of blocks || []) {
    const props = blocksConfig?.[b.blockType]?.blockSchema?.properties || {};
    for (const field of Object.keys(props)) {
      for (const childType of subTypesInField(b.blockData, field)) {
        seen.add(`${b.blockType}\u0000${field}\u0000${childType}`);
      }
    }
    // A block picked where it sits (the placement pass) renders that pairing
    // as itself: `placement` is its container type and region.
    if (b.placement) {
      const dot = b.placement.lastIndexOf('.');
      seen.add(`${b.placement.slice(0, dot)}\u0000${b.placement.slice(dot + 1)}\u0000${b.blockType}`);
    }
  }

  const issues = [];
  for (const { parentType, field, allowedBlocks } of buildAllowedBlocksList(blocksConfig)) {
    for (const listingType of allowedBlocks) {
      if (!listingTypes.has(listingType)) continue;
      const where = { parentType, field, listingType };

      // 1. Is the pairing rendered anywhere?
      if (!seen.has(`${parentType}\u0000${field}\u0000${listingType}`)) {
        issues.push({ kind: 'no-example', ...where });
      }

      // The item types this container OFFERS a listing — which is what the
      // dropdown shows: siblings, minus other listings, FILTERED to those with a
      // `@default` recipe (`filterConvertibleFrom: '@default'`). The filter is
      // the point: a general container like a section allows slate, image and
      // table alongside everything else, and none of those is a listing item
      // type. Demanding a @default from every allowed sibling reported twenty
      // non-problems on the first real config it met.
      const offered = allowedBlocks.filter(
        (t) => t !== listingType && !listingTypes.has(t) && hasDefaultMapping(t),
      );

      // 3. The container must offer SOMETHING a listing can become. An empty
      // list means the type dropdown is empty: a listing can be added here and
      // can never render as anything.
      if (offered.length === 0) {
        issues.push({ kind: 'no-convertible-item-type', ...where });
      }

      // 2. The listing must not pin a type this container forbids.
      const recipe = blocksConfig?.[listingType]?.schemaEnhancer?.inheritSchemaFrom;
      const typeFieldName = recipe?.typeField;
      const typeField =
        typeFieldName &&
        blocksConfig?.[listingType]?.blockSchema?.properties?.[typeFieldName];
      if (typeField) {
        const pinned = new Set();
        // A default is a pin only when nothing ties it to the container. With
        // `blocksField` the choices ARE the container's allowed types and
        // blockSync resolves the default against them (kept if allowed, else
        // the first allowed), so it can never land outside them.
        if (typeof typeField.default === 'string' && !typeField.blocksField) {
          pinned.add(typeField.default);
        }
        for (const choice of typeField.choices || []) {
          pinned.add(Array.isArray(choice) ? choice[0] : choice);
        }
        for (const itemType of pinned) {
          if (!offered.includes(itemType)) {
            issues.push({ kind: 'pinned-type-not-allowed', ...where, itemType });
          }
        }
      }
    }
  }
  return issues;
}

/**
 * For a parent block's data, return the set of sub-block types present in
 * the given container field. Handles both object_list shape (array of items
 * with field_type/@type) and blocks_layout shape (ids in {items:[]} that
 * resolve to blocks dict entries with @type).
 */
function subTypesInField(blockData, field) {
  const types = new Set();
  // blocks_layout REGION: a blocks_layout field named `items` keeps its ids at
  // `blocks_layout.items`, pointing into the shared `blocks` dict — the same
  // lookup the runtime does (getChildEntries in packages/helpers). Reading only
  // `blockData[field]` missed every container stored this way: discovery reported
  // context navs as having no navItem and no listing example while two real
  // pages had both.
  const regionIds = blockData?.blocks_layout?.[field];
  if (Array.isArray(regionIds)) {
    const dict = blockData?.blocks || {};
    for (const id of regionIds) {
      const t = dict[id]?.['@type'];
      if (typeof t === 'string') types.add(t);
    }
    return types;
  }
  const value = blockData?.[field];
  if (!value) return types;
  // blocks_layout: { items: [...] } pointing into blockData.blocks
  if (typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.items)) {
    const dict = blockData?.blocks || {};
    for (const id of value.items) {
      const t = dict[id]?.['@type'];
      if (typeof t === 'string') types.add(t);
    }
    return types;
  }
  // object_list: array of items with type info
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const t = item['@type'] || item.field_type || item.type;
      if (typeof t === 'string') types.add(t);
    }
  }
  return types;
}

/**
 * Recursively extract all blocks from a content object.
 * Handles nested containers: section, gridBlock, columns, accordion, etc.
 * When objectListFields is provided, also extracts object_list sub-blocks.
 * @param {Object} blocks - Block dict keyed by ID
 * @param {string[]} [layout] - Ordered block IDs (from blocks_layout.items)
 * @param {Map} [objectListFields] - From buildObjectListFieldsMap
 * @returns {{ blockId: string, blockType: string, blockData: Object }[]}
 */
function extractBlocks(blocks, layout, objectListFields) {
  const result = [];
  const blockIds = layout || Object.keys(blocks);

  for (const blockId of blockIds) {
    const block = blocks[blockId];
    if (!block || typeof block !== 'object') continue;

    const blockType = block['@type'];
    if (!blockType) continue;

    result.push({ blockId, blockType, blockData: block });

    // Recurse into nested blocks (containers)
    if (block.blocks && typeof block.blocks === 'object') {
      result.push(...extractBlocks(block.blocks, block.blocks_layout?.items, objectListFields));
    }

    // Handle object_list fields from schema (clients items, features items, etc.)
    const knownListFields = objectListFields?.get(blockType);
    if (knownListFields) {
      for (const [fieldName, idField] of knownListFields) {
        const items = block[fieldName];
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const subId = item[idField];
          if (!subId) continue;
          // Sub-blocks from object_list use the parent's @type as a virtual type
          // e.g. clients items are "clients:item", features items are "features:item"
          result.push({
            blockId: subId,
            blockType: `${blockType}:${fieldName}`,
            blockData: item,
          });
        }
      }
    }

    // Handle arrays with nested blocks (accordion panels, slider slides, etc.)
    for (const [, value] of Object.entries(block)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item && typeof item === 'object' && item.blocks) {
            result.push(...extractBlocks(item.blocks, item.blocks_layout?.items, objectListFields));
          }
        }
      }
    }
  }

  return result;
}

/**
 * Pick a variation key from block data. Covers the common select-widget
 * field names hydra blocks use: `variation`, `template`, `variant`. Falls
 * back to `'default'` so blocks without variations still get one entry.
 */
function variationOf(blockData) {
  return (
    blockData?.variation ||
    blockData?.template ||
    blockData?.variant ||
    'default'
  );
}

/**
 * Is this document the template the block belongs to? A `templateId` is written
 * either as the template's path or as `resolveuid/<uid>`, so match both.
 *
 * @param {Object} content - The page JSON the block was found in
 * @param {string} templateId
 * @returns {boolean}
 */
function isOwnDefinition(content, templateId) {
  if (!templateId || typeof templateId !== 'string') return false;
  const ids = new Set();
  if (content?.['@id']) ids.add(new URL(content['@id'], 'http://x').pathname);
  if (content?.UID) ids.add(`resolveuid/${content.UID}`);
  if (ids.has(templateId)) return true;
  return ids.has(new URL(templateId, 'http://x').pathname);
}

/**
 * Is this document a template definition that does not name itself? A definition
 * need not: its top-level blocks hold slots and name no template at all (the same
 * test the editor's merge uses when the document is opened).
 *
 * @param {Object} content - The page JSON
 * @returns {boolean}
 */
function isUnlabelledDefinition(content) {
  const top = Object.values(content?.blocks_layout || {})
    .flatMap((ids) => (Array.isArray(ids) ? ids : []))
    .map((id) => content.blocks?.[id])
    .filter(Boolean);
  return top.some((block) => slotOf(block)) && !top.some((block) => templateIdOf(block));
}

/**
 * Can an author edit this instance, and what does it take? Only an editable
 * instance is a valid subject for the sanity checks, which click a field and
 * require it to become editable.
 *
 * A `readOnly` block stamped onto an ordinary page is a COPY of a template
 * member: the author edits the template, not the copy, so it is not a subject.
 * On the template's OWN document that same block IS the thing being authored —
 * it unlocks there like any template member (the merge gives a definition's
 * blocks a `templateInstanceId`), so it is a subject that carries the id to
 * unlock with.
 *
 * `fixed` is not a criterion at all. Fixed means position-locked — the bridge
 * uses isFixed to keep a block out of drag and edge-drag candidates — which is
 * a different thing from uneditable, the question isBlockReadonly answers. A
 * contentLayout is the clearest case: the page has exactly one and you switch
 * which layout rather than dragging it about, yet its own fields are edited in
 * the sidebar and its regions hold ordinary authored content.
 *
 * Definition pages used to be excluded outright, because ranking by richness
 * picked `alert0` in /templates/site-announcement for globalAlert — and back
 * then a definition could not be edited at all, so the subject was doomed:
 * "locked by design". Definitions unlock now, so a definition is as good a
 * subject as any other instance and richness alone decides. The exclusion also
 * hid every block whose only home is a template, which is how `footer` came to
 * report "no editable content example" while being the most-edited chrome on
 * the site.
 *
 * The caller learns only WHETHER unlocking is needed, never with what id. An
 * unlock id is a `templateInstanceId` — one APPLICATION of a template — and in
 * the general case the merge mints it (`const instanceId = uuidGenerator()`), so
 * it cannot be derived from stored content at all. Predicting it worked only for
 * the deterministic cases (a forced layout's `instanceId === templateId`, a
 * fixture storing its own, the stamp for definitions lacking one) and failed as
 * "stayed locked" for every other. The spec reads the id off the bridge instead.
 *
 * @param {Object} content - The page JSON the block was found in
 * @param {Object} blockData - The block's stored data
 * @returns {{needsUnlock: boolean}|null} null when not a subject
 */
function editableInstance(content, blockData) {
  const templateId = templateIdOf(blockData);
  const onOwnDefinition =
    isOwnDefinition(content, templateId) ||
    (!templateId && Boolean(slotOf(blockData)) && isUnlabelledDefinition(content));
  // Template CHROME (`fixed` or `readOnly`) as opposed to slot CONTENT (neither,
  // and the author's own). A `fixed` member is re-inserted from the template on
  // every render — "copy block content from a page block with the same slotId" —
  // so the copy on an ordinary page gets a freshly minted uid each load and
  // cannot be addressed by the id discovery read from stored content. The
  // definition is where it is authored and where its id is stable.
  //
  // `fixed` alone is NOT chrome: a contentLayout is fixed with no templateId,
  // position-locked rather than template-owned, and is edited in place.
  if (templateId && isFixed(blockData) && !onOwnDefinition) {
    return null;
  }
  if (isReadOnly(blockData)) {
    return onOwnDefinition ? { needsUnlock: true } : null;
  }
  return { needsUnlock: false };
}

/**
 * Discover one example of each (block type, variation) pair from a Plone API.
 *
 * @param {string} apiUrl - Base URL of the Plone API (e.g. "http://localhost:8888")
 * @param {number} [maxPages=50] - Maximum number of pages to fetch
 * @param {Object} [blocksConfig={}] - Block schemas for object_list discovery
 * @returns {Promise<DiscoveredBlock[]>} One entry per unique (blockType, variation)
 */
/**
 * Walk a slate subtree and collect structural issues:
 *  - Element nodes (have `children`) must have a string `type`.
 *  - Text leaves (have `text`) must not also have `children` or `type`.
 *  - Leaf-only nodes at root level (text without element wrapper) are invalid.
 */
/**
 * Whether a text leaf holds content that should have been separate elements.
 *
 * A single "\n" is NOT that: it is a line break, and Volto's own editor stores
 * one exactly so — Shift+Enter is editor.insertText('\n'), rendered as <br/>.
 * This rule used to reject every newline, which failed a legitimate line break
 * along with the content it was aimed at. What it is aimed at is paragraphs or
 * bullets pasted into a single leaf, which break inline-editing boundaries: a
 * blank line, or lines that start like list items.
 *
 * @param {string} text
 * @returns {string|null} what the leaf holds, or null when it is fine
 */
function paragraphShapeOf(text) {
  if (typeof text !== 'string' || !text.includes('\n')) return null;
  if (/\n[ \t]*\n/.test(text)) return 'a paragraph break (blank line)';
  const LIST_ITEM = /^[ \t]*(?:[-*+\u2022]|\d+[.)])\s/;
  const lines = text.split('\n');
  if (lines.filter((l) => LIST_ITEM.test(l)).length >= 2) return 'list items';
  return null;
}

function validateSlateNode(node, pathStr, issues) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    issues.push(`${pathStr}: non-object slate node (${typeof node})`);
    return;
  }
  const hasChildren = Array.isArray(node.children);
  const hasText = Object.prototype.hasOwnProperty.call(node, 'text');
  const hasType = typeof node.type === 'string' && node.type.length > 0;

  if (hasChildren) {
    if (!hasType) issues.push(`${pathStr}: element has children but no \`type\``);
    for (let i = 0; i < node.children.length; i++) {
      validateSlateNode(node.children[i], `${pathStr}.children[${i}]`, issues);
    }
  } else if (hasText) {
    if (hasType) issues.push(`${pathStr}: text leaf must not have \`type\``);
    const shape = paragraphShapeOf(node.text);
    if (shape) {
      const preview = node.text.replace(/\n/g, '\\n').slice(0, 80);
      issues.push(`${pathStr}: text leaf contains ${shape} — split into separate slate elements ("${preview}${node.text.length > 80 ? '…' : ''}")`);
    }
  } else {
    issues.push(`${pathStr}: node has neither \`children\` nor \`text\``);
  }
}

/**
 * Walk a block's data for slate-shaped fields (arrays whose first item looks
 * like a slate node) and record all structural issues:
 *  - A slate field always resolves to exactly ONE top-level node (see
 *    visual-editing.md "One top-level node per slate field"). Hydra normalizes
 *    extras during editing — the `value` of a `slate` BLOCK splits each extra
 *    node into its own block; a slate FIELD on any other block flattens them
 *    back into the first node — so stored data with >1 top-level node is
 *    un-normalized and breaks the one-node guarantee renderers rely on.
 *  - Missing `type` on root element.
 *  - Invalid node shapes anywhere in the tree.
 *
 * Runs against raw API data, guessing a slate value from its shape. Where the
 * schema is known, `objectListFields` names the block's object_list fields:
 * their items are records (validated as sub-blocks of their own), and a record
 * may have a `text` field (a link's text) that would otherwise look like a
 * slate leaf.
 */
function collectSlateIssues(blockData, pagePath, blockId, out, blockType, inTableCell = false, objectListFields = new Set()) {
  if (!blockData || typeof blockData !== 'object') return;
  for (const [key, value] of Object.entries(blockData)) {
    if (key.startsWith('@') || key === 'blocks' || key === 'blocks_layout') continue;
    if (objectListFields.has(key)) continue;
    if (!Array.isArray(value) || value.length === 0) continue;
    const first = value[0];
    const looksSlate =
      first && typeof first === 'object' &&
      (Array.isArray(first.children) || Object.prototype.hasOwnProperty.call(first, 'text'));
    if (!looksSlate) continue;

    const issues = [];
    if (value.length > 1 && !inTableCell) {
      // Advice differs by where the field lives, but both are invalid stored data.
      const advice =
        blockType === 'slate'
          ? 'split into separate blocks'
          : 'flatten into a single top-level node (a slate field holds exactly one)';
      issues.push(`multiple top-level nodes (${value.length}); ${advice}`);
    }
    for (let i = 0; i < value.length; i++) {
      validateSlateNode(value[i], `value[${i}]`, issues);
    }
    // A slate field's roots must be elements, not text leaves.
    for (let i = 0; i < value.length; i++) {
      const n = value[i];
      if (n && typeof n === 'object' && Object.prototype.hasOwnProperty.call(n, 'text') && !Array.isArray(n.children)) {
        issues.push(`value[${i}]: text leaf at root (must be wrapped in an element)`);
      }
    }
    if (issues.length) {
      out.push({ pagePath, blockId, field: key, issues });
    }
  }
}

/**
 * Check each field in blockData against the declared widget/type in the
 * block schema. Catches shape mismatches (e.g. `widget: 'url'` with an
 * array value) that would crash Volto's sidebar widget rendering.
 *
 * Checks performed:
 *  - `widget: 'url'` / `type: 'string'` — value is a string
 *  - `widget: 'object_browser'` / `widget: 'image'` — value is an array of
 *    objects with `@id` (Plone link format)
 *  - `widget: 'select'` / `factory: 'Choice'` — value is one of the declared
 *    choice values (accepts both `[value, label]` tuples and plain strings)
 *  - `type: 'boolean'` — value is a boolean
 *  - `type: 'number'` / `'integer'` — value is a number
 *  - `widget: 'slate'` — value is a non-empty array of slate nodes (deep
 *    structural checks stay in collectSlateIssues)
 */
// UNDECLARED_EXEMPT: the fields block data may carry that no schema declares.
// It lives with the validator (packages/content-validator/plone-content-validator.js), which ships.
import { UNDECLARED_EXEMPT, checkIntegrity } from '@inka/content-validator';

// Slate STYLES a person can actually choose from the editor's style menu
// (Volto's `settings.slate.styleMenu`, stored as a node's `styleName`). Any
// other `styleName` is content nobody can author — hand-injected — and
// block-sanity flags it.
//
// DERIVED, not listed: the set comes from what the FRONTEND declares at INIT,
// harvested by mock-parent and threaded in below. A hardcoded list would be
// wrong for every frontend but one, and this rule is asked per frontend — the
// same content is authorable against one and not another. The default stays
// empty, so a frontend that declares no menu is judged exactly as before.
let AUTHORABLE_SLATE_STYLES = new Set([]);

// Hydra's own value validator (@volto-hydra/helpers/schemaValidation.js) —
// the SAME `isValidValue` Hydra runs to strip un-authorable values on load, so
// block-sanity and the editor agree on "is this a valid value?". Loaded lazily
// in discoverBlocks.
let isValidValueFn = null;

// What an author can pick in a region (offeredSlateStyles, from
// @volto-hydra/helpers/slateStyles.js — the rules the toolbar offers styles by).
// Loaded in discoverBlocks. null until then.
let offeredSlateStylesFn = null;

// Hydra's REAL schema resolver, run offline. resolveEffectiveBlockSchema(blockId,
// pageFormData, blockPathMap, blocksConfig, intl) returns a block's schema with
// its schemaEnhancer applied — so `.required` is the DYNAMIC required set (a
// card's `image` is required only when its grid enables it). Loaded from
// @volto-hydra/helpers (see loadOfflineBlockSyncApi). null until loaded.
let resolveEffectiveSchemaFn = null;

// Offline stub intl: block schemas call intl.formatMessage for titles; we only
// need field NAMES/required, not translations.
const STUB_INTL = { formatMessage: (m) => (m && (m.defaultMessage || m.id)) || '' };

// Evaluate one `when` operator against a resolved surface value. Mirrors the
// operators our schemaEnhancer.fieldRules use (see volto-hydra blockSync).
function condMatches(cond, val) {
  if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
    if ('gte' in cond && !(val >= cond.gte)) return false;
    if ('gt' in cond && !(val > cond.gt)) return false;
    if ('lte' in cond && !(val <= cond.lte)) return false;
    if ('lt' in cond && !(val < cond.lt)) return false;
    if ('isSet' in cond && (cond.isSet ? val == null : val != null)) return false;
    if ('isNot' in cond && val === cond.isNot) return false;
    if ('eq' in cond && val !== cond.eq) return false;
    return true;
  }
  return val === cond;
}

// Resolve a field def against a block's data when it's driven by
// `schemaEnhancer.fieldRules` — so we validate against the ACTUAL option set the
// editor would show (e.g. columns `layout` gains "wide-middle" at 3+ columns via
// `{ when: { items: { gte: 3 } }, set: columnsLayoutField(3) }`). The `set` values
// are pre-computed defs in the served config, so we only need to pick the first
// matching rule. Region operators (a blocks_layout field in `when`) compare the
// region's child count. Returns the resolved def, or `false` if the field is
// hidden (no validation), or the base def when no rule applies.
function resolveFieldDef(field, def, blockData, blockConfig, props) {
  const rules = blockConfig?.schemaEnhancer?.fieldRules?.[field];
  if (!rules) return def;
  const childCount =
    (Array.isArray(blockData?.blocks_layout?.items) && blockData.blocks_layout.items.length) ||
    (blockData?.blocks && typeof blockData.blocks === 'object' ? Object.keys(blockData.blocks).length : 0);
  const surface = (name) =>
    props?.[name]?.widget === 'blocks_layout' ? childCount : blockData?.[name];
  const list = Array.isArray(rules) ? rules : [rules];
  for (const r of list) {
    if (r === false) return false;
    const when = r && r.when;
    const ok = !when || Object.entries(when).every(([n, c]) => condMatches(c, surface(n)));
    if (ok) return 'set' in r ? r.set : def;
  }
  return def;
}

// Recursively collect any `styleName` on a slate value's nodes that isn't an
// authorable style. Catches hand-injected styles a person can't reproduce.
function unauthorableSlateStyles(nodes, seen = new Set()) {
  for (const n of Array.isArray(nodes) ? nodes : []) {
    if (n && typeof n === 'object') {
      if (n.styleName && !AUTHORABLE_SLATE_STYLES.has(n.styleName)) seen.add(n.styleName);
      if (Array.isArray(n.children)) unauthorableSlateStyles(n.children, seen);
    }
  }
  return seen;
}


// A listing's `fieldMapping` is the only thing that decides what its results
// carry, and every part of it can be wrong in a way nothing else notices: a
// source the widget never offers (so no author can create or repair the
// mapping), a target the item block does not have (so the value is dropped), a
// conversion that mangles the value on the way (`string` over a keyword list
// joins it into "a, b", and a renderer drawing one pill per entry draws none),
// or a type that does not exist (silently no conversion at all).
//
// The allowed sources come from the listing's OWN schema — hydra hangs
// `sourceFields` on the fieldMapping field — so this reads the same list the
// sidebar offers rather than keeping a copy of it.
// The terms of each vocabulary a field-mapping widget names (`vocabulary:
// { '@id' }` beside `sourceFields`), fetched once per discovery from the API
// being discovered: the sidebar offers those columns too, so the check below
// must accept them. Filled by loadMappingVocabularies before any page is read.
const mappingVocabularyTerms = new Map();

function mappingVocabularyNames(blocksConfig) {
  const names = new Set();
  for (const config of Object.values(blocksConfig || {})) {
    const props = config?.blockSchema?.properties;
    const name = props?.fieldMapping?.vocabulary?.['@id'];
    if (name) names.add(name);
  }
  return names;
}

async function loadMappingVocabularies(apiUrl, blocksConfig) {
  for (const name of mappingVocabularyNames(blocksConfig)) {
    const url = `${apiUrl}/@vocabularies/${name}?b_size=1000`;
    const resp = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!resp.ok) {
      throw new Error(`field mapping vocabulary ${name}: ${url} answered ${resp.status}`);
    }
    const body = await resp.json();
    mappingVocabularyTerms.set(name, new Set((body.items || []).map((t) => t.token)));
  }
}

// What can be mapped onto what, and how: the rule the mapping widget offers by
// and the editor checks config with.
import { ADDRESS_SOURCE, RETIRED_ADDRESS_SOURCE } from '@volto-hydra/helpers/catalogAddress.js';
import {
  CATALOG_SOURCE_KINDS,
  conversionFor,
  isAccepted,
  sourceKind,
  storedImageShape,
  targetKind,
} from '@volto-hydra/helpers/mappingConversions.js';
// What expandListingBlocks sets on every item it makes, and Plone's link key.
const ITEM_IDENTITY_KEYS = new Set(['@uid', '@type', '@id', 'readOnly']);

function collectFieldMappingIssues(blockData, blockSchema, blocksConfig, issues) {
  const mapping = blockData?.fieldMapping;
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return;

  const mappingDef = blockSchema?.properties?.fieldMapping;
  const sourceFields = mappingDef?.sourceFields;
  const itemTypeField = blockSchema?.properties
    ? Object.keys(blockSchema.properties).find(
        (f) => blockSchema.properties[f]?.filterConvertibleFrom,
      )
    : undefined;
  const itemType = itemTypeField ? blockData[itemTypeField] : blockData.variation;
  const itemProps = itemType
    ? blocksConfig?.[itemType]?.blockSchema?.properties
    : undefined;

  for (const [source, entry] of Object.entries(mapping)) {
    const target = typeof entry === 'string' ? entry : entry?.field;
    const type = typeof entry === 'object' ? entry?.type : undefined;
    // The address is mapped from `getURL`; a mapping keyed `@id` is content
    // that wasn't migrated, and the listing renderer refuses it.
    if (source === RETIRED_ADDRESS_SOURCE) {
      issues.push(
        `fieldMapping "${source}": the address is mapped from "${ADDRESS_SOURCE}" — migrate this key. ` +
          `Plone reads every "${source}" in a block as a link, and the listing refuses to render it.`,
      );
      continue;
    }

    if (!target) {
      issues.push(`fieldMapping "${source}": no target field — the value goes nowhere.`);
      continue;
    }
    if (ITEM_IDENTITY_KEYS.has(target)) {
      issues.push(
        `fieldMapping "${source}" → "${target}": that's each item's id or type (expandListingBlocks sets it), ` +
          `so the mapping would overwrite what makes the item — map onto a content field.`,
      );
      continue;
    }
    const vocabularyName = mappingDef?.vocabulary?.['@id'];
    const vocabularyTokens = vocabularyName ? mappingVocabularyTerms.get(vocabularyName) : null;
    if (vocabularyName && !vocabularyTokens) {
      throw new Error(`field mapping vocabulary ${vocabularyName} was never loaded (loadMappingVocabularies)`);
    }
    // A column differing from a declared source only in case is not offered
    // (mergeVocabularySources: the catalog's Title IS the result's title).
    const declaredLower = new Set(Object.keys(sourceFields || {}).map((key) => key.toLowerCase()));
    const offeredByVocabulary = vocabularyTokens?.has(source) && !declaredLower.has(source.toLowerCase());
    if (sourceFields && !sourceFields[source] && !offeredByVocabulary) {
      issues.push(
        `fieldMapping "${source}": not a source the sidebar offers (${Object.keys(sourceFields).join(', ')}) — ` +
          `nobody can create or repair this mapping in the editor.`,
      );
    }
    if (!itemProps) continue;
    const targetDef = itemProps[target];
    if (!targetDef) {
      issues.push(
        `fieldMapping "${source}" → "${target}": the ${itemType} block has no such field, so the value is dropped.`,
      );
      continue;
    }
    // What each result's value becomes in the item: the widget would only have
    // offered a target the source converts into, with that conversion.
    const kind = sourceFields?.[source]
      ? sourceKind(source, sourceFields[source])
      : offeredByVocabulary
        ? 'text'
        : CATALOG_SOURCE_KINDS[source];
    if (!kind) continue; // reported above: not a source the sidebar offers
    // The renderer converts as stored, and refuses an entry that stores none.
    if (!isAccepted(kind, targetDef, type)) {
      const fix = conversionFor(kind, targetDef, target);
      const how = type !== undefined ? `converted as "${type}"` : 'with no conversion stored';
      issues.push(
        `fieldMapping "${source}" → "${target}": puts a ${kind} ${how} into a ${targetKind(targetDef) ?? 'field nothing maps onto'}, ` +
          `so every item holds a value its field can't — ` +
          (fix === undefined ? `map it onto another field.` : `use { field: "${target}", type: "${fix}" }.`),
      );
    }
  }
}

function collectWidgetShapeIssues(
  blockData, blockSchema, pagePath, blockId, out, blockType, undeclaredFields, blockConfig, blocksConfig,
  effectiveRequired, pathInfo, optionUsage,
) {
  const props = blockSchema?.properties;
  if (!props || !blockData || typeof blockData !== 'object') return;

  const issues = [];
  collectFieldMappingIssues(blockData, blockSchema, blocksConfig, issues);

  for (const [field, def] of Object.entries(props)) {
    if (!(field in blockData)) continue;
    const value = blockData[field];
    if (value == null) continue; // null/undefined is "unset" — widget handles it

    const widget = def?.widget;
    const type = def?.type;
    const expected = widget || type || 'string';

    const describe = (exp, got) =>
      `field "${field}": expected ${exp}, got ${Array.isArray(got) ? `array(${got.length})` : typeof got}`;

    // Plone rich text (`widget: 'richtext'`, value serialized as
    // `{data: '<html>', encoding, content-type}`) is not permitted: this design
    // system renders all rich text as slate so it round-trips through the
    // editing bridge. Flag it from either side —
    //   1. the schema still declares `widget: 'richtext'`, or
    //   2. the stored value is still the `{data: '<html>'}` object
    //      (catches content the slate migration hasn't converted yet, even once
    //      the schema has been flipped to `widget: 'slate'`).
    const looksLikeRichText =
      value && typeof value === 'object' && !Array.isArray(value) && typeof value.data === 'string';
    if (widget === 'richtext' || looksLikeRichText) {
      issues.push(
        `field "${field}": Plone rich text is not allowed — this design system renders rich text as slate. ` +
          `Declare the field as \`widget: 'slate'\` (an array of slate nodes) and store its value as slate, ` +
          `not \`{data: '<html>'}\`.`,
      );
      continue;
    }

    // A field that DECLARES it holds an address -- an image, a file, a picker,
    // a url -- is checked against that declaration by the branches below, and
    // by storedImageShape / storedLinkShape, which read the same schema. The
    // value-side guesses here are for a field whose schema claims plain text:
    // there, an image reference or a URL means the DECLARATION is wrong, and
    // the value is the only evidence of it.
    //
    // They must not run on a declared address field, because a value there
    // carries markers that say nothing about the field. The API fills a link
    // reference with its target's summary, and that summary includes
    // `image_field` and `image_scales` so a teaser can show the target's
    // preview image -- which read as "this is an image" and failed `slide.href`
    // on three CI jobs the moment a single picker stored one reference instead
    // of a list of one (as a list, the markers sat on the entries, not on the
    // value, so nothing noticed for as long as every link field held a list).
    const ADDRESS_WIDGETS = ['image', 'file', 'object_browser', 'url', 'internal_url'];
    const declaresAddress = ADDRESS_WIDGETS.includes(widget);
    const looksLikeImageRef =
      !declaresAddress &&
      ((value && typeof value === 'object' && !Array.isArray(value) &&
        ('image_scales' in value || 'image_field' in value)) ||
        (typeof value === 'string' && value.startsWith('data:image/')));
    if (looksLikeImageRef) {
      issues.push(
        `field "${field}": image reference must be declared \`widget: 'image'\`, ` +
          `got ${widget ? `\`widget: '${widget}'\`` : 'no widget'}.`,
      );
      continue;
    }

    // A URL/link value must live in a url/link widget so the editor gives a link
    // control and the frontend resolves it. Flag an absolute (http(s)://) or
    // site-relative (/path) string sitting in a plain text field. url,
    // internal_url (Volto's widget for a path on the site), object_browser
    // (incl. mode:'link'), image and file legitimately hold URLs/paths and are
    // handled by their own branches.
    const looksLikeUrl =
      typeof value === 'string' &&
      (/^https?:\/\//.test(value) || /^\/[^/]/.test(value));
    if (looksLikeUrl && !declaresAddress) {
      issues.push(
        `field "${field}": value looks like a URL/link (${JSON.stringify(value.slice(0, 48))}` +
          `) — declare it as \`widget: 'url'\` (or \`widget: 'object_browser'\`, ` +
          `mode: 'link' for a content link), not a plain text field.`,
      );
      continue;
    }

    if (widget === 'url') {
      if (typeof value !== 'string') {
        issues.push(describe('url string', value));
      }
    } else if (widget === 'object_browser') {
      // What the field holds follows `mode`, because that is what decides how
      // many the author can pick: ONE reference object where it selects one
      // thing ('link', 'image'), a list of them where it selects several
      // ('multiple', the widget's own default).
      //
      // This required the array in every mode, from when the object browser
      // was thought to give only lists — so a field holding one link stored a
      // list of one. A list of one is still accepted here, because that is
      // what content written before the distinction holds; a list of SEVERAL
      // on a single picker is not, since the widget cannot produce one.
      //
      // A plain string is NOT one of them, in any mode. It used to be accepted
      // for `mode: 'link'`, because an external URL or a listing fieldMapping
      // (@id -> a string) could put one there -- but an external URL is a
      // reference too (`{"@id": "https://..."}`, which is what the widget
      // writes), and the `link` conversion gives a reference now rather than a
      // string. So one shape per field, and the editor's own rule
      // (blockFieldErrors) and the content validator already said so: this was
      // the only place that disagreed.
      const selectsOne = def?.mode === 'link' || def?.mode === 'image';
      const isRef = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && !!v['@id'];
      if (Array.isArray(value)) {
        if (value.length && !isRef(value[0])) {
          issues.push(`field "${field}": object_browser items must be objects with "@id"`);
        } else if (selectsOne && value.length > 1) {
          issues.push(
            `field "${field}": holds one reference (mode: '${def.mode}'), got ${value.length}`,
          );
        }
      } else if (selectsOne && isRef(value)) {
        // One reference: what a single picker stores.
      } else {
        issues.push(
          describe(selectsOne ? 'one reference object with "@id"' : 'object_browser array', value),
        );
      }
    } else if (widget === 'image') {
      // ONE shape, and the field's schema says which: `storedImageShape` is the
      // same function the widget writes with, and it keys on the NAME because
      // that is what the server's own rule keys on. `url`, `href` and
      // `preview_image` are resolved from a bare string (and get
      // `image_scales`); under any other name only an object's `@id` is
      // resolved, so a string there is an image nothing can scale.
      //
      // This branch USED to accept a string, one object AND an array, with a
      // comment calling all three legitimate. That made it vacuous: the shape
      // that 500s every save of a page (an object in an image block's `url`,
      // which path2uid() calls with no type check) passed it, and so did three
      // of this repo's own fixtures holding a bare string in a `single` field.
      // A check that accepts every shape is not a check.
      const shape = storedImageShape(field, def);
      const empty = value === '' || (Array.isArray(value) && value.length === 0);
      const ok =
        empty || // cleared: the editor writes '' for "no image", which is unset, not a shape
        (shape === 'string'
          ? typeof value === 'string'
          : shape === 'single'
            ? value && typeof value === 'object' && !Array.isArray(value) && typeof value['@id'] === 'string'
            : Array.isArray(value) && value.every((v) => v && typeof v['@id'] === 'string'));
      if (!ok) {
        const want = {
          string: 'a bare url string (the server resolves this name and attaches image_scales)',
          single: 'ONE reference, {"@id": url} (a string under this name is resolved by nobody)',
          multiple: 'a list of references, each with "@id"',
        }[shape];
        issues.push(
          `field "${field}": an image field named "${field}" holds ${want} — got ` +
            `${Array.isArray(value) ? `array(${value.length})` : typeof value}.`,
        );
      }
    } else if (widget === 'file') {
      // This DS renders images through the shared image pipeline; an image
      // field must use `widget: 'image'` (not the generic file upload) so it is
      // shape-checked and edited as an image.
      issues.push(
        `field "${field}": image content must use \`widget: 'image'\`, not \`widget: 'file'\`.`,
      );
    } else if (
      widget === 'select' || widget === 'choice' || def?.factory === 'Choice' ||
      Array.isArray(def?.actions) || widget === 'blockTypeSelect'
    ) {
      // Resolve the field against this block's data first, so a fieldRules-driven
      // field (columns `layout`, which gains "wide-middle" at 3+ columns) is
      // checked against its ACTUAL option set. Then reuse Hydra's `isValidValue`
      // — the SAME check Hydra strips content with — so block-sanity flags exactly
      // what the editor can't produce (a size:"xxl", a tags variation:"card").
      // blockTypeSelect derives its options from the container's `allowedBlocks`,
      // so hand isValidValue an explicit `choices` set for it.
      const eff = resolveFieldDef(field, def, blockData, blockConfig, props);
      if (eff !== false) {
        let checkDef = eff;
        let skip = false;
        if (widget === 'blockTypeSelect') {
          // A blockTypeSelect's valid values are the container's addable item
          // types — hydra resolves them in getBlockTypeChoices, which needs the
          // bridge's blockPathMap/registry and can't run offline. Mirror only the
          // two OFFLINE-decidable forms:
          //   • region-synced (grid / tags): a sibling region field carries
          //     itemTypeField===field, so its `allowedBlocks` is the set.
          //   • region-less convertible (listing): the field declares
          //     `filterConvertibleFrom`, and the set is every block type whose
          //     config has `fieldMappings[that source]` — the SAME filter
          //     getBlockTypeChoices applies.
          // Any other form (parent `allowedSiblingTypes`, blocksField '..') needs
          // the pathMap — skip rather than guess (guessing choices=[] was flagging
          // every valid listing variation).
          const region = Object.values(props).find((p) => p && p.itemTypeField === field);
          if (region) {
            checkDef = { ...eff, choices: region.allowedBlocks || [] };
          } else if (eff.filterConvertibleFrom && blocksConfig) {
            checkDef = {
              ...eff,
              choices: Object.keys(blocksConfig).filter(
                (t) => blocksConfig[t]?.fieldMappings?.[eff.filterConvertibleFrom],
              ),
            };
          } else {
            skip = true; // unresolvable offline
          }
        }
        if (!skip && isValidValueFn && !isValidValueFn(value, checkDef)) {
          issues.push(
            `field "${field}": value ${JSON.stringify(value)} is not an allowed value — the ` +
              `editor can't produce it (Hydra would strip it on load).`,
          );
        }
      }
    } else if (widget === 'slate') {
      if (!Array.isArray(value)) {
        issues.push(describe('slate array', value));
      } else {
        // The value being an array isn't enough: a slate node's block-level
        // `styleName` must be a style the editor's style menu can apply. Any
        // other styleName is content nobody can author — hand-injected to fake a
        // rendering. Flag each one (this is what caught a fabricated intro style).
        const bad = unauthorableSlateStyles(value);
        for (const s of bad) {
          issues.push(
            `field "${field}": slate node styleName ${JSON.stringify(s)} is not an ` +
              `authorable style — no such option exists in the editor's style menu, so ` +
              `this content can't be reproduced by hand. Register the style (add it to ` +
              `the slate style menu) or remove it.`,
          );
        }
      }
    } else if (widget === 'object_list') {
      // object_list stores an array of items; a region's idField identifies
      // each. If data is nested (dataPath), value may be an
      // object — tolerate that. Just check it's not a primitive.
      if (typeof value !== 'object' || value === null) {
        issues.push(describe('object_list array/object', value));
      } else if (Array.isArray(value) && Array.isArray(def.default) && def.default.length) {
        // The field declares a `default` (e.g. codeExample.tabs → one JavaScript
        // tab). A content item carrying only its idField dropped every field the
        // default supplies — the signature of a seed that clobbered the schema
        // default with a blank item (initializeContainerBlock used to overwrite
        // the already-applied default). Missing optional fields are otherwise
        // skipped above, so this default-aware check is what catches it.
        // A region's items carry their id in its idField; a plain list's items
        // carry none unless it names one.
        const idField = def.idField || null;
        const defaultFields = Object.keys(def.default[0] || {}).filter((k) => k !== idField);
        if (defaultFields.length) {
          for (const item of value) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            if (Object.keys(item).filter((k) => k !== idField).length === 0) {
              issues.push(
                `field "${field}": item ${JSON.stringify(item[idField])} has only its id — the ` +
                  `schema default supplies ${JSON.stringify(defaultFields)}, so a bare item means the default was lost`,
              );
            }
          }
        }
      }
    } else if (widget === 'blocks_layout') {
      // blocks_layout field holds `{items: [...]}` pointing at sibling
      // block ids in the parent block's `blocks` dict.
      if (!value || typeof value !== 'object' || !Array.isArray(value.items)) {
        issues.push(`field "${field}": blocks_layout expected {items: [...]}, got ${typeof value}`);
      }
    } else if (type === 'boolean') {
      if (typeof value !== 'boolean') issues.push(describe('boolean', value));
    } else if (type === 'number' || type === 'integer') {
      if (typeof value !== 'number') issues.push(describe(type, value));
    } else if (type === 'string') {
      if (typeof value !== 'string') issues.push(describe('string', value));
    }
  }

  // Required fields: a `required` field must hold a value — the editor blocks
  // saving a block with an empty required field, so content that omits one is
  // data nobody could have authored (an untitled card, a link with no href).
  //
  // `required` is DYNAMIC: hydra drops hidden fields from it, so a card's `image`
  // is required only when its grid enables the image element (its `fieldRules`
  // read the parent grid's `../itemDefaults_elements` with `contains`). We resolve
  // that with Hydra's REAL evaluator offline: `effectiveRequired` is the resolved
  // set (hidden fields already dropped), so we check it directly — no guessing.
  // Fallback (resolver unavailable): enforce only fields with NO fieldRules entry,
  // never a conditional one (under-enforce, never false-flag).
  const usingResolved = Array.isArray(effectiveRequired);
  const requiredFields = usingResolved
    ? effectiveRequired
    : Array.isArray(blockSchema.required)
      ? blockSchema.required
      : [];
  const fieldRules = blockConfig?.schemaEnhancer?.fieldRules || {};
  const isEmptyRequired = (v) =>
    v == null ||
    (typeof v === 'string' && v.trim() === '') ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
  for (const field of requiredFields) {
    if (!props[field]) continue; // required names an undeclared field — a schema bug, not a value issue
    if (!usingResolved && field in fieldRules) continue; // no resolver: defer conditional fields
    if (isEmptyRequired(blockData[field])) {
      issues.push(
        `field "${field}": required but empty — the editor won't let a block save without ` +
          `it, so this content can't be authored. Provide a value, or drop the field from \`required\`.`,
      );
    }
  }

  // Synced container: a container with an `itemTypeField` (a blockTypeSelect —
  // grid, tags, …) fixes ONE item type, so every child must be that type. A
  // listing is the structural exception (it expands into the synced type): any
  // block whose schema maps its results onto items (a `fieldMapping` field),
  // not only the one named `listing` — a frontend's related-items source is one. allowedBlocks permits several types at once, so THIS is the check that
  // catches a MIXED synced container — e.g. a tags variation="link" holding a
  // textItem — which allowedBlocks alone can't.
  const regionEntry = Object.entries(props).find(([, p]) => p && p.itemTypeField);
  if (regionEntry) {
    const variation = blockData[regionEntry[1].itemTypeField];
    const kids =
      blockData.blocks && typeof blockData.blocks === 'object'
        ? Object.values(blockData.blocks)
        : [];
    if (typeof variation === 'string' && variation && variation !== 'default') {
      for (const kid of kids) {
        const kt = kid && kid['@type'];
        const expandsIntoItems =
          kt === 'listing' || Boolean(blocksConfig?.[kt]?.blockSchema?.properties?.fieldMapping);
        if (kt && kt !== variation && !expandsIntoItems) {
          issues.push(
            `synced container item type is ${JSON.stringify(variation)} but it holds a ` +
              `${JSON.stringify(kt)} child — a synced container can't mix types; every child ` +
              `must be ${JSON.stringify(variation)} (or a listing, which expands into them).`,
          );
        }
      }
    }
  }

  // Reverse check: a stored field with no schema property. Only declared fields
  // (plus blocks/blocks_layout) belong in a block's data — an undeclared field
  // means the schema is missing it (it can't be edited in the sidebar) or the
  // data is stray. Collected per (blockType, field) so it reports ONCE per field
  // name, not once per instance. Structural / serialisation keys and Volto
  // slot-runtime fields (added by the slot editor, not authored data) are exempt.
  // Synced-defaults prefix: a block with an `inheritSchemaFrom` recipe (a
  // grid) stores its shared child defaults as flat `<defaultsField>_<field>`
  // keys (itemDefaults_colour, ...). Those aren't in the static blockSchema —
  // hydra builds them dynamically onto the "Item Defaults" fieldset from the
  // child type's fields at edit time, so they ARE editable there. Full
  // resolution needs the bridge's blockPathMap/registry and can't run offline
  // in discovery, so exempt the prefix rather than flag it as undeclared.
  const defaultsField =
    blockConfig && blockConfig.schemaEnhancer &&
    blockConfig.schemaEnhancer.inheritSchemaFrom &&
    blockConfig.schemaEnhancer.inheritSchemaFrom.defaultsField;
  const defaultsPrefix = defaultsField ? (defaultsField + '_') : null;
  // A typed / keyed object_list item carries STRUCTURAL keys that are not schema
  // properties: the container's idField (its own uid, e.g. `key`) and typeField
  // (e.g. `@type` — already `@`-exempt, but a custom typeField like `variation`
  // is not). They're set by the container, not sidebar-authored, so exempt them.
  const idField = pathInfo?.idField;
  const typeField = pathInfo?.typeField;
  // Declared is a question about the TYPE. `props` is this block's resolved
  // schema, from which its fieldRules remove what they hide for this data (a
  // content block's image while its image position is "hidden"); a hidden field
  // is still the type's own, and its stored value is not stray.
  const typeSchema = blockConfig?.blockSchema;
  const declaredByType = (typeof typeSchema === 'function' ? null : typeSchema?.properties) || {};
  if (blockType) {
    for (const key of Object.keys(blockData)) {
      // A block's identity: its type and uid, and on a list item the keys its list
      // names. Any other `@` key is stray: a schema can't declare one.
      if (key === '@type' || key === '@uid' || key === idField || key === typeField) continue;
      if (UNDECLARED_EXEMPT.has(key) || props[key] || declaredByType[key]) continue;
      if (defaultsPrefix && key.startsWith(defaultsPrefix)) continue;
      // One entry per (type, field). JSON, not a joined string: it cannot
      // collide whatever the names contain, and it needs no character that
      // "cannot appear in either half" -- this was a literal NUL, which made
      // the whole file binary to every search tool. Nothing parses this key;
      // only `.values()` is read.
      const dedupeKey = JSON.stringify([blockType, key]);
      if (!undeclaredFields.has(dedupeKey)) {
        undeclaredFields.set(dedupeKey, { blockType, field: key, pagePath, blockId });
      }
    }
  }

  // The INVERSE of the stray-field pass above. That one catches content the
  // schema does not declare; this catches a declared OPTION no content ever
  // sets — nothing renders it, so nothing can tell you whether it still works,
  // and a doc page shows authors a setting whose effect it never demonstrates.
  // The sibling of the canvas-field rule ("editable in at least one example"),
  // for the half of a block's surface that carries no canvas annotation and so
  // was excluded there.
  //
  // Scoped to what the sidebar offers as a CHOICE — `choices` / Choice factory
  // / boolean — so a free-text field, whose "coverage" would be any string at
  // all, is not demanded.
  if (blockType && optionUsage) {
    for (const name of Object.keys(props)) {
      const field = props[name];
      const isOption =
        Array.isArray(field && field.choices) ||
        (field && field.factory === 'Choice') ||
        (field && field.type === 'boolean');
      if (!isOption) continue;
      const usageKey = `${blockType}\0${name}`;
      const entry = optionUsage.get(usageKey) ||
        { blockType, field: name, used: false, example: pagePath };
      if (name in blockData) entry.used = true;
      optionUsage.set(usageKey, entry);
    }
  }

  if (issues.length) {
    out.push({ pagePath, blockId, blockType: blockData['@type'], issues });
  }
}

// blocksConfig objects whose child-block enhancers have already been installed
// Maps the pristine discovery blocksConfig -> an enhanced CLONE. installChild
// BlockEnhancers composes hideParentOwnedFields into each container-child's
// schemaEnhancer; running it on the discovery's OWN blocksConfig would make
// buildBlockPathMap resolve child schemas with parent-owned fields DROPPED, so
// the undeclared-field check would then flag those legit parent-owned fields
// (contentBlock's imagePosition/imageIsIcon/showViewMoreLink) as stray. So the
// enhancers go on a copy — only the required check (resolveEffectiveBlockSchema)
// uses it; buildBlockPathMap + every other check keep the pristine config.
const _enhancedConfigFor = new WeakMap();
let _offlineApiModule = null;

// Load the editor's block-sync code from @volto-hydra/helpers once and wire it
// up: inject blocksConfig + install the child-block enhancers, exactly as the
// addon's applyConfig does at init, so resolveEffectiveBlockSchema resolves
// dynamic `required` (fieldRules / hideParentOwnedFields) the same way the
// editor does.
async function loadOfflineBlockSyncApi(blocksConfig) {
  if (!_offlineApiModule) {
    const [{ setInjectedVoltoConfig }, blockSync] = await Promise.all([
      import('@volto-hydra/helpers/injectedVoltoConfig.js'),
      import('@volto-hydra/helpers/blockSync.js'),
    ]);
    _offlineApiModule = { ...blockSync, setInjectedVoltoConfig };
  }
  const api = _offlineApiModule;
  let enhanced = _enhancedConfigFor.get(blocksConfig);
  if (!enhanced) {
    // Shallow-per-block clone: installChildBlockEnhancers sets each block's
    // `schemaEnhancer`, so copy the block config objects (shared functions like
    // blockSchema are referenced, never mutated). Enhancers + the injected
    // getBlocksConfig all point at the clone, so hideParentOwnedFields resolves
    // consistently against it — while the discovery's blocksConfig stays pristine.
    enhanced = {};
    for (const [k, v] of Object.entries(blocksConfig)) {
      enhanced[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : v;
    }
    api.setInjectedVoltoConfig({ getBlocksConfig: () => enhanced });
    api.populateTypeSchemaCache?.(enhanced, STUB_INTL);
    api.installVariationFieldEnhancers?.(enhanced);
    api.installChildBlockEnhancers?.(enhanced);
    _enhancedConfigFor.set(blocksConfig, enhanced);
  }
  // Resolve required against the enhanced clone (fieldRules + hideParentOwnedFields),
  // ignoring the caller's blocksConfig arg so the pristine config never leaks in.
  resolveEffectiveSchemaFn = (blockId, formData, pathMap, _bc, intl) =>
    api.resolveEffectiveBlockSchema(blockId, formData, pathMap, enhanced, intl);
}

// Plone content types appear as @type on the page root (Document, etc.)
// — skip these, they're not blocks.
const PAGE_TYPES = new Set(['Document', 'Folder', 'Plone Site', 'News Item', 'Event']);

/**
 * A block @type the frontend does not register, so it renders as "Not
 * implemented". `empty` is not one: it is the editor's placeholder for a
 * region with nothing in it yet, which a frontend renders but never registers
 * (it is not a type an author picks; docs/frontend-guide/container-blocks.md).
 *
 * @param {string|undefined} blockType
 * @param {Set<string>} registered - the frontend's blocksConfig keys
 */
function isUnregisteredType(blockType, registered) {
  return Boolean(blockType) && registered.size > 0 && !registered.has(blockType)
    && blockType !== 'empty' && !PAGE_TYPES.has(blockType);
}

// Structural types: hydra's own plumbing, never a project's placement choice.
// contentLayout: a structural page-layout block applied through the layout
// picker (allowedLayouts) — it IS the content region's root, never a
// reorderable content block, so containment doesn't apply.
const CONTAINMENT_EXEMPT_TYPES = new Set([
  'empty',
  'column',
  'title',
  'description',
  'contentLayout',
]);

/**
 * Rules the CONSUMING PROJECT passes in, saying where a block placed outside
 * its container's allowedBlocks is deliberate rather than a mistake.
 *
 * `CONTAINMENT_EXEMPT_SLOTS` — comma-separated template slot ids. The case this
 * exists for: a documentation site shows every component on its own doc page,
 * inside a showcase slot of a page template. Chrome like `header`, or a layout
 * like `contentLayout`, is in no ordinary region's allowedBlocks and must stay
 * that way — otherwise the block chooser offers site chrome on every page — yet
 * the doc page still has to show one. Only the project that authored the
 * template knows which slot means "an example lives here", so hydra takes it as
 * configuration instead of guessing.
 *
 * `CONTAINMENT_EXEMPT_PAGES` — comma-separated page paths whose placements
 * aren't authored content at all: test apparatus, or fixture pages that show a
 * block on its own. Their placements are not a project's choice to get wrong,
 * so the containment check does not apply there.
 */
function readContainmentRules(env = process.env) {
  const list = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    slots: list(env.CONTAINMENT_EXEMPT_SLOTS),
    pages: list(env.CONTAINMENT_EXEMPT_PAGES),
  };
}

/**
 * Is this block's placement exempt from the containment check?
 *
 * Exempt when: it is structural, template-placed or position-fixed; its
 * container declares no allowed set, or declares one that includes the type;
 * or it sits in a slot, or on a page, the project nominated
 * (see readContainmentRules).
 */
function isContainmentExempt(entry, blockData, rules = { slots: [] }, pagePath = null) {
  if (pagePath && (rules.pages || []).includes(pagePath)) return true;
  if (entry.isTemplateInstance || entry.isFixed) return true;
  if (CONTAINMENT_EXEMPT_TYPES.has(entry.blockType)) return true;
  if (!Array.isArray(entry.allowedSiblingTypes) || entry.allowedSiblingTypes.length === 0) {
    return true;
  }
  if (entry.allowedSiblingTypes.includes(entry.blockType)) return true;
  const slotId = blockData && slotOf(blockData);
  return !!slotId && (rules.slots || []).includes(slotId);
}

import { slateStyles } from './slate-styles.js';
import { canvasFieldsSet } from './canvas-fields.js';
import { offersSeveralWidths } from './imageSizes.mjs';
import { pickSamples, sampleTargets } from './sample-picks.js';

/** The text styles in every slate field of a block. */
function stylesOfBlock(blockData) {
  const out = [];
  for (const value of Object.values(blockData || {})) {
    if (Array.isArray(value)) out.push(...slateStyles(value).keys());
  }
  return out;
}

/**
 * A case for each text style the block cases never show.
 *
 * A block type's example is usually a plain paragraph, so the styles content
 * really uses — headings, lists, a design system's own — would go unmeasured,
 * and the style coverage would only ever speak for `p`. `candidates` maps each
 * style to the first block carrying it. A style already in one of `cases`'
 * blocks needs nothing more, and one added example covers every style it holds.
 */
function styleExampleCases(cases, candidates) {
  const covered = new Set(cases.flatMap((c) => stylesOfBlock(c.blockData)));
  const added = [];
  for (const [style, example] of candidates) {
    if (covered.has(style)) continue;
    for (const s of stylesOfBlock(example.blockData)) covered.add(s);
    added.push({ ...example, kind: `style:${style}`, forStyle: style, isListing: false });
  }
  return added;
}

/**
 * A case for each canvas field (a picture, a link: canvas-fields.js) that some
 * example sets and no block case of its type does.
 *
 * A field drawn only when it has a value is drawn by none of a type's cases
 * when none of them sets it, and its edit annotation is never seen, though an
 * example that sets it is in the content. `candidates` maps `<blockType>
 * <field>` to the first block setting it; `fieldsOf` gives a block's set canvas
 * fields. One added example covers every field it sets.
 */
function fieldExampleCases(cases, candidates, fieldsOf) {
  const covered = new Set(cases.flatMap((c) => fieldsOf(c).map((f) => `${c.blockType} ${f}`)));
  const added = [];
  for (const [key, example] of candidates) {
    if (covered.has(key)) continue;
    for (const f of fieldsOf(example)) covered.add(`${example.blockType} ${f}`);
    added.push({ ...example, kind: `field:${key.slice(example.blockType.length + 1)}`, isListing: false });
  }
  return added;
}

/**
 * A case drawing an image that offers several widths, when no case does.
 *
 * The image-size rule judges a render only when the data offers a choice of
 * widths; a type's usual example carries one, and the rule then judges nothing.
 * `candidate` is the first block in the content with such an image (or none);
 * `offersSeveral` says whether a case's block has one.
 */
function scaleExampleCases(cases, candidate, offersSeveral) {
  if (!candidate || cases.some(offersSeveral)) return [];
  return [{ ...candidate, kind: 'image-widths', isListing: false }];
}

/**
 * The styles an author is offered that no content demonstrates. A style nobody
 * uses is never rendered, so one that renders as nothing — or exactly like body
 * text — passes unseen: each needs an example in the content.
 *
 * @param offered - style -> { blockType, pagePath } of the first block offering it
 * @param candidates - style -> the first block in the content carrying it
 */
function undemonstratedStyles(offered, candidates) {
  return [...offered]
    .filter(([style]) => !candidates.has(style))
    .map(([style, where]) => ({ ...where, style, unexercisedStyle: true }));
}

/**
 * The schemas content integrity is judged with: the frontend's blocks, and its
 * page schema as `_page` (the validator's name for it). The page schema is
 * where a layout forced across a region is named (`allowedLayouts`) — a site
 * footer is in no page's blocks, so without it the check reads the footer as a
 * template nothing uses.
 */
function integritySchemas(blocksConfig, pageSchema) {
  return { ...blocksConfig, _page: { blockSchema: pageSchema } };
}

async function discoverBlocks(
  apiUrl,
  maxPages = Infinity,
  blocksConfig = {},
  frontendKeys = [],
  styleMenuClasses = [],
  pageSchema = { properties: {} },
  slateOffer = {},
  samples = Infinity,
) {
  // What this frontend says an author can pick. See AUTHORABLE_SLATE_STYLES.
  AUTHORABLE_SLATE_STYLES = new Set(styleMenuClasses);
  // Use hydra's canonical buildBlockPathMap to walk content — it knows
  // the schema-defined container fields (blocks_layout, object_list,
  // columns, …) and distinguishes real blocks from inline sub-items.
  const { buildBlockPathMap } = await import('@volto-hydra/helpers/buildBlockPathMap.js');
  // Reuse Hydra's canonical value validator (choices/enum/actions) — same check
  // it strips content with, so block-sanity flags exactly what the editor can't
  // produce. Dependency-free ESM.
  ({ isValidValue: isValidValueFn } = await import(
    '@volto-hydra/helpers/schemaValidation.js'
  ));
  ({ offeredSlateStyles: offeredSlateStylesFn } = await import('@volto-hydra/helpers/slateStyles.js'));

  // Load Hydra's real schema resolver offline and install the
  // child-block enhancers + inject blocksConfig, exactly as the addon does at
  // init. After this, resolveEffectiveSchemaFn gives the dynamic required set.
  await loadOfflineBlockSyncApi(blocksConfig);
  await loadMappingVocabularies(apiUrl, blocksConfig);

  const seen = new Map();
  // Every editable example of each block type (and variation), with what it
  // covers, in the order found; up to `samples` of each are picked after the
  // walk (sample-picks.js).
  const sampleCandidates = new Map();
  const slateIssues = [];
  const shapeIssues = [];
  // (blockType, field) → one example location, for fields present in data but
  // absent from the schema. Deduped so each missing field is reported once.
  const undeclaredFields = new Map();
  // (blockType, option) → whether ANY example sets it; see the option-coverage
  // pass in collectWidgetShapeIssues.
  const optionUsage = new Map();
  // Containment: a non-fixed block whose @type isn't in its container's resolved
  // allowedSiblingTypes can't be reordered within its container (the mobile
  // chevron / drag walks it OUT to the nearest ancestor that accepts the type,
  // so it "escapes"). Surface each as a failing test, like the issues below.
  const allowedBlocksViolations = []; // {blockType, allowed, parentType, pagePath, blockId}
  // Every page as fetched, for the graph-integrity pass (the same validator
  // the mock API runs over content DIRS, fed the API's answers instead —
  // broken resolveuid/link/layout refs on the LIVE site).
  const fetchedPages = [];
  const containmentRules = readContainmentRules();
  // Track block @types seen in content that aren't in blocksConfig — the
  // frontend's Block.vue falls through to a "Not implemented" placeholder
  // for these. Collect all occurrences so the report shows every page
  // affected, not just the first.
  const unregisteredTypes = new Map(); // blockType → [{pagePath, blockId}]
  // Item block types a stored listing/grid renders via its item-type field, and
  // WHERE. Such a type has no stored authored instance of its own, but it IS
  // rendered on the page holding that listing/grid — so we emit its render test
  // anchored there (the items share the container's data-block-uid).
  // itemType → { pagePath, containerUid }
  const itemTypeExamples = new Map();
  const REGISTERED = new Set(Object.keys(blocksConfig || {}));


  const objectListFields = buildObjectListFieldsMap(blocksConfig);
  const allowedBlocksList = buildAllowedBlocksList(blocksConfig);

  if (objectListFields.size > 0) {
    console.log(`[DISCOVER] Using schemas for ${objectListFields.size} block types with object_list fields`);
  }

  // placementExamples: key "blockType|parentType.region" → the first editable
  // instance of a block type in each place it sits. A block is rendered where it
  // is, by its container's renderer; one that draws in one container may not in
  // another. So each place a type is found in is a case of its own, checked as
  // the block itself (its usual render check), not as its parent.
  const placementExamples = new Map();

  // "blockType|field" -> the container kept as that region's holder (see
  // offerRegionHolder, regionHolderCases).
  const regionHolders = new Map();
  const regionsOf = new Map();
  for (const { parentType, field } of regionFields(blocksConfig)) {
    if (!regionsOf.has(parentType)) regionsOf.set(parentType, []);
    regionsOf.get(parentType).push(field);
  }

  // style -> the first block carrying it, for styleExampleCases.
  const styleCandidates = new Map();
  // `<blockType> <field>` -> the first block setting that canvas field, and each
  // block's set canvas fields, for fieldExampleCases.
  const fieldCandidates = new Map();
  const canvasFieldsOf = new Map();
  // The first block with an image offering several widths, and which blocks
  // have one, for scaleExampleCases.
  let scaleCandidate;
  const severalWidths = new Set();
  // style -> where it is first offered: every style an author can pick in a
  // region some block's text sits in (see undemonstratedStyles).
  const offeredStyles = new Map();
  const frontendKeySetForStyles = new Set(frontendKeys || []);

  // Step 1: Get all content paths via @search (b_size=9999 to avoid pagination)
  const searchUrl = `${apiUrl}/@search?b_size=9999&metadata_fields=UID`;
  console.log(`[DISCOVER] Fetching content list from ${searchUrl}`);
  const searchResp = await fetch(searchUrl, {
    headers: { Accept: 'application/json' },
  });
  if (!searchResp.ok) {
    throw new Error(`Failed to fetch @search: ${searchResp.status} ${searchResp.statusText}`);
  }
  const searchData = await searchResp.json();
  const items = searchData.items || [];
  console.log(`[DISCOVER] Found ${items.length} content items`);

  // The pages: every item with blocks, whatever its type, as the catalog has
  // it. The volto.blocks behavior marks its items with IBlocks (a schema-only
  // behavior marks with what it provides), indexed as object_provides. A list
  // of type names here skipped every type a site adds — Inka's Template, which
  // holds a site's layouts, among them. The search above is still every item:
  // the integrity pass registers the ones not scanned, so references resolve.
  const pagesUrl = `${apiUrl}/@search?b_size=9999&object_provides=plone.restapi.behaviors.IBlocks`;
  const pagesResp = await fetch(pagesUrl, { headers: { Accept: 'application/json' } });
  if (!pagesResp.ok) {
    throw new Error(`Failed to fetch ${pagesUrl}: ${pagesResp.status} ${pagesResp.statusText}`);
  }
  const pages = (await pagesResp.json()).items;

  // Always include site root (/) — @search typically excludes it
  const rootInResults = pages.some(p => new URL(p['@id']).pathname === '/');
  if (!rootInResults) {
    pages.unshift({ '@id': `${apiUrl}/`, '@type': 'Plone Site' });
  }
  console.log(`[DISCOVER] ${pages.length} items with blocks to scan`);

  // Step 2: Fetch each page and extract blocks
  let fetched = 0;
  for (const item of pages) {
    if (fetched >= maxPages) break;

    const pagePath = new URL(item['@id']).pathname;

    try {
      const resp = await fetch(`${apiUrl}${pagePath}`, {
        headers: { Accept: 'application/json' },
      });
      if (!resp.ok) continue;

      const content = await resp.json();
      fetched++;
      fetchedPages.push({ rel: pagePath.replace(/^\//, '') || '/', data: content });

      if (!content.blocks || !content.blocks_layout?.items) continue;

      // Use hydra's schema-driven pathMap. Every entry (top-level block or
      // object_list sub-item) has a real path + resolved schema via
      // `_schemaRef`. No synthetic `parentType:field` types.
      const pathMap = buildBlockPathMap(content, blocksConfig);

      for (const [blockId, entry] of Object.entries(pathMap)) {
        if (blockId === '_schemas' || blockId === '_page') continue;
        if (!entry || typeof entry !== 'object' || !Array.isArray(entry.path)) continue;

        // Resolve block data from the entry's path
        let blockData = content;
        for (const segment of entry.path) {
          blockData = blockData?.[segment];
          if (blockData === undefined) break;
        }
        if (!blockData || typeof blockData !== 'object') continue;

        // `@type` for a real block; for a TYPED object_list item (a form's
        // `subblocks`, keyed by `field_id` and typed by `field_type`) the item
        // has no `@type`, so fall back to the per-item type buildBlockPathMap
        // already resolved from the container's `typeField`. Without this a form
        // field (text / select / single_choice …) is skipped from coverage
        // instead of being credited as its own registered block type.
        // A TYPED object_list item (a form's `subblocks`, keyed by `field_id`
        // and typed by `field_type`) has no `@type`, so fall back to the type
        // buildBlockPathMap resolved from the container's `typeField` —
        // otherwise a form field (text / select / single_choice …) is skipped
        // from coverage instead of being credited as its own block type.
        // UNTYPED items (table rows/cells) only get a virtual `parent:field`
        // display label, which no blocksConfig can ever register; counting one
        // as a block type reports every table as an unregistered `table:rows`.
        const blockType =
          blockData['@type'] || (entry.isVirtualBlockType ? undefined : entry.blockType);
        // Resolved schema for this entry — may be inline (object_list schema)
        // or come from blocksConfig[blockType].
        const schemaRef = entry._schemaRef;
        const resolvedSchema = schemaRef ? pathMap._schemas?.[schemaRef] : null;
        const schema = resolvedSchema || (blockType ? blocksConfig[blockType]?.blockSchema : null);

        // Containment check (see allowedBlocksViolations above): flag a block
        // placed in a container that doesn't allow its @type.
        if (
          entry.blockType &&
          !isContainmentExempt(entry, blockData, containmentRules, pagePath)
        ) {
          allowedBlocksViolations.push({
            blockType: entry.blockType,
            allowed: entry.allowedSiblingTypes,
            parentType: pathMap[entry.parentId]?.blockType || 'page',
            pagePath,
            blockId,
          });
        }

        // A slateTable cell is addressable, so it arrives here as its own
        // entry. Its path runs through `cells`, which is the signal: the editor
        // FLATTENS a multi-node cell value on load rather than splitting it
        // (container-blocks.spec: splitting corrupts the row and loops until
        // "Maximum update depth exceeded"), and table-multinode-page holds a
        // [h2, p] cell precisely to keep that behaviour honest.
        collectSlateIssues(
          blockData, pagePath, blockId, slateIssues, blockType,
          Array.isArray(entry.path) && entry.path.includes('cells'),
          new Set(objectListFields.get(blockType)?.keys() ?? []),
        );
        // Effective (dynamic) required set from Hydra's REAL resolver — fieldRules
        // + hideParentOwnedFields applied, so a conditionally-hidden field (a
        // card's `image` when its grid disables the image element) is correctly
        // dropped. Per-block try/catch: one odd block must not abort discovery;
        // on failure the shape check falls back to unconditional-required only.
        let effectiveRequired = null;
        if (resolveEffectiveSchemaFn) {
          try {
            effectiveRequired =
              resolveEffectiveSchemaFn(blockId, content, pathMap, blocksConfig, STUB_INTL)
                ?.required || null;
          } catch {
            effectiveRequired = null;
          }
        }
        collectWidgetShapeIssues(
          blockData, schema, pagePath, blockId, shapeIssues, blockType, undeclaredFields,
          blockType ? blocksConfig[blockType] : undefined, blocksConfig, effectiveRequired,
          pathMap?.[blockId], optionUsage,
        );

        // The styles offered where this block's text is: only the frontend's own
        // types, for the reason the option coverage below gives.
        if (
          Object.values(schema?.properties || {}).some((def) => def?.widget === 'slate') &&
          (!frontendKeySetForStyles.size || frontendKeySetForStyles.has(blockType))
        ) {
          for (const style of offeredSlateStylesFn(slateOffer, entry.slateRules || null)) {
            if (!offeredStyles.has(style)) offeredStyles.set(style, { blockType, pagePath });
          }
        }

        // Unregistered block type: any real @type the frontend can't render is
        // a problem no matter how deep it sits — a nested unknown falls through
        // to the "Not implemented" placeholder just like a top-level one. Flag
        // every unregistered @type at any depth (object_list sub-items whose
        // type is parent-controlled have no @type of their own, so they're
        // naturally excluded by the `blockType` guard).
        if (isUnregisteredType(blockType, REGISTERED)) {
          if (!unregisteredTypes.has(blockType)) unregisteredTypes.set(blockType, []);
          unregisteredTypes.get(blockType).push({ pagePath, blockId });
        }

        // A listing/grid stamps its item-type field's VALUE onto every expanded
        // result's @type, so that value must be a registered block type. When it
        // is, record the type as covered (it's rendered — and render-tested — on
        // this block's page even without a stored instance of its own). When it
        // isn't, flag it: every result would fall through to "Unimplemented".
        if (blockType) {
          const itemTypeField = itemTypeFieldOf(blocksConfig[blockType]);
          if (itemTypeField) {
            const itemType = blockData[itemTypeField];
            if (typeof itemType === 'string' && itemType && itemType !== 'default') {
              if (REGISTERED.has(itemType)) {
                if (!itemTypeExamples.has(itemType)) {
                  itemTypeExamples.set(itemType, { pagePath, containerUid: blockId });
                }
              } else if (!PAGE_TYPES.has(itemType)) {
                shapeIssues.push({
                  pagePath,
                  blockId,
                  blockType,
                  issues: [
                    `field "${itemTypeField}": item type ${JSON.stringify(itemType)} is not a registered block ` +
                      `type — ${blockType} expands each result as \`@type: ${JSON.stringify(itemType)}\`, which the ` +
                      `frontend renders as "Unimplemented". Set it to a registered item block type (e.g. "card", "listItem").`,
                  ],
                });
              }
            }
          }
        }

        // Only add real @type blocks to the dedup set used for sanity tests.
        // Object_list sub-items get their widget-shape check above but don't
        // need separate sanity test cases — they're covered by their parent
        // block's render test.
        if (!blockType) continue;

        const variation = variationOf(blockData);
        const label = variation === 'default' ? blockType : `${blockType} (${variation})`;

        // Locked copies stamped onto ordinary pages are still walked above for
        // shape/slate/containment validation, but are never the subject of the
        // render + editing checks (see editableInstance).
        const editable = editableInstance(content, blockData);
        if (!editable) continue;

        // A text style's example comes from a block the render checks would
        // take too: a locked copy stamped onto another page renders as its
        // template's current blocks, so its own uid may not be on the page.
        for (const style of stylesOfBlock(blockData)) {
          if (!styleCandidates.has(style)) {
            styleCandidates.set(style, { blockType, variation, blockId, pagePath, blockData });
          }
        }
        // Likewise each picture or link it sets, for fieldExampleCases.
        const setFields = canvasFieldsSet(schema, blockData);
        canvasFieldsOf.set(`${pagePath} ${blockId}`, setFields);
        if (offersSeveralWidths(schema, blockData)) {
          severalWidths.add(`${pagePath} ${blockId}`);
          scaleCandidate ??= { blockType, variation, blockId, pagePath, blockData };
        }
        for (const field of setFields) {
          const key = `${blockType} ${field}`;
          if (!fieldCandidates.has(key)) {
            fieldCandidates.set(key, { blockType, variation, blockId, pagePath, blockData });
          }
        }

        // Its container: the nearest real block above it. A template instance is in
        // the map (the editor groups a template's blocks by it) but stores nothing
        // and renders nothing of its own, so it's passed over.
        let containerId = entry.parentId;
        while (containerId && pathMap[containerId]?.path === null) containerId = pathMap[containerId]?.parentId;
        const placement = `${pathMap[containerId]?.blockType || 'page'}.${entry.region || 'items'}`;
        const placementKey = JSON.stringify([blockType, placement]);
        if (!placementExamples.has(placementKey)) {
          placementExamples.set(placementKey, {
            blockType, variation, blockId, pagePath, blockData, placement,
            isListing: blockType === 'listing', needsUnlock: editable.needsUnlock,
          });
        }
        for (const field of regionsOf.get(blockType) || []) {
          const holderKey = JSON.stringify([blockType, field]);
          if (holdsBlocksIn(blockData, field)) {
            offerRegionHolder(regionHolders, holderKey, {
              blockType, variation, blockId, pagePath, blockData, placement, field,
              isListing: blockType === 'listing', needsUnlock: editable.needsUnlock,
            });
          }
        }

        const sampleKey = `${blockType}:${variation}`;
        if (!sampleCandidates.has(sampleKey)) sampleCandidates.set(sampleKey, []);
        sampleCandidates.get(sampleKey).push({
          blockType,
          variation,
          blockId,
          pagePath,
          blockData,
          isListing: blockType === 'listing',
          // A locked block on its own definition page: the spec unlocks its
          // template instance (id read from the bridge) before checking.
          needsUnlock: editable.needsUnlock,
          placement,
          label,
          targets: sampleTargets(blockData, schema),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[DISCOVER] Skipping ${pagePath}: ${msg}`);
    }
  }

  // Each block type's samples: up to `samples` examples, picked for the field
  // values they cover, an example on a page already picked costing less than
  // one needing its own (sample-picks.js). Said, not silently left: the values
  // no pick covers.
  const loadedPages = new Set();
  for (const [sampleKey, candidates] of sampleCandidates) {
    const picks = pickSamples(candidates, samples, loadedPages);
    picks.forEach(({ targets, label, ...pick }, i) => {
      const kind = `sample ${i + 1}`;
      console.log(`[DISCOVER] Found ${label} (${kind}) block "${pick.blockId}" on ${pick.pagePath} (${targets.size} values)`);
      seen.set(`${sampleKey}:${kind}`, { ...pick, kind, _score: 0 });
    });
    if (samples === 0) continue;
    const covered = new Set(picks.flatMap((pick) => [...pick.targets]));
    const missed = new Set(candidates.flatMap((c) => [...c.targets]).filter((t) => !covered.has(t)));
    if (missed.size) {
      console.log(`[DISCOVER] ${candidates[0].label}: ${missed.size} value(s) in the content no sample covers at SANITY_SAMPLES=${samples}: ${[...missed].join(', ')}`);
    }
  }

  // Allowed sub-types no content shows anywhere: their renderer paths are
  // untested, which the warning below says (the placement pass covers every
  // place a type IS found in).
  const missingSubTypes = [];
  for (const { parentType, field, allowedBlocks } of allowedBlocksList) {
    for (const subType of allowedBlocks) {
      const where = JSON.stringify([subType, `${parentType}.${field}`]);
      if (!placementExamples.has(where)) missingSubTypes.push({ parentType, field, subType });
    }
  }

  // Placement pass: every place a block type sits in the content is rendered
  // once, as that block. The samples cover the places they sit in;
  // each other place adds its first instance, checked like any other.
  const placed = new Set([...seen.values()].map((e) => JSON.stringify([e.blockType, e.placement])));
  for (const [placementKey, example] of placementExamples) {
    if (placed.has(placementKey)) continue;
    placed.add(placementKey);
    console.log(`[DISCOVER] Found ${example.blockType} in ${example.placement} block "${example.blockId}" on ${example.pagePath} (adds that place)`);
    seen.set(`in:${placementKey}`, { ...example, kind: `in:${example.placement}`, _score: 0 });
  }

  for (const holder of regionHolderCases([...seen.values()], regionHolders)) {
    console.log(`[DISCOVER] Found ${holder.blockType} block "${holder.blockId}" on ${holder.pagePath} (adds its ${holder.kind.slice(6)} region)`);
    seen.set(`${holder.kind}:${holder.blockType}`, { ...holder, _score: 0 });
  }

  const result = oncePerBlock([...seen.values()]).map(({ _score, ...rest }) => rest);
  for (const styleCase of styleExampleCases(result, styleCandidates)) {
    console.log(`[DISCOVER] Found ${styleCase.blockType} block "${styleCase.blockId}" on ${styleCase.pagePath} (adds text style ${styleCase.forStyle})`);
    result.push(styleCase);
  }
  // A case that isn't an editable block walked above (a region's holder) sets
  // no field this knows of, so it covers none.
  for (const fieldCase of fieldExampleCases(result, fieldCandidates, (c) => canvasFieldsOf.get(`${c.pagePath} ${c.blockId}`) ?? [])) {
    console.log(`[DISCOVER] Found ${fieldCase.blockType} block "${fieldCase.blockId}" on ${fieldCase.pagePath} (adds ${fieldCase.kind})`);
    result.push(fieldCase);
  }
  for (const scaleCase of scaleExampleCases(result, scaleCandidate, (c) => severalWidths.has(`${c.pagePath} ${c.blockId}`))) {
    console.log(`[DISCOVER] Found ${scaleCase.blockType} block "${scaleCase.blockId}" on ${scaleCase.pagePath} (adds an image offering several widths)`);
    result.push(scaleCase);
  }
  console.log(`[DISCOVER] Discovered ${result.length} unique (blockType, variation, kind) pairs from ${fetched} pages`);
  // Not render cases: the coverage reporter reads them from the discovery file.
  result.push(...undemonstratedStyles(offeredStyles, styleCandidates));

  if (missingSubTypes.length) {
    const lines = missingSubTypes.map(
      ({ parentType, field, subType }) => `  - ${parentType}.${field}: allowed sub-type "${subType}" has no content example`,
    );
    console.warn(
      `[DISCOVER] ${missingSubTypes.length} allowed sub-type(s) have no content example — ` +
        `renderer paths for these are untested:\n${lines.join('\n')}`,
    );
  }

  // A block @type used in content but not registered in the frontend's
  // blocksConfig is a real problem (it renders as "Not implemented Block"), but
  // it should NOT block the whole suite in globalSetup — it is just another
  // failing test. Emit a synthetic discovered-block entry per unregistered
  // type so block-sanity generates one failing test each, while the registered
  // blocks still run.
  for (const [blockType, occurrences] of unregisteredTypes) {
    result.push({
      blockType,
      blockId: occurrences[0].blockId,
      pagePath: occurrences[0].pagePath,
      unregistered: true,
      occurrenceCount: occurrences.length,
    });
  }

  // Like unregistered types, containment / shape / slate issues are real
  // content/schema problems but should each be a failing test rather than
  // blocking the whole suite in globalSetup. Emit a synthetic discovered-block
  // entry per issue.
  for (const v of allowedBlocksViolations) {
    result.push({
      blockType: v.blockType,
      blockId: v.blockId,
      pagePath: v.pagePath,
      allowedBlocksViolation: true,
      parentType: v.parentType,
      allowed: v.allowed,
    });
  }

  for (const e of shapeIssues) {
    result.push({
      blockType: e.blockType,
      blockId: e.blockId,
      pagePath: e.pagePath,
      shapeIssue: true,
      issues: e.issues,
    });
  }

  for (const e of slateIssues) {
    result.push({
      blockType: e.blockType || 'slate',
      blockId: e.blockId,
      pagePath: e.pagePath,
      slateIssue: true,
      field: e.field,
      issues: e.issues,
    });
  }

  // One failing test per (blockType, field) present in data but missing from
  // the schema — reported once, not per instance. A schema-completeness backlog
  // (these fields can't be edited in the sidebar until declared).
  for (const { blockType, field, blockId, pagePath } of undeclaredFields.values()) {
    result.push({ blockType, blockId, pagePath, field, undeclaredField: true });
  }

  // The inverse backlog: a schema OPTION no example sets. Emitted as data (not
  // a failing test each) so the aggregate can report the whole list at once —
  // an option with no example is a documentation and regression gap, and the
  // list is only useful whole.
  // Only the FRONTEND's own registered types, for the reason the render-coverage
  // set below gives: mock-parent ships a baseline of schemas (hero, slate,
  // mock-*, and a fuller set for its own test frontend), and holding a project
  // to another project's options reads as a backlog it cannot act on. Measured
  // without this, one run reported 84 options against a frontend that declares
  // none of them.
  const frontendKeySetForOptions = new Set(frontendKeys || []);
  for (const entry of optionUsage.values()) {
    if (entry.used) continue;
    if (frontendKeySetForOptions.size && !frontendKeySetForOptions.has(entry.blockType)) {
      continue;
    }
    result.push({
      blockType: entry.blockType,
      field: entry.field,
      pagePath: entry.example,
      unexercisedOption: true,
    });
  }

  // Graph integrity over what the API actually served: the SAME
  // checkIntegrity the mock API runs against content dirs, fed the fetched
  // pages (disk-only passes — blob files, __metadata__ — skip themselves).
  // One failing test per affected page, so a broken resolveuid or a
  // blocks_layout entry pointing at a deleted block fails by name.
  {
    // Discovery only FETCHES page-like items, but references point at every
    // content type (an image block's url names an Image object). Register the
    // rest of the @search result as stubs — path + UID into the maps, no
    // blocks to walk — so their references resolve instead of false-flagging.
    const fetchedPaths = new Set(fetchedPages.map((p) => p.rel));
    const stubs = items
      .filter((item) => {
        const rel = new URL(item['@id']).pathname.replace(/^\//, '') || '/';
        return !fetchedPaths.has(rel);
      })
      .map((item) => ({
        rel: new URL(item['@id']).pathname.replace(/^\//, '') || '/',
        data: { '@id': new URL(item['@id']).pathname, '@type': item['@type'], UID: item.UID },
      }));
    // The frontend's own blocksConfig, so references are found by the WIDGET
    // that declares them. Without it the check falls back to recognising
    // references by shape, which cannot tell a link from a headline.
    const { errors } = checkIntegrity([...fetchedPages, ...stubs], {
      schemasFor: () => integritySchemas(blocksConfig, pageSchema),
    });
    // A harness may mount extra content trees whose pages were authored for a
    // different root (the parent's /_test_data fixture mount): their internal
    // refs legitimately miss this merged view. Same idea as
    // CONTAINMENT_EXEMPT_SLOTS — the harness states the exemption, discovery
    // doesn't guess. CSV of page-path prefixes.
    const exemptPrefixes = (process.env.INTEGRITY_EXEMPT_PREFIXES || '')
      .split(',')
      .map((prefix) => prefix.trim())
      .filter(Boolean);
    const byPage = new Map();
    for (const message of errors) {
      const rel = message.trim().split(':')[0];
      const pagePath = rel.startsWith('/') ? rel : `/${rel}`;
      if (exemptPrefixes.some((prefix) => pagePath.startsWith(prefix))) continue;
      if (!byPage.has(pagePath)) byPage.set(pagePath, []);
      byPage.get(pagePath).push(message.trim());
    }
    for (const [pagePath, issues] of byPage) {
      result.push({ blockType: null, pagePath, integrityIssue: true, issues });
    }
  }

  // Every block type the FRONTEND registers needs at least one content
  // example so the sanity spec emits a render test for it — INCLUDING
  // `restricted` types. `restricted` only means "not offered in the page block
  // chooser"; the block still renders (inside a container), so it still needs
  // an example to be render-tested. If a type is genuinely container-only, add
  // a fixture whose parent instance uses it — the child is then discovered
  // nested and covered — rather than relying on `restricted` to skip coverage.
  // `frontendKeys` (types the frontend sent via INIT.blocks) keeps mock-parent's
  // own baseline (hero, slate, mock-*) from causing false positives.
  if (frontendKeys && frontendKeys.length) {
    // Coverage requirement = the frontend's own registered types PLUS every type
    // they declare addable in a region (`allowedBlocks`). A block that can be
    // added anywhere must render, so it needs a content example even when it is
    // not itself a top-level registered type — this is how the always-addable
    // default blocks (slate, image) enter the hard coverage set. Restricted to
    // FRONTEND schemas (`parentType` in frontendKeys) so the mock-parent test
    // baseline's own allowedBlocks (e.g. 'column') don't create false positives.
    const frontendKeySet = new Set(frontendKeys);
    const required = new Set(frontendKeys);
    for (const { parentType, allowedBlocks } of allowedBlocksList) {
      if (!frontendKeySet.has(parentType)) continue;
      for (const subType of allowedBlocks) required.add(subType);
    }
    // Only entries that carry block data are real render cases. Issue entries
    // (shape, slate, undeclared field, containment) name a blockType too, and
    // counting those as coverage let a type with an unrelated failure hide the
    // fact that it has no example at all — `form` and `search` both have
    // schema-gap failures, and were silently exempted from needing one.
    const discoveredTypes = new Set(
      result.filter((r) => r.blockData !== undefined).map((r) => r.blockType),
    );
    // An object_list sub-item IS an example of its own type, even though its
    // render test is anchored on the parent and therefore carries the parent's
    // blockType (kind: 'sub:<type>'). Counting only `blockType` reported "no
    // content example" for every form field type while form-test-page plainly
    // contained a text, a textarea, a select, a single_choice, a checkbox and a
    // from. Turning that into a failure would have asked maintainers to add
    // fixtures that already exist.
    // A sub-item type (a form question, a slide) is found where it sits, and the
    // placement pass renders it there as itself, so every type found in any place
    // has an example.
    //
    // Not a second buildBlockPathMap call: it populates a module-level schema
    // cache keyed by blockType alone, so schemas leak into any later walk with
    // a different registry. Keying that cache by registry fixes the leak and
    // breaks the editor — block-sync's inherited_fields fieldset stops
    // rendering — so it stays as it is.
    // Every type found in any place is rendered there as itself (the placement pass).
    for (const key of placementExamples.keys()) discoveredTypes.add(JSON.parse(key)[0]);
    for (const r of seen.values()) {
      if (typeof r.kind === 'string' && r.kind.startsWith('sub:')) {
        discoveredTypes.add(r.kind.slice(4));
      }
    }
    for (const blockType of required) {
      if (discoveredTypes.has(blockType)) continue;
      // `default` is a sentinel, not an item type: the item-type pass above
      // deliberately skips the literal value ('itemType !== "default"'), so a
      // listing naming it can never register coverage. Demanding an example for
      // it would contradict a rule this file already states — and no fixture
      // could satisfy it, because nothing ever carries @type "default".
      if (blockType === 'default') continue;
      // A dynamic listing/grid item type has no stored authored instance, but a
      // stored listing/grid that VALIDLY names it renders it on a real page.
      // Emit its render test anchored on that page against the container's uid:
      // the expanded items share their container's data-block-uid, so verifying
      // the container walks the rendered items (their images must load, etc.).
      // Added after the by-uid dedup above, so it coexists with the container's
      // own test but is labelled as this item type. A type nothing validly
      // renders (or only named via an already-flagged invalid value) still fails.
      const ex = itemTypeExamples.get(blockType);
      if (ex) {
        result.push({
          blockType,
          blockId: ex.containerUid,
          pagePath: ex.pagePath,
          blockData: {},
          isListing: true,
        });
        continue;
      }
      result.push({ blockType, noExample: true });
    }
  }

  return result;
}

export {
  oncePerBlock,
  offerRegionHolder,
  paragraphShapeOf,
  editableInstance,
  styleExampleCases,
  fieldExampleCases,
  scaleExampleCases,
  undemonstratedStyles,
  // Exported so the content validator asks the same question this does — a
  // second list of "fields that are not schema fields" would drift, and the
  // drift would show up as a validator shouting about `slotId` on every block.
  collectFieldMappingIssues,
  loadMappingVocabularies,
  collectSlateIssues,
  collectWidgetShapeIssues,
  discoverBlocks,
  integritySchemas,
  isUnregisteredType,
  extractBlocks,
  buildObjectListFieldsMap,
  buildEmptyRegionCases,
  regionHolderCases,
  collectListingContainerIssues,
  isContainmentExempt,
  readContainmentRules,
};
