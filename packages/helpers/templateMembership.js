/**
 * A block's template membership: which template it comes from, which use of
 * it (instance), which slot it sits in, and how locked it is.
 *
 * Every reader and writer of membership goes through these functions, so no
 * code depends on where a block keeps it (#895).
 *
 * Membership:
 *   id        the template's path (`templateId`)
 *   instance  this use of the template on the page (`templateInstanceId`)
 *   slot      the slot the block sits in (`slotId`)
 *   fixed     placed by the template, not movable
 *   readOnly  locked: the template's content, not the page's
 *
 * `readOnly` is also set, in memory only, on blocks shown locked for another
 * reason (a listing's expanded items, a translation's source). `isReadOnly`
 * answers for both.
 */

const FIELDS = {
  id: 'templateId',
  instance: 'templateInstanceId',
  slot: 'slotId',
  fixed: 'fixed',
  readOnly: 'readOnly',
};

/**
 * The keys a block keeps its membership in. Never content an author wrote:
 * lists of a block's non-content keys include them.
 */
export const MEMBERSHIP_KEYS = Object.freeze(Object.values(FIELDS));

/** The template's path, or undefined. */
export function templateIdOf(block) {
  return block?.[FIELDS.id];
}

/** The template instance the block belongs to, or undefined. */
export function instanceOf(block) {
  return block?.[FIELDS.instance];
}

/** The slot the block sits in, or undefined. */
export function slotOf(block) {
  return block?.[FIELDS.slot];
}

/** Placed by its template, not movable. */
export function isFixed(block) {
  return block?.[FIELDS.fixed] === true;
}

/** Locked: the template's content, or shown locked for another reason. */
export function isReadOnly(block) {
  return block?.[FIELDS.readOnly] === true;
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
  if (!block) return null;
  const membership = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    if (block[field] !== undefined) membership[name] = block[field];
  }
  return Object.keys(membership).length ? membership : null;
}

function checkNames(membership) {
  for (const name of Object.keys(membership)) {
    if (!(name in FIELDS)) {
      throw new Error(`not a template membership field: ${name}`);
    }
  }
}

/**
 * Set membership on `block`, in place: each name given is set, or removed when
 * its value is undefined. Returns the block.
 */
export function assignTemplate(block, membership) {
  checkNames(membership);
  for (const [name, value] of Object.entries(membership)) {
    if (value === undefined) delete block[FIELDS[name]];
    else block[FIELDS[name]] = value;
  }
  return block;
}

/** A copy of `block` with membership set as `assignTemplate` sets it. */
export function withTemplate(block, membership) {
  return assignTemplate({ ...block }, membership);
}

/** A copy of `block` with no membership at all. */
export function withoutTemplate(block) {
  const copy = { ...block };
  for (const field of Object.values(FIELDS)) delete copy[field];
  return copy;
}

/** Remove all membership from `block`, in place. Returns the block. */
export function clearTemplate(block) {
  for (const field of Object.values(FIELDS)) delete block[field];
  return block;
}

/**
 * The schema properties that give a block its membership where it is placed
 * (blockSync's derived fields): the template, instance and slot are the only
 * choice; fixed and readOnly are defaults. Outside a template (`membership`
 * null), each of the three can only be unset.
 */
export function membershipSchemaProperties(membership) {
  if (!membership) {
    return Object.fromEntries(
      ['id', 'instance', 'slot'].map((name) => [FIELDS[name], { choices: [undefined], default: undefined }]),
    );
  }
  const properties = {};
  for (const name of ['id', 'instance', 'slot']) {
    properties[FIELDS[name]] = { choices: [membership[name]], default: membership[name] };
  }
  for (const name of ['fixed', 'readOnly']) {
    properties[FIELDS[name]] = { default: membership[name] };
  }
  return properties;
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
