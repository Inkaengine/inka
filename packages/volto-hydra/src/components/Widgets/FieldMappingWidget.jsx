/**
 * FieldMappingWidget — where each of an item's fields comes from.
 *
 * Used by blocks that populate child blocks from queried data (a listing, a
 * feed). One row per field of the ITEM type, each offering the result fields
 * that can fill it: "the card's Date comes from Published".
 *
 * Asked the other way round — a row per SOURCE, which is what this was until
 * 2026-12 — it asks a question per field a result CARRIES. With the catalog's
 * metadata columns in the vocabulary that is forty-odd rows, nearly all of them
 * "(none)", and the first thing an author meets in a listing's sidebar. The
 * author's question is the item's: they have a card with a date on it and want
 * to know where the date comes from.
 *
 * What is STORED is unchanged, and still source-keyed —
 * `{ effective: { field: 'date', type: 'string' } }` — because that is what the
 * listing renderer reads. This is the question turned around, not a new format,
 * so there is no migration and no frontend change.
 */
import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useIntl } from 'react-intl';
import config from '@plone/volto/registry';
import FormFieldWrapper from '@plone/volto/components/manage/Widgets/FormFieldWrapper';
import {
  customSelectStyles,
  DropdownIndicator,
  selectTheme,
} from '@plone/volto/components/manage/Widgets/SelectStyling';
import { injectLazyLibs } from '@plone/volto/helpers/Loadable/Loadable';
import {
  getBlockTypeSchema,
  computeSmartDefaults,
  findTypeField,
  getMappingTarget,
} from '../../utils/blockSync';
import { useHydraSchemaContext } from '../../context/HydraSchemaContext';
import { getBlockById } from '../../utils/blockPath';
import { mergeVocabularySources } from '../../utils/fieldMappingSources';
import { loadContentTypeSchemas } from '../../utils/contentTypeSchemas';
import { conversionFor, sourceKind } from '@volto-hydra/helpers/mappingConversions.js';

/**
 * Get schema fields for a block type as options for a select
 */
const getBlockSchemaFields = (blockType, intl, blocksConfig) => {
  const schema = getBlockTypeSchema(blockType, intl, blocksConfig);
  if (!schema?.properties) return [];

  return Object.entries(schema.properties).map(([fieldName, fieldDef]) => ({
    value: fieldName,
    label: fieldDef.title || fieldName,
  }));
};

