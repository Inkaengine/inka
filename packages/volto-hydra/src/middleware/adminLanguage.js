import { UPDATE } from 'react-intl-redux';
import { changeLanguageCookies } from '@plone/volto/actions/language/language';

/**
 * The editor marks their own language change with this, and nothing else does.
 */
export const EDITORS_OWN = '@@hydra/editorsOwnLanguage';

/**
 * Redux middleware: the admin's language is the EDITOR'S, not the content's.
 *
 * Volto has one app render both the public page and the edit form, so the UI
 * language had to follow the content: it was rendering that content for
 * visitors. Hydra's frontend is a separate app, and this admin is chrome. The
 * two are different audiences — the sidebar's labels and dates are read by
 * the editor, how a date reaches a visitor is the frontend's business from
 * the content's own language — so nothing about a German page implies a
 * German admin. The reason for the coupling is gone; only the mechanism was
 * left, in `changeLanguage`'s six content-driven callers:
 *
 *   middleware/api.js      ANY content response whose language differs
 *   server.jsx             the content language at SSR
 *   CreateTranslation.jsx  the language being translated INTO
 *   Add.jsx                and back again when that is cancelled
 *   MultilingualRedirector the public site's language routes
 *
 * against exactly one caller that is the editor speaking for themselves:
 * PersonalPreferences.jsx, the language field in the toolbar's own panel.
 *
 * So this drops an intl update that nobody asked for, and undoes the cookie
 * it came with. That cookie matters more than the flicker: `changeLanguage`
 * writes I18N_LANGUAGE before it returns the action, and the cookie is the
 * FIRST thing the next boot negotiates from — so one German page read left
 * the admin German for ever, a preference the editor never expressed.
 *
 * It is not gated on the bridge backend. The conflation is the same in a
 * direct-fetch admin; the bridge only made it more expensive, because there
 * the discarded subtree takes the CMS connection with it (see
 * customizations/volto/start-client.jsx).
 *
 * The locale the store already holds is the editor's: the reducer has not run
 * yet when this sees the action.
 */
const adminLanguage = (store) => (next) => (action) => {
  if (action.type !== UPDATE || action[EDITORS_OWN]) {
    return next(action);
  }
  const editors = store.getState().intl.locale;
  if (action.payload?.locale === editors) {
    return next(action);
  }
  changeLanguageCookies(editors);
  return action;
};

export default adminLanguage;
