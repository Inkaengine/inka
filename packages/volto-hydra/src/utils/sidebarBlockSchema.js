/**
 * A block's schema as the sidebar draws it: the schema buildBlockPathMap
 * resolved (schema enhancer and field rules applied, so a hidden field is gone
 * or `mode: 'hidden'`), or an object-list item's own itemSchema, without the
 * container fields the block hierarchy manages. The sidebar and the toolbar's
 * button bars both read it here, so they never disagree on which fields exist.
 */
import { getResolvedSchema } from './blockPath';
import { isObjectListRegion } from '@volto-hydra/helpers/regionWidgets.js';

/**
 * Filter out container fields from schema (widget: 'blocksid_list', or an
 * object_list region). These fields display as [object Object] and should be
 * managed via the block hierarchy instead. A plain list (`subBlocks: false`)
 * stays: Volto's object-list widget edits it here.
 */
export const filterBlocksFields = (schema) => {
  if (!schema) return null;

  const containerFields = new Set();
  for (const [fieldId, fieldDef] of Object.entries(schema.properties || {})) {
    if (fieldDef?.widget === 'blocksid_list' || isObjectListRegion(fieldDef)) {
      containerFields.add(fieldId);
    }
  }

  // If no container fields, return schema as-is
  if (containerFields.size === 0) return schema;

  // Filter out container fields from fieldsets and properties
  return {
    ...schema,
    fieldsets: schema.fieldsets?.map((fieldset) => ({
      ...fieldset,
      fields: fieldset.fields?.filter((f) => !containerFields.has(f)),
    })),
    properties: Object.fromEntries(
      Object.entries(schema.properties || {}).filter(
        ([key]) => !containerFields.has(key),
      ),
    ),
  };
};

/**
 * The sidebar's schema for one block, or null: quietly for a template
 * instance, which has none, and logged for any other block the path map has
 * none for.
 */
export const sidebarBlockSchema = (blockPathMap, blockId) => {
  const pathInfo = blockPathMap?.[blockId];

  // For object_list items (like table rows/cells), use itemSchema from blockPathMap
  if (pathInfo?.isObjectListItem && pathInfo.itemSchema?.fieldsets) {
    return filterBlocksFields({
      ...pathInfo.itemSchema,
      required: pathInfo.itemSchema.required || [],
    });
  }

  // A template instance is a virtual entry that groups a template's blocks:
  // it has no fields, so no schema, and that is not a fault.
  if (pathInfo?.isTemplateInstance) return null;

  // Use cached enhanced schema from pathMap (built during buildBlockPathMap)
  const schema = getResolvedSchema(pathInfo, blockPathMap);
  if (!schema) {
    console.error(`[sidebarBlockSchema] No cached resolvedBlockSchema for '${blockId}'`);
    return null;
  }

  // Filter out blocks-type fields (container fields) for sidebar display
  return filterBlocksFields(schema);
};
