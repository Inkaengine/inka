/**
 * HYDRA: forked for TWO things, both about the one language choice that is
 * the editor's own to make.
 *
 * 1. The language field in the toolbar's own panel is the ONLY place in the
 *    admin where a language change is a preference rather than a side effect
 *    of reading content, so it is the only one allowed to move the admin's
 *    language. It says so by dispatching a marked action, which the store
 *    middleware lets through; every other `changeLanguage` in Volto is
 *    dropped there (see middleware/adminLanguage.js, which explains why).
 *
 * 2. The choices are the languages this admin ships the words for, not every
 *    language Volto knows a name for. Upstream offers all of them and then
 *    declines the ones `supportedLanguages` omits — with the "Saved" toast
 *    outside that guard, so the editor is told their choice took while
 *    nothing moved (see ../../../../../supportedLanguages.js).
 *
 * Nothing else about this component differs from upstream's. If that stops
 * being true, say so here.
 */
import PropTypes from 'prop-types';
import { useDispatch } from 'react-redux';
import map from 'lodash/map';
import keys from 'lodash/keys';
import filter from 'lodash/filter';
import { defineMessages, useIntl } from 'react-intl';
import { toast } from 'react-toastify';
import { compose } from 'redux';
import { withCookies } from 'react-cookie';

import Toast from '@plone/volto/components/manage/Toast/Toast';
import { Form } from '@plone/volto/components/manage/Form';
import languages from '@plone/volto/constants/Languages.cjs';
import { setAdminLanguage } from '../../../../../actions';
import { toGettextLang } from '@plone/volto/helpers/Utils/Utils';
import config from '@plone/volto/registry';

const messages = defineMessages({
  personalPreferences: {
    id: 'Personal Preferences',
    defaultMessage: 'Personal Preferences',
  },
  default: {
    id: 'Default',
    defaultMessage: 'Default',
  },
  language: {
    id: 'Language',
    defaultMessage: 'Language',
  },
  languageDescription: {
    id: 'Your preferred language',
    defaultMessage: 'Your preferred language',
  },
  saved: {
    id: 'Changes saved',
    defaultMessage: 'Changes saved',
  },
  back: {
    id: 'Back',
    defaultMessage: 'Back',
  },
  success: {
    id: 'Success',
    defaultMessage: 'Success',
  },
});

const PersonalPreferences = (props) => {
  const intl = useIntl();
  const dispatch = useDispatch();
  const { closeMenu } = props;
  const onSubmit = (data) => {
    let language = data.language || 'en';
    if (config.settings.supportedLanguages.includes(language)) {
      const langFileName = toGettextLang(language);
      import(/* @vite-ignore */ '@root/../locales/' + langFileName + '.json')
        .then((locale) => {
          dispatch(setAdminLanguage(language, locale.default));
        })
        .catch(() => {
          // If locale file doesn't exist, still switch language with empty locale
          dispatch(setAdminLanguage(language, {}));
        });
    }
    toast.success(<Toast success title={intl.formatMessage(messages.saved)} />);
    closeMenu();
  };

  const onCancel = () => {
    closeMenu();
  };
  const { cookies } = props;
  return (
    <Form
      formData={{ language: cookies.get('I18N_LANGUAGE') || '' }}
      schema={{
        fieldsets: [
          {
            id: 'default',
            title: intl.formatMessage(messages.default),
            fields: ['language'],
          },
        ],
        properties: {
          language: {
            description: intl.formatMessage(messages.languageDescription),
            title: intl.formatMessage(messages.language),
            type: 'string',
            choices: map(
              filter(keys(languages), (lang) =>
                config.settings.supportedLanguages.includes(lang),
              ),
              (lang) => [lang, languages[lang]],
            ),
          },
        },
        required: [],
      }}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />
  );
};

PersonalPreferences.propTypes = {
  closeMenu: PropTypes.func.isRequired,
};
export default compose(withCookies)(PersonalPreferences);
