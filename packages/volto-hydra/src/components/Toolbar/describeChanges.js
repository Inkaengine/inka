/**
 * What an author changed on a page, in words: the list the leave dialog
 * shows (Paper 3.7) and the number on Save's corner (Paper 3.8, 3.9).
 *
 * It compares two copies of a page's form data, the one it had when nothing
 * was unsaved and the one it has now, and says per thing what happened to it:
 * a field changed, a block added, removed, edited or moved.
 *
 * What a block is, where it is and which it is in is the editor's own block
 * map (buildBlockPathMap), read from the schemas. It is never told from the
 * data: a link or an image chosen in a field is an object with an `@id` and
 * an `@type` too. A block inside a container is so named for itself, not as
 * an edit of the container; an item with no type of its own (a table's row, an
 * accordion's panel) is part of the block it is in.
 *
 * Pure: names and the block map come from the lookups it is given.
 */
import { BLOCK_BOOKKEEPING_KEYS } from '@volto-hydra/helpers/storedFields.js';
import { PULL_FROM_KEY } from '@volto-hydra/helpers/copyFromTargetMapping.js';

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Keys of a page that are not its content and never count as a change. */
const NOT_CONTENT = new Set([
  '@id',
  '@type',
  '@components',
  'UID',
  'modified',
  'lock',
  'review_state',
  'previous_item',
  'next_item',
  'parent',
  'version',
  'working_copy',
  'working_copy_of',
  'allow_discussion',
  'is_folderish',
  'layout',
]);

/** What the editor writes anywhere in a block: ids in text, and anchors. */
const EDITORS_OWN = new Set(['nodeId', '_linkableAnchors']);

const at = (node, path) => path.reduce((n, key) => n?.[key], node);

const isEmpty = (v) =>
  v === undefined ||
  (typeof v === 'object' && v !== null && Object.keys(v).length === 0);

const isBlank = (v) => v === null || v === '' || isEmpty(v);

const NONE = new Set();

/**
 * `node`'s own content as a string to compare: without the blocks at
 * `blockPaths` (they are compared for themselves), their order, what the
 * editor writes by itself, and its own keys in `skip`. A region with nothing
 * left of its own is dropped, so a container's first or last block is not an
 * edit of the container.
 */
function signatureOf(node, path, blockPaths, skip = NONE) {
  const own = (value, here) => {
    if (Array.isArray(value)) {
      return value
        .map((v, i) => [v, [...here, i]])
        .filter(([, p]) => !blockPaths.has(JSON.stringify(p)))
        .map(([v, p]) => own(v, p) ?? null);
    }
    if (!isPlainObject(value)) return value;
    const out = {};
    Object.keys(value)
      .sort()
      .forEach((key) => {
        if (EDITORS_OWN.has(key) || key === 'blocks_layout') return;
        if (here.length === path.length && skip.has(key)) return;
        const p = [...here, key];
        if (blockPaths.has(JSON.stringify(p))) return;
        const kept = own(value[key], p);
        if (!isEmpty(kept)) out[key] = kept;
      });
    return out;
  };
  const kept = own(node, path);
  return JSON.stringify(isEmpty(kept) ? null : kept);
}

/**
 * The fields of a block that follow a link (`_pullFrom`, link → fields) and so
 * are not the author's words: the editor fills them from the page linked to
 * when the block is selected, taking on those still empty when nothing was
 * recorded. `was` and `now` are the block before and after.
 */
function followedFields(was, now) {
  const before = was[PULL_FROM_KEY] || {};
  return Object.entries(now[PULL_FROM_KEY] || {}).flatMap(([link, owned]) =>
    owned.filter((name) =>
      before[link] ? before[link].includes(name) : isBlank(was[name]),
    ),
  );
}

/** `data` with the values of `defaults` where it has none, at any depth. */
function filled(data, defaults) {
  const out = { ...data };
  Object.entries(defaults).forEach(([key, value]) => {
    if (out[key] === undefined) out[key] = value;
    else if (isPlainObject(out[key]) && isPlainObject(value)) {
      out[key] = filled(out[key], value);
    }
  });
  return out;
}