const FieldMappingWidget = (props) => {
  const {
    id,
    value = {},       // { sourceField: targetField, ... }
    onChange,
    sourceFields: declaredSources, // { fieldName: { title, type }, ... }
    // A vocabulary of further sources: plone.app.vocabularies.MetadataFields
    // offers every metadata column the site's catalog holds, so a site's own
    // fields can be mapped without the frontend naming them.
    vocabulary,
    block,            // Block UID (passed by InlineForm)
    reactSelect,
  } = props;

  // The vocabulary's terms, fetched the way VocabularySelectWidget does (the
  // token as a header). A failure is shown, not swallowed: the widget would
  // otherwise offer fewer sources with nothing to say why.
  const vocabularyName = vocabulary?.['@id'];
  const token = useSelector((state) => state.userSession?.token);
  const [terms, setTerms] = useState([]);
  const [vocabularyError, setVocabularyError] = useState(null);
  useEffect(() => {
    if (!vocabularyName) return undefined;
    let cancelled = false;
    const apiPath = config.settings?.apiPath || '';
    const url = `${apiPath}/@vocabularies/${vocabularyName}?b_size=1000`;
    fetch(url, {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
      .then((res) => {
        if (!res.ok) throw new Error(`${vocabularyName} answered ${res.status}`);
        return res.json();
      })
      .then((body) => {
        if (!cancelled) setTerms(body?.items || []);
      })
      .catch((error) => {
        if (!cancelled) setVocabularyError(String(error.message || error));
      });
    return () => {
      cancelled = true;
    };
  }, [vocabularyName, token]);
  // What each column holds comes from its field on the site's content types
  // (columnKind): until they are in, no column is offered rather than one
  // offered as the wrong kind.
  const [contentTypes, setContentTypes] = useState(null);
  useEffect(() => {
    if (!vocabularyName) return undefined;
    let cancelled = false;
    loadContentTypeSchemas()
      .then((types) => {
        if (!cancelled) setContentTypes(types);
      })
      .catch((error) => {
        if (!cancelled) setVocabularyError(String(error.message || error));
      });
    return () => {
      cancelled = true;
    };
  }, [vocabularyName]);

  // Get block data from HydraSchemaContext (InlineForm doesn't pass formData)
  const hydraCtx = useHydraSchemaContext();
  const sourceFields = contentTypes
    ? mergeVocabularySources(declaredSources, terms, {
        contentTypes,
        pageType: hydraCtx?.formData?.['@type'],
      })
    : declaredSources;
  const blockData = (() => {
    if (!hydraCtx || !block) return null;
    // Check liveBlockDataRef first for fresh form data
    if (hydraCtx.liveBlockDataRef?.current?.[block]) {
      return hydraCtx.liveBlockDataRef.current[block];
    }
    // Fall back to page-level formData
    return getBlockById(hydraCtx.formData, hydraCtx.blockPathMap, block);
  })();

  const intl = useIntl();
  const Select = reactSelect.default;

  // Resolve typeField via the standard lookup (recipe → schema walk → legacy)
  const blockType = blockData?.['@type'];
  const itemTypeField = findTypeField(
    config.blocks.blocksConfig[blockType],
    intl,
  );
  const targetType = blockData?.[itemTypeField];

  // Get target schema and compute smart defaults
  const blocksConfig = config.blocks.blocksConfig;
  const targetSchema = getBlockTypeSchema(targetType, intl, blocksConfig);
  const childFieldMappings = blocksConfig[targetType]?.fieldMappings;
  const smartDefaults = sourceFields && targetSchema
    ? computeSmartDefaults(sourceFields, targetSchema, childFieldMappings)
    : {};

  // Filter out any saved mappings that reference fields not in the current target type
  // Handle both legacy format (string) and new format ({ field, type })
  const validTargetFields = new Set(Object.keys(targetSchema?.properties || {}));
  const filteredValue = Object.fromEntries(
    Object.entries(value || {}).filter(([, mapping]) => {
      const targetField = typeof mapping === 'string' ? mapping : mapping?.field;
      return validTargetFields.has(targetField);
    })
  );

  // Smart defaults are for a mapping NOBODY has configured. Once anything is
  // stored, the stored mapping is the mapping: merging the two
  // (`{ ...smartDefaults, ...filteredValue }`) means clearing a row that came
  // from a default cannot stick — the default is still a key, so the row springs
  // back on the next render. The schemaEnhancer (inheritSchemaFrom) is what
  // recomputes defaults when the item type changes.
  const effectiveValue = Object.keys(filteredValue).length
    ? filteredValue
    : smartDefaults;

  // One row per field of the item type, each offering the sources that can be
  // converted into it (mappingConversions): a list never into a title, a date
  // never into a link.
  const schemaFields = getBlockSchemaFields(targetType, intl, blocksConfig);
  const sourceOptionsFor = (targetField) => {
    const targetDef = targetSchema?.properties?.[targetField];
    return Object.entries(sourceFields)
      .filter(
        ([sourceKey, sourceDef]) =>
          // The field NAME is part of the question, not only its definition: an
          // image field's stored shape depends on whether the server resolves
          // that name (mappingConversions).
          conversionFor(sourceKind(sourceKey, sourceDef), targetDef, targetField) !== undefined,
      )
      .map(([sourceKey, sourceDef]) => ({
        value: sourceKey,
        label: sourceDef.title || sourceKey,
      }));
  };
  const rows = schemaFields
    .map((field) => ({ ...field, sources: sourceOptionsFor(field.value) }))
    // A field no source can be converted into is not a question: it has no
    // answer but "(none)". This is what keeps the table the length of the item
    // rather than the length of the catalog.
    .filter((row) => row.sources.length > 0);

  // target -> source, read off the stored mapping, which is source-keyed. If
  // two sources name the same target the first in source order wins: turning
  // the table around shows what is stored, it never rewrites it.
  const sourceForTarget = {};
  for (const sourceKey of Object.keys(sourceFields)) {
    const target = getMappingTarget(effectiveValue[sourceKey]);
    if (target && !(target in sourceForTarget)) sourceForTarget[target] = sourceKey;
  }

  // Stores the conversion the target's widget calls for (or the one the source
  // needs), always: the listing renderer has no schema to work it out.
  //
  // Built from the EFFECTIVE mapping, not from `value`: the rows the author is
  // looking at may be smart defaults the enhancer has not written to the block
  // yet, and rebuilding from `value` alone would drop every one of them on the
  // first edit. A field takes ONE source, so any other source already pointing
  // at this field goes.
  const handleChange = (targetField, sourceKey) => {
    const newValue = Object.fromEntries(
      Object.entries(effectiveValue).filter(
        ([, mapping]) => getMappingTarget(mapping) !== targetField,
      ),
    );
    if (sourceKey) {
      const kind = sourceKind(sourceKey, sourceFields[sourceKey]);
      newValue[sourceKey] = {
        field: targetField,
        type: conversionFor(kind, targetSchema?.properties?.[targetField], targetField),
      };
    }
    onChange(id, newValue);
  };

  if (!sourceFields || Object.keys(sourceFields).length === 0) {
    return (
      <FormFieldWrapper {...props} columns={1}>
        <p className="help">No source fields defined.</p>
      </FormFieldWrapper>
    );
  }

  if (!targetType) {
    return (
      <FormFieldWrapper {...props} columns={1}>
        <p className="help">Select a block type first to configure field mappings.</p>
      </FormFieldWrapper>
    );
  }

  return (
    <FormFieldWrapper {...props} columns={1}>
      {vocabularyError ? (
        <p className="help error">
          The site's own fields could not be loaded ({vocabularyError}); only the
          declared sources are offered.
        </p>
      ) : null}
      <table className="field-mapping-table" style={{ width: '100%' }}>
        <thead>
          <tr>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Field</th>
            <th style={{ width: '30px', textAlign: 'center' }}>←</th>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Comes from</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const options = [{ value: '', label: '(none)' }, ...row.sources];
            const selected = sourceForTarget[row.value] || '';
            return (
              <tr key={row.value}>
                <td style={{ padding: '4px 8px', verticalAlign: 'middle' }}>
                  {row.label}
                </td>
                <td style={{ textAlign: 'center', verticalAlign: 'middle' }}>
                  ←
                </td>
                <td style={{ padding: '4px 8px' }}>
                  <Select
                    aria-label={row.label}
                    value={options.find((opt) => opt.value === selected)}
                    options={options}
                    onChange={(option) => handleChange(row.value, option?.value || '')}
                    styles={customSelectStyles}
                    theme={selectTheme}
                    components={{ DropdownIndicator }}
                    classNamePrefix="react-select"
                    isClearable
                    placeholder="(none)"
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </FormFieldWrapper>
  );
};

export { FieldMappingWidget };
export default injectLazyLibs(['reactSelect'])(FieldMappingWidget);
