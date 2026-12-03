/**
 * A block's template membership: which template it comes from, which use of
 * it (instance), which slot it sits in, and how locked it is.
 *
 * Every reader and writer of membership goes through these functions, so no
 * code depends on where a block keeps it (#895).
 *
 * Membership, kept in the block's `@template` object:
 *   id        the template's path (`@id`)
 *   instance  this use of the template on the page
 *   slot      the slot the block sits in
 *   fixed     placed by the template, not movable
 *   readOnly  locked: the template's content, not the page's
 *
 * `readOnly` is also set, in memory only, on blocks shown locked for another
 * reason (a listing's expanded items, a translation's source). `isReadOnly`
 * answers for both.
 */

/** Where a block keeps its membership: one object, so it cannot clash with
 * the block's own fields, and plone.restapi treats its `@id` as a link (a path
 * stored as resolveuid, served as a URL), so a template can move. */
export const TEMPLATE_KEY = '@template';

// A membership name -> its key in the @template object.
const KEYS = { id: '@id', instance: 'instance', slot: 'slot', fixed: 'fixed', readOnly: 'readOnly' };

// The in-memory lock a block is shown with for another reason than a template
// (withAllBlocksReadOnly, a listing's expanded items). Never stored.
const DISPLAY_LOCK = 'readOnly';

/**
 * The keys a block keeps its membership (and its display lock) in. Never
 * content an author wrote: lists of a block's non-content keys include them.
 */
export const MEMBERSHIP_KEYS = Object.freeze([TEMPLATE_KEY, DISPLAY_LOCK]);

const stored = (block) => {
  const value = block?.[TEMPLATE_KEY];
  return value && typeof value === 'object' ? value : undefined;
};

/**
 * The template's path, or undefined. plone.restapi serves @id as a URL (it
 * stores resolveuid): its path is the template's, as a path is what template
 * ids are compared with and loaded by.
 */
