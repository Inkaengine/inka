/**
 * Validate and integrity-check a plone.exportimport content tree.
 *
 * Two entry points:
 *   validate(contentDir) — export shape: _data_files_/_blob_files_ consistency,
 *                          parent/UID/id presence, Image blob paths, ordering
 *   checkIntegrity(source) — graph integrity: resolveuid refs, image refs,
 *                            teaser/button hrefs, parent containers.
 *                            `source` is a content DIR (full check) or an
 *                            in-memory [{ rel, data }] array (e.g. pages
 *                            fetched from a live API) — the disk-only passes
 *                            (blob files, __metadata__ cross-check) skip for
 *                            the in-memory form.
 *
 * Both return { errors: string[], warnings: string[], stats: object };
 * checkIntegrity, checkBlockSchemas and checkContent also return each error as
 * `findings: [{ rel, message }]`, so a caller can ask which are one item's.
 * The same errors surface whether invoked at mock-api startup or from a CI
 * script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// hydra's container API, so a sync validator can use
// the same enumeration the editor does instead of reading blocks_layout itself.
import { getChildFields, getChildBlockEntries, isUnlabelledDefinition, adoptTemplate } from '@volto-hydra/helpers';
import { validateTemplatePlaceholders } from '@volto-hydra/helpers/formDataValidation.js';
import {
  isFixed,
  isReadOnly,
  slotOf,
  templateIdOf,
  templateOf,
  templateRefMatcher,
} from '@volto-hydra/helpers/templateMembership.js';
import { buildBlockPathMap, buildIdFieldMap, getResolvedSchema } from '@volto-hydra/helpers/buildBlockPathMap.js';
import { storedImageShape, storedLinkShape } from '@volto-hydra/helpers/mappingConversions.js';
import { isValidValue } from '@volto-hydra/helpers/schemaValidation.js';
import { fieldMappingProblems, reservedFieldProblems } from '@volto-hydra/helpers/conversionValidation.js';
import { INKA_BLOCK_TYPES, undeclaredBlockProblems } from '@volto-hydra/helpers/inkaBlocks.js';
import { collectFieldRules, fieldsRulesMayAdd } from '@volto-hydra/helpers/fieldRules.js';

// Where an export keeps the site root: plone.exportimport's own name for it.
const SITE_ROOT = 'plone_site_root';

import { TEMPLATE_MEMBERSHIP_KEYS, BLOCK_BOOKKEEPING_KEYS, UNDECLARED_EXEMPT } from '@volto-hydra/helpers/storedFields.js';

/**
 * A template's empty slot: an `empty` naming the slot it keeps (inka#708). It is
 * Inka's own block, which no schema declares and no region lists; a template
 * stores it where a slot has nothing yet. An `empty` naming no slot is the
 * editor's placeholder, which nothing should have stored.
 */
function isEmptySlot(block) {
  return Boolean(block && block['@type'] === 'empty' && slotOf(block));
}

/**
 * Every child of a container, across every region it has, in order.
 *
 * The ONE place this file enumerates children. Each pass used to read
 * `blocks_layout` itself, which is why they disagreed with each other and with
 * the editor: 2c-bis saw only `items` and only inside fixed blocks, the slot
 * pass saw only `items`, and an object_list region was invisible to both. The
 * editor's validateTemplatePlaceholders walks via these same two helpers, so
 * routing everything through them makes the gate and the save-time check agree
 * by construction.
 *
 * The exception is pass 2d, which validates blocks_layout's own integrity and
 * must read it raw: getChildBlockEntries drops entries whose block is missing,
 * which is precisely the corruption 2d exists to report.
 *
 * `idFieldMap` is not optional in spirit. getChildFields recognises an
 * object_list field when its items carry `templateId` OR when the map names
 * the field for that block type — and an object_list is keyed by its own
 * idField (a form's subblocks by `field_id`, a table's rows by `key`), so
 * without the map those fields are skipped and any id taken from one is
 * bogus. Built by buildIdFieldMap from the site's schemas; when the caller has
 * no schemas, only templateId-marked lists are seen, which is a REDUCED check,
 * not the intended one.
 */
function childEntries(container, idFieldMap = null) {
  if (!container || typeof container !== 'object') return [];
  const out = [];
  for (const descriptor of getChildFields(container, idFieldMap, { allObjectLists: true })) {
    for (const entry of getChildBlockEntries(container, descriptor)) {
      if (entry.block && typeof entry.block === 'object') out.push({ ...entry, region: descriptor.region, idField: descriptor.idField });
    }
  }
  return out;
}

/**
 * Content ids Plone cannot serve safely, each with why. A distribution's import
 * creates content without Plone's own id check, so this is the check.
 *
 * Breaks its PARENT. `BTreeFolder2Base.__getattr__` resolves an attribute miss
 * out of `self._tree`, so a child whose id matches a name Plone reads off the
 * container with `getattr(aq_base(container), name)` is returned instead of
 * that attribute. Plone content is callable, so code like CMFDynamicViewFTI's
 * `if safe_callable(layout): layout = layout()` then invokes the child on an
 * acquisition-stripped object and dies in `aq_acquire(self, 'REQUEST')` — a 500
 * on the container, with nothing wrong in the child. Only names Dexterity does
 * NOT keep as instance attributes: one that exists never reaches `__getattr__`.
 * `layout` is confirmed against a live site; the others are the same read.
 *
 * Breaks its SIBLINGS. A Volto page keeps no `text` of its own (its content is
 * blocks), so `context.text` acquires a sibling page named `text`, and Plone's
 * classic document view calls `output_relative_to` on it: every page in the
 * folder 500s (confirmed live). And `/<page>/text` is plone.restapi's block
 * indexer — a named adapter, which traversal treats as a view — so it is a 400,
 * never a NotFound, and a redirect from a removed `text` page never fires.
 *
 * Reserved by Plone. plone.base.utils.check_id refuses these when content is
 * created through the UI or the REST API.
 */
const BREAKS_PARENT =
  'it shadows an attribute Plone reads off the container, which makes the ' +
  'PARENT return 500 (AttributeError)';
const RESERVED_BY_PLONE = "Plone's check_id refuses it; only an import gets it in";
const RESERVED_CONTENT_IDS = new Map([
  ['layout', BREAKS_PARENT],
  ['default_page', BREAKS_PARENT],
  ['index_html', BREAKS_PARENT],
  [
    'text',
    'its sibling pages acquire it as their own `text`, and Plone\'s classic ' +
      'document view then 500s on every page in the folder; a redirect from ' +
      'it never fires (/<page>/text is plone.restapi\'s block indexer)',
  ],
  ['login', RESERVED_BY_PLONE],
  ['plone', RESERVED_BY_PLONE],
  ['zip', RESERVED_BY_PLONE],
  ['properties', RESERVED_BY_PLONE],
]);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function listDataEntries(contentDir) {
  const out = [];
  for (const name of fs.readdirSync(contentDir)) {
    const dataFile = path.join(contentDir, name, 'data.json');
    if (fs.statSync(path.join(contentDir, name), { throwIfNoEntry: false })?.isDirectory()
        && fs.existsSync(dataFile)) {
      out.push({ name, dataFile });
    }
  }
  return out;
}

/** Recursively walk every data.json under contentDir, yielding { rel, data }. */
function* walkData(contentDir) {
  const stack = [contentDir];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const dataPath = path.join(dir, 'data.json');
    if (fs.existsSync(dataPath)) {
      const rel = path.relative(contentDir, dir) || '.';
      yield { rel, data: readJson(dataPath), dir };
    }
    for (const e of entries) {
      if (e.isDirectory()) stack.push(path.join(dir, e.name));
    }
  }
}

/**
 * Export-shape validation. Mirrors validate-content.py, plus a few checks
 * we've learned about the hard way at site-creation time:
 *
 *   - `id` starting with underscore — Plone OFS rejects with
 *     "BadRequest: The id ... is invalid because it begins with an underscore"
 *     (see Products/CMFCore/PortalFolder.py).
 *   - Top-level `content` key in __metadata__.json — Plone's
 *     ExportImportMetadata.__init__ rejects unknown kwargs at site creation
 *     and the whole import aborts before any content is created.
 *   - Every UID has a local_roles entry — without it, the imported page
 *     has no owner and may not be reachable from the admin.
 *
 * Walks the entire content tree (not just direct children) so nested
 * pages catch the same failures as top-level ones.
 */
/**
 * `siteContainers`: paths of containers the site holds already, outside the
 * content (a language's folder the site makes itself, /vi): an item may go
 * in one, as at the site root.
 */
function validate(contentDir, { allowMissingBlobs = false, siteContainers = [] } = {}) {
  const errors = [];
  const warnings = [];
  // Generated doc assets are git-ignored; a structure-only check on a fresh
  // checkout has not regenerated them. Under allowMissingBlobs a bytes-less
  // blob is a warning, not an error (a real export keeps it fatal).
  const missingBlob = (msg) => (allowMissingBlobs ? warnings : errors).push(msg);
  const stats = { dataFiles: 0, blobFiles: 0 };

  const metaPath = path.join(contentDir, '__metadata__.json');
  if (!fs.existsSync(metaPath)) {
    errors.push(`${metaPath} not found`);
    return { errors, warnings, stats };
  }
  const meta = readJson(metaPath);
  const listed = new Set(meta._data_files_ || []);
  const listedBlobs = new Set(meta._blob_files_ || []);
  stats.dataFiles = listed.size;
  stats.blobFiles = listedBlobs.size;

  // Required sibling files one level above the content dir
  const parentDir = path.dirname(contentDir);
  for (const req of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    if (!fs.existsSync(path.join(parentDir, req))) {
      errors.push(`  Missing ${req} in ${parentDir}/`);
    }
  }

  // ExportImportMetadata is a strict dataclass — unknown kwargs raise TypeError.
  // The legitimate top-level keys here are:
  //   __version__, _blob_files_, _data_files_, default_page, local_roles,
  //   ordering, relations
  if ('content' in meta) {
    errors.push("  __metadata__.json has top-level 'content' key — ExportImportMetadata rejects this at site creation. Use 'local_roles' instead.");
  }

  // redirects.json shape: plone.exportimport's set_redirects expects a
  // flat Dict[str, str] mapping {old_path: new_path}. The REST API's
  // @aliases response uses an `{items: [{path, redirect-to, ...}]}` array
  // shape — easy to confuse the two. The importer iterates `data.items()`
  // and crashes with `'list' object has no attribute 'endswith'` if you
  // feed it the items-array shape. Catching this here keeps a bad
  // redirects.json from silently breaking site bootstrap on deploy.
  const redirectsPath = path.join(parentDir, 'redirects.json');
  // The site's physical path is its root item's @id (/Plone in an export);
  // a root at "/" (or none) gives nothing to check against.
  const sitePath = (() => {
    const rootFile = path.join(contentDir, SITE_ROOT, 'data.json');
    if (!fs.existsSync(rootFile)) return '';
    const rootId = readJson(rootFile)['@id'];
    return rootId === '/' ? '' : rootId;
  })();
  if (fs.existsSync(redirectsPath)) {
    let redirectsData;
    try { redirectsData = readJson(redirectsPath); }
    catch (e) { errors.push(`  redirects.json: invalid JSON (${e.message})`); }
    if (redirectsData !== undefined) {
      if (Array.isArray(redirectsData) || typeof redirectsData !== 'object' || redirectsData === null) {
        errors.push(`  redirects.json: must be a plain {path: target} object, got ${Array.isArray(redirectsData) ? 'array' : typeof redirectsData}`);
      } else {
        // Physical vs site-relative. The importer hands each pair to
        // plone.app.redirector's storage as is, and that storage is keyed by
        // PHYSICAL path — so a site-relative "/old" sitting among physical ones
        // is stored where no request looks, never fires, and says nothing. That
        // is the bug worth catching.
        //
        // A WHOLLY site-relative file is not that bug. A consumer may convert
        // the raw export into a site-relative tree deliberately (a conversion
        // script strips the site prefix from redirect keys
        // and values), and re-adding the prefix there is undone by the next
        // export — churn forever, against redirects that demonstrably work.
        // So judge CONSISTENCY rather than conformance to one of the two.
        const prefixed = [];
        const bare = [];
        for (const [key, value] of Object.entries(redirectsData)) {
          if (typeof value !== 'string') {
            errors.push(`  redirects.json: value for "${key}" is ${Array.isArray(value) ? 'an array' : typeof value} — use {"/old": "/new"}, not the REST-API {items: [...]} shape`);
          } else if (!key.startsWith('/') || !value.startsWith('/')) {
            errors.push(`  redirects.json: paths must be absolute (start with /): ${JSON.stringify(key)} -> ${JSON.stringify(value)}`);
          } else if (sitePath) {
            for (const p of [key, value]) {
              (p === sitePath || p.startsWith(sitePath + '/') ? prefixed : bare).push(p);
            }
          }
        }
        if (prefixed.length && bare.length) {
          const sample = bare.slice(0, 3).map((x) => JSON.stringify(x)).join(', ');
          errors.push(
            `  redirects.json: mixes physical and site-relative paths — ` +
            `${prefixed.length} under ${JSON.stringify(sitePath)} and ${bare.length} not ` +
            `(${sample}${bare.length > 3 ? ', …' : ''}). Plone keys its redirect storage ` +
            `by PHYSICAL path, so the site-relative ones are stored where no request ` +
            `looks and never fire. Use one form throughout.`,
          );
        }
      }
    }
  }

  // Per-item checks on EVERY data.json in the tree (not just direct children)
  const allUids = new Set();
  for (const { rel, data, dir } of walkData(contentDir)) {
    const relSlash = rel.split(path.sep).join('/');
    const entry = relSlash === '.' ? 'data.json' : `${relSlash}/data.json`;
    const isRoot = relSlash === SITE_ROOT;
    const contentType = data['@type'] || '?';

    if (entry !== 'data.json' && !listed.has(entry)) {
      errors.push(`  ${entry} on disk but not in __metadata__.json _data_files_`);
    }
    if (!isRoot && !data.UID) {
      errors.push(`  ${entry} missing UID`);
    }
    // `parent` is an export-only field: plone.distribution import infers the
    // parent from the on-disk directory tree / _data_files_ ordering, so a
    // minimal/hand-built distribution legitimately omits it (verified on the
    // live site). The structural parent-container-ordering check below still
    // enforces correct nesting; this only dropped the per-item field presence.
    if (!data.id) {
      errors.push(`  ${entry} has empty id`);
    } else if (/^_/.test(data.id)) {
      errors.push(`  ${entry} id "${data.id}" starts with underscore (Plone OFS rejects this at import)`);
    } else if (RESERVED_CONTENT_IDS.has(data.id)) {
      errors.push(
        `  ${entry} id "${data.id}" is reserved — ${RESERVED_CONTENT_IDS.get(data.id)}. ` +
        `Rename it (e.g. "page-${data.id}").`,
      );
    }
    if (data.UID) allUids.add(data.UID);

    if (contentType === 'Image') {
      const img = data.image || {};
      const blobPath = img.blob_path || '';
      const download = img.download || '';
      if (download && download.startsWith('http')) {
        errors.push(`  ${entry} image has remote URL instead of blob_path: ${download.slice(0, 80)}`);
      } else if (blobPath) {
        const fullBlob = path.join(contentDir, blobPath);
        if (!fs.existsSync(fullBlob)) {
          missingBlob(`  ${entry} blob_path file missing: ${blobPath}`);
        }
        if (!listedBlobs.has(blobPath)) {
          warnings.push(`  ${entry} blob_path not in _blob_files_: ${blobPath}`);
        }
      } else if (!blobPath && !download) {
        warnings.push(`  ${entry} Image has no image data`);
      }
    }

    // A File's blob lives at data.file.blob_path (same shape as an Image's
    // data.image), but was never checked -- a File pointing at a missing blob
    // imported as a broken download with no error. Mirror the Image blob checks.
    if (contentType === 'File') {
      const blobPath = (data.file || {}).blob_path || '';
      if (blobPath) {
        if (!fs.existsSync(path.join(contentDir, blobPath))) {
          missingBlob(`  ${entry} blob_path file missing: ${blobPath}`);
        }
        if (!listedBlobs.has(blobPath)) {
          warnings.push(`  ${entry} blob_path not in _blob_files_: ${blobPath}`);
        }
      }
    }
  }

  // Parent containers must be listed, and must be listed BEFORE their children.
  //
  // plone.exportimport walks _data_files_ in order and skips any object whose
  // container does not exist yet — logging a WARNING, not an error, while
  // create-site still exits 0. A mis-ordered manifest therefore ships a partial
  // site with every gate green (this cost us 90 of 150 objects once).
  //
  // Derive the hierarchy from each item's `@id`, NOT from its directory path.
  // Real distributions are UID-keyed and flat (`<uid>/data.json`), so the path
  // carries no hierarchy at all and a path-derived parent silently no-ops —
  // which is exactly why the check above it never fired. `@id` works for both
  // the flat and the path-shaped layout.
  const listedList = meta._data_files_ || [];
  const entryId = new Map();
  for (const entry of listedList) {
    const entryPath = path.join(contentDir, entry);
    if (!fs.existsSync(entryPath)) continue;  // reported by the on-disk check below
    const atId = readJson(entryPath)['@id'];
    if (typeof atId !== 'string' || !atId) {
      errors.push(`  ${entry} has no @id — hierarchy cannot be determined`);
      continue;
    }
    entryId.set(entry, atId);
  }
  const idPosition = new Map();
  listedList.forEach((entry, index) => {
    const atId = entryId.get(entry);
    if (atId !== undefined && !idPosition.has(atId)) idPosition.set(atId, index);
  });
  listedList.forEach((entry, index) => {
    const atId = entryId.get(entry);
    if (atId === undefined) return;
    // A top-level item's parent is the site root, which always exists before
    // content import begins.
    const parentAtId = atId.slice(0, atId.lastIndexOf('/'));
    if (!parentAtId) return;
    if (siteContainers.includes(parentAtId)) return;
    const parentPosition = idPosition.get(parentAtId);
    if (parentPosition === undefined) {
      errors.push(`  ${entry} (${atId}) parent container missing: ${parentAtId}`);
    } else if (parentPosition > index) {
      errors.push(
        `  ${entry} (${atId}) appears before its parent ${parentAtId} in _data_files_`,
      );
    }
  });

  // Listed entries must exist on disk
  for (const entry of listed) {
    if (!fs.existsSync(path.join(contentDir, entry))) {
      errors.push(`  ${entry} in _data_files_ but missing from disk`);
    }
  }
  for (const entry of listedBlobs) {
    if (!fs.existsSync(path.join(contentDir, entry))) {
      missingBlob(`  ${entry} in _blob_files_ but missing from disk`);
    }
  }

  // local_roles is OPTIONAL for plone.distribution import: when absent, items
  // import fine and default to admin ownership (verified on the live site —
  // 178 items, no local_roles, working). A full plone.exportimport export
  // includes it, but requiring it here only rejected valid hand-built/older
  // distributions, so we no longer validate local_roles coverage.

  return { errors, warnings, stats };
}

