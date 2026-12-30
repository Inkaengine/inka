/**
 * Template merging utilities.
 *
 * The admin's side of the template merge. Pure data, like the rest of the
 * helpers: no Volto, DOM or bridge imports.
 */

import {
  expandTemplates,
  adoptTemplate,
  assertAllExpanded,
  getChildFields,
  ensureMutablePath,
  getChildBlockEntries,
  setChildBlockEntries,
  isUnlabelledDefinition,
} from './index.js';
import { instanceOf, isReadOnly, slotOf, templateIdOf, withTemplate, templateRefMatcher, withoutTemplate } from './templateMembership.js';

/**
 * Merge templates into page data. Expands template references in every blocks field via
 * the public merge (expandTemplates), then re-enters every container the result holds,
 * as a frontend does: the merge expands one list per call, so a container's children, a
 * template's own or a plain container's, are only expanded when it is re-entered.
 *
 * The rules: docs/frontend-guide/templates.md "How the Merge Works". The reverse
 * direction is mergeInstanceIntoTemplate, the same merge. Both are checked by
 * mergeTemplates.rules.test.js.
 *
 * @param {Object} page - Page formData
 * @param {Object} options
 * @param {Function} options.loadTemplate - Async function: (templateId) => Promise<templateData>
 * @param {Object} options.pageBlocksFields - Map of field names to field config (e.g. { blocks_layout: { allowedLayouts: [...] } })
 * @param {Function} options.uuidGenerator - Mints the ids of blocks new to the page
 * @param {boolean} options.skipOwnTemplate - Set when preparing a document to be
 *   EDITED (the INITIAL_DATA path): don't merge it against its own template. Off
 *   by default because the reverse direction — capturing a page's edits back into
 *   a template — is deliberately a document merged against itself, and the two are
 *   structurally identical (same shapes, same self-reference). Only the caller
 *   knows which way the content is meant to flow, and the editing path is the one
 *   that has to say so.
 * @param {Object} options.preloadedTemplates - Pre-loaded template cache
 * @param {Map} [options.missingTemplates] - Filled with each template that couldn't be
 *   loaded, and its error. The page keeps that template's blocks as it has them, so it can
 *   still be edited (inka#987). Without it, a template that can't be loaded throws.
 * @returns {Promise<{merged: Object, newTemplateIds: string[]}>}
 */

const listedIds = (page) => new Set(Object.values(page.blocks_layout || {}).flat());

/**
 * Content a layout switch hid: in a slot the page's layout doesn't have
 * (docs/frontend-guide/templates.md, "Switching layout"). The page's blocks
 * that no region lists and that name a slot. No frontend draws them, as
 * nothing lists them; the editor keeps them so that switching back shows them.
 *
 * @param {Object} page
 * @returns {Array<{blockId: string, block: Object}>}
 */
export function hiddenBlocks(page) {
  const listed = listedIds(page);
  return Object.entries(page.blocks || {})
    .filter(([id, block]) => !listed.has(id) && slotOf(block))
    .map(([blockId, block]) => ({ blockId, block }));
}

/**
 * The page as saved: without its hidden content, as a converted block is saved
 * without the fields its type has no place for. The page itself when nothing
 * is hidden.
 *
 * @param {Object} page
 * @returns {Object}
 */
export function withoutHiddenBlocks(page) {
  const hidden = hiddenBlocks(page);
  if (!hidden.length) return page;
  const blocks = { ...page.blocks };
  for (const { blockId } of hidden) delete blocks[blockId];
  return { ...page, blocks };
}

/**
 * Give a template definition's own blocks an instance id, so the editor treats
 * them as a template member and offers the unlock toggle. Editing a definition
 * goes through the SAME unlock gesture as editing it from a page — the lock is
 * what says "this changes everywhere", which is no less true on the definition
 * page — and that gesture keys on `templateInstanceId`
 * (isBlockInEditedTemplate). Stored definition blocks carry only `templateId`,
 * so the toggle never appeared and the blocks were locked with no way to unlock.
 *
 * The id is the templateId itself, matching what forced layouts already do
 * (`templateInstanceId === templateId`) and staying deterministic — a minted
 * uuid would differ on every load. `readOnly` is left exactly as stored: it
 * describes how the block behaves on pages that USE the template and has to
 * survive a save. Applying the template to a page is unaffected, since the
 * expand path never reads a definition's stored instance ids — it generates
 * fresh per-application ones.
 *
 * @param {Object} block
 * @param {(templateId: string) => boolean} isOwnTemplate
 * @returns {Object} the block, with definition-side instance ids filled in
 */