export function templateIdOf(block) {
  const id = stored(block)?.[KEYS.id];
  if (typeof id !== 'string' || !/^https?:\/\//.test(id)) return id;
  return new URL(id).pathname;
}

/** The template instance the block belongs to, or undefined. */
export function instanceOf(block) {
  return stored(block)?.[KEYS.instance];
}

/** The slot the block sits in, or undefined. */
export function slotOf(block) {
  return stored(block)?.[KEYS.slot];
}

/** Placed by its template, not movable. */
export function isFixed(block) {
  return stored(block)?.[KEYS.fixed] === true;
}

/** Locked: the template's content, or shown locked for another reason. */
export function isReadOnly(block) {
  return stored(block)?.[KEYS.readOnly] === true || block?.[DISPLAY_LOCK] === true;
}

/** Belongs to a template: names one, an instance of one, or a slot. */
export function isTemplateMember(block) {
  return !!(templateIdOf(block) || instanceOf(block) || slotOf(block));
}

/**
 * The block's membership as one object ({ id, instance, slot, fixed,
 * readOnly }, only what it has), or null when it has none.
 */
export function templateOf(block) {
  const value = stored(block);
  if (!value) return null;
  const membership = {};
  for (const [name, key] of Object.entries(KEYS)) {
    if (value[key] !== undefined) membership[name] = value[key];
  }
  return Object.keys(membership).length ? membership : null;
}

function checkNames(membership) {
  for (const name of Object.keys(membership)) {
    if (!(name in KEYS)) {
      throw new Error(`not a template membership field: ${name}`);
    }
  }
}

/**
 * Set membership on `block`, in place: each name given is set, or removed when
 * its value is undefined. A block left with none has no @template. Returns the
 * block.
 */
export function assignTemplate(block, membership) {
  checkNames(membership);
  const value = { ...(stored(block) || {}) };
  for (const [name, given] of Object.entries(membership)) {
    if (given === undefined) delete value[KEYS[name]];
    else value[KEYS[name]] = given;
  }
  if (Object.keys(value).length) block[TEMPLATE_KEY] = value;
  else delete block[TEMPLATE_KEY];
  return block;
}

/** A copy of `block` with membership set as `assignTemplate` sets it. */
export function withTemplate(block, membership) {
  return assignTemplate({ ...block }, membership);
}

/** A copy of `block` with no membership at all. */
export function withoutTemplate(block) {
  const copy = { ...block };
  for (const key of MEMBERSHIP_KEYS) delete copy[key];
  return copy;
}

/** Remove all membership from `block`, in place. Returns the block. */
export function clearTemplate(block) {
  for (const key of MEMBERSHIP_KEYS) delete block[key];
  return block;
}

/**
 * `block` with the membership its place gives it (blockSync's derived
 * membership): the template, instance and slot are the derived ones; fixed
 * and readOnly are the derived ones only where the block has none. Outside a
 * template (`membership` null) it has no template, instance or slot. Returns
 * `block` itself when nothing changes.
 */
export function withDerivedMembership(block, membership) {
  const own = templateOf(block) || {};
  const next = membership
    ? {
        id: membership.id,
        instance: membership.instance,
        slot: membership.slot,
        fixed: own.fixed ?? membership.fixed,
        readOnly: own.readOnly ?? membership.readOnly,
      }
    : { id: undefined, instance: undefined, slot: undefined };
  const changed = Object.entries(next).some(([name, value]) => own[name] !== value);
  return changed ? withTemplate(block, next) : block;
}

/**
 * Old stored content: membership in the five fields beside a block's own
 * (`templateId`, `templateInstanceId`, `slotId`, `fixed`, `readOnly`), at any
 * depth. Moves each block's into @template and returns the count moved. A
 * block is one that has `templateId`, `templateInstanceId` or `slotId`;
 * `fixed`/`readOnly` elsewhere (a table's `table.fixed`, a display lock) are
 * left. Changes `value` in place.
 */
const OLD = { id: 'templateId', instance: 'templateInstanceId', slot: 'slotId', fixed: 'fixed', readOnly: 'readOnly' };
export function migrateTemplateMembership(value) {
  let moved = 0;
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    if (OLD.id in node || OLD.instance in node || OLD.slot in node) {
      if (TEMPLATE_KEY in node) {
        throw new Error(`a block has both ${TEMPLATE_KEY} and the old membership fields`);
      }
      const membership = {};
      for (const [name, key] of Object.entries(OLD)) {
        if (node[key] !== undefined && node[key] !== null) membership[name] = node[key];
      }
      // @template takes the place of the first of them, so a format that
      // writes keys in order (Markdown attributes) writes them back there.
      const oldKeys = new Set(Object.values(OLD));
      const entries = Object.entries(node);
      for (const key of Object.keys(node)) delete node[key];
      let placed = false;
      for (const [key, child] of entries) {
        if (!oldKeys.has(key)) node[key] = child;
        else if (!placed) {
          assignTemplate(node, membership);
          placed = true;
        }
      }
      moved += 1;
    }
    Object.values(node).forEach(visit);
  };
  visit(value);
  return moved;
}

/**
 * A copy of `value` with each @template spelled as the five fields old content
 * kept it in (`templateId`, `templateInstanceId`, `slotId`, `fixed`,
 * `readOnly`): what a format that writes membership as plain attributes (a
 * Markdown tag's) reads and writes. The reverse of migrateTemplateMembership.
 */
export function withFlatMembership(value) {
  if (Array.isArray(value)) return value.map(withFlatMembership);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (key !== TEMPLATE_KEY) out[key] = withFlatMembership(child);
    else if (stored(value)) {
      // Where @template sits, so they are written back in their place.
      for (const [name, field] of Object.entries(KEYS)) {
        if (child[field] !== undefined) out[OLD[name]] = child[field];
      }
    }
  }
  return out;
}

/**
 * "Is this reference to `page`?": a predicate over template references, true
 * for the page's path (or a URL with that path) and for `resolveuid/<its UID>`.
 * How a template's own blocks, and a definition, are told from another
 * template's.
 */
export function templateRefMatcher(page) {
  const ids = new Set();
  if (page?.['@id']) ids.add(new URL(page['@id'], 'http://x').pathname);
  if (page?.UID) ids.add(`resolveuid/${page.UID}`);
  return (ref) => {
    if (!ref || typeof ref !== 'string') return false;
    if (ids.has(ref)) return true;
    // Path-compare so an absolute URL matches the same document.
    return ids.has(new URL(ref, 'http://x').pathname);
  };
}
