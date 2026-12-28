/**
 * TermsWidget — a page's terms, found by typing: its tags, its categories.
 *
 * For a field an adapter gives over one of its vocabularies. The CMS is asked as
 * the editor types, never for all of them: a site can have thousands. Volto's
 * own vocabulary widgets show an id until every term has been fetched, and let
 * the editor type a term the CMS does not have.
 *
 * Field options (alongside `widget: 'terms'`):
 *   - vocabulary: the name `vocabulary.get` knows it by.
 *   - choices: `[id, title]` pairs for those already chosen, so that they read
 *       as names.
 *   - type: `array` takes several; anything else takes one.
 */
import React, { useState } from 'react';
import { compose } from 'redux';
import { defineMessages, injectIntl } from 'react-intl';
import { FormFieldWrapper } from '@plone/volto/components/manage/Widgets';
import {
  customSelectStyles,
  selectTheme,
} from '@plone/volto/components/manage/Widgets/SelectStyling';
import { injectLazyLibs } from '@plone/volto/helpers/Loadable/Loadable';
import { getBridgeRpc } from '../../bridge/client';

const messages = defineMessages({
  search: { id: 'Type to search', defaultMessage: 'Type to search' },
  none: { id: 'Nothing by that name', defaultMessage: 'Nothing by that name' },
});

const TermsWidget = (props) => {
  const { id, title, value, onChange, vocabulary, choices, type, intl } = props;
  const many = type === 'array';
  const [titles, setTitles] = useState(() => new Map(choices));
  const [failure, setFailure] = useState(null);
  const Select = props.reactSelectAsync.default;

  const search = async (typed) => {
    setFailure(null);
    try {
      const { items } = await getBridgeRpc().request('vocabulary.get', {
        name: vocabulary,
        title: typed,
      });
      return items.map((item) => ({ value: item.token, label: item.title }));
    } catch (err) {
      // Said, as an empty list would read as "nothing by that name".
      setFailure(err.message);
      return [];
    }
  };

  const choose = (chosen) => {
    const terms = [chosen ?? []].flat();
    setTitles(
      (known) => new Map([...known, ...terms.map((t) => [t.value, t.label])]),
    );
    const ids = terms.map((term) => term.value);
    onChange(id, many ? ids : ids[0] ?? null);
  };

  return (
    <FormFieldWrapper {...props}>
      <Select
        inputId={`field-${id}`}
        aria-label={title}
        className="react-select-container"
        classNamePrefix="react-select"
        isMulti={many}
        isClearable
        defaultOptions
        value={[value ?? []]
          .flat()
          .map((token) => ({ value: token, label: titles.get(token) ?? token }))}
        loadOptions={search}
        onChange={choose}
        placeholder={intl.formatMessage(messages.search)}
        noOptionsMessage={() => failure ?? intl.formatMessage(messages.none)}
        styles={customSelectStyles}
        theme={selectTheme}
      />
    </FormFieldWrapper>
  );
};

export default compose(
  injectLazyLibs(['reactSelectAsync']),
  injectIntl,
)(TermsWidget);
