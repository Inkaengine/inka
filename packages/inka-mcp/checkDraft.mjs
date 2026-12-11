/**
 * A change to a page, checked before it is previewed or saved, with the
 * validator the content in this repo goes through (plone-content-validator.cjs:
 * the deploy gate, the mock API and the `plone-content` CLI use it): each
 * block's fields against its schema, and the page's structure, ids and
 * references.
 *
 * The page is one page of a live site, so the validator is given the page and
 * the templates its blocks fill, and hands back each reference to anything
 * else (`elsewhere`); those are looked up on the site. And only what the change
 * brings is refused: a problem the page already had is not the agent's to fix
 * before it may change anything else.
 */
import validator from '@inka/content-validator';
import { templateIdOf } from '@volto-hydra/helpers/templateMembership.js';

const { checkContent } = validator;

/** The change would leave the page invalid: what the validator says, one line each. */
export class DraftInvalid extends Error {}

/** The templates a page's blocks fill, as references (a path, or resolveuid/<uid>). */
function templateRefs(page) {
  const refs = new Set();
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    const ref = templateIdOf(value);
    if (typeof ref === 'string') refs.add(ref);
    Object.values(value).forEach(visit);
  };
  visit(page);
  return [...refs];
}

/** The path `ref` (a path, or resolveuid/<uid>) names on `site`, or null when nothing has it. */
async function pathOf(ref, site) {
  const uid = ref.match(/resolveuid\/([A-Za-z0-9][-A-Za-z0-9]*)/);
  if (!uid) return ref;
  const found = await site.search({ uid: uid[1], limit: 1 });
  return found.total ? found.items[0].path : null;
}

/** Is `kind` ('path' or 'uid') `value` on `site`? */
async function onSite({ kind, value }, site) {
  if (kind === 'path') return site.exists(value);
  return (await site.search({ uid: value, limit: 1 })).total > 0;
}

/**
 * A finding as the agent is told it. A field holding a file where a reference
 * goes says where the file goes instead. A stray field (one the block's schema does
 * not declare) that a field of the block holds by that name — `styles`' `align`
 * written as the block's own — says where it belongs, so the agent puts it
 * there instead of guessing again.
 */
function told({ message, blockType, field, noReference }, { path, blocksConfig }) {
  // A file's data where an image or link goes (inka#702): its own goes up first.
  if (noReference) {
    return `${message}. For an image or file of your own, stage it (stage_media, or ask_for_files for the person's own) and put its "media" id here.`;
  }
  if (!field) return message;
  const homes = whereItBelongs(blocksConfig, blockType, field);
  return homes.length ? `${path}: ${blockType} has no field "${field}" — it is ${homes.join(' or ')}` : message;
}

/**
 * Where a field a block's schema does not declare belongs, when a field of the
 * block that is an object of fields declares one by that name: `align` on a
 * teaser is `styles.align`. Empty when nothing does.
 */
export function whereItBelongs(blocksConfig, blockType, field) {
  return Object.entries(blocksConfig[blockType]?.blockSchema?.properties ?? {})
    .filter(([, facts]) => facts.widget === 'object' && facts.schema?.properties?.[field])
    .map(([name]) => `${name}.${field}`);
}

/** What the validator finds wrong with `data`, the page at `path`. */
async function problems(data, { path, blocksConfig, templates, site, held }) {
  const items = [{ rel: path, data: { ...data, '@id': path } }, ...templates];
  const checked = checkContent(items, { schemas: blocksConfig, elsewhere: true, held });
  // Only the page's own problems: the templates are checked for what the page
  // needs of them. Each finding names its item as data; how a line begins is
  // up to the pass that wrote it (a stray field's leads with the field).
  const own = ({ rel }) => rel === path;
  const missing = [];
  for (const reference of checked.elsewhere.filter(own)) {
    if (!(await onSite(reference, site))) missing.push(reference.message.trim());
  }
  return [...checked.findings.filter(own).map((finding) => told(finding, { path, blocksConfig })), ...missing];
}

/**
 * The check the editing tools take (tools.mjs: `check({ path, saved, draft })`),
 * for the page open in `agent`'s editor, looking references up on `site`.
 */
export function draftCheck(agent, site) {
  return async ({ path, saved, draft, held }) => checkDraft({
    path, saved, draft, blocksConfig: (await agent.getBlockSchemas()).types, site, held,
  });
}

/**
 * Check `draft` (the page at `path` as the change leaves it, stored shape)
 * against `saved` (as it was): DraftInvalid with each problem the change
 * brings. `blocksConfig` is the page's block schemas (getBlockSchemas().types);
 * `site` the admin's site API. `held`: the references of the files the editor
 * holds for this change (holdFile), which the save uploads first: a link to one
 * is good, and only to one of these.
 */
export async function checkDraft({ path, saved, draft, blocksConfig, site, held = new Set() }) {
  const templates = [];
  for (const ref of templateRefs([saved, draft])) {
    const at = await pathOf(ref, site);
    if (at) templates.push({ rel: at, data: { ...(await site.get(at)), '@id': at } });
  }
  const context = { path, blocksConfig, templates, site, held };
  const before = new Set(await problems(saved, context));
  const brought = (await problems(draft, context)).filter((line) => !before.has(line));
  if (brought.length) {
    throw new DraftInvalid(`the change would leave the page invalid, so nothing was previewed or saved:\n${brought.join('\n')}`);
  }
}
