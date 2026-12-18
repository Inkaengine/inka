/**
 * ReadOnlyForm — renders a Volto schema's fields as static, read-only values
 * (label + text) instead of editable widgets.
 *
 * Used wherever the sidebar shows a form that must NOT be editable — the locked
 * template settings, and a read-only (fixed/readonly) template block's own
 * settings. This is deliberately NOT a per-widget "view mode": Volto's Field only
 * supports hidden vs. normal, and most widgets only support `disabled` (a greyed
 * input). Rather than shadow every widget, this ONE component formats a value by
 * looking at its field schema (type / widget / choices) and renders it as text —
 * covering the common field types, with a plain-text fallback for anything else
 * so a value is never rendered as an editable control.
 *
 * The `.field-wrapper-<id>` / `.field` class names mirror Volto's FormFieldWrapper
 * so styling and existing selectors keep working.
 */
import React from 'react';
import PropTypes from 'prop-types';
import { slateNodesText } from '@volto-hydra/helpers';
import { flattenToAppURL } from '@plone/volto/helpers/Url/Url';
import FormFieldWrapper from '@plone/volto/components/manage/Widgets/FormFieldWrapper';
import { Input } from 'semantic-ui-react';

const EMPTY = '—';

/**
 * Format a single field's value as a read-only string, using its schema to pick
 * the right representation (choice label, yes/no, linked title, slate text, …).
 */
export function formatReadOnlyValue(fieldSchema = {}, value) {
  if (value === null || value === undefined || value === '') return EMPTY;

  // choices/select → the human label for the stored value, not the raw value
  if (Array.isArray(fieldSchema.choices)) {
    const match = fieldSchema.choices.find(([v]) => v === value);
    if (match) return match[1] ?? String(value);
  }

  // boolean → Yes / No
  if (fieldSchema.type === 'boolean' || typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }

  // object_browser (link / folder / image) → the linked item's title or @id
  if (fieldSchema.widget === 'object_browser') {
    const items = Array.isArray(value) ? value : [value];
    const labels = items
      .map((it) => (typeof it === 'string' ? it : it?.title || it?.['@id'] || ''))
      .filter(Boolean);
    return labels.length ? labels.join(', ') : EMPTY;
  }

  if (Array.isArray(value)) {
    // Slate value (array of nodes) → its plain text
    if (
      value.length &&
      typeof value[0] === 'object' &&
      value[0] !== null &&
      ('children' in value[0] || 'type' in value[0])
    ) {
      return slateNodesText(value) || EMPTY;
    }
    // A plain list of scalars/objects
    const parts = value
      .map((v) =>
        isTerm(v) ? termLabel(v) : v && typeof v === 'object' ? JSON.stringify(v) : String(v),
      )
      .filter((s) => s !== '');
    return parts.length ? parts.join(', ') : EMPTY;
  }

  if (isTerm(value)) return termLabel(value);
  if (isStoredFile(value)) return fileLabel(value);
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function isEmpty(value) {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);
}

// A choice from a named vocabulary, as plone.restapi serves it: `{ token, title }`.
function isTerm(value) {
  return !!value && typeof value === 'object' && 'token' in value;
}

function termLabel(term) {
  return term.title || String(term.token);
}

// A file or image as plone.restapi serves it: `{ filename, content-type, size,
// download }`, an image with its sizes and scales too.
function isStoredFile(value) {
  return !!value && typeof value === 'object' && typeof value.filename === 'string';
}

function fileLabel(file) {
  return typeof file.size === 'number' ? `${file.filename} (${fileSize(file.size)})` : file.filename;
}

function fileSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit ? Number(size.toFixed(1)) : size} ${units[unit]}`;
}

// Container fields: a region's blocks are listed in a sidebar section of their
// own (ChildBlocksWidget), and the editable form draws `blocks_layout` with a
// hidden widget (index.js), so none of them is a setting to show.
const CONTAINER_WIDGETS = new Set(['blocks_layout', 'blocksid_list', 'object_list']);

/** Collect the field ids from a schema's fieldsets, skipping container fields. */
function collectFieldIds(schema) {
  const ids = [];
  for (const fieldset of schema.fieldsets || []) {
    for (const id of fieldset.fields || []) {
      const def = schema.properties?.[id];
      if (!def) continue;
      if (CONTAINER_WIDGETS.has(def.widget)) continue;
      ids.push(id);
    }
  }
  return ids;
}

/**
 * ONE field, as label + text.
 *
 * Both callers are the same idea at different scale: a whole form that may be
 * read but not changed (a locked template, a compared language), and a single
 * field in an otherwise editable form that has its value from somewhere else
 * (a language-independent field on a translation). The shadowed Form renders
 * this for a field whose schema says `readOnly`, the same flag a locked block
 * carries.
 */
export function ReadOnlyField({ id, schema = {}, value }) {
  const languageIndependent =
    schema.multilingual_options?.language_independent;
  return (
    <div
      className={[
        `field-wrapper-${id}`,
        'field',
        'readonly-field',
        // Same name Volto uses, so its icon/label styling still applies — but
        // here the field is genuinely not editable, not faded with
        // `pointer-events: none`.
        languageIndependent ? 'language-independent-field' : null,
      ]
        .filter(Boolean)
        .join(' ')}
      // Compact: label + value on ONE line (no help/description text in read-only).
      style={{ display: 'flex', gap: '8px', alignItems: 'baseline', padding: '4px 0', margin: 0 }}
    >
      <label
        className="readonly-field-label"
        style={{ fontSize: '0.85em', color: '#878f93', flexShrink: 0 }}
      >
        {schema.title || id}
      </label>
      <div
        className="readonly-field-value"
        style={{ flex: 1, textAlign: 'right', wordBreak: 'break-word' }}
      >
        <ReadOnlyValue schema={schema} value={value} />
      </div>
    </div>
  );
}

// The value as text; a stored file as a link to it.
function ReadOnlyValue({ schema, value }) {
  const text = formatReadOnlyValue(schema, value);
  return isStoredFile(value) && value.download ? (
    <a href={flattenToAppURL(value.download)} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  ) : (
    text
  );
}

/**
 * ONE field in an otherwise editable form (the add form, a page's fields in
 * the sidebar), read only, in Volto's own widgets' markup so it looks and
 * lines up as the fields around it do: a value as TextWidget draws it, its
 * input read only; a stored file as FileWidget names one it already has
 * (`field-file-name`), linked.
 *
 * Its `multilingual_options` are not passed on: Volto would add its
 * language-independent icon, whose title says a value entered here overwrites
 * the other translations', and nothing can be entered here. The class that
 * says the field is shared is kept.
 *
 * @param {Object} props - the field's schema, as the form passes it to a
 *   widget, with its `id`, `fieldSet` and `value`
 */
export function ReadOnlyFormField({ multilingual_options, value, ...field }) {
  const file = isStoredFile(value);
  return (
    <FormFieldWrapper
      {...field}
      noForInFieldLabel={file}
      className={[
        file ? null : 'text',
        'readonly-field',
        multilingual_options?.language_independent ? 'language-independent-field' : null,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {file ? (
        <div className="field-file-name readonly-field-value">
          <ReadOnlyValue schema={field} value={value} />
        </div>
      ) : (
        <Input
          id={`field-${field.id}`}
          name={field.id}
          className="readonly-field-value"
          value={isEmpty(value) ? '' : formatReadOnlyValue(field, value)}
          readOnly
        />
      )}
    </FormFieldWrapper>
  );
}

ReadOnlyFormField.propTypes = {
  id: PropTypes.string.isRequired,
  value: PropTypes.any,
};

ReadOnlyField.propTypes = {
  id: PropTypes.string.isRequired,
  schema: PropTypes.object,
  value: PropTypes.any,
};

export function ReadOnlyForm({ schema, formData, title }) {
  if (!schema) return null;
  const fieldIds = collectFieldIds(schema);
  return (
    <div className="readonly-form">
      {(title || schema.title) && (
        <h2 className="readonly-form-title">{title || schema.title}</h2>
      )}
      {fieldIds.map((id) => (
        <ReadOnlyField
          key={id}
          id={id}
          schema={schema.properties[id]}
          value={formData?.[id]}
        />
      ))}
    </div>
  );
}

ReadOnlyForm.propTypes = {
  schema: PropTypes.object,
  formData: PropTypes.object,
  title: PropTypes.string,
};

export default ReadOnlyForm;