/**
 * Graph integrity. Mirrors test-content.py.
 *
 * `elsewhere`: the items given are part of a site, not all of it (the MCP
 * checks a page's draft, one page of a live site). A reference to a path or
 * UID not among them is then not reported broken but handed back, in
 * `elsewhere` ({ kind: 'path' | 'uid', value, message }), for the caller to
 * look up on the site, reporting `message` for each it doesn't find.
 *
 * `held`: references the save that follows makes real (a Set): the files an
 * editor holds until the page is saved, by the references it gave them. Only
 * these are accepted; any other reference of that form is not.
 *
 * `siteContainers`: containers the site holds already (see validate()).
 */
function checkIntegrity(source, { schemasFor, allowMissingBlobs = false, idFieldMap = null, elsewhere = false, held = new Set(), siteContainers = [] } = {}) {
  // Block types the caller supplied schemas for but which have none. Their
  // fields and references cannot be checked against anything, so the count is
  // surfaced rather than silently meaning "nothing wrong".
  const unschemad = new Set();
  const onDisk = typeof source === 'string';
  const contentDir = onDisk ? source : null;
  const errors = [];
  const warnings = [];
  // Each error with the item it is about, as data (`findings`): a caller
  // checking one page among others (the MCP's save check) asks which are that
  // page's by `rel`, never by how the line happens to begin.
  const findings = [];
  // `about`: what a caller may need to say more ({ blockType, field, … }).
  const fail = (rel, line, about = {}) => {
    errors.push(line);
    findings.push({ rel, message: line.trim(), ...about });
  };
  // See validate(): a bytes-less generated blob is a warning under this flag.
  const missingBlob = (rel, msg) => (allowMissingBlobs ? warnings.push(msg) : fail(rel, msg));
  const deferred = [];
  const stats = {
    items: 0,
    imagesOk: 0, imagesBroken: 0, imagesPlaceholder: 0,
    resolveuidOk: 0, resolveuidBroken: 0,
    linksOk: 0, linksBroken: 0,
    layoutOk: 0, layoutBroken: 0,
  };

  // Pass 1: build UID → relpath and path → data
  // Detect duplicate UIDs as we go — two content items sharing one UID
  // makes Plone's catalog throw `A different document with value '<UID>'
  // already exists in the index` during create-site, which silently leaves
  // half the import incomplete (missing nav items, redirects don't install,
  // etc.) while the API still responds enough to pass api-wait. Catching
  // this here turns it into a deploy-blocking validate failure.
  const uidMap = new Map();
  const pathMap = new Map();
  const items = [];
  for (const entry of onDisk ? walkData(contentDir) : source) {
    items.push(entry);
    const { rel, data } = entry;
    // `id` is required by the Plone importer: a missing id aborts the ENTIRE
    // create-site with `KeyError: 'id'` (plone.exportimport process_id), and an
    // underscore-prefixed id is rejected by Plone OFS. Both silently leave an
    // empty site that still answers api-wait. Catch them here — like the
    // duplicate-UID check below — so they're deploy-blocking, not runtime
    // surprises. (The site root legitimately has no on-disk `id`.) The root
    // is where the export keeps it, or, from a site, its site-relative "/":
    // not a site called Plone (a site's id is its own) or a type name.
    const isRoot = rel === SITE_ROOT || data['@id'] === '/';
    // Identity presence is an IMPORT-side concern (a real API always serves
    // `id`; mocks serving fixture JSON verbatim legitimately may not) — check
    // it only for on-disk export trees, where a missing id aborts the import.
    if (!isRoot && onDisk) {
      if (!data.id) {
        fail(rel, `  ${rel}: missing id (Plone import aborts with KeyError: 'id')`);
      } else if (/^_/.test(data.id)) {
        fail(rel, `  ${rel}: id "${data.id}" starts with underscore (Plone OFS rejects it at import)`);
      }
    }
    if (data.UID) {
      if (uidMap.has(data.UID)) {
        fail(rel, `  ${rel}: duplicate UID ${data.UID} (also in ${uidMap.get(data.UID)})`);
      } else {
        uidMap.set(data.UID, rel);
      }
    }
    const atId = data['@id'];
    if (atId) pathMap.set(atId, data);
    pathMap.set('/' + rel.split(path.sep).join('/'), data);
    // The site root is linked to as "/" in content hrefs, but on disk its @id
    // is the site's own path and its rel is "plone_site_root" — register "/"
    // too so homepage links resolve instead of false-flagging as broken.
    if (isRoot) {
      pathMap.set('/', data);
    }
  }
  stats.items = uidMap.size;

  // Whether a UID or path is known: among the items given, or (`elsewhere`)
  // deferred to the caller with the message to report if the site lacks it.
  const defer = (kind, value, message, rel) => {
    deferred.push({ kind, value, message, rel });
    return true;
  };
  const knownUid = (uid, message, rel) => uidMap.has(uid) || (elsewhere && defer('uid', uid, message, rel));
  const knownPath = (p, message, rel) => pathMap.has(p) || (elsewhere && defer('path', p, message, rel));

  // Pass 2a: resolveuid references
  // The UID alphabet the mock resolves (`[A-Za-z0-9][-A-Za-z0-9]*`): Plone's own
  // are hex, test fixtures use readable ones like `test-image-1-uid`, and a
  // readable one made from an id can have a capital in it
  // (`docs-examples-rssFeed-001`). Lowercase-only stopped at the capital and
  // called the shorter piece a broken UID.
  const resolveuidRe = /(?:\.\.\/)*resolveuid\/([A-Za-z0-9][-A-Za-z0-9]*)/g;
  for (const { rel, dir, data } of items) {
    const text = onDisk
      ? fs.readFileSync(path.join(dir, 'data.json'), 'utf8')
      : JSON.stringify(data);
    let m;
    while ((m = resolveuidRe.exec(text)) !== null) {
      const uid = m[1];
      if (knownUid(uid, `  ${rel}: broken resolveuid/${uid}`, rel)) {
        stats.resolveuidOk += 1;
      } else {
        stats.resolveuidBroken += 1;
        fail(rel, `  ${rel}: broken resolveuid/${uid}`);
      }
    }
  }

  /**
 * Pixel dimensions from an image file's header — no decoding, no dependencies.
 * Returns null for a format we don't parse (SVG has no intrinsic size anyway).
 */
function imageDimensions(file) {
  let buf;
  try {
    const fd = fs.openSync(file, 'r');
    buf = Buffer.alloc(64);
    fs.readSync(fd, buf, 0, 64, 0);
    fs.closeSync(fd);
  } catch {
    return null;
  }
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    // JPEG dimensions live in a SOF segment, which needs the whole file.
    let all;
    try { all = fs.readFileSync(file); } catch { return null; }
    let i = 2;
    while (i < all.length - 9) {
      if (all[i] !== 0xff) { i += 1; continue; }
      const marker = all[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: all.readUInt16BE(i + 5), width: all.readUInt16BE(i + 7) };
      }
      i += 2 + all.readUInt16BE(i + 2);
    }
  }
  return null;
}

  // Pass 2b: Image content items have blob files (disk only — an API-fed
  // check has no blob files to stat; scale URLs are the frontend's concern).
  for (const { rel, data } of items) {
    if (!onDisk) break;
    if (data['@type'] !== 'Image') continue;
    const img = data.image || {};
    const blobPath = img.blob_path || '';
    const download = img.download || '';
    if (download && download.startsWith('http')) {
      fail(rel, `  ${rel}: image has remote URL (not blob_path): ${download.slice(0, 60)}`);
      stats.imagesBroken += 1;
    } else if (blobPath) {
      const blobFile = path.join(contentDir, blobPath);
      if (fs.existsSync(blobFile)) {
        // "The file is there" is not the same as "there is a picture there". A
        // 1x1 stub passes every existence check and every rendered check — it
        // loads, so naturalWidth is 1, not 0 — and shows as an empty box on the
        // page. This is the only layer that can tell the difference, because it
        // is the only one that reads the bytes.
        const dim = imageDimensions(blobFile);
        if (dim && dim.width <= 1 && dim.height <= 1) {
          warnings.push(
            `  ${rel}: image is a ${dim.width}x${dim.height} placeholder, not a real image: ${blobPath}`,
          );
          stats.imagesPlaceholder += 1;
        } else {
          stats.imagesOk += 1;
        }
      } else {
        missingBlob(rel, `  ${rel}: blob file missing: ${blobPath}`);
        stats.imagesBroken += 1;
      }
    } else {
      fail(rel, `  ${rel}: Image has no image data`);
      stats.imagesBroken += 1;
    }
  }

  // Pass 2c: link/media reference integrity across every block (nested included).
  //
  // Every reference-bearing field must point at something that EXISTS or is a
  // recognized external/resource form. A reference the validator cannot verify
  // is a FAILURE, not a skip. The old version only looked at `url` when it was a
  // STRING and treated broken refs as warnings — so an image block storing
  // `url: [{ "@id": "/images/test-image" }]` (object_browser ARRAY form) pointing
  // at a nonexistent object was never checked, and 5 such dead blocks shipped
  // while this gate reported "Links: N ok, 0 broken".

  // Every block stored under a container, at any depth.
  //
  // Region children come from the container API, so an object_list child — a
  // slider's slide, a form's subblock — is walked like a blocks_layout one.
  // This used to recurse on `block.blocks` alone and saw neither, so a broken
  // link inside a slide was never ref-checked.
  //
  // Blocks present in the dict but listed by no region are yielded too: they
  // are stored, so a dangling reference or a repeated id in one still counts,
  // and an orphan is exactly the state those checks exist to catch.
  const walkBlocks = (blocks, container = null, where = null) =>
    walkAllBlocks(blocks, container, idFieldMap, where);

  // Extract every reference string from a field value in any shape it takes:
  //   "…"                  plain string
  //   [{ "@id": "…" }, …]   object_browser / image array
  //   { "@id": "…" }        single relation
  function refStrings(val) {
    const out = [];
    const pushId = (o) => { if (o && typeof o === 'object' && typeof o['@id'] === 'string') out.push(o['@id']); };
    if (typeof val === 'string') out.push(val);
    else if (Array.isArray(val)) val.forEach(pushId);
    else if (val && typeof val === 'object') pushId(val);
    return out.filter((s) => s !== '');
  }

  // Classify a reference. Returns null when verified/recognized, or a reason
  // string when it is a failure. NOTHING is silently accepted — an unrecognized
  // form returns a reason so it fails loudly.
  function refFailure(ref, where, rel) {
    if (held.has(ref)) return null;                        // a file the save uploads first
    const ru = ref.match(/resolveuid\/([A-Za-z0-9][-A-Za-z0-9]*)/);  // the alphabet above
    if (ru) return knownUid(ru[1], `${where}: broken resolveuid/${ru[1]}`, rel) ? null : `broken resolveuid/${ru[1]}`;
    if (/^https?:\/\//.test(ref)) return null;             // external — well-formed, unverifiable offline
    if (/^(mailto:|tel:|data:)/.test(ref)) return null;    // known schemes
    if (ref.startsWith('#')) return null;                  // in-page anchor
    // Static frontend media assets (e.g. generated doc demo clips served from
    // the frontend's public/ dir, like `/docs/cards/x.mp4`) — not Plone
    // content, verifiable only in a built frontend, like external URLs.
    if (/\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i.test(ref)) return null;
    if (ref.startsWith('/') || ref.startsWith('../')) {
      // strip ../ prefixes, scale suffixes (@@images/…) and resource views (/++…)
      let base = ref.replace(/^(\.\.\/)+/, '');
      if (!base.startsWith('/')) base = '/' + base;
      // Drop the #fragment and ?query before looking the path up. Deep-linking
      // to a heading is legitimate content (RichText emits slugged heading ids
      // so `page#section` resolves), and without this a good link read as
      // "path not in content: /services/advise#discovery". The PATH is still
      // checked — only the part after # is dropped, so a dead page cannot be
      // smuggled past the gate by appending an anchor.
      base = base.split('#')[0].split('?')[0];
      base = base.split('/@@')[0].split('/++')[0].replace(/\/+$/, '') || '/';
      // `/` is the site itself: every site has one, whether or not this content
      // carries a site-root item (a frontend's fixtures mounted alone do not).
      if (base === '/') return null;
      return knownPath(base, `${where}: path not in content: ${base}`, rel) ? null : `path not in content: ${base}`;
    }
    // Plone action / browser-view URLs relative to the current context (they
    // don't match the absolute-path branch above). These are UI actions, not
    // content references — they resolve at runtime for whatever container the
    // page lives in, so they can't (and shouldn't) be checked as content paths.
    // e.g. `./add?type=Document` (add form), `./edit`, `@@some-view`, `++resource++…`.
    const relAction = ref.replace(/^\.\//, '');
    if (/^(@@|\+\+)/.test(relAction)) return null;
    if (/^(add|edit|view|delete|sharing|contents|folder_contents|login|logout|history)(\?|\/|#|$)/.test(relAction))
      return null;
    return `unrecognized reference form: ${ref.slice(0, 60)}`;
  }

  // Slate links live at value[].data.url — inside the block's rich text, not in
  // one of LINK_FIELDS — so the field scan below never saw them. Only resolveuid
  // refs were caught, by a raw-text regex over the whole file; a plain-path
  // slate link pointing nowhere was not checked at all while the gate still
  // reported "0 broken".
  function* slateLinkUrls(value) {
    if (Array.isArray(value)) {
      for (const node of value) yield* slateLinkUrls(node);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (value.type === 'link') {
      const url = (value.data || {}).url;
      if (typeof url === 'string' && url !== '') yield url;
    }
    yield* slateLinkUrls(value.children);
  }

  // Every list item needs its OWN id, in the field frontends read it from.
  // Frontends key items by that id (`expand(rows, null, 'key')` → `@uid`), so
  // items with no id — or a repeated one — all resolve to one item: a whole
  // table rendering its last cell everywhere. Reading the schema-named idField
  // (not "any id") also catches ids written under the wrong key.
  function checkItemIds(rel, items, idKey, what, where) {
    const seen = new Set();
    items.forEach((item, i) => {
      if (!item || typeof item !== 'object') return;
      const id = item[idKey];
      if (id == null || id === '') {
        fail(rel, `${where} ${what} ${i} has no id "${idKey}" — every item needs its own id, or frontends collapse the items onto one`);
      } else if (seen.has(id)) {
        fail(rel, `${where} ${what} ${i} repeats id "${id}" — every item needs its own id, or frontends collapse the items onto one`);
      } else {
        seen.add(id);
      }
    });
  }

  function checkBlockRefs(rel, bid, block, schema = null) {
    // A table's rows and each row's cells are keyed by `key` — Volto's slateTable
    // shape, which every frontend reads. Not a schema object_list, so checked
    // here by type.
    if (block['@type'] === 'slateTable' && Array.isArray(block.table && block.table.rows)) {
      const where = `  ${rel}: block ${bid} (slateTable)`;
      checkItemIds(rel, block.table.rows, 'key', 'table row', where);
      block.table.rows.forEach((row, r) => {
        if (row && Array.isArray(row.cells)) checkItemIds(rel, row.cells, 'key', `table row ${r} cell`, where);
      });
    }
    // A block FIELD's value must match its schema widget's shape. This catches a
    // decode bug the link/slate-value checks below can't: they only look at
    // block.value, so a mismatched FIELD (a slate field stored as {value:[…]}
    // instead of a bare array, or a richtext HTML field stored as slate) slips
    // straight through. Schema-driven on purpose — "which field is slate" only
    // exists in the schema, so this runs when `schemasFor` is supplied.
    // `schemasFor(rel, data)` — the item is passed so a caller serving content
    // from several owners can answer with THAT content's config (or none).
    if (schema && schema.properties) {
      const shape = (v) => Array.isArray(v) ? 'an array'
        : (v && typeof v === 'object' ? `an object {${Object.keys(v).join(',')}}` : typeof v);
      for (const [field, def] of Object.entries(schema.properties)) {
        const v = block[field];
        if (v == null) continue;
        if (REFERENCE_WIDGETS.has(def.widget)) {
          // Where it is stored decides whether the frontend ever sees a path.
          // A uid that exists is still a broken image or link if Plone hands
          // it over as `resolveuid/<uid>`: store it as an `@id`.
          if (typeof v === 'string' && /(^|\/)resolveuid\//.test(v) && !PLONE_RESOLVES_BY_NAME.has(field)) {
            stats.linksBroken += 1;
            fail(rel, 
              `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${v} as a bare string, ` +
                `which Plone does not resolve in a field of that name — store it as { "@id": "${v}" }`,
            );
            continue;
          }
          // An object with no reference in it is no image or link at all: a
          // file's data put where its path goes (inka#702) was stored as it was,
          // and the block drew nothing. An empty list is an empty field.
          if (!Array.isArray(v) && typeof v === 'object' && refStrings(v).length === 0) {
            stats.linksBroken += 1;
            fail(rel,
              `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds no reference: it is ${shape(v)}. ` +
                `A ${def.widget} field holds an item on the site (its path, or { "@id": path }), not the item itself`,
              { blockType: block['@type'], field, noReference: def.widget },
            );
            continue;
          }
          // Then the widget's own shape. A string Plone WOULD resolve (a field
          // named url, href or preview_image) or one that needs no resolving (a
          // plain path) gets past the resolution check above, and is still the
          // wrong shape for a widget whose value is an array of links.
          // Disjoint from the check just above, which is about an OBJECT that
          // holds no reference; this one is about a string where a list belongs.
          // An empty string is simply no link.
          if (ARRAY_SHAPED_WIDGETS.has(def.widget)) {
            // HOW MANY follows the widget's own arguments: `mode` says whether
            // the author picks one thing ('link', 'image') or several
            // ('multiple', the widget's default), and `return` can say so
            // outright. This used to name the list unconditionally, which is
            // why fields holding one link stored a list of one -- and it then
            // contradicted the editor's own rule, which had been corrected.
            const want = storedLinkShape(field, def);
            const wanted = want === 'single' ? '{ "@id": "…" }' : '[{ "@id": "…" }]';
            if (typeof v === 'string' && v !== '') {
              stats.linksBroken += 1;
              fail(rel,
                `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds "${v}" as a bare ` +
                  `string, but its ${def.widget} widget stores a reference — store it as ${wanted}`,
              );
              continue;
            }
            if (want === 'single' && Array.isArray(v) && v.length > 1) {
              // The widget cannot produce this on a single picker: bad data,
              // not the one-item list content still holds, which is read.
              stats.linksBroken += 1;
              fail(rel,
                `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${v.length} links, ` +
                  `but it holds one — store it as ${wanted} (a list of one is read too)`,
              );
              continue;
            }
          }
          // Then the shape the WIDGET'S OWN ARGUMENTS call for: one reference
          // unless `return` says otherwise (storedImageShape). A list of
          // SEVERAL where the field holds one is the case worth reporting: the
          // widget cannot produce it, so it is bad data rather than the
          // one-item list that content still holds and that is accepted.
          if (def.widget === 'image') {
            const want = storedImageShape(field, def);
            // Only an EXPLICIT `return: "string"` makes a non-string wrong.
            // Content written before an image field stored one reference may
            // still hold a bare string under url/href/preview_image, which the
            // server resolves too, so that is read rather than refused. The
            // server's one hard refusal is the block-scoped rule below.
            if (def.return === 'string' && typeof v !== 'string') {
              stats.linksBroken += 1;
              fail(rel,
                `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${shape(v)}, ` +
                  `but its schema declares return: "string"`,
              );
              continue;
            }
            if (want !== 'multiple' && Array.isArray(v) && v.length > 1) {
              stats.linksBroken += 1;
              fail(rel,
                `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${v.length} images, ` +
                  `but it holds one — store it as { "@id": "…" } (a list of one is read too)`,
              );
              continue;
            }
          }
          // Then the one field whose shape the SERVER refuses rather than
          // merely failing to resolve.
          if (STRING_ONLY_BLOCK_FIELDS.get(block['@type'])?.has(field) && typeof v !== 'string') {
            stats.linksBroken += 1;
            fail(rel,
              `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${shape(v)}, but ` +
                `plone.restapi's ImageBlockDeserializer calls path2uid() on it with no type check — ` +
                `so EVERY save of this page returns 500 until it is a plain string ` +
                `(store the reference as a string, with image_field beside it on the block)`,
              { blockType: block['@type'], field, unsavableShape: def.widget },
            );
            continue;
          }
          // Every reference the field holds, in whichever shape it stores it.
          for (const ref of refStrings(v)) {
            const where = `  ${rel}: block ${bid} (${block['@type']}) ${field}`;
            const reason = refFailure(ref, where, rel);
            if (reason) {
              stats.linksBroken += 1;
              fail(rel, `${where}: ${reason}`);
            } else {
              stats.linksOk += 1;
            }
          }
        } else if (def.widget === 'slate' && !Array.isArray(v)) {
          fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" is widget:slate but its value is ${shape(v)} — a slate field must be a bare array of nodes (a {value:[…]} wrapper or richtext value has leaked in)`);
        } else if (def.widget === 'slate' && v.length > 1) {
          // One top-level node, everywhere. The rule below already said so for
          // slate BLOCKS but was gated on `@type === 'slate'`, so a slate FIELD
          // of any other block went unchecked — and hero_block's `description`
          // held two paragraphs while the page drew one, passing every gate.
          // A slate field is a slate field.
          fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" has ${v.length} top-level nodes (expected 1 — put the rest in their own blocks)`);
        } else if (def.widget === 'richtext' && (Array.isArray(v) || typeof v !== 'object' || typeof v.data !== 'string')) {
          fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" is widget:richtext but its value is ${shape(v)} — a richtext field must be the HTML shape {data, content-type, encoding}`);
        } else if (def.widget === 'object_list' && Array.isArray(v)) {
          // An object_list must declare ONE of three things, and which one it
          // declares is the whole answer:
          //
          //   schema          items are records of that one shape. Nothing
          //                   varies, so there is no type to carry.
          //   allowedBlocks /
          //   typeField       items vary in kind, so each must say which.
          //   subBlocks:false a plain list of objects, edited in the sidebar
          //                   and stored as it is. No type either.
          //
          // Declaring none of them is the fault: a reader cannot tell what the
          // items are, and nor can this gate.
          const isTyped = !!(def.typeField || def.allowedBlocks);
          if (!def.schema && !isTyped && def.subBlocks !== false) {
            fail(rel, `  ${rel}: block ${bid} (${block['@type']}) object_list field "${field}" declares none of \`schema\`, \`allowedBlocks\`/\`typeField\` or \`subBlocks: false\` — a list is records of one shape, items that vary in kind, or a plain list, and the schema has to say which`);
          }
          // allowedBlocks means the items vary in kind, so the schema has to
          // name the field that says which — the type does not live in a fixed
          // place. form.subblocks keys by `field_type`, search.facets by
          // `@type`; both state it. Defaulting to `@type` here guessed on the
          // schema's behalf and would read the wrong field without a word.
          if (def.allowedBlocks && !def.typeField) {
            fail(rel, `  ${rel}: block ${bid} (${block['@type']}) object_list field "${field}" declares \`allowedBlocks\` but no \`typeField\` — its items vary in kind, so the schema has to name the field their type is read from`);
          }
          // A list's items are found by the field the schema names for their
          // ids; none is assumed. A region that names none has already stopped
          // the block map (regionIdField); a plain list (`subBlocks: false`) has
          // ids only if it names a field for them.
          if (def.idField) {
            checkItemIds(rel, v, def.idField, `object_list field "${field}" item`, `  ${rel}: block ${bid} (${block['@type']})`);
          }
          if (isTyped) {
            // The schema-named field first, `@type` as the alternative — the
            // way hydra's own reader works: getBlockType is
            // `blockData?.['@type'] ?? blockData?.[typeField]`, so an item
            // carrying either IS typed and renders. Requiring the named field
            // alone looked tidier and would have failed content that works.
            // The field the schema names. No fallback: a list with
            // allowedBlocks and no typeField is reported above, so by here the
            // schema has said where the type lives.
            const typeKey = def.typeField || '@type';
            v.forEach((item, i) => {
              if (item && typeof item === 'object' && item[typeKey] == null && item['@type'] == null) {
                fail(rel, `  ${rel}: block ${bid} (${block['@type']}) object_list field "${field}" item ${i} is missing its type field "${typeKey}" — this field declares \`allowedBlocks\`/\`typeField\`, so its items vary in kind and each must say which it is`);
              }
            });
          }
        } else if (offeredChoices(def)) {
          // The editor empties a value its field does not offer when the page
          // loads, without a word (applySchemaDefaultsToBlock), and the page
          // draws the default. Its own test decides, so the two agree.
          if (!isValidValue(v, def)) {
            fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" holds ${JSON.stringify(v)}, which is not one of its choices (${offeredChoices(def).map((t) => JSON.stringify(t)).join(', ')}) — the editor empties it on load`);
          }
        } else if (VALUE_OF_TYPE[def.type] && (!def.widget || def.widget === 'textarea')) {
          // A field with no widget of its own holds what its `type` names. Any
          // other widget decides its own stored shape, whatever `type` says.
          if (!VALUE_OF_TYPE[def.type](v)) {
            const held = def.type === 'integer' && typeof v === 'number' ? v : shape(v);
            fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" is type:${def.type} but its value is ${held}`);
          } else if (def.type === 'string' && !def.widget && /[\r\n]/.test(v)) {
            // Edited with a one-line input, which neither makes nor shows a line
            // break: the rest of the text is there, and nobody editing sees it.
            fail(rel, `  ${rel}: block ${bid} (${block['@type']}) field "${field}" is a single-line text field but its value has a line break — declare \`widget: 'textarea'\` if it holds several lines`);
          }
        }
      }
    }
    // A slate value must be a SINGLE top-level node. The editor makes one block
    // per paragraph, and a paragraph boundary is a block boundary, so a value
    // with >1 top-level node (a title + body packed into one slate) has no
    // bare-markdown spelling. packages/blockmd/slate-normalize collapses it; a genuine
    // multi-block cell belongs in a `columns` block. (Recurses via the sub-item
    // walk below, so object_list/column children are checked too.)
    if (block['@type'] === 'slate' && Array.isArray(block.value) && block.value.length > 1) {
      fail(rel, `  ${rel}: block ${bid} (slate) value has ${block.value.length} top-level nodes (expected 1; run normalizeSlateValue)`);
    }
    for (const url of slateLinkUrls(block.value)) {
      const where = `  ${rel}: block ${bid} (${block['@type']}) slate link`;
      const reason = refFailure(url, where, rel);
      if (reason) {
        stats.linksBroken += 1;
        fail(rel, `${where}: ${reason}`);
      } else {
        stats.linksOk += 1;
      }
    }
    // With a schema, the loop above has already scanned every reference field:
    // the widget says which they are, exactly.
    //
    // Without one — a consumer mount that ships no schemas — the references
    // are still there and still have to resolve, so they are found by SHAPE.
    // A reference is uid-encoded, path-rooted or an absolute URL; an
    // object_list item's own id is a bare token, which is how the two are told
    // apart without asking the schema. This is strictly a fallback: it cannot
    // know that a field was MEANT to hold a reference, so a field that should
    // have one and is empty reads as fine.
    if (!schema) {
      for (const [field, v] of Object.entries(block)) {
        if (field === '@id' || field === 'templateId') continue; // identity, not a link
        for (const ref of refStrings(v)) {
          if (!looksLikeReference(ref)) continue;
          const where = `  ${rel}: block ${bid} (${block['@type']}) ${field}`;
          const reason = refFailure(ref, where, rel);
          if (reason) {
            stats.linksBroken += 1;
            fail(rel, `${where}: ${reason}`);
          } else {
            stats.linksOk += 1;
          }
        }
      }
    }
    // Children are not recursed into here: the walk that calls this yields
    // every child the container API reports, in either storage, so a sub-item
    // is visited as a block in its own right.
  }

  for (const { rel, data } of items) {
    // buildBlockPathMap is the single source of truth for where every block
    // lives, what type it is and which schema it is checked against — an
    // object_list item included, whose kind comes from the parent's
    // `typeField` and whose schema may be the field's own inline one, and
    // whose id in the map is composite (`parent::item`). Enumerating it
    // separately and joining on id silently misses exactly those.
    //
    // Blocks the map does not address are not content the editor can reach:
    // a readOnly template INSTANCE copy, re-derived at render from a template
    // that is itself walked as a document. Checking those again would report
    // one broken template link once per page using the template.
    const blocksConfig = schemasFor ? schemasFor(rel, data) : null;
    const seen = new Set(); // by block IDENTITY: the two walks key blocks differently
    if (blocksConfig) {
      const pathMap = buildBlockPathMap(data, blocksConfig);
      for (const [bid, info] of Object.entries(pathMap)) {
        if (bid.startsWith('_') || !info || !info.blockType) continue;
        if (!Array.isArray(info.path)) continue; // a virtual container, not storage
        const block = info.path.reduce((node, key) => (node == null ? node : node[key]), data);
        if (!block || typeof block !== 'object') continue;
        seen.add(block);
        // A type the config does not declare at all. A declared one whose
        // schema has no properties (a `title` block renders page metadata and
        // has no fields) is not that: there is simply nothing to check.
        if (
          !info.isVirtualBlockType &&
          !blocksConfig[info.blockType] &&
          !INKA_BLOCK_TYPES.includes(info.blockType) &&
          // A template's empty slot (inka#708): Inka's own placeholder.
          !isEmptySlot(block)
        ) {
          unschemad.add(info.blockType);
        }
        checkBlockRefs(rel, bid, block, getResolvedSchema(info, pathMap));
      }
    }
    // Blocks the path map did not address. It maps what the EDITOR can reach,
    // and integrity is about everything STORED, so the remainder still counts:
    //   - an orphan, in the dict but in no region. It is dead weight, but a
    //     broken reference in one is exactly what this pass exists to find.
    //   - a readOnly template INSTANCE copy, re-derived at render from a
    //     template that is itself walked as a document. Those are skipped:
    //     checking them would report one broken template link once per page
    //     that uses the template.
    // Their schema can only come from their own `@type` — nothing addresses
    // them, so no parent region declares their shape.
    for (const [bid, block] of walkBlocks(data.blocks, data)) {
      if (seen.has(block)) continue;
      if (isReadOnly(block) && templateIdOf(block)) continue;
      checkBlockRefs(rel, bid, block, blocksConfig?.[block['@type']]?.blockSchema ?? null);
    }
  }

  // Pass 2c-bis: a TEMPLATE's top-level blocks must carry templateId AND slotId.
  //
  // Forced-layout expansion matches a template's blocks onto a page's region by
  // those two fields. A block missing either is silently skipped — no error is
  // raised anywhere, the block just never renders. Nothing else catches it: the
  // schema gate only checks declared fields (neither is one), and block-sanity
  // only sees blocks that DID render.
  //
  // "Is a template" means a page whose own blocks point at ITSELF — that is what
  // distinguishes a template from a page that merely EMBEDS one. An ordinary
  // page (e.g. /services/onyx) carries a block with a templateId referencing the
  // shared contact-CTA template; treating that as "this is a template" flagged
  // every other block on the page. Inferred from content, not from the path, so
  // a template stored outside /templates is still checked.
  for (const { rel, data } of items) {
    const isOwn = templateRefMatcher(data);
    const isTemplate = childEntries(data, idFieldMap).some(({ block }) => isOwn(templateIdOf(block)));
    if (!isTemplate) continue;
    // EVERY depth, not just the top. fillRegionEntries is the same function for
    // a nested container's regions as for the page's, and it opens with
    //     if (!child || !child.templateId) continue; // orphan / missing → drop
    // so a block buried in a column is dropped on the same rule — and takes its
    // own children with it, since they are only reachable through it. Measured:
    // removing `templateId` from one widget nested in a footer column removed
    // that widget AND its three slates from the merged footer.
    const walk = (container, prefix) => {
      // Descend into EVERY container, fixed or not.
      //
      // This used to stop at a non-fixed block, reasoning that a slot's
      // children are the page's content and need no tags — checked against
      // /templates/contact-cta, whose `cta-section` is `fixed: false` and whose
      // untagged `cta-btn` does survive the merge.
      //
      // It survives only because of that one flag. A template is the authored
      // source of truth, and an untagged block in one says nothing about who
      // owns it: set the section `fixed: true` — the kind of change made
      // routinely — and fillRegionEntries drops the button on its first rule,
      // `if (!child || !child.templateId) continue`, silently, from every page
      // using the template. The sibling /templates/contact-cta-info tags the
      // same button, so the tagged shape is already the house style; the
      // untagged one is the outlier, and the exemption existed to accommodate
      // exactly one block rather than because the shape is sound.
      // Regions via hydra's container API, so an object_list region is walked
      // like a blocks_layout one. Reading blocks_layout here saw neither.
      for (const descriptor of getChildFields(container, null, { allObjectLists: true })) {
        for (const { id, block } of getChildBlockEntries(container, descriptor)) {
          if (!block || typeof block !== 'object') continue;
          const label = prefix ? `${prefix} > ${id}` : id;
          yieldBlock(label, block);
          walk(block, label);
        }
      }
    };
    const yieldBlock = (label, block) => {
      const missing = [];
      if (!templateIdOf(block)) missing.push('@template @id');
      // A non-fixed child is a SLOT, matched to the page's content by slotId
      // (`else if (child.slotId)`); without one it matches neither branch and is
      // dropped too. A fixed child needs it to be matched when the page has
      // overridden it, and the top-level rule has always required it.
      if (!slotOf(block)) missing.push('@template slot');
      // `fixed` must be stated, true or false. Omitting it does not mean "not
      // fixed" — it makes the block a SLOT for the page to fill, so on a page
      // whose region is empty the block renders as nothing. Requiring the
      // decision means a template block can no longer disappear because
      // somebody forgot to say what kind of block it is.
      const { fixed, readOnly } = templateOf(block) || {};
      if (typeof fixed !== 'boolean') {
        missing.push(fixed === undefined
          ? 'fixed (true = template-controlled, false = a slot the page fills)'
          : `fixed as a boolean (got ${JSON.stringify(fixed)})`);
      } else if (fixed === true && typeof readOnly !== 'boolean') {
        // `fixed: true` alone is ambiguous, and the two readings differ in who
        // owns the content: with readOnly the template owns it and the merge
        // re-derives it on every page; without, the block is the PAGE's — fixed
        // in place, still editable, its own text kept. A heading the author
        // types into and a heading the template dictates look identical here.
        //
        // `fixed: false` needs no readOnly: the page's own block fills that
        // slot and carries its own flags, so the placeholder has nothing to say.
        missing.push(
          'readOnly (true = the template owns the content, false = the page ' +
          'owns it and the block is merely fixed in place)',
        );
      }
      if (missing.length) {
        stats.templateBlocksBroken = (stats.templateBlocksBroken || 0) + 1;
        fail(rel, 
          `  ${rel}: template block ${label} (${block['@type']}) is missing ` +
          `${missing.join(' and ')} — forced-layout expansion skips it silently, ` +
          `so it will never render`,
        );
      } else {
        stats.templateBlocksOk = (stats.templateBlocksOk || 0) + 1;
      }
    };
    for (const { id, block } of childEntries(data, idFieldMap)) {
      yieldBlock(id, block);
      walk(block, id);
    }
  }

  // Pass 2c-quater: a TEMPLATE's own slot ARRANGEMENT.
  //
  // `fixed` chrome is what separates one slot group from the next — it tells the
  // merge where one slot's content ends. Two OPEN slots side by side leave an
  // added block ambiguous, which is what hydra's validateTemplatePlaceholders
  // reports as "Missing Fixed Block"; the same function also requires the blocks
  // of one slotId to be contiguous.
  //
  // That check ran only in the EDITOR, at save time, against a merged page. So a
  // template saved with two adjacent open slots passed every gate here, and the
  // first anyone knew was an author refused on a page whose offending blocks sit
  // inside a readOnly, template-owned container they cannot reach: an error
  // about the template, raised against the page, with no route back to the
  // cause.
  //
  // The comment on 2c-ter says the arrangement "needs a render". That is true of
  // a PAGE, where the merge interleaves template and page blocks. It is not true
  // of a TEMPLATE's own blocks: their order is right there in blocks_layout.
  //
  // These two rules are a second copy of the editor's, which is a cost — the
  // editor's stays authoritative for merged pages. It is worth it because this
  // runs on the commit that introduces the fault, where the message can still
  // name the template.
  for (const { rel, data } of items) {
    // The same notion of "is a definition" the chrome pass uses: a doc whose
    // top blocks name itself, OR one whose top blocks hold slots and name no
    // other template. A definition need not name itself.
    const topBlocks = childEntries(data, idFieldMap).map(({ block }) => block);
    const isOwn = templateRefMatcher(data);
    const isDefinition =
      topBlocks.some((block) => isOwn(templateIdOf(block))) ||
      isUnlabelledDefinition(data, idFieldMap);
    if (!isDefinition) continue;

    // The editor's own slot rules, by calling them: validateTemplatePlaceholders
    // is what refuses the save, so this gate and the save cannot disagree. It
    // reports what it found as data (`rule`, `slots`, `region`); the wording
    // here is the gate's. A definition that does not name itself is labelled
    // with its path first, as the editor does when it opens one.
    const definition = isUnlabelledDefinition(data, idFieldMap) && data['@id']
      ? adoptTemplate(data, new URL(data['@id'], 'http://x').pathname)
      : data;
    const { blocksErrors } = validateTemplatePlaceholders(definition, idFieldMap);
    for (const { _layout: found } of Object.values(blocksErrors)) {
      if (!found) continue;
      const where = found.region === 'items' ? 'the page' : found.region;
      if (found.rule === 'fixed-between-slots') {
        const [before, after] = found.slots;
        fail(rel,
          `${rel}: slot groups "${before}" and "${after}" sit next to each other in ${where} ` +
          `with no fixed block between them — chrome is what marks where one slot ends, so a block ` +
          `added here could belong to either. Mark the one that is chrome (a heading, usually) ` +
          `fixed: true, or put a fixed block between them. Until then the EDITOR refuses to save ` +
          `any page using this template, naming blocks the author cannot reach.`,
        );
      } else if (found.rule === 'slot-contiguous') {
        fail(rel,
          `${rel}: the blocks of slot "${found.slots[0]}" are not contiguous in ${where} — ` +
          `a slot's blocks must sit together, or the merge cannot tell which slot a block joins`,
        );
      } else if (found.rule === 'fixed-inside-open') {
        fail(rel,
          `${rel}: a fixed block in ${where} is inside an open block of the slot "${found.slots[0]}". ` +
          `An open block's contents are example content the page replaces whole: nothing inside it ` +
          `can be fixed.`,
        );
      } else if (found.rule === 'slot-inside-open') {
        fail(rel,
          `${rel}: a block in ${where} is inside an open block of the slot "${found.slots[1]}" with ` +
          `${found.slots[0] ? `the slot "${found.slots[0]}"` : 'no slot'}. An open block is example ` +
          `content, taken whole: give what is inside it the same slot.`,
        );
      } else if (found.rule === 'open-in-fixed-slot') {
        fail(rel,
          `${rel}: an open block in ${where} shares the slot "${found.slots[0]}" of the fixed block ` +
          `it is in. The fixed block is the template's and the open one is where a page puts its ` +
          `content, a different place: give the open block a slot of its own.`,
        );
      } else if (found.rule === 'slot-in-one-place') {
        const [first, second] = found.regions;
        fail(rel,
          `${rel}: the slot "${found.slots[0]}" is in both ${first} and ${second} — a slot is one ` +
          `place in its template, so the merge puts its content in whichever it meets first. ` +
          `Give one of them its own name.`,
        );
      }
      // `unnamed-slot` is pass 2c-bis's to report, with what else is missing.
    }

    // A template region with nothing in it has lost its slot: a page's content
    // for it has nowhere to go. A slot nobody has filled is an `empty` naming
    // it (inka#708), which the editor shows as a place to add to.
    const emptyRegions = (container, where) => {
      for (const descriptor of getChildFields(container, idFieldMap, { allObjectLists: true })) {
        const entries = getChildBlockEntries(container, descriptor);
        if (!entries.length && !descriptor.isObjectList && container !== data) {
          fail(rel,
            `${rel}: ${where}'s region "${descriptor.region}" holds nothing, so it has no slot — ` +
            `content for it on a page has nowhere to go. Store an empty slot there: ` +
            `{ "@type": "empty", "@template": { "slot": "<its name>", "fixed": false } }.`,
          );
        }
        for (const { id, block } of entries) emptyRegions(block, `${where} > ${id}`);
      }
    };
    emptyRegions(data, 'the template');
  }

  // Pass 2c-ter: an INSTANCE must agree with its template about what is chrome.
  //
  // Pass 2c-bis above checks a TEMPLATE's own blocks. This checks the pages that
  // instantiate one, which is where the drift actually happens: six /components/*
  // pages carried their section headings with page-specific uids and no `fixed`
  // at all, while the twenty-eight that worked used the template's uid and said
  // `fixed: true`.
  //
  // That is not cosmetic. `fixed` is what makes a block CHROME, and chrome is
  // what separates one slot group from the next. An unfixed heading is read as
  // an open slot, so it collides with the slot beside it, and the page cannot be
  // saved in the editor at all — the error names two slot groups and says
  // nothing about a heading, so there is no way to get from the symptom back to
  // this cause.
  //
  // What this canNOT check is the arrangement itself: whether two slot groups
  // end up adjacent depends on the merge, and the merge needs a render. That
  // lives in block-sanity's "Template slots" suite, which reads the expanded
  // tree from the bridge and calls hydra's own validateTemplatePlaceholders. The
  // split is deliberate — this pass is the cheap static half (are the tags
  // present and do they agree with the template), and re-deriving the merge here
  // would just be a second implementation to be wrong in a second way.
  {
    // slotId -> fixed, per template, from the template's own blocks at any depth.
    // A template is a document whose top-level blocks name it, or — a definition need
    // not name itself — whose top-level blocks hold slots and name no template at all.
    const isTemplateDoc = (data) => {
      const top = childEntries(data, idFieldMap).map(({ block }) => block);
      const isOwn = templateRefMatcher(data);
      if (top.some((block) => isOwn(templateIdOf(block)))) return true;
      return isUnlabelledDefinition(data, idFieldMap);
    };
    const templateChrome = new Map(); // templateRef -> Map(slotId -> fixed)
    for (const { rel, data } of items) {
      const own = [data.UID && `resolveuid/${data.UID}`, data['@id']].filter(Boolean);
      if (!isTemplateDoc(data)) continue;
      const slots = new Map();
      // A region is a region: a slot held in an object_list (a slider's
      // slides) is a slot, so the container API enumerates both storages.
      // This used to recurse on `.blocks` alone and saw only blocks_layout,
      // so an object_list slot was never collected and its instances were
      // never checked against it.
      const collect = (container) => {
        for (const { block } of childEntries(container, idFieldMap)) {
          if (slotOf(block)) slots.set(slotOf(block), isFixed(block));
          collect(block);
        }
      };
      collect(data);
      for (const ref of own) templateChrome.set(ref, slots);
    }

    // A document whose top-level blocks hold slots and name no template is read
    // as a template definition — by the editor, by this validator, and by a
    // frontend, which then never forces a page layout on it. That reading is
    // only right if something uses it as a template: a page's block names it,
    // or the site offers it as a layout or a template (allowedLayouts /
    // allowedTemplates in the schemas). Otherwise it is a page whose blocks
    // carry slots of no template — a slotId copied from elsewhere, say — and is
    // treated as a template it never was. Ids compare as the merge compares
    // them (templateIdsMatch): a URL by its path. Judged only where the site's
    // schemas are known: a layout forced across a region (a site footer) is
    // named in allowedLayouts and in no page's blocks. Not judged on part of a
    // site (`elsewhere`), where a page that uses it may be among the ones not
    // given.
    if (!elsewhere && schemasFor) {
      const asPath = (ref) => {
        try {
          return new URL(ref).pathname;
        } catch {
          return ref;
        }
      };
      const used = new Set();
      const use = (ref) => {
        if (typeof ref === 'string' && ref) used.add(asPath(ref));
      };
      const noteRefs = (container) => {
        for (const { block } of childEntries(container, idFieldMap)) {
          use(templateIdOf(block));
          noteRefs(block);
        }
      };
      for (const { rel, data } of items) {
        noteRefs(data);
        for (const def of Object.values(schemasFor(rel, data) || {})) {
          for (const prop of Object.values(def?.blockSchema?.properties || {})) {
            for (const ref of [...(prop?.allowedLayouts || []), ...(prop?.allowedTemplates || [])]) use(ref);
          }
        }
      }
      for (const { rel, data } of items) {
        if (!isUnlabelledDefinition(data, idFieldMap) || !schemasFor(rel, data)) continue;
        const own = [data.UID && `resolveuid/${data.UID}`, data['@id']].filter(Boolean).map(asPath);
        if (own.some((ref) => used.has(ref))) continue;
        const slots = [
          ...new Set(childEntries(data, idFieldMap).map(({ block }) => slotOf(block)).filter(Boolean)),
        ];
        fail(rel, 
          `${rel}: its blocks hold template slots (${slots.map((slot) => `"${slot}"`).join(', ')}) ` +
            `and name no template, so it is read as a template definition — but nothing uses it as a ` +
            `template: no page's blocks name it, and the site offers it as no layout or template ` +
            `(allowedLayouts / allowedTemplates). On a page, a block's slot belongs to the template ` +
            `its @template's @id names: give the blocks that @id, or remove their slot.`,
        );
      }
    }

    for (const { rel, data } of items) {
      if (isTemplateDoc(data)) continue; // a template, not an instance
      const check = (container) => {
        for (const { id: bid, block } of childEntries(container, idFieldMap)) {
          const chrome = templateIdOf(block) && templateChrome.get(templateIdOf(block));
          if (chrome) {
            // On an INSTANCE only `slotId` is required, and it is the one that
            // matters: forced-layout expansion (helpers/fillRegionEntries) matches
            // a block to a slot by slotId and silently DROPS one that has none —
            // the block is composed into the page (block-sanity discovers it) yet
            // no frontend has a slot to render it, so its data-block-uid never
            // appears and the only symptom is a reveal timeout. That is how the
            // slate page's `callout` slipped through.
            //
            // `fixed` and `readOnly` are NOT required here. They are authored on
            // the template (checked above), and on a page block absent and false
            // are indistinguishable everywhere they are read — the merge branches
            // on `if (block.fixed)`, isSlot is `!b.fixed && !b.readOnly`,
            // isBlockPositionLocked and isBlockReadonly are both `!!`. Demanding
            // them here asked a real site to write two inert fields onto every
            // block that fills a template — 719 of them on the first tree this
            // ever ran against, none of which changed any behaviour.
            //
            // Stating TRUE still matters, and is still checked below: a page
            // block is classified as chrome by its OWN `fixed`, so a slot the
            // template marks fixed must say so on the instance too.
            const missing = [];
            if (!slotOf(block)) missing.push('@template slot');
            if (missing.length) {
              stats.instanceBlocksBroken = (stats.instanceBlocksBroken || 0) + 1;
              fail(rel, 
                `  ${rel}: block ${bid} (${block['@type']}) fills template ` +
                `${templateIdOf(block)} but is missing ${missing.join(', ')} — a block ` +
                `with no slot is dropped by forced-layout expansion and never ` +
                `renders`,
              );
            } else if (chrome.has(slotOf(block))) {
              const shouldBeFixed = chrome.get(slotOf(block));
              if (shouldBeFixed && isFixed(block) !== true) {
                stats.instanceBlocksBroken = (stats.instanceBlocksBroken || 0) + 1;
                fail(rel, 
                  `  ${rel}: block ${bid} fills slot "${slotOf(block)}", which its template ` +
                  `marks fixed — the instance must say fixed: true too, or the heading is ` +
                  `read as an open slot and the page cannot be saved`,
                );
              } else {
                stats.instanceBlocksOk = (stats.instanceBlocksOk || 0) + 1;
              }
            } else {
              stats.instanceBlocksOk = (stats.instanceBlocksOk || 0) + 1;
            }
          }
          check(block);
        }
      };
      check(data);
    }
  }

  // Pass 2d: blocks_layout references must resolve to a block in the SAME
  // container. A uid listed in a container's blocks_layout but absent from its
  // `blocks` dict is a dangling reference — exactly what a partial block deletion
  // leaves behind (block def removed, layout entry not). Checks the page itself
  // and every nested container, across EVERY array in blocks_layout (standard
  // `items` plus the vestigial nested `blocks_layout` key some exports carry).
  function checkLayout(rel, bid, container) {
    const sub = container.blocks;
    const bl = container.blocks_layout;
    if (!sub || typeof sub !== 'object' || !bl || typeof bl !== 'object') return;
    for (const [lkey, arr] of Object.entries(bl)) {
      if (!Array.isArray(arr)) continue;
      // A block id listed twice is not dangling — both entries resolve — but it
      // is always a bug: the block renders twice, and whatever the second entry
      // was meant to be renders never. It is what a colliding id generator
      // leaves behind, so check it here rather than only its dangling cousin.
      const seen = new Set();
      for (const ref of arr) {
        if (typeof ref !== 'string') continue;
        if (seen.has(ref)) {
          stats.layoutBroken += 1;
          const where = bid ? `block ${bid} ` : 'page ';
          fail(rel, `  ${rel}: ${where}blocks_layout.${lkey} lists block ${ref} twice`);
          continue;
        }
        seen.add(ref);
        if (Object.prototype.hasOwnProperty.call(sub, ref)) {
          stats.layoutOk += 1;
        } else {
          stats.layoutBroken += 1;
          const where = bid ? `block ${bid} ` : 'page ';
          fail(rel, `  ${rel}: ${where}blocks_layout.${lkey} references missing block ${ref}`);
        }
      }
    }
  }
  // A block id names ONE block on its page: the editor maps an id to a block, so
  // of two blocks sharing an id only one can be selected or edited. Each
  // container's own layout can resolve perfectly (every summary-list row's value
  // block was "v1"), so the layout checks above can't see it.
  // Ids are checked over walkBlocks' tree, so an id repeated inside an
  // object_list — a slider's slides, a form's subblocks — is caught like one
  // in a blocks_layout container. Walking `blocks` dicts alone missed those.
  function checkUniqueIds(rel, blocks, parent, firstIn, container = null) {
    for (const [bid, block, parentId] of walkBlocks(blocks, container)) {
      if (!block || typeof block !== 'object') continue;
      const where = parentId ?? parent ?? 'the page';
      if (firstIn.has(bid)) {
        fail(rel, `  ${rel}: block id ${bid} is used twice (in ${firstIn.get(bid)} and ${where}) — a block id must be unique on its page, or the editor can select and edit only one of them`);
      } else {
        firstIn.set(bid, where);
      }

    }
  }
  for (const { rel, data } of items) {
    checkLayout(rel, null, data);  // page-level blocks_layout
    for (const [bid, block] of walkBlocks(data.blocks, data)) {
      if (block.blocks && typeof block.blocks === 'object') checkLayout(rel, bid, block);
    }
    checkUniqueIds(rel, data.blocks, null, new Map(), data);
  }

  // Parent containers (metadata cross-check for completeness). Uses the `@id`
  // hierarchy via pathMap, not the directory path — see validate()'s note: our
  // content is UID-keyed and flat, so a path-derived parent never resolves.
  const metaPath = onDisk ? path.join(contentDir, '__metadata__.json') : null;
  if (metaPath && fs.existsSync(metaPath)) {
    const meta = readJson(metaPath);
    for (const entry of meta._data_files_ || []) {
      const entryPath = path.join(contentDir, entry);
      if (!fs.existsSync(entryPath)) continue;
      const atId = readJson(entryPath)['@id'];
      if (typeof atId !== 'string' || !atId) continue;  // validate() reports this
      const parentAtId = atId.slice(0, atId.lastIndexOf('/'));
      if (!parentAtId) continue;  // top-level: parent is the site root
      if (!pathMap.has(parentAtId) && !siteContainers.includes(parentAtId)) {
        fail(entry, `  ${entry}: parent container missing (${parentAtId})`);
      }
    }
  }

  // The frontend declares every block it renders (Inka provides only
  // INKA_BLOCK_TYPES): a type it doesn't declare is one the editor can't edit
  // and the site can't draw.
  stats.unschemadTypes = unschemad.size;
  for (const type of [...unschemad].sort()) {
    errors.push(`  block type "${type}" is in the content but the frontend doesn't declare it`);
  }
  return { errors, findings, warnings, stats, ...(elsewhere && { elsewhere: deferred }) };
}


/**
 * Every block field the schemas do not declare.
 *
 * A conversion writes blocks, and the only way to know it wrote them correctly
 * is to compare what it produced against the schema those blocks are edited by.
 * Nothing did that outside a browser: block-sanity holds the equivalent check,
 * but it needs a frontend, a discovery pass and a mock parent, so it only ever
 * ran over content we commit. A converted export is generated on a server and
 * never comes local, and there it went unchecked — `contentBlock` held its link
 * as `url` where the schema says `linkUrl`, so a "View more" link stopped
 * rendering and no test anywhere had an opinion.
 *
 * This asks the same question with nothing but the content and a field map:
 * `{ blockType: ["field", ...] }`, which the frontend emits from its own
 * schemas. It runs over a directory or an in-memory array, like checkIntegrity,
 * so the same call serves a CI corpus and a live site's pages.
 *
 * A block type absent from the map is an ERROR (bar Inka's own,
 * INKA_BLOCK_TYPES): the frontend declares every block it renders, so an
 * unknown type is one the editor can't edit and the site can't draw.
 */
/**
 * Is this `@` key part of a block's identity? Its type and uid, and on an item of a list,
 * the key the list is keyed by (`@id` for most). An `@id` anywhere else is not the
 * block's: a page block is keyed by its uid, and nothing reads one.
 */
const identityKey = (field, idField) => field === '@type' || field === '@uid' || field === idField;

function checkBlockSchemas(source, fieldMap, { idFieldMap = null } = {}) {
  // `{ blocks: { type: { fields, defaultsPrefix } }, identityFields: [...] }`.
  // A bare `{ type: [fields] }` map still works, for a caller that has one.
  const declaredFields = fieldMap && fieldMap.blocks ? fieldMap.blocks : fieldMap;
  // Keys a CONTAINER stamps onto its children — an object_list's `idField` /
  // `typeField`. The table block keys its cells by `key`, and the cell's own
  // schema has no reason to declare it.
  const identityFields = new Set(
    (fieldMap && fieldMap.identityFields) || ['@id', '@type'],
  );
  const onDisk = typeof source === 'string';
  const errors = [];
  const warnings = [];
  const stats = { items: 0, blocks: 0, undeclared: 0, unknownTypes: 0 };
  const unknown = new Set();
  // One report per (blockType, field): a stray field is a converter bug, and a
  // converter repeats itself across every page it touched.
  const strays = new Map();
  // And each one per item, with the item it was found in, as data: one page's
  // stray fields, for a caller checking that page (see checkIntegrity).
  const findings = [];
  const found = new Set();

  // `idField`: the key the list this block is an item of is keyed by, if it is one;
  // `list`: that list (`form.subblocks`), which names an item typed by another field.
  // A list's own type field (`field_type` on a form's questions): an identity field
  // other than `@id`/`@type` whose value names a declared block type.
  const listTypeFields = [...identityFields].filter((f) => f !== '@id' && f !== '@type');
  const visit = (block, rel, idField, list) => {
    if (!block || typeof block !== 'object') return;
    const typedBy = typeof block['@type'] === 'string' || !list ? null
      : listTypeFields.find((f) => typeof block[f] === 'string' && declaredFields[block[f]]);
    const type = typedBy ? block[typedBy] : block['@type'];
    const strayKey = (name, field) => {
      const key = `${name}.${field}`;
      if (!strays.has(key)) strays.set(key, rel);
      if (!found.has(`${rel}\0${key}`)) {
        found.add(`${rel}\0${key}`);
        findings.push({
          rel, blockType: name, field,
          message: `${rel}: ${key} is not declared by the block's schema — the field cannot be edited, and whatever reads it renders nothing`,
        });
      }
    };
    // An `@` key is never a schema field (checkReservedFields), so beyond a block's
    // identity (identityKey) one is stray on any block or list item, whoever holds its
    // schema and whatever field names its type.
    for (const field of Object.keys(block)) {
      if (field.startsWith('@') && !identityKey(field, idField) && !UNDECLARED_EXEMPT.has(field)) strayKey(typeof type === 'string' ? type : `${list} item`, field);
    }
    if (typeof type === 'string') {
      stats.blocks += 1;
      const entry = declaredFields[type];
      // `{ fields, defaultsPrefix }`, or a bare array from an older map.
      const declared = Array.isArray(entry) ? entry : entry && entry.fields;
      const defaultsPrefix = Array.isArray(entry) ? null : entry && entry.defaultsPrefix;
      const report = (field) => strayKey(type, field);
      if (entry && entry.builtIn) {
        // Its fields are the admin's built-in schema's (fieldMapFromSchemas):
        // not checked here. Its children still are, below.
      } else if (isEmptySlot(block)) {
        // A template's empty slot (inka#708): Inka's own block, no schema's.
      } else if (!declared && INKA_BLOCK_TYPES.includes(type)) {
        // Inka's own block: its schema is Inka's, not the frontend's to send.
      } else if (!declared) {
        if (!unknown.has(type)) {
          unknown.add(type);
          stats.unknownTypes += 1;
          errors.push(
            `  ${rel}: block type "${type}" is in the content but the frontend ` +
              `doesn't declare it`,
          );
        }
      } else {
        for (const field of Object.keys(block)) {
          // A block's identity (identityKey), and UNDECLARED_EXEMPT, the same set
          // block-sanity uses: fields that ride on a block without being schema
          // fields. Template machinery is the big one —
          // `templateId`, `templateInstanceId`, `slotId`, `fixed`, `readOnly` —
          // and it is not unchecked, it is checked by the pass that owns it
          // (a template's blocks must carry templateId AND slotId, above).
          // Reporting them here would bury the real findings under three lines
          // for every block on every templated page: 151 of them on content
          // that has nothing wrong with it.
          if (field.startsWith('@') || UNDECLARED_EXEMPT.has(field)) continue; // `@` keys: above
          // A container's per-item defaults (`itemDefaults_colour`) are not
          // properties of the container, and which are valid depends on the
          // item type — resolvable only with the bridge's registry, which is
          // exactly why discovery exempts the prefix rather than flagging it.
          if (defaultsPrefix && field.startsWith(defaultsPrefix)) continue;
          if (identityFields.has(field)) continue;
          if (declared.includes(field)) continue;
          report(field);
        }
      }
    }
  };

  for (const entry of onDisk ? walkData(source) : source) {
    const { rel, data } = entry;
    stats.items += 1;
    // walkAllBlocks is the one enumeration point: it reports children of both
    // storages and nothing else. This used to descend into EVERY value and
    // call anything with an `@type` a block — so a link field, whose value is
    // the restapi's summary of the TARGET, was read as a child block and the
    // target's content type ("Document", "CaseStudy") reported as an
    // unrenderable block type.
    for (const [, block, , idField, list] of walkAllBlocks(data.blocks, data, idFieldMap)) visit(block, rel, idField, list);
  }

  for (const [key, rel] of [...strays.entries()].sort()) {
    stats.undeclared += 1;
    errors.push(
      `  ${key} is not declared by the block's schema (e.g. ${rel}) — ` +
        `the field cannot be edited, and whatever reads it renders nothing`,
    );
  }
  return { errors, findings, warnings, stats };
}

/**
 * Everything in the content the editor would refuse or rewrite.
 *
 * The schemas already say where a block may go — a region's `allowedBlocks`,
 * an ancestor's `disallowDescendantBlocks`, a region's `maxLength` — and the
 * editor enforces them on every add, drag and convert. Content that reached
 * Plone some other way (an import, a conversion, a fixture) was never held to
 * them: checkBlockSchemas only asks whether a block's FIELDS are declared, so
 * a block written into a container that does not allow it passed validation.
 *
 * It asks buildBlockPathMap, the module the editor itself reads, rather than
 * re-deriving the rules: each block's `allowedSiblingTypes` (its region's
 * allowedBlocks less anything an ancestor disallows) and `maxSiblings`, and
 * its region's slate rules run through the same normalizeSlateFields the
 * editor applies on load. A block's fields are checked by the save's own step
 * (@volto-hydra/helpers/blockFieldErrors.js) with Volto's own validators, bundled from its
 * source (scripts/build-volto-validation.mjs). That bundle is built only on
 * request, for sites edited in the Volto admin: without it the field step is
 * skipped and a warning says so. A region that names no
 * allowedBlocks (`allowedSiblingTypesDerived`) restricts nothing, so nothing
 * in it is reported.
 *
 * `schemas` is the site's `{ type: { blockSchema, ... } }` with its page
 * regions under `_page` — the same file `--schemas` reads. `exemptSlots`
 * names template slots whose blocks are placed deliberately where the editor
 * would not put them (documentation examples): their placement and maxLength
 * are not checked, every other rule is.
 */
// The groups the block chooser orders: Volto's four, plus the `templates`
// group hydra appends. A block whose `group` is none of these is offered
// under a heading the chooser never renders.
// A field holds a reference when its schema says so. These are the widgets
// that store one: an object_browser/url entry, or an image field. Which FIELD
// that is varies per block and is not knowable from its name — `link` and
// `searchPath` hold references, `items` and `steps` do not.
/** Whether a value is a REFERENCE rather than a local identifier or prose:
 *  uid-encoded (`resolveuid/…`, possibly with `../` hops), rooted at the site
 *  (`/about`), or an absolute URL. An object_list item's id (`slide-1`) is
 *  none of those, and neither is a headline — whitespace rules out prose,
 *  which a bare `scheme:` test does not ("Listing: Default" is not a mailto).
 *  Used only where no schema says which fields are links. */
function looksLikeReference(ref) {
  if (typeof ref !== 'string' || ref === '' || /\s/.test(ref)) return false;
  return (
    /^(\.\.\/)*resolveuid\//.test(ref) ||
    ref.startsWith('/') ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(ref) ||
    /^(mailto|tel):/i.test(ref)
  );
}

const REFERENCE_WIDGETS = new Set(['object_browser', 'url', 'image']);

// The block fields plone.restapi resolves a BARE `resolveuid/<uid>` string in,
// by name (ResolveUIDSerializerBase.fields). Inside an object it resolves the
// `@id` whatever the field is called; a bare uid string in any other field
// reaches the frontend unresolved.
const PLONE_RESOLVES_BY_NAME = new Set(['url', 'href', 'preview_image']);

// Whether a value is what a field's plain `type` names.
const VALUE_OF_TYPE = {
  string: (v) => typeof v === 'string',
  boolean: (v) => typeof v === 'boolean',
  number: (v) => typeof v === 'number',
  integer: (v) => Number.isInteger(v),
  array: (v) => Array.isArray(v),
  object: (v) => typeof v === 'object' && !Array.isArray(v),
};

/** The values a field offers, wherever its schema lists them, or null. */
function offeredChoices(def) {
  const choices = def.choices ?? def.items?.choices;
  if (choices) return choices.map((c) => (Array.isArray(c) ? c[0] : (c?.value ?? c?.token ?? c)));
  return def.actions ?? def.enum ?? null;
}

// The widgets whose value IS an array, and the shape of one entry. The schema
// names the field's widget and the widget fixes the shape, whatever the block
// is called. A link field (object_browser, in any mode) stores a list of links
// and never a plain string (docs/frontend-guide/custom-blocks.md), so a bare
// string there is the wrong SHAPE whatever it points at: the widget cannot edit
// it, and the restapi resolving the string (in a field named url, href or
// preview_image) only hides that.
//
// An `image` widget is not one: it stores the image's path as a string, with
// its image_field and image_scales beside it on the block, as Volto's image
// block does and Plone Aurora's still does (its schema names them as the
// widget's `extraFields`).
const ARRAY_SHAPED_WIDGETS = new Map([
  ['object_browser', '[{ "@id": "…" }]'],
]);

// The other direction, and the one with an outage behind it. plone.restapi
// registers exactly ONE string-only block handler: ImageBlockDeserializerBase,
// block_type "image", which calls `path2uid(block["url"])` with no type check.
// An array or object there raises `AttributeError: 'list' object has no
// attribute 'startswith'` and EVERY later save of that page returns 500,
// whatever the author then tries to change on it.
//
// Keyed by BLOCK TYPE and field, not by widget or by name, because that is how
// the registration is scoped. Every other media field goes through
// ResolveUIDDeserializerBase, which walks lists and objects correctly, and for
// a CUSTOM-named field the object is the only shape the server resolves at all
// (ResolveUIDSerializerBase.fields is just url/href/preview_image) — so a
// broader rule here would refuse the one shape those fields need.
const STRING_ONLY_BLOCK_FIELDS = new Map([['image', new Set(['url'])]]);

/**
 * Every block stored under a container, at any depth — the ONE place the
 * validator enumerates blocks.
 *
 * Region children come from the container API, so an object_list child — a
 * slider's slide, a form's subblock — is walked like a blocks_layout one.
 *
 * Blocks present in the dict but listed by no region are yielded too: they are
 * stored, so a dangling reference, a repeated id or an undeclared field in one
 * still counts, and an orphan is exactly the state those checks exist to catch.
 */
function* walkAllBlocks(blocks, container = null, idFieldMap = null, where = null) {
  const seenIds = new Set();
  if (container) {
    for (const { id, block, idField, region } of childEntries(container, idFieldMap)) {
      seenIds.add(id);
      yield [id, block, where, idField, `${container['@type']}.${region}`];
      yield* walkAllBlocks(block.blocks, block, idFieldMap, id);
    }
  }
  for (const [bid, block] of Object.entries(blocks || {})) {
    if (!block || typeof block !== 'object' || seenIds.has(bid)) continue;
    yield [bid, block, where];
    yield* walkAllBlocks(block.blocks, block, idFieldMap, bid);
  }
}



// The admin's own chooser order. A frontend that declares its own
// (voltoConfig.blocks.groupBlocksOrder) replaces it — the INIT merge replaces
// arrays — and its --schemas module passes that order as `_groupBlocksOrder`.
const CHOOSER_GROUPS = new Set(['mostUsed', 'text', 'media', 'common', 'templates']);

/**
 * Every block an author can add must say where it lives in the chooser.
 *
 * A block with no `group` falls into an unnamed bucket; one naming a group
 * the chooser does not order is worse, because it reads as deliberate. Neither
 * shows up in content, so no content check can find it: this is a defect in
 * the config, not in any page, which is why it is its own pass rather than
 * part of the per-page rule check.
 *
 * `restricted` blocks are exempt: they are not in the picker at all, they are
 * placed by a template or a parent block.
 */
function checkChooserGroups(schemas) {
  const errors = [];
  const declared = schemas?._groupBlocksOrder;
  const groups = declared ? new Set(declared.map((g) => g.id)) : CHOOSER_GROUPS;
  for (const [type, def] of Object.entries(schemas || {})) {
    if (!def || typeof def !== 'object' || type.startsWith('_')) continue;
    if (def.restricted) continue;
    if (!def.blockSchema) continue; // not a block config
    if (!def.group) {
      errors.push(`  ${type}: no \`group\`, so the block chooser offers it under no heading — one of ${[...groups].join(', ')}`);
    } else if (!groups.has(def.group)) {
      errors.push(`  ${type}: group "${def.group}" is not one the chooser orders (${[...groups].join(', ')}), so the block is offered under a heading that never renders`);
    }
  }
  return { errors, warnings: [], stats: { blocks: Object.keys(schemas || {}).length, ungrouped: errors.length } };
}

/**
 * Every field a schema declares must be listed by one of its fieldsets.
 *
 * A fieldset is what the editor renders: a field in none of them exists in the
 * data and nowhere in the UI, so an author cannot see it, cannot change it,
 * and gets no hint whether anything still reads it. A site kept a button's
 * dead `url` that way — declared, listed nowhere, read by nothing — and nine
 * published pages rendered `<a href="#">` CTAs for as long as it was there.
 *
 * Keeping a field out of the UI on purpose is declared ON the field, so the
 * reason lives where the field does:
 *
 *   - `mode: 'hidden'` — Volto's Field returns null for it, and the field
 *     stays in the schema and its fieldset, so a value stored in it is still
 *     declared. This is the one for config an author should not edit.
 *   - a schemaEnhancer's `fieldRules: { f: false }` drops the field from the
 *     resolved schema altogether. A value stored in such a field then reads as
 *     undeclared, so this is only for a field that stores nothing.
 *
 * Two things are not reported. A REGION is not a sidebar field — the canvas
 * edits it — so it is exempt by its widget rather than by a list of names. And
 * a schema that declares NO fieldsets hides nothing (Volto renders what it is
 * given), so there is nothing to say about one; object_list item schemas are
 * often written that way.
 *
 * A pass over the config, like checkChooserGroups: one report per field, not
 * one per page.
 */
function checkFieldsetCoverage(schemas) {
  const errors = [];
  let fields = 0;

  // The same test as helpers/regionWidgets.js `isRegionField`, inlined because
  // that is an ES module and this package is CommonJS (pass 2 inlines the
  // object_list half of it too).
  const isRegion = (def) =>
    def?.widget === 'blocks_layout' || (def?.widget === 'object_list' && def.subBlocks !== false);

  const walk = (schema, where) => {
    if (!schema || !schema.properties) return;
    const fieldsets = schema.fieldsets;
    const listed = Array.isArray(fieldsets)
      ? new Set(fieldsets.flatMap((f) => f?.fields || []))
      : null;
    for (const [field, def] of Object.entries(schema.properties)) {
      fields += 1;
      if (listed && !listed.has(field) && !isRegion(def) && def?.mode !== 'hidden') {
        errors.push(
          `  ${where}.${field}: declared, but no fieldset lists it — the editor renders ` +
            `fieldsets, so the field is invisible: nobody can see it, change it, or tell ` +
            `whether anything still reads it. List it, or keep it out of the UI on purpose ` +
            `with \`mode: 'hidden'\` (the field stays declared, so a stored value stays valid)`,
        );
      }
      if (def?.schema) walk(def.schema, `${where}.${field}`);
    }
  };

  for (const [type, def] of Object.entries(schemas || {})) {
    if (!def || typeof def !== 'object' || type.startsWith('_') || !def.blockSchema) continue;
    walk(def.blockSchema, type);
  }
  return { errors, warnings: [], stats: { fields, unlisted: errors.length } };
}

/**
 * No block schema may declare a field named for template membership, or for
 * the bookkeeping Inka keeps on every block (BLOCK_BOOKKEEPING_KEYS).
 *
 * Membership is stored on the block beside its own fields, so a field of the
 * same name shares the key: a tabs block's "Fixed" option saved as
 * `fixed: true` read, on a templated page, as a block the template fixes, and
 * the merge took it off the page. Nothing in the content looks wrong, so this
 * is a pass over the config, like checkChooserGroups.
 */
function checkReservedFields(schemas) {
  const errors = [];
  for (const [type, def] of Object.entries(schemas || {})) {
    if (!def || typeof def !== 'object' || type.startsWith('_')) continue;
    const properties = def.blockSchema?.properties;
    if (!properties) continue; // not a block config
    for (const field of Object.keys(properties)) {
      if (TEMPLATE_MEMBERSHIP_KEYS.includes(field)) {
        errors.push(`  ${type}: field "${field}" is a template-membership key, which the merge reads from every block — name the field something else`);
      } else if (BLOCK_BOOKKEEPING_KEYS.includes(field) || field.startsWith('@')) {
        errors.push(`  ${type}: field "${field}" is a key Inka keeps on every block for itself — name the field something else`);
      }
    }
  }
  // `@id` below the block's own fields too: Plone reads it as a link at any
  // depth (the block's own `@id` is reported above).
  for (const problem of reservedFieldProblems(blockConfigs(schemas))) {
    if (problem.nested) errors.push(`  ${problem.message}`);
  }
  return { errors, warnings: [], stats: { blocks: Object.keys(schemas || {}).length, reserved: errors.length } };
}

/** The entries of a loaded schemas file that are block configs. */
function blockConfigs(schemas) {
  return Object.fromEntries(
    Object.entries(schemas || {}).filter(
      ([type, def]) => def && typeof def === 'object' && !type.startsWith('_') && def.blockSchema,
    ),
  );
}

/**
 * A block config's fieldMappings that don't make sense against the schemas
 * they name: the check the editor refuses to load on, run in CI first.
 */
function checkFieldMappings(schemas) {
  const errors = fieldMappingProblems(blockConfigs(schemas)).map((p) => `  ${p.rule}: ${p.message}`);
  return { errors, warnings: [], stats: { blocks: Object.keys(schemas || {}).length, mappings: errors.length } };
}

/**
 * Every block a region may hold, in a block's config or the page's (`_page`),
 * must be one the frontend declares or Inka's own: the check the editor
 * refuses to load on (undeclaredBlockProblems), run in CI first.
 */
function checkUndeclaredBlocks(schemas) {
  const declared = Object.fromEntries(
    Object.entries(schemas || {}).filter(
      ([type, def]) => def && typeof def === 'object' && !type.startsWith('_'),
    ),
  );
  const errors = undeclaredBlockProblems(declared, schemas?._page?.blockSchema).map(
    (p) => `  ${p.rule}: ${p.message}`,
  );
  return { errors, warnings: [], stats: { blocks: Object.keys(declared).length, undeclared: errors.length } };
}

/**
 * Volto's field validation, as the editor's save runs it: built from Volto's
 * source into one dependency-free file (scripts/build-volto-validation.mjs),
 * because this check runs where Volto is not installed. Null when it has not
 * been built.
 */
async function loadVoltoValidation() {
  const file = path.join(import.meta.dirname, 'volto-validation.cjs');
  return fs.existsSync(file) ? (await import(pathToFileURL(file).href)).default : null;
}

/** Volto's message, its {placeholders} filled, as the editor shows it. */
function formatVoltoMessage(message, values = {}) {
  return message.defaultMessage.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole));
}

async function checkEditorRules(source, schemas, { exemptSlots = [], volto, contentTypes } = {}) {
  schemas = resolveTemplateQueries(schemas, source);
  if (volto === undefined) volto = await loadVoltoValidation();
  const exempt = new Set(exemptSlots);
  const { buildBlockPathMap } = await import('@volto-hydra/helpers/buildBlockPathMap.js');
  const { normalizeSlateFields } = await import('@volto-hydra/helpers/slateStyles.js');
  const { createFieldRulesEnhancer } = await import('@volto-hydra/helpers/fieldRules.js');
  const { blockFieldErrors, registerRuleErrorValidators } = await import('@volto-hydra/helpers/blockFieldErrors.js');
  const { mergeTemplatesIntoPage } = await import('@volto-hydra/helpers/mergeTemplates.js');
  const { getEmptyBlockType } = await import('@volto-hydra/helpers/blockPath.js');
  if (volto) registerRuleErrorValidators(volto.config);
  // A schemas file carries schemaEnhancer RECIPES (plain data), and
  // buildBlockPathMap runs only enhancer FUNCTIONS — in the admin, blockSync
  // turns recipes into functions at init. Do the same for `fieldRules`, with
  // the same module, so a rule means here exactly what it means in the editor.
  const withRules = Object.fromEntries(
    Object.entries(schemas).map(([type, def]) => {
      const recipe = def && def.schemaEnhancer;
      if (!recipe || typeof recipe === 'function' || !recipe.fieldRules) return [type, def];
      return [type, { ...def, schemaEnhancer: createFieldRulesEnhancer(recipe.fieldRules) }];
    }),
  );
  const onDisk = typeof source === 'string';
  const errors = [];
  const warnings = [];
  const stats = {
    items: 0, blocks: 0, misplaced: 0, overfull: 0, fieldErrors: 0, restyled: 0,
    ruleErrors: 0, ruleWarnings: 0,
  };
  if (!volto) {
    stats.ruleErrors = null;
    warnings.push(
      `  Field values were checked against Inka's own rules only: Volto's validators are not built. ` +
        "Build them in Inka with `pnpm build:volto-validation` to check what the Volto admin's save refuses.",
    );
  }
  // Without the bundle, Volto's validators find nothing and Inka's own field
  // rules (a link's shape, a rule's error on a region) still run.
  const validateFieldsPerFieldset = volto ? volto.validateFieldsPerFieldset : () => ({});
  // A LAYOUT document holds the blocks of the region that names it in
  // `allowedLayouts` (a site footer's blocks are the footer region's, not the
  // page content's), so it is held to that region's rules: its own `items` are
  // checked with that region's definition in place of the page's.
  const pageSchema = (withRules._page && withRules._page.blockSchema) || { properties: {} };
  const layoutRegion = new Map(); // layout path -> region field definition
  for (const def of Object.values(pageSchema.properties || {})) {
    for (const layout of (def && def.allowedLayouts) || []) {
      if (typeof layout === 'string') layoutRegion.set(layout.replace(/\/+$/, ''), def);
    }
  }
  const schemasFor = (data) => {
    const id = typeof data['@id'] === 'string' ? data['@id'].replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '') : '';
    const region = layoutRegion.get(id);
    if (!region) return withRules;
    return {
      ...withRules,
      _page: { ...withRules._page, blockSchema: { ...pageSchema, properties: { items: region } } },
    };
  };
  // Every page is checked as the editor opens it: merged into the layout its
  // region forces (`allowedLayouts`) and into every template it uses, by the
  // editor's own merge. A page never saved in the editor stores only its own
  // blocks, marked with the slot each fills (a title for the layout's `hero`);
  // a page saved in it stores the merged shape. Both are what a site holds,
  // and only the merge puts either where the editor shows it.
  const documents = onDisk ? [...walkData(source)] : source;
  const byTemplateId = new Map(); // a document's path and resolveuid -> its data
  for (const { data } of documents) {
    if (!data) continue;
    if (typeof data['@id'] === 'string') byTemplateId.set(new URL(data['@id'], 'http://x').pathname.replace(/\/+$/, ''), data);
    if (data.UID) byTemplateId.set(`resolveuid/${data.UID}`, data);
  }
  const loadTemplate = async (templateId) => {
    const key = templateId.startsWith('resolveuid/')
      ? templateId
      : new URL(templateId, 'http://x').pathname.replace(/\/+$/, '');
    const template = byTemplateId.get(key);
    if (!template) throw new Error(`template ${templateId} is not in the content being checked`);
    return template;
  };
  const idFieldMap = idFieldMapFor(withRules);
  const preloadedTemplates = {}; // the merge fills it: each template is loaded once
  // The ids of every block a document stores, at any depth. The merge keeps
  // those; a block it brings in from a template has an id the document never
  // stored. That block is checked once, on the template it came from, and on
  // the page only counts towards its region's maxLength.
  const storedIds = (container, ids = new Set()) => {
    for (const { id, block } of childEntries(container, idFieldMap)) {
      ids.add(id);
      storedIds(block, ids);
    }
    return ids;
  };
  // Mints the ids of blocks new to the page; the merge derives a template's
  // blocks' ids itself, so this is only asked for an instance's.
  let minted = 0;
  const uuidGenerator = () => `minted-${(minted += 1)}`;
  for (const { rel, data: stored } of documents) {
    stats.items += 1;
    if (!stored || !stored.blocks) continue;
    let data;
    try {
      ({ merged: data } = await mergeTemplatesIntoPage(stored, {
        loadTemplate,
        preloadedTemplates,
        pageBlocksFields: pageSchema.properties || {},
        uuidGenerator,
        idFieldMap,
        // As the editor opens a document to edit it: a template's own page is
        // its definition, never merged against itself.
        skipOwnTemplate: true,
      }));
    } catch (error) {
      const missing = /^Template "(.+)" not found/.exec(error.message);
      if (!missing) throw error;
      errors.push(
        `  ${rel}: uses the template ${missing[1]}, which is not in the content being checked — ` +
          `the editor cannot open the page, so its rules were not checked`,
      );
      continue;
    }
    const own = storedIds(stored);
    const pathMap = buildBlockPathMap(data, schemasFor(data));
    // A template's own blocks: in the editor, editing the template unlocks them
    // (inheritFixed in blockPath.js), so their values are checked here too,
    // locked or not. A locked COPY on a page using the template is not: the
    // save skips it, and the template it came from is checked as itself.
    const isOwnTemplate = templateRefMatcher(data);
    const regionCounts = new Map(); // parent + region -> [counted blocks, max, where]
    for (const [uid, info] of Object.entries(pathMap)) {
      if (uid.startsWith('_') || !info || typeof info !== 'object' || !info.blockType) continue;
      // A template instance's VIRTUAL container (no path: it groups the
      // instance's blocks in the editor, it is not content) — its blocks are
      // checked where they actually live.
      if (!Array.isArray(info.path)) continue;
      const blockData = info.path.reduce((node, key) => (node == null ? node : node[key]), data);
      const where = info.parentId === '_page'
        ? `the page's ${info.region}`
        : `${pathMap[info.parentId]?.blockType ?? info.parentId}.${info.region}`;
      const countTowardsMax = () => {
        // Per container INSTANCE: two blocks of the same type each have their
        // own region, and its own limit.
        const key = `${info.parentId}\u0000${info.region}`;
        const [count] = regionCounts.get(key) || [0];
        regionCounts.set(key, [count + 1, info.maxSiblings, where]);
      };
      if (!own.has(uid)) {
        if (typeof info.maxSiblings === 'number') countTowardsMax();
        continue;
      }
      stats.blocks += 1;
      // A block in an exempt template slot is deliberately placed where the
      // editor would not put it (an example on a documentation page): its
      // PLACEMENT is not checked, and it does not count against maxLength.
      // Every other rule below still applies to it.
      const placementExempt = Boolean(blockData && exempt.has(slotOf(blockData)));
      // `empty` is the seed of a region that names no default and offers a choice
      // (getEmptyBlockType, as the editor seeds it): allowed there, listed or not.
      const parentSchema = info.parentId
        ? pathMap._schemas[pathMap[info.parentId]?._schemaRef]
        : withRules._page?.blockSchema;
      const regionDef = parentSchema?.properties?.[info.region];
      const seeded = info.blockType === 'empty'
        && getEmptyBlockType({ defaultBlockType: regionDef?.defaultBlockType, allowedBlocks: info.allowedSiblingTypes }) === 'empty';
      if (
        !placementExempt &&
        !seeded &&
        !isEmptySlot(blockData) &&
        !info.allowedSiblingTypesDerived &&
        Array.isArray(info.allowedSiblingTypes) &&
        !info.allowedSiblingTypes.includes(info.blockType)
      ) {
        stats.misplaced += 1;
        errors.push(
          `  ${rel}: a "${info.blockType}" block (${uid}) is in ${where}, which ` +
            `does not allow it there — the editor would refuse to put it there`,
        );
      }
      // A text style the region does not allow: the editor rewrites it on load,
      // so the stored content is not what anyone will see or save.
      const schema = info._schemaRef ? pathMap._schemas[info._schemaRef] : null;
      if (info.slateRules && schema) {
        const { changes } = normalizeSlateFields(blockData, schema, info.slateRules);
        for (const c of changes) {
          stats.restyled += 1;
          errors.push(
            `  ${rel}: a "${info.blockType}" block (${uid}) uses "${c.from}" in ${c.field}, ` +
              `which ${where} does not allow — the editor rewrites it ` +
              `${c.to ? `as "${c.to}"` : 'away'} on load`,
          );
        }
      }
      // What the save refuses: every Volto validator on the block's fields
      // (required, lengths, pattern, url, email, number limits, item counts)
      // and a fieldRules `error` — the save's own step, with Volto's own code.
      const lockedCopy = blockData && isReadOnly(blockData) && !isOwnTemplate(templateIdOf(blockData));
      if (schema && schema.properties && blockData && !lockedCopy) {
        const refused = blockFieldErrors({
          schema,
          blockData,
          validateFieldsPerFieldset,
          formatMessage: formatVoltoMessage,
          blocksConfig: schemas,
          // What a site's own catalog column holds (a listing's mapping):
          // its field on the content types, the page's own type first.
          site: contentTypes && { contentTypes, pageType: stored['@type'] },
        });
        for (const [field, messages] of Object.entries(refused)) {
          for (const message of messages) {
            stats.fieldErrors += 1;
            if (schema.properties[field] && schema.properties[field].hydraRuleError === message) stats.ruleErrors += 1;
            errors.push(
              `  ${rel}: a "${info.blockType}" block (${uid}), ${field}: ${message} — the editor will not save it`,
            );
          }
        }
      }
      // A fieldRules `warning` that fired on this block's data: the resolved
      // schema carries it on the field, as the sidebar shows it.
      for (const [field, def] of Object.entries((schema && schema.properties) || {})) {
        if (def && def.hydraRuleWarning) {
          stats.ruleWarnings += 1;
          warnings.push(`  ${rel}: a "${info.blockType}" block (${uid}), ${field}: ${def.hydraRuleWarning}`);
        }
      }
      if (typeof info.maxSiblings === 'number' && !placementExempt) countTowardsMax();
    }
    for (const [count, max, where] of regionCounts.values()) {
      if (count <= max) continue;
      stats.overfull += 1;
      errors.push(
        `  ${rel}: ${where} holds ${count} blocks, but takes at most ${max} — ` +
          `the editor would refuse to add the extra ones`,
      );
    }
  }
  return { errors, warnings, stats };
}

/** A count, or that the check did not run (null). */
function checked(count, what) {
  return count === null ? `${what} not checked` : `${count} ${what}`;
}

function formatReport(title, result) {
  const lines = [];
  if (title === 'schema') {
    lines.push(
      `Content: ${result.stats.items} items, ${result.stats.blocks} blocks`,
    );
    lines.push(
      `Fields:  ${result.stats.undeclared} undeclared` +
        (result.stats.unknownTypes
          ? `, ${result.stats.unknownTypes} block type(s) not in the field map`
          : ''),
    );
  } else if (title === 'rules') {
    lines.push(`Content: ${result.stats.items} items, ${result.stats.blocks} blocks`);
    lines.push(
      `Rules:   ${result.stats.misplaced} misplaced, ${result.stats.overfull} over maxLength, ` +
        `${checked(result.stats.fieldErrors, 'field errors')}, ${result.stats.restyled} disallowed styles, ` +
        `${checked(result.stats.ruleErrors, 'rule errors')}, ${result.stats.ruleWarnings} rule warnings`,
    );
  } else if (title === 'chooser') {
    lines.push(
      `Chooser: ${result.stats.blocks} block types, ${result.stats.ungrouped} not offered under any heading`,
    );
  } else if (title === 'reserved') {
    lines.push(
      `Reserved: ${result.stats.blocks} block types, ${result.stats.reserved} fields named for a key Inka reserves`,
    );
  } else if (title === 'mappings') {
    lines.push(`Mappings: ${result.stats.blocks} block types, ${result.stats.mappings} field mappings that don't make sense`);
  } else if (title === 'undeclared') {
    lines.push(`Declared: ${result.stats.blocks} block types, ${result.stats.undeclared} regions naming a block nobody declares`);
  } else if (title === 'fieldsets') {
    lines.push(`Fieldsets: ${result.stats.fields} fields, ${result.stats.unlisted} not in any fieldset`);
  } else if (title === 'validate') {
    lines.push(`Content export OK: ${result.stats.dataFiles} data files, ${result.stats.blobFiles} blob files`);
  } else if (title === 'check') {
    lines.push(`Content: ${result.stats.items} items`);
    lines.push(
      `Images:  ${result.stats.imagesOk} ok, ${result.stats.imagesBroken} broken` +
        (result.stats.imagesPlaceholder
          ? `, ${result.stats.imagesPlaceholder} placeholder`
          : ''),
    );
    lines.push(`UIDs:    ${result.stats.resolveuidOk} resolved, ${result.stats.resolveuidBroken} broken`);
    lines.push(`Links:   ${result.stats.linksOk} ok, ${result.stats.linksBroken} broken`);
    lines.push(`Layout:  ${result.stats.layoutOk} ok, ${result.stats.layoutBroken} dangling`);
  } else {
    throw new Error(`formatReport: no summary for a "${title}" report`);
  }
  if (result.errors.length) {
    lines.push('');
    lines.push(`ERRORS (${result.errors.length}):`);
    for (const e of result.errors) lines.push(e);
  }
  if (result.warnings.length) {
    lines.push('');
    lines.push(`Warnings (${result.warnings.length}):`);
    for (const w of result.warnings) lines.push(w);
  }
  return lines.join('\n');
}

/**
 * A site's block schemas -- `{ blockType: { blockSchema, schemaEnhancer? } }`,
 * the JSON its frontend config loads -- read for the two questions content is
 * checked against: which fields a block declares (checkBlockSchemas) and what
 * shape each field's value has (checkIntegrity, through buildBlockPathMap).
 * One source; no map derived from it and stored.
 */
/** Load a site's schemas: a JS module (`.mjs`/`.js`, its default export) --
 *  plain data the frontend config also imports, so shared pieces are written
 *  once -- or a `.json` file. */
async function loadSchemas(file) {
  const abs = path.resolve(file);
  if (abs.endsWith('.json')) return JSON.parse(fs.readFileSync(abs, 'utf8'));
  const mod = await import(pathToFileURL(abs).href);
  return mod.default ?? mod;
}

/** The field map checkBlockSchemas reads, derived from the schemas: each
 *  block's declared fields (its schema properties), the prefix its per-item
 *  defaults are stored under (`<defaultsField>_<field>`), and the keys a
 *  container stamps on its children (every object_list's idField/typeField). */
function fieldMapFromSchemas(schemas) {
  const blocks = {};
  const identityFields = new Set(['@id', '@type']);
  const stamps = (node) => {
    if (Array.isArray(node)) { node.forEach(stamps); return; }
    if (!node || typeof node !== 'object') return;
    for (const key of ['idField', 'typeField']) if (typeof node[key] === 'string') identityFields.add(node[key]);
    Object.values(node).forEach(stamps);
  };
  for (const [type, def] of Object.entries(schemas)) {
    // No blockSchema: the frontend adds rules or an enhancer to a block the
    // admin already provides, and the admin's schema stays (mergeFrontendBlock
    // replaces only the keys given). Its fields are that schema's, which this
    // map cannot see — so they are not checked here, and the block is known.
    if (!def?.blockSchema) {
      blocks[type] = { builtIn: true };
      continue;
    }
    // Its schema's fields, and those its rules add (a field may be declared
    // by a rule alone).
    const ruled = fieldsRulesMayAdd(collectFieldRules(def.schemaEnhancer));
    const own = Object.keys(def.blockSchema.properties ?? {});
    const entry = { fields: [...own, ...ruled.filter((f) => !own.includes(f))] };
    const defaultsField = def?.schemaEnhancer?.inheritSchemaFrom?.defaultsField;
    if (defaultsField) entry.defaultsPrefix = defaultsField;
    blocks[type] = entry;
    stamps(def?.blockSchema);
  }
  return { blocks, identityFields: [...identityFields] };
}

/** The id field each list-of-objects item is identified by, from a site's
 *  schemas: what checkIntegrity and checkBlockSchemas need to walk a slider's
 *  slides or a table's rows. Null without schemas. */
function idFieldMapFor(schemas) {
  return schemas ? buildIdFieldMap(schemas, { formatMessage: (m) => m?.defaultMessage || '' }) : null;
}

/**
 * Everything content is checked for, given the block schemas it is written
 * against: its structure and references (checkIntegrity), and with schemas each
 * field's value against its widget and every stored field against what the
 * block declares (checkBlockSchemas). Without schemas, the structural checks
 * only. `source` is a directory or `[{ rel, data }]`. With `elsewhere`, references
 * to content outside `source` come back in `elsewhere` instead of as errors.
 * `held`: the files the save that follows uploads first (see checkIntegrity).
 * `findings` holds each error with the item it is about (`rel`); a stray field,
 * reported once per block type and field in `errors`, is a finding per item.
 */
/**
 * `schemas` with each template query in `allowedLayouts` / `allowedTemplates`
 * replaced by the paths it names in `source`. A frontend that finds its
 * templates by search can't list them by path in its schemas; it names them by
 * content type, `{ portal_type: [...] }`, and sends the editor the paths it
 * found. This finds the same documents in the content given, in path order,
 * where the query stood, so every check sees paths as the editor does: the
 * merge forces the first layout on a page whose own isn't in the list.
 * An entry that is neither a path, `null` nor such a query is refused.
 * `source` is a directory or `[{ rel, data }]`. The schemas given are not changed.
 */
function resolveTemplateQueries(schemas, source) {
  if (!schemas) return schemas;
  const documents = typeof source === 'string' ? [...walkData(source)] : source;
  const pathOf = (data) => {
    if (typeof data['@id'] !== 'string') throw new Error(`A ${data['@type']} named by a template query has no @id`);
    return data['@id'].replace(/^https?:\/\/[^/]+/, '').replace(/\/+$/, '') || '/';
  };
  const resolve = (list, where) => {
    if (!Array.isArray(list)) return list;
    return list.flatMap((entry) => {
      if (entry === null || typeof entry === 'string') return [entry];
      const types = entry && typeof entry === 'object' && entry.portal_type;
      const isQuery = Array.isArray(types) && types.length > 0 && types.every((t) => typeof t === 'string' && t)
        && Object.keys(entry).length === 1;
      if (!isQuery) {
        throw new Error(`${where}: ${JSON.stringify(entry)} is not a template path, null or { portal_type: [...] }`);
      }
      return documents
        .filter(({ data }) => data && types.includes(data['@type']))
        .map(({ data }) => pathOf(data))
        .sort();
    });
  };
  const resolveField = (field, where) => {
    if (!field || typeof field !== 'object') return field;
    const out = { ...field };
    for (const key of ['allowedLayouts', 'allowedTemplates']) {
      if (key in out) out[key] = resolve(out[key], `${where}.${key}`);
    }
    return out;
  };
  return Object.fromEntries(
    Object.entries(schemas).map(([type, def]) => {
      if (!def || typeof def !== 'object') return [type, def];
      const out = resolveField(def, type);
      const properties = def.blockSchema?.properties;
      if (properties) {
        out.blockSchema = {
          ...def.blockSchema,
          properties: Object.fromEntries(
            Object.entries(properties).map(([name, field]) => [name, resolveField(field, `${type}.${name}`)]),
          ),
        };
      }
      return [type, out];
    }),
  );
}

function checkContent(source, { schemas = null, allowMissingBlobs = false, elsewhere = false, held = new Set() } = {}) {
  schemas = resolveTemplateQueries(schemas, source);
  const idFieldMap = idFieldMapFor(schemas);
  const integrity = checkIntegrity(source, {
    ...(schemas && { schemasFor: () => schemas }),
    allowMissingBlobs,
    idFieldMap,
    elsewhere,
    held,
  });
  const declared = schemas
    ? checkBlockSchemas(source, fieldMapFromSchemas(schemas), { idFieldMap })
    : { errors: [], findings: [], warnings: [] };
  return {
    errors: [...integrity.errors, ...declared.errors],
    findings: [...integrity.findings, ...declared.findings],
    warnings: [...integrity.warnings, ...declared.warnings],
    ...(elsewhere && { elsewhere: integrity.elsewhere }),
  };
}

/** checkContent for a plone.exportimport directory, plus its export shape
 *  (validate): what an importer needs of the tree before it is shipped. */
function checkExport(contentDir, { schemas = null, allowMissingBlobs = false } = {}) {
  const shape = validate(contentDir, { allowMissingBlobs });
  const content = checkContent(contentDir, { schemas, allowMissingBlobs });
  return { errors: [...shape.errors, ...content.errors], warnings: [...shape.warnings, ...content.warnings] };
}

/** The content types a Plone 6.2 site with plone.volto has before any profile
 *  of its own. */
const PLONE_TYPES = Object.freeze([
  'Collection', 'Document', 'Event', 'File', 'Folder', 'Image', 'Link', 'News Item', 'Plone Site',
]);

/**
 * The types a GenericSetup profile folder declares: the children its types.xml
 * lists in portal_types. A profile that adds or changes types has one; a folder
 * without it is not the profile it was named as, so that throws.
 */
function typesOfProfile(profileDir) {
  const file = path.join(profileDir, 'types.xml');
  if (!fs.existsSync(file)) throw new Error(`${profileDir}: no types.xml, so not a profile that declares types`);
  const names = [...fs.readFileSync(file, 'utf-8').matchAll(/<object\b([^>]*)>/g)].map(([, attrs]) => {
    const name = attrs.match(/\bname="([^"]*)"/);
    if (!name) throw new Error(`${file}: an <object> with no name`);
    return name[1];
  });
  // The first is portal_types itself, the others its types.
  if (names[0] !== 'portal_types') throw new Error(`${file}: its root is not portal_types`);
  return names.slice(1);
}