/**
 * Whether the author changed a block's own content from `was` to `now`. A
 * field not set stands for its default: a block's settings write theirs into
 * it as they open, when it is selected.
 */
function wasEdited(was, now) {
  if (was.signature === now.signature) return false;
  const followed = followedFields(was.block, now.block);
  // What follows a link is the author's to say, once anything is recorded.
  const recorded = was.block[PULL_FROM_KEY] !== undefined;
  const skip = new Set(
    [...BLOCK_BOOKKEEPING_KEYS, ...followed].filter(
      (key) => key !== PULL_FROM_KEY || !recorded,
    ),
  );
  return was.own(skip) !== now.own(skip);
}

/**
 * A page read through its block map: `blocks`, id → the block, its type, the
 * block it is inside (`within`), its list of blocks and its place there, and
 * its own content; and `fields`, the page's own, name → content.
 */
function read(formData, { pathMapOf, defaultsOf }) {
  const blocks = new Map();
  const fields = {};
  if (!isPlainObject(formData)) return { blocks, fields };
  const map = pathMapOf(formData);
  const isOwnBlock = (id) => {
    const info = map[id];
    return Boolean(
      info?.path?.length && !info.isTemplateInstance && !info.isVirtualBlockType,
    );
  };
  const ids = Object.keys(map).filter(isOwnBlock);
  const blockPaths = new Set(ids.map((id) => JSON.stringify(map[id].path)));

  ids.forEach((id) => {
    const { path, region, blockType, isObjectListItem } = map[id];
    // A template's blocks are listed under it; they are where it is.
    let parent = map[id].parentId;
    while (map[parent]?.isTemplateInstance) parent = map[parent].parentId;
    let within = parent;
    while (map[within] && !isOwnBlock(within)) within = map[within].parentId;
    const block = at(formData, path);
    blocks.set(id, {
      id,
      block,
      type: blockType,
      within: isOwnBlock(within) ? within : null,
      list: `${parent ?? ''}/${region}`,
      index: isObjectListItem
        ? path[path.length - 1]
        : (at(formData, path.slice(0, -2))?.blocks_layout?.[region] || []).indexOf(id),
      own: (skip) =>
        signatureOf(
          filled(block, defaultsOf(id, formData, map)),
          path,
          blockPaths,
          skip,
        ),
      signature: signatureOf(block, path, blockPaths),
    });
  });
  Object.keys(formData).forEach((key) => {
    if (NOT_CONTENT.has(key) || key.startsWith('@')) return;
    if (key === 'blocks' || key === 'blocks_layout') return;
    fields[key] = signatureOf(formData[key], [key], blockPaths);
  });
  return { blocks, fields };
}

/** The ids of `a` that stay in the same order in `b`: the longest run. */
function keptInOrder(a, b) {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const kept = new Set();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      kept.add(a[i]);
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  return kept;
}

/** The words of a text block (slate), shortened, to tell it from the others. */
export function textOf(block, max = 40) {
  const parts = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (isPlainObject(node)) {
      if (typeof node.text === 'string') parts.push(node.text);
      if (node.children) walk(node.children);
    }
  };
  walk(block?.value);
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * The changes from `before` to `after`, in page order: fields first, then
 * blocks as they come on the page (removed blocks where they were).
 *
 * Each is `{ key, kind, name, direction?, signature }`:
 * - `key` names the thing (`field:title`, `block:<id>`), so a caller can
 *   remember since when it has been changed;
 * - `kind` is `field`, `added`, `removed`, `edited` or `moved`;
 * - `name` is what the author knows it by (`blockTitle(block, type)`,
 *   `fieldTitle(name)`);
 * - `signature` changes whenever the thing changes again.
 *
 * `pathMapOf(formData)` is the page's block map (buildBlockPathMap), and
 * `defaultsOf(id, formData, pathMap)` the defaults of a block's fields.
 */
