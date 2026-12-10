/**
 * One block's field errors, as the editor's save finds them.
 *
 * The save (volto-hydra utils/validateBlocks.js) and the offline content check
 * (@inka/content-validator) both call this, each with Volto's
 * `validateFieldsPerFieldset`: the editor's own, and the check's bundled copy
 * of it (scripts/build-volto-validation.mjs). So what a block is checked
 * against, and what it is handed, is one piece of code — the check refuses
 * what the save refuses (validateBlocks.parity.test.js).
 *
 * Imports only its pure siblings: the content check loads this in a bare Node.
 */

import { fieldMappingErrors } from './fieldMappingErrors.js';
import { storedLinkShape } from './mappingConversions.js';

/**
 * The field types a fieldRules `error` is surfaced on. Volto picks a
 * validator by the field's type, so the rule's validator is registered for each.
 */
export const RULE_ERROR_FIELD_TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object'];

/**
 * Surface a field rule's `error` as a form error.
 *
 * `evaluateFieldRule` puts the message on the field DEFINITION when the rule
 * matches; this is what turns that into the things an author sees — the widget
 * red, the form's error summary, and a blocked save — all of which are Volto's
 * own, keyed on the field. Nothing here decides anything: the rule already did.
 */
export const hydraRuleErrorValidator = ({ field }) => field?.hydraRuleError || null;

/** Register the rule validator in a Volto config (the editor's, or the check's). */
export function registerRuleErrorValidators(config) {
  for (const fieldType of RULE_ERROR_FIELD_TYPES) {
    config.registerUtility({
      name: `hydraRuleError-${fieldType}`,
      type: 'validator',
      dependencies: { fieldType },
      method: hydraRuleErrorValidator,
    });
  }
}

/**
 * Drop fields set to an empty string, so they read as NOT SET.
 *
 * Volto's checkFieldErrors skips a field only when it is `undefined` or `null`:
 *
 *     fieldData === undefined || fieldData === null ? null : criterion.method(...)
 *
 * So an empty string reaches the format validators — and an empty string is
 * not a valid url, nor a valid email. An image block whose image was never set,
 * or was CLEARED (which is how the field becomes ''), therefore reports "Input
 * must be valid url", and no value the author can type will satisfy it short of
 * a real url. Clearing the field is the very thing that triggers the error,
 * which is why it cannot be cleared away. This refused a save on a production
 * page, on a block the author could not reach.
 *
 * "Not set" and "set to nonsense" are different, and only the second is an
 * error. Required-ness is unaffected: validateRequiredFields walks the schema's
 * `required` list and treats a missing field exactly as it treats '', so a
 * field that genuinely must be filled still reports — pinned by tests.
 *
 * Scoped to blocks. The same shape sits under Volto's content-field
 * validation, where an empty url or email content field behaves the same way;
 * fixing that is a core change.
 */
export function withUnsetFieldsOmitted(blockData) {
  const out = {};
  for (const [key, value] of Object.entries(blockData)) {
    if (value === '') continue;
    out[key] = value;
  }
  return out;
}

/**
 * @param {Object} args
 * @param {Object} args.schema - the block's EFFECTIVE schema (its enhancer applied)
 * @param {Object} args.blockData - the block as stored
 * @param {Function} args.validateFieldsPerFieldset - Volto's FormValidation.validateFieldsPerFieldset
 * @param {Function} args.formatMessage - intl.formatMessage
 * @param {Object} args.blocksConfig - the block registry (a mapping's item type)
 * @param {Object} [args.site] - { contentTypes, pageType }: what a site's own
 *   catalog column holds, for a mapping that maps one (fieldMappingErrors)
 * @returns {Object} fieldName → [messages]; empty when the block may be saved
 */
export function blockFieldErrors({ schema, blockData, validateFieldsPerFieldset, formatMessage, blocksConfig, site }) {
  if (!blocksConfig) throw new Error('blockFieldErrors needs the block registry (blocksConfig)');
  const errors = validateFieldsPerFieldset({
    schema,
    formData: withUnsetFieldsOmitted(blockData),
    formatMessage,
  });
  // A rule's error on a REGION. Volto runs a field's validators only when
  // `formData[field]` holds a value, and a blocks_layout region's children are
  // not there — they are in `blocks_layout[region]` — so a rule counting them
  // ("a set of at least two") had its message on the field and nothing read
  // it: the content validator reported it, the editor saved anyway. Only where
  // Volto skipped the field, so a valued field is not told twice.
  for (const [fieldName, field] of Object.entries(schema.properties || {})) {
    if (field?.hydraRuleError && blockData[fieldName] == null && !errors[fieldName]) {
      errors[fieldName] = [field.hydraRuleError];
    }
  }
  // A link field (object_browser) holds references in the shape its MODE calls
  // for: one object where the author picks one thing ('link', 'image'), a list
  // where they pick several ('multiple', the widget's own default).
  //
  // This rule used to require the list unconditionally, written when the list
  // looked like how a reference is encoded. It is not: it is
  // ObjectBrowserWidget's own selection list, capped by maximumSelectionSize,
  // and a field holding ONE link was storing a list of one because this rule
  // demanded it. storedLinkShape says which, and `return` can say so outright.
  //
  // A one-item list on a single picker is still accepted, because that is what
  // every consumer's content holds today and an error on content that was
  // correct yesterday would stop authors editing pages that are fine. A list
  // of SEVERAL on a single picker is refused: the widget cannot produce one,
  // so that is bad data rather than old data.
  for (const [fieldName, field] of Object.entries(schema.properties || {})) {
    const value = blockData[fieldName];
    if (field?.widget !== 'object_browser' || value == null) continue;
    const shape = storedLinkShape(fieldName, field);
    const wanted = shape === 'single' ? '{"@id": "/path"}' : '[{"@id": "/path"}]';
    // The RAW value, not linkRefs(): that reads a bare string as a reference
    // for readers' sake, and a bare string is never a stored link whatever it
    // points at — the widget cannot edit one.
    const isRef = (item) => !!item && typeof item === 'object' && !Array.isArray(item)
      && typeof item['@id'] === 'string';
    const refuse = (message) => { errors[fieldName] = [...(errors[fieldName] || []), message]; };
    if (Array.isArray(value)) {
      if (value.length === 0) continue; // nothing picked is not an error
      if (!value.every(isRef)) {
        refuse(`a link is stored as ${wanted}, not as ${JSON.stringify(value).slice(0, 60)}`);
      } else if (shape === 'single' && value.length > 1) {
        // The widget cannot produce this on a single picker, so it is bad data
        // rather than the old one-item list, which is accepted.
        refuse(`this field holds one link, so it is stored as {"@id": "/path"}, not ${value.length} of them`);
      }
    } else if (isRef(value)) {
      if (shape === 'multiple') {
        refuse('this field holds several links, so it is stored as [{"@id": "/path"}], not one on its own');
      }
    } else {
      refuse(`a link is stored as ${wanted}, not as ${JSON.stringify(value).slice(0, 60)}`);
    }
  }
  // A mapping widget's block always has a mapping, and a valid one: what is
  // stored is all its renderer converts by (fieldMappingErrors).
  for (const [fieldName, messages] of Object.entries(fieldMappingErrors({ schema, blockData, blocksConfig, site }))) {
    errors[fieldName] = [...(errors[fieldName] || []), ...messages];
  }
  return errors;
}