function stampDefinitionInstanceIds(block, isOwnTemplate) {
  if (!block || typeof block !== 'object') return block;
  let next = block;
  if (isOwnTemplate(templateIdOf(block)) && !instanceOf(block)) {
    next = withTemplate(next, { instance: templateIdOf(block) });
  }
  for (const [key, value] of Object.entries(next)) {
    if (!value || typeof value !== 'object') continue;
    const nested = key === 'blocks' ? value : value.blocks;
    if (!nested || typeof nested !== 'object') continue;
    const stampedNested = {};
    for (const [uid, child] of Object.entries(nested)) {
      stampedNested[uid] = stampDefinitionInstanceIds(child, isOwnTemplate);
    }
    next =
      key === 'blocks'
        ? { ...next, blocks: stampedNested }
        : { ...next, [key]: { ...value, blocks: stampedNested } };
  }
  return next;
}

function adoptUnlabelledDefinition(page, idFieldMap) {
  if (!isUnlabelledDefinition(page, idFieldMap) || !page['@id']) return { ...page };
  return { ...adoptTemplate(page, new URL(page['@id'], 'http://x').pathname) };
}

export async function mergeTemplatesIntoPage(page, options = {}) {
  const {
    loadTemplate: loadTemplateOption,
    pageBlocksFields = { items: {} },
    uuidGenerator,
    skipOwnTemplate = false,
    preloadedTemplates = {},
    firstInsert,
    idFieldMap,
    missingTemplates,
  } = options;

  // Every container expands on its own, and each would ask for it again.
  const loadTemplate = async (templateId) => {
    if (missingTemplates?.has(templateId)) throw missingTemplates.get(templateId);
    return loadTemplateOption(templateId);
  };

  // A definition need not name itself: opened for editing, a document whose top-level
  // blocks hold slots but name no template IS a template definition. Label its own
  // blocks with its path (adoptTemplate — the same rule a template applied to a page
  // follows), so it comes up exactly as a definition that names itself does.
  let result = skipOwnTemplate ? adoptUnlabelledDefinition(page, idFieldMap) : { ...page };
  const allNewTemplateIds = new Set();

  // Options every expand call shares, top level and every re-entry. The admin
  // merges for editing (and committing), so a template's empty slots stay: they
  // are where an author adds to the slot, and what a commit stores.
  const expandOptions = (templateState) => ({
    templateState,
    loadTemplate,
    preloadedTemplates,
    uuidGenerator,
    firstInsert,
    missingTemplates,
    keepEmptySlots: true,
  });

  // READ docs/architecture.md "Merging templates: every container is expanded, by
  // whoever renders" before changing this. Do not remove it as redundant.
  //
  // Re-enter every container of a block, at every depth — the frontend contract,
  // which the admin keeps too. The merge has no schema and expands one list per call,
  // so a container's children are expanded only when it is re-entered, a template's
  // own containers included. The SAME templateState throughout: it holds what each
  // template left waiting, and recognises what is already expanded. Regions are read and written through the helpers'
  // storage-agnostic accessors (blocks_layout regions and object_list arrays alike).
  async function expandContainers(block, templateState) {
    const fields = getChildFields(block, idFieldMap, { allObjectLists: true, templateChildren: true });
    if (fields.length === 0) return block;
    // setChildBlockEntries writes into its argument; INITIAL_DATA arrives frozen.
    const out = { ...block, ...(block.blocks ? { blocks: { ...block.blocks } } : {}) };
    for (const field of fields) {
      const entries = getChildBlockEntries(out, field);
      if (entries.length === 0) continue;
      const items = field.isObjectList
        ? await expandTemplates(entries.map((entry) => entry.block), {
            ...expandOptions(templateState),
            idField: field.idField,
          })
        : await expandTemplates(entries.map((entry) => entry.id), {
            ...expandOptions(templateState),
            blocks: Object.fromEntries(entries.map((entry) => [entry.id, entry.block])),
          });
      const expanded = [];
      for (const { '@uid': id, ...child } of items) {
        expanded.push({ id, block: await expandContainers(child, templateState) });
      }
      // A filled region's blocks replace the template's, which waited under other ids.
      if (!field.isObjectList) {
        const kept = new Set(expanded.map(({ id }) => id));
        const container = ensureMutablePath(out, field.regionPath || []);
        container.blocks = { ...container.blocks };
        for (const { id } of entries) {
          if (!kept.has(id)) delete container.blocks[id];
        }
      }
      setChildBlockEntries(out, field, expanded);
    }
    return out;
  }

  // Expand one page-level blocks field via the PUBLIC merge, then re-enter each
  // emitted block's containers, and reshape the items back into a blocks dict + layout.
  async function expandBlocksField(blocks, layout, allowedLayouts, templateState) {
    const items = await expandTemplates(layout, {
      ...expandOptions(templateState),
      blocks,
      allowedLayouts,
    });

    const newBlocks = {};
    const newLayout = [];
    for (const item of items) {
      const { '@uid': blockId, ...block } = item;
      newLayout.push(blockId);
      newBlocks[blockId] = await expandContainers(block, templateState);
    }

    for (const tid of templateState.newTemplateIds || []) {
      allNewTemplateIds.add(tid);
    }

    return { blocks: newBlocks, layout: newLayout };
  }

  // Process each page-level blocks field. A blocks field's name is the key in
  // the shared `blocks_layout` dict (default 'items'); all share result.blocks.
  // Writing each field's list back under blocks_layout[fieldName] preserves the
  // sibling fields (e.g. footer) — rebuilding the whole dict would drop them.
  const fieldsToProcess = Object.keys(pageBlocksFields).length > 0
    ? pageBlocksFields
    : { items: {} }; // Default to the main 'items' blocks field

  // Only the caller preparing a document for EDITING asks for this. Merging a
  // page's edits back INTO its template is deliberately a document merged against
  // its own template (`loadTemplate: async () => formData`), and it is the far
  // more common call, so guarding by default drops every "Change on all pages"
  // edit and every capture the unit tests cover. Opt in, don't opt out.
  const isOwnTemplate = skipOwnTemplate ? templateRefMatcher(page) : () => false;

  // Offered to each switch: expandTemplatesSync takes back what the incoming
  // layout has a slot for, and hides what it hasn't.
  const wasHidden = hiddenBlocks(result);
  let hidden = wasHidden;

  for (const [fieldName, fieldDef] of Object.entries(fieldsToProcess)) {
    const blocksData = result.blocks || {};
    const layout = result.blocks_layout?.[fieldName] || [];
    // A page is never merged against its OWN template. Forcing a document's
    // template onto itself either re-inserts what is already there (harmless but
    // pointless) or — when the template is forced into a different region than
    // the one its definition blocks live in — removes them and re-inserts
    // nothing, leaving the definition page an empty shell. The save path has
    // always known this (`getUniqueTemplateIds(...).filter(id => id !== currentPath)`);
    // the load path did not, so a footer template opened in the editor showed
    // nothing to edit.
    const declaredLayouts = fieldDef?.allowedLayouts || null;
    const externalLayouts = declaredLayouts?.filter((id) => !isOwnTemplate(id)) ?? null;
    const allowedLayouts = externalLayouts?.length ? externalLayouts : null;

    if (layout.length === 0 && !allowedLayouts) {
      // No layout items and no forced layout - leave this field as-is
      continue;
    }

    // Build a blocks subset for this field (only blocks it references)
    const fieldBlocks = {};
    for (const blockId of layout) {
      if (blocksData[blockId]) {
        fieldBlocks[blockId] = blocksData[blockId];
      }
    }

    // This field holds the document's own definition blocks — leave their content
    // exactly as stored, so the template can be authored on its own page, and
    // give them the instance id the unlock toggle keys on.
    if (Object.values(fieldBlocks).some((block) => isOwnTemplate(templateIdOf(block)))) {
      const stamped = { ...result.blocks };
      for (const [uid, block] of Object.entries(fieldBlocks)) {
        stamped[uid] = stampDefinitionInstanceIds(block, isOwnTemplate);
      }
      result.blocks = stamped;
      continue;
    }

    // The ids the merge mints are seeded by where they are, this page's field
    // included, so another page's (or field's) differ.
    const templateState = { scope: `${page['@id']}#${fieldName}`, hidden };
    const { blocks: newBlocks, layout: newLayout } = await expandBlocksField(
      fieldBlocks,
      layout,
      allowedLayouts,
      templateState
    );
    assertAllExpanded(templateState);

    // Remove old field blocks dropped during template processing, then merge in
    // the new blocks. Blocks from other fields must remain.
    const updatedBlocks = { ...result.blocks };
    for (const oldId of Object.keys(fieldBlocks)) {
      if (!newBlocks[oldId]) {
        delete updatedBlocks[oldId];
      }
    }
    result.blocks = { ...updatedBlocks, ...newBlocks };
    result.blocks_layout = { ...result.blocks_layout, [fieldName]: newLayout };
    const restored = templateState.restored || new Set();
    hidden = [
      ...hidden.filter(({ blockId }) => !restored.has(blockId)),
      ...(templateState.hiding?.values() || []),
    ];
  }

  if (wasHidden.length || hidden.length) {
    result.blocks = { ...result.blocks };
    // Taken back into a nested slot, it is there now; at the page's own level
    // it keeps its id, and a region lists it.
    const listedNow = listedIds(result);
    for (const { blockId } of wasHidden) {
      if (!listedNow.has(blockId)) delete result.blocks[blockId];
    }
    for (const { blockId, block } of hidden) result.blocks[blockId] = block;
  }

  return {
    merged: result,
    newTemplateIds: Array.from(allNewTemplateIds),
  };
}

