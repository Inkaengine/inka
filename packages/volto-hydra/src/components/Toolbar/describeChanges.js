/**
 * What an author changed on a page, in words: the list the leave dialog
 * shows (Paper 3.7) and the number on Save's corner (Paper 3.8, 3.9).
 *
 * It compares two copies of a page's form data, the one it had when nothing
 * was unsaved and the one it has now, and says per thing what happened to it:
 * a field changed, a block added, removed, edited or moved. A block is any
 * object with an `@type` in a map of blocks (`blocks`, or any `<name>` beside
 * a `<name>_layout`) or in a list of items with an `@id`, at any depth, so a
 * block inside a container is named for itself, not as an edit of the
 * container.
 *
 * Pure: names come from the two lookups it is given.
 */

const isPlainObject = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

const isBlock = (v) => isPlainObject(v) && typeof v['@type'] === 'string';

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

/**
 * The block maps and block lists directly inside `node`, each with its blocks
 * in the order they are drawn.
 */
function blockGroupsOf(node) {
  const groups = [];
  Object.entries(node).forEach(([key, value]) => {
    if (isPlainObject(value)) {
      const entries = Object.entries(value);
      if (entries.length && entries.every(([, b]) => isBlock(b))) {
        const layout =
          node[`${key}_layout`]?.items ||
          (key === 'blocks' ? node.blocks_layout?.items : null);
        const order = Array.isArray(layout)
          ? layout.filter((id) => id in value)
          : [];
        Object.keys(value).forEach((id) => {
          if (!order.includes(id)) order.push(id);
        });
        groups.push({ key, ids: order, get: (id) => value[id] });
      }
    } else if (Array.isArray(value) && value.length) {
      if (value.every((b) => isBlock(b) && typeof b['@id'] === 'string')) {
        const byId = Object.fromEntries(value.map((b) => [b['@id'], b]));
        groups.push({
          key,
          ids: value.map((b) => b['@id']),
          get: (id) => byId[id],
        });
      }
    }
  });
  return groups;
}

/**
 * A block's own content, without the blocks inside it and without the ids
 * the editor adds to text (`nodeId`), as a string to compare.
 */
function ownSignature(node, groupKeys) {
  const strip = (value) => {
    if (Array.isArray(value)) return value.map(strip);
    if (!isPlainObject(value)) return value;
    const out = {};
    Object.keys(value)
      .sort()
      .forEach((k) => {
        if (k === 'nodeId') return;
        out[k] = strip(value[k]);
      });
    return out;
  };
  const own = {};
  Object.keys(node).forEach((k) => {
    if (groupKeys.has(k) || groupKeys.has(k.replace(/_layout$/, ''))) return;
    own[k] = node[k];
  });
  return JSON.stringify(strip(own));
}

/** Every block of a page: id → its type, parent, place and own content. */
export function blocksOf(formData) {
  const out = new Map();
  const walk = (node, parent) => {
    const groups = blockGroupsOf(node);
    groups.forEach((group) => {
      group.ids.forEach((id, index) => {
        const block = group.get(id);
        const inner = blockGroupsOf(block);
        out.set(id, {
          id,
          block,
          type: block['@type'],
          parent: `${parent}/${group.key}`,
          index,
          signature: ownSignature(block, new Set(inner.map((g) => g.key))),
        });
        walk(block, id);
      });
    });
  };
  if (isPlainObject(formData)) walk(formData, '');
  return out;
}

/** The page's own fields: everything that is not a block map, list or layout. */
function fieldsOf(formData) {
  if (!isPlainObject(formData)) return {};
  const groupKeys = new Set(blockGroupsOf(formData).map((g) => g.key));
  const out = {};
  Object.keys(formData).forEach((k) => {
    if (NOT_CONTENT.has(k) || k.startsWith('@')) return;
    if (groupKeys.has(k) || groupKeys.has(k.replace(/_layout$/, ''))) return;
    if (k === 'blocks' || k === 'blocks_layout') return;
    out[k] = JSON.stringify(formData[k] ?? null);
  });
  return out;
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
 * - `name` is what the author knows it by (`blockTitle(block)`,
 *   `fieldTitle(name)`);
 * - `signature` changes whenever the thing changes again.
 */
export function describeChanges(before, after, { fieldTitle, blockTitle }) {
  const changes = [];

  const fieldsBefore = fieldsOf(before);
  const fieldsAfter = fieldsOf(after);
  const fieldNames = [
    ...new Set([...Object.keys(fieldsAfter), ...Object.keys(fieldsBefore)]),
  ];
  fieldNames.forEach((name) => {
    const was = fieldsBefore[name];
    const now = fieldsAfter[name];
    if (was === now) return;
    // A field the page only gained, empty, is not something the author did.
    if (was === undefined && (now === 'null' || now === '""')) return;
    changes.push({
      key: `field:${name}`,
      kind: 'field',
      name: fieldTitle(name),
      signature: now ?? '',
    });
  });

  const blocksBefore = blocksOf(before);
  const blocksAfter = blocksOf(after);

  // Moves, per list of blocks: those that did not keep their order among the
  // blocks the list had both times.
  const moved = new Map();
  const parents = new Set(
    [...blocksAfter.values()].map((b) => b.parent),
  );
  parents.forEach((parent) => {
    const inOrder = (map) =>
      [...map.values()]
        .filter((b) => b.parent === parent)
        .sort((x, y) => x.index - y.index)
        .map((b) => b.id);
    const now = inOrder(blocksAfter).filter(
      (id) => blocksBefore.get(id)?.parent === parent,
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
        name: blockTitle(b.block),
        signature: b.signature,
      });
      return;
    }
    if (was.parent !== b.parent) {
      changes.push({
        key: `block:${id}`,
        kind: 'moved',
        name: blockTitle(b.block),
        signature: `${b.parent}:${b.signature}`,
      });
      return;
    }
    if (was.signature !== b.signature) {
      changes.push({
        key: `block:${id}`,
        kind: 'edited',
        name: blockTitle(b.block),
        signature: b.signature,
      });
      return;
    }
    if (moved.has(id)) {
      changes.push({
        key: `block:${id}`,
        kind: 'moved',
        direction: moved.get(id),
        name: blockTitle(b.block),
        signature: `${b.index}`,
      });
    }
  });
  blocksBefore.forEach((b, id) => {
    if (blocksAfter.has(id)) return;
    // Inside a block that went too: the block that went says it.
    const parentId = b.parent.split('/').slice(-2, -1)[0];
    if (parentId && blocksBefore.has(parentId) && !blocksAfter.has(parentId))
      return;
    changes.push({
      key: `block:${id}`,
      kind: 'removed',
      name: blockTitle(b.block),
      signature: 'removed',
    });
  });
  // Inside a block that came: the block that came says it.
  return changes.filter((c) => {
    if (c.kind !== 'added') return true;
    const parentId = blocksAfter.get(c.key.slice(6))?.parent
      .split('/')
      .slice(-2, -1)[0];
    return !(parentId && blocksAfter.has(parentId) && !blocksBefore.has(parentId));
  });
}