export function describeChanges(
  before,
  after,
  { fieldTitle, blockTitle, ...editor },
) {
  const changes = [];

  const { blocks: blocksBefore, fields: fieldsBefore } = read(before, editor);
  const { blocks: blocksAfter, fields: fieldsAfter } = read(after, editor);
  const fieldNames = [
    ...new Set([...Object.keys(fieldsAfter), ...Object.keys(fieldsBefore)]),
  ];
  fieldNames.forEach((name) => {
    const was = fieldsBefore[name];
    const now = fieldsAfter[name];
    if (was === now) return;
    // A field the page only gained, empty, is not something the author did.
    if (was === undefined && (now === 'null' || now === '""')) return;
    // Nor is one the form no longer holds at all: a restored draft has the
    // fields of the page's form alone. One the author emptied is still there.
    if (now === undefined) return;
    changes.push({
      key: `field:${name}`,
      kind: 'field',
      name: fieldTitle(name),
      signature: now,
    });
  });

  // Moves, per list of blocks: those that did not keep their order among the
  // blocks the list had both times.
  const moved = new Map();
  const lists = new Set([...blocksAfter.values()].map((b) => b.list));
  lists.forEach((list) => {
    const inOrder = (map) =>
      [...map.values()]
        .filter((b) => b.list === list)
        .sort((x, y) => x.index - y.index)
        .map((b) => b.id);
    const now = inOrder(blocksAfter).filter(
      (id) => blocksBefore.get(id)?.list === list,
    );
    const was = inOrder(blocksBefore).filter((id) => now.includes(id));
    const kept = keptInOrder(was, now);
    now.forEach((id) => {
      if (kept.has(id)) return;
      moved.set(id, now.indexOf(id) < was.indexOf(id) ? 'up' : 'down');
    });
  });

  blocksAfter.forEach((b, id) => {
    const was = blocksBefore.get(id);
    if (!was) {
      changes.push({
        key: `block:${id}`,
        kind: 'added',
        name: blockTitle(b.block, b.type),
        signature: b.signature,
      });
      return;
    }
    if (was.list !== b.list) {
      changes.push({
        key: `block:${id}`,
        kind: 'moved',
        name: blockTitle(b.block, b.type),
        signature: `${b.list}:${b.signature}`,
      });
      return;
    }
    if (wasEdited(was, b)) {
      changes.push({
        key: `block:${id}`,
        kind: 'edited',
        name: blockTitle(b.block, b.type),
        signature: b.signature,
      });
      return;
    }
    if (moved.has(id)) {
      changes.push({
        key: `block:${id}`,
        kind: 'moved',
        direction: moved.get(id),
        name: blockTitle(b.block, b.type),
        signature: `${b.index}`,
      });
    }
  });
  blocksBefore.forEach((b, id) => {
    if (blocksAfter.has(id)) return;
    // Inside a block that went too: the block that went says it.
    if (b.within && !blocksAfter.has(b.within)) return;
    changes.push({
      key: `block:${id}`,
      kind: 'removed',
      name: blockTitle(b.block, b.type),
      signature: 'removed',
    });
  });
  // Inside a block that came: the block that came says it.
  return changes.filter((c) => {
    if (c.kind !== 'added') return true;
    const { within } = blocksAfter.get(c.key.slice('block:'.length));
    return !within || blocksBefore.has(within);
  });
}

/**
 * The page with nothing unsaved, once the editor has loaded it: `loaded`, with
 * its blocks' defaults filled in, its templates merged and its empty regions
 * seeded. None of that is the author's work.
 *
 * What the author did before the page loaded stays a change: `start` is the
 * page with nothing unsaved until now, `before` the form right before it
 * loaded. The first time (`first`) only the page's fields can have been
 * changed, as its blocks are edited once it has loaded; another front end
 * loading the page later finds edited blocks too, and changes nothing here
 * then.
 */
export function startOnceLoaded({ start, before, loaded, first }, lookups) {
  const changes = describeChanges(start, before, lookups);
  if (!first && changes.some((c) => c.kind !== 'field')) return start;
  const out = { ...loaded };
  changes.forEach((c) => {
    if (c.kind !== 'field') return;
    const name = c.key.slice('field:'.length);
    out[name] = start[name];
  });
  return out;
}
