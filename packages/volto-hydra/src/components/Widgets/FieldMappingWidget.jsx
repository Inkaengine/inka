/**
 * FieldMappingWidget - Configure source → target field mappings
 *
 * Used by blocks that populate child blocks from external data (e.g., listing blocks).
 * Maps query result fields to target block type fields.
 *
 * Example: Map "title" from query results to "headline" field in teaser blocks.
 */
import { useEffect, useState } from 'react';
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

  // Use smart defaults for any unmapped fields, filtered values override defaults
  // Note: The schemaEnhancer (inheritSchemaFrom) handles atomic updates to formData
  // when itemType changes, so we don't need a useEffect here
  const effectiveValue = { ...smartDefaults, ...filteredValue };

  // A source is offered only the fields it can be converted into
  // (mappingConversions): a list never into a title, a date never into a link.
  const schemaFields = getBlockSchemaFields(targetType, intl, blocksConfig);
  const targetFieldOptionsFor = (sourceKey) => {
    const kind = sourceKind(sourceKey, sourceFields[sourceKey]);
    return [
      { value: '', label: '(none)' },
      ...schemaFields.filter(
        (opt) => conversionFor(kind, targetSchema?.properties?.[opt.value], opt.value) !== undefined,
      ),
    ];
  };

  // Stores the conversion the target's widget calls for (or the one the source
  // needs), always: the listing renderer has no schema to work it out.
  const handleChange = (sourceKey, targetValue) => {
    const newValue = { ...value };
    if (targetValue) {
      const kind = sourceKind(sourceKey, sourceFields[sourceKey]);
      const conversion = conversionFor(kind, targetSchema?.properties?.[targetValue], targetValue);
      newValue[sourceKey] = { field: targetValue, type: conversion };
    } else {
      delete newValue[sourceKey];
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
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Source</th>
            <th style={{ width: '30px', textAlign: 'center' }}>→</th>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Target</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(sourceFields).map(([sourceKey, sourceDef]) => (
            <tr key={sourceKey}>
              <td style={{ padding: '4px 8px', verticalAlign: 'middle' }}>
                {sourceDef.title || sourceKey}
              </td>
              <td style={{ textAlign: 'center', verticalAlign: 'middle' }}>→</td>
              <td style={{ padding: '4px 8px' }}>
                <Select
                  value={targetFieldOptionsFor(sourceKey).find(
                    (opt) => {
                      const mapping = effectiveValue?.[sourceKey];
                      const targetField = typeof mapping === 'string' ? mapping : mapping?.field;
                      return opt.value === targetField;
                    },
                  )}
                  options={targetFieldOptionsFor(sourceKey)}
                  onChange={(selected) =>
                    handleChange(sourceKey, selected?.value || '')
                  }
                  styles={customSelectStyles}
                  theme={selectTheme}
                  components={{ DropdownIndicator }}
                  classNamePrefix="react-select"
                  isClearable
                  placeholder="(none)"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </FormFieldWrapper>
  );
};

export default injectLazyLibs(['reactSelect'])(FieldMappingWidget);