/**
 * Take a template off the page and keep its blocks, locked ones too, as ordinary
 * blocks: for a template that is gone, whose blocks the page holds the last copy
 * of (inka#987). Deleting a template (removeTemplateInstance) removes its fixed
 * blocks. A template used inside this one keeps its own.
 *
 * @param {Object} page
 * @param {string} instanceId
 * @param {Object} [idFieldMap] - { blockType: { field: idField } }
 * @returns {Object} the page, the given one untouched
 */
export function keepBlocksWithoutTemplate(page, instanceId, idFieldMap = null) {
  const visit = (container) => {
    const fields = getChildFields(container, idFieldMap, { allObjectLists: true, templateChildren: true });
    const out = { ...container, ...(container.blocks && { blocks: { ...container.blocks } }) };
    for (const field of fields) {
      const entries = getChildBlockEntries(container, field).map(({ id, block }) => {
        const kept = visit(block);
        return { id, block: instanceOf(kept) === instanceId ? withoutTemplate(kept) : kept };
      });
      if (entries.length) setChildBlockEntries(out, field, entries);
    }
    return out;
  };
  return visit(page);
}

/**
 * Every block of one template instance, wherever it sits — the page's top level, a
 * footer region, or inside a container at any depth — and the order each region
 * holds them in, keyed by the region's path. Read through the helpers' container
 * accessors (blocks_layout regions and object_list fields alike), never from
 * formData.blocks alone: an instance inside a container is not there (CLAUDE.md,
 * "Block Access"; docs/architecture.md, "Merging templates").
 *
 * @param {Object} formData - the page
 * @param {string} instanceId
 * @param {Object} idFieldMap - { blockType: { field: idField } }
 * @returns {{ blocks: Object, regions: Object, layouts: Object }} the instance's
 *   blocks, the order of its blocks in each region, and each region's full order
 */