/**
 * Whether `value` is a link Plone's block deserializer can't store.
 *
 * plone.restapi walks every object in every block (`ResolveUIDDeserializerBase`)
 * and turns each truthy `@id`, and each `{ '@type': 'URL', value }`, into a uid
 * with `path2uid`, which calls `.startswith` on it. Anything but a string ends
 * the WHOLE save with a 500 ("'dict' object has no attribute 'startswith'"),
 * naming no block. So the editor refuses it first, and names the field.
 */
function isUnstorableLink(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value['@id'] && typeof value['@id'] !== 'string') return true;
  return value['@type'] === 'URL' && !!value.value && typeof value.value !== 'string';
}

/**
 * The object_list regions named in `childFields` (the descriptors
 * `getChildFields` gives), by their `/`-path, each with its idField.
 */
function listRegionsOf(childFields) {
  return new Map(
    childFields
      .filter((f) => f.isObjectList)
      .map((f) => [[...(f.regionPath || []), f.region].join('/'), f.idField]),
  );
}

/** The value at a `/`-path in `data`. */
function valueAtPath(data, path) {
  return path.split('/').reduce((node, key) => node?.[key], data);
}

/**
 * The block's own top-level fields holding a link the CMS can't store.
 *
 * A child block's fields are the child's: `blocks`/`blocks_layout` are skipped at
 * any depth, and so is each object_list region named in `childFields`, so each
 * bad link is reported on the block that holds it. The block itself is checked
 * too: an object_list item keyed by `@id` holds its id there, and Plone walks it
 * like any other `@id`.
 *
 * @param {Object} blockData
 * @param {Array<{ isObjectList?: boolean, region: string, regionPath?: string[] }>} [childFields]
 * @returns {string[]} field names, in the block's key order
 */
export function unstorableLinkFields(blockData, childFields = []) {
  const listRegions = listRegionsOf(childFields);
  const holdsOne = (value, path) => {
    if (Array.isArray(value)) return value.some((item) => holdsOne(item, path));
    if (!value || typeof value !== 'object') return false;
    if (isUnstorableLink(value)) return true;
    return Object.entries(value).some(([key, child]) => {
      if (key === 'blocks' || key === 'blocks_layout') return false;
      const childPath = path ? `${path}/${key}` : key;
      if (listRegions.has(childPath)) return false;
      return holdsOne(child, childPath);
    });
  };
  const ownIdBad = isUnstorableLink(blockData);
  return Object.keys(blockData || {}).filter((key) => {
    if (key === '@id' && ownIdBad) return true;
    if (key === 'blocks' || key === 'blocks_layout' || listRegions.has(key)) return false;
    const value = blockData[key];
    return isUnstorableLink(value) || holdsOne(value, key);
  });
}

/**
 * The block's top-level fields holding an object_list with an item whose id
 * (the list's idField, whatever it is called) isn't a string.
 *
 * Items are found, moved and merged by that id, so it must be a string. An item
 * whose id isn't one can't be found by it, and so can't be checked or opened as
 * a block of its own: its container reports the list instead.
 *
 * @param {Object} blockData
 * @param {Array<{ isObjectList?: boolean, region: string, regionPath?: string[], idField?: string }>} [childFields]
 * @returns {string[]} field names, in the block's key order
 */
export function badItemIdFields(blockData, childFields = []) {
  const bad = new Set();
  for (const [path, idField] of listRegionsOf(childFields)) {
    if (!idField) continue;
    const items = valueAtPath(blockData, path);
    if (!Array.isArray(items)) continue;
    if (items.some((item) => typeof item?.[idField] !== 'string')) {
      bad.add(path.split('/')[0]);
    }
  }
  return Object.keys(blockData || {}).filter((key) => bad.has(key));
}