/** Every item's @type is one the site has (`siteTypes`): content of another
 *  imports into nothing. `source` is [{ rel, data }], as checkContent takes. */
function checkContentTypes(source, siteTypes) {
  const known = new Set(siteTypes);
  const listed = [...known].sort().join(', ');
  const errors = source
    .filter(({ data }) => !known.has(data['@type']))
    .map(({ rel, data }) => `  ${rel}: @type "${data['@type']}" is no type the site has (${listed})`);
  return { errors, warnings: [] };
}

export { validate, resolveTemplateQueries, checkIntegrity, checkBlockSchemas, checkContent, checkExport, checkContentTypes, typesOfProfile, PLONE_TYPES, idFieldMapFor, checkEditorRules, checkChooserGroups, checkFieldsetCoverage, checkReservedFields, checkFieldMappings, checkUndeclaredBlocks, fieldMapFromSchemas, loadSchemas, formatReport, UNDECLARED_EXEMPT };

// For `import validator from '@inka/content-validator'`.
export default { validate, checkIntegrity, checkBlockSchemas, checkContent, checkExport, checkContentTypes, typesOfProfile, PLONE_TYPES, idFieldMapFor, checkEditorRules, checkChooserGroups, checkFieldsetCoverage, checkReservedFields, checkFieldMappings, checkUndeclaredBlocks, fieldMapFromSchemas, loadSchemas, formatReport, UNDECLARED_EXEMPT };