export function instanceContent(formData, instanceId, idFieldMap) {
  const blocks = {};
  const regions = {};
  const layouts = {};
  const visit = (container, path) => {
    for (const field of getChildFields(container, idFieldMap, { allObjectLists: true })) {
      const entries = getChildBlockEntries(container, field);
      const key = `${path}/${[...(field.regionPath || []), field.region].join('/')}`;
      layouts[key] = entries.map((entry) => entry.id);
      const own = entries
        .filter((entry) => instanceOf(entry.block) === instanceId)
        .map((entry) => entry.id);
      if (own.length) regions[key] = own;
      for (const { id, block } of entries) {
        if (instanceOf(block) === instanceId) blocks[id] = block;
        else if (block) visit(block, `${path}/${id}`);
      }
    }
  };
  visit(formData, '');
  return { blocks, regions, layouts };
}

/**
 * The slots of the page's template instances that hold real content, as
 * `instance|slot` keys, at any depth.
 */
function filledSlots(container, idFieldMap, out = new Set()) {
  for (const field of getChildFields(container, idFieldMap, { allObjectLists: true })) {
    for (const { block } of getChildBlockEntries(container, field)) {
      if (slotOf(block) && block['@type'] !== 'empty') {
        out.add(`${instanceOf(block) || templateIdOf(block)}|${slotOf(block)}`);
      }
      filledSlots(block, idFieldMap, out);
    }
  }
  return out;
}

