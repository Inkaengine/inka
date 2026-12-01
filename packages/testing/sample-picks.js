/**
 * Which examples of a block type block sanity renders (SANITY_SAMPLES).
 *
 * Every example of a type is offered, and up to N are picked for what they
 * cover, not as "the richest" and "the simplest": the richest is about the
 * first pick and the simplest about the second, and a further pick covers a
 * choice neither had (a tick box off, a layout no other example uses). A
 * value that no pick covers is a value whose rendering nothing checks.
 */

/** A field an author picks from a set: a choice, or a tick box (as discovery's option coverage reads one). */
function isOption(field) {
  return Array.isArray(field?.choices) || field?.factory === 'Choice' || field?.type === 'boolean';
}

/** A list of choices: an array field whose items are picked from a set. */
function isOptionList(field) {
  return field?.type === 'array' && isOption(field.items);
}

/** A region: its blocks are examples of their own types, not values of this one. */
function isRegion(field) {
  return field?.widget === 'blocks_layout' || field?.widget === 'object_list';
}

/** Rich text: a slate value, an array of nodes with children. */
function isSlate(value) {
  return Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null && 'children' in value[0];
}

const MARKS = ['bold', 'italic', 'underline', 'strikethrough', 'code'];

/** Each node type a slate value uses, and each inline mark its text carries. */
function slateTypes(nodes, into) {
  for (const node of nodes) {
    if (node && typeof node === 'object') {
      if (typeof node.type === 'string') into.add(node.type);
      for (const mark of MARKS) if (node[mark]) into.add(mark);
      if (Array.isArray(node.children)) slateTypes(node.children, into);
    }
  }
  return into;
}

function isEmpty(value) {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

/**
 * The values one example covers: for each field its schema declares, the
 * value of an option field (`print=true`, `align=unset`), each value a list of
 * choices holds (`social∋fb`), whether another field is filled
 * (`title:filled`, `title:empty`), and each rich-text node type
 * (`body<link>`).
 *
 * @param {Object} blockData
 * @param {{properties?: Object}} schema the block's resolved schema
 * @returns {Set<string>}
 */
export function sampleTargets(blockData, schema) {
  const targets = new Set();
  for (const [name, field] of Object.entries(schema?.properties ?? {})) {
    if (name.startsWith('@') || name === 'blocks' || name === 'blocks_layout' || isRegion(field)) continue;
    const value = blockData[name];
    if (isOptionList(field)) {
      if (isEmpty(value)) targets.add(`${name}=unset`);
      else for (const item of value) targets.add(`${name}∋${String(item)}`);
    } else if (isOption(field)) {
      targets.add(`${name}=${value === undefined || value === null ? 'unset' : String(value)}`);
    } else {
      targets.add(`${name}:${isEmpty(value) ? 'empty' : 'filled'}`);
      if (isSlate(value)) for (const type of slateTypes(value, new Set())) targets.add(`${name}<${type}>`);
    }
  }
  return targets;
}

/**
 * What a pick costs, relative to rendering a block on a page already open: a
 * page of its own is loaded first (measured on a docs site: a block's check
 * about 2.5s, a page's load about 4.5s more).
 */
const NEW_PAGE_COST = 2.8;

/**
 * Up to `n` of a type's examples, each the one covering most values no earlier
 * pick covered, per what it costs. Stops once nothing new is left.
 *
 * @param {Array<{pagePath: string, targets: Set<string>}>} candidates in the order found
 * @param {number} n
 * @param {Set<string>} loaded pages already picked (any type's); a pick adds its own
 * @returns {Array} the picks, in the order picked
 */
export function pickSamples(candidates, n, loaded) {
  const covered = new Set();
  const picks = [];
  const left = [...candidates];
  while (picks.length < n && left.length > 0) {
    let best = null;
    let bestScore = 0;
    for (const candidate of left) {
      let gain = 0;
      for (const target of candidate.targets) if (!covered.has(target)) gain += 1;
      if (gain === 0) continue;
      const score = gain / (loaded.has(candidate.pagePath) ? 1 : NEW_PAGE_COST);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    if (!best) break;
    picks.push(best);
    left.splice(left.indexOf(best), 1);
    for (const target of best.targets) covered.add(target);
    loaded.add(best.pagePath);
  }
  return picks;
}

/**
 * How many examples of each block type to render, from SANITY_SAMPLES. Unset,
 * no limit: picking stops once no example covers anything new, so every value
 * the content holds is rendered by some example. A number caps it; 0 renders
 * none.
 *
 * @param {string | undefined} setting
 * @returns {number}
 */
export function sampleLimit(setting) {
  if (setting === undefined) return Infinity;
  if (!/^\d+$/.test(setting)) {
    throw new Error(`SANITY_SAMPLES is a whole number of examples per block type, or unset for every value; got ${JSON.stringify(setting)}`);
  }
  return Number(setting);
}
