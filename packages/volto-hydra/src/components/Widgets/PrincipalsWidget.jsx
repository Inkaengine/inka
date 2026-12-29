/**
 * PrincipalsWidget — who may do what: one search for a person or a group, then
 * a tick per role for each of them.
 *
 * It draws the adapter's fields over the `principals` vocabulary, one per role,
 * as one (see `drawable` in components/Toolbar/menuEntries.js). The adapter is
 * asked as the editor types, never for everyone: a site's directory can hold
 * every member of an organisation.
 *
 * Field options (alongside `widget: 'principals'`):
 *   - roles: `[{ id, title }]`, in the order to offer them.
 *   - path: the page the question is about, as whom a CMS lets you find can
 *       depend on where you may share.
 *   - choices: `[id, title]` pairs for those already named, so that they read
 *       as names.
 *
 * The value is the ids holding each role: `{ Editor: ['staff'], Reader: [] }`.
 */
import React, { useState } from 'react';
import { compose } from 'redux';
import { defineMessages, injectIntl } from 'react-intl';
import { Checkbox } from 'semantic-ui-react';
import { FormFieldWrapper } from '@plone/volto/components/manage/Widgets';
import {
  customSelectStyles,
  selectTheme,
} from '@plone/volto/components/manage/Widgets/SelectStyling';
import { injectLazyLibs } from '@plone/volto/helpers/Loadable/Loadable';
import { getBridgeRpc } from '../../bridge/client';
import './PrincipalsWidget.css';

const messages = defineMessages({
  search: {
    id: 'Add a person or group',
    defaultMessage: 'Add a person or group',
  },
  type: {
    id: 'Type a name to search',
    defaultMessage: 'Type a name to search',
  },
  none: {
    id: 'Nobody by that name',
    defaultMessage: 'Nobody by that name',
  },
});

const PrincipalsWidget = (props) => {
  const { id, value, onChange, path, roles, choices = [], intl } = props;
  // Whoever was picked, or had a tick when the form opened, keeps their row
  // while it is open: taking the last tick off must not take the row away.
  const [rows, setRows] = useState(() => [
    ...new Set(roles.flatMap((role) => value[role.id] ?? [])),
  ]);
  const [titles, setTitles] = useState(() => new Map(choices));
  const [failure, setFailure] = useState(null);
  const Select = props.reactSelectAsync.default;

  const search = async (typed) => {
    setFailure(null);
    try {
      const { items } = await getBridgeRpc().request('vocabulary.get', {
        name: 'principals',
        title: typed,
        path,
      });
      return items
        .filter((item) => !rows.includes(item.token))
        .map((item) => ({ value: item.token, label: item.title }));
    } catch (err) {
      // Said, as an empty list would read as "nobody by that name".
      setFailure(err.message);
      return [];
    }
  };

  const add = ({ value: token, label }) => {
    setTitles((known) => new Map(known).set(token, label));
    setRows((shown) => [...shown, token]);
  };

  const give = (role, token, held) => {
    const others = (value[role] ?? []).filter((holder) => holder !== token);
    onChange(id, { ...value, [role]: held ? [...others, token] : others });
  };

  return (
    <FormFieldWrapper {...props} columns={1}>
      <div className="principals-widget">
        <span className="principals-title">{props.title}</span>
        <Select
          inputId={`field-${id}`}
          aria-label={intl.formatMessage(messages.search)}
          className="react-select-container"
          classNamePrefix="react-select"
          value={null}
          loadOptions={search}
          onChange={add}
          placeholder={intl.formatMessage(messages.search)}
          noOptionsMessage={({ inputValue }) =>
            failure ??
            intl.formatMessage(inputValue ? messages.none : messages.type)
          }
          styles={customSelectStyles}
          theme={selectTheme}
        />
        {rows.map((token) => {
          const name = titles.get(token) ?? token;
          return (
            <fieldset key={token} className="principal">
              <legend>{name}</legend>
              {roles.map((role) => (
                <Checkbox
                  key={role.id}
                  id={`principal-${token}-${role.id}`}
                  label={role.title}
                  checked={(value[role.id] ?? []).includes(token)}
                  onChange={(event, { checked }) =>
                    give(role.id, token, checked)
                  }
                />
              ))}
            </fieldset>
          );
        })}
      </div>
    </FormFieldWrapper>
  );
};

export default compose(
  injectLazyLibs(['reactSelectAsync']),
  injectIntl,
)(PrincipalsWidget);