/**
 * The page without the editor's `empty` placeholders, at any depth, except the
 * ones that ARE a slot: an `empty` naming a slot nothing else on the page fills
 * is that slot, empty, and a template keeps it (inka#708) — a page never stores
 * one, a template does. Any other placeholder is not page content: merged into
 * a template it was stored as the template's own block, and, counted as the
 * `default` slot in a region the page stores before the slot's own, it moved
 * the slot there (inka#705).
 */
function withoutPlaceholders(container, idFieldMap, filled = filledSlots(container, idFieldMap)) {
  const fields = getChildFields(container, idFieldMap, { allObjectLists: true });
  if (!fields.length) return container;
  const out = { ...container };
  const isEmptySlot = (block) =>
    slotOf(block) && !filled.has(`${instanceOf(block) || templateIdOf(block)}|${slotOf(block)}`);
  for (const field of fields) {
    const kept = getChildBlockEntries(container, field)
      .filter(({ block }) => block?.['@type'] !== 'empty' || isEmptySlot(block))
      .map(({ id, block }) => ({ id, block: withoutPlaceholders(block, idFieldMap, filled) }));
    setChildBlockEntries(out, field, kept);
  }
  // A blocks_layout region's entries are added to the shared dict, never taken
  // out of it: drop what no region lists any more.
  if (out.blocks && out.blocks_layout) {
    const listed = new Set(Object.values(out.blocks_layout).flat());
    out.blocks = Object.fromEntries(Object.entries(out.blocks).filter(([id]) => listed.has(id)));
  }
  return out;
}

/**
 * "Change on all pages": one template instance on a page, merged into its template.
 * The instance's own blocks, wherever it sits (instanceContent), in its own order:
 * the merge reads a page's top-level regions, and a nested instance is not in them.
 *
 * The same merge as opening a page, the other way round: the rules are
 * docs/frontend-guide/templates.md "How the Merge Works", checked both ways by
 * mergeTemplates.rules.test.js.
 *
 * @param {Object} template - the template document, as stored
 * @param {Object} page - the page holding the instance
 * @param {string} instanceId
 * @param {Object} options - idFieldMap, and uuidGenerator for the ids of blocks new to the template
 * @returns {Promise<{merged: Object, newTemplateIds: string[]}>} the template to save
 */
export async function mergeInstanceIntoTemplate(template, page, instanceId, { idFieldMap, uuidGenerator }) {
  const instance = instanceContent(withoutPlaceholders(page, idFieldMap), instanceId, idFieldMap);
  const instancePage = {
    ...page,
    blocks: instance.blocks,
    blocks_layout: { items: Object.values(instance.regions).flat() },
  };
  return mergeTemplatesIntoPage(template, {
    loadTemplate: async () => instancePage,
    uuidGenerator,
    idFieldMap,
  });
}

/**
 * The slots of a template, at any depth: the places that hold a page's content,
 * so every block that is not locked — an open slot, or a fixed block the page
 * edits (a layout's title). Locked chrome holds nothing of a page's.
 *
 * @param {Object} template - a template document
 * @param {Object} [idFieldMap]
 * @returns {Set<string>}
 */
function slotsOf(template, idFieldMap = null) {
  const slots = new Set();
  const visit = (container) => {
    for (const field of getChildFields(container, idFieldMap, { allObjectLists: true, templateChildren: true })) {
      for (const { block } of getChildBlockEntries(container, field)) {
        if (slotOf(block) && !isReadOnly(block)) slots.add(slotOf(block));
        if (block) visit(block);
      }
    }
  };
  visit(template);
  return slots;
}

/**
 * The slots a new version of a template no longer has (inka#708). Pages using
 * the template may hold content in them, which the merge then has nowhere to
 * put — so removing one is asked first. There is no index of which pages use
 * which slots: the ask can only say they may.
 *
 * @param {Object} before - the template as stored
 * @param {Object} after - the template about to be saved
 * @param {Object} [idFieldMap]
 * @returns {string[]} in the order the stored template has them
 */
export function removedSlots(before, after, idFieldMap = null) {
  const kept = slotsOf(after, idFieldMap);
  return [...slotsOf(before, idFieldMap)].filter((slotId) => !kept.has(slotId));
}
