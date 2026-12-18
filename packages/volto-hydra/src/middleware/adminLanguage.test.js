import Cookies from 'universal-cookie';
import config from '@plone/volto/registry';
import { UPDATE } from 'react-intl-redux';
import { changeLanguage } from '@plone/volto/actions/language/language';
import adminLanguage, { EDITORS_OWN } from './adminLanguage';
import { setAdminLanguage } from '../actions';

/** The store as the middleware sees it: the reducer has not run yet, so
 *  intl.locale is still the language the editor is reading. */
const storeOn = (locale) => ({ getState: () => ({ intl: { locale } }) });

const run = (action, locale = 'en') => {
  const next = vi.fn((a) => a);
  adminLanguage(storeOn(locale))(next)(action);
  return next;
};

const cookie = () => new Cookies().get('I18N_LANGUAGE');

beforeEach(() => {
  // Volto's own default, which getCookieOptions turns into the cookie's
  // Expires. The bare test registry has no settings of its own.
  config.settings.cookieExpires = 15552000;
  document.cookie = 'I18N_LANGUAGE=en; path=/';
});

describe('adminLanguage middleware', () => {
  // What core's middleware/api.js dispatches when a content response's
  // language differs from the store's: the editor opens a German page and
  // the whole admin turns German. Built per test, because building it is
  // what writes the cookie.
  const fromContent = () => changeLanguage('de', {});

  it('keeps the admin in the language the editor is reading', () => {
    expect(run(fromContent()).mock.calls).toHaveLength(0);
  });

  it('puts back the cookie that the content switch overwrote', () => {
    // changeLanguage writes I18N_LANGUAGE before it returns the action, so by
    // now the cookie already says `de`. Left there, it is the top of the
    // negotiation chain and the admin boots German for ever after -- a
    // preference the editor never expressed.
    const action = fromContent();
    expect(cookie()).toBe('de');
    run(action);
    expect(cookie()).toBe('en');
  });

  it("lets the editor's own choice through, and leaves its cookie alone", () => {
    const chosen = { ...changeLanguage('de', {}), [EDITORS_OWN]: true };
    const next = run(chosen);
    expect(next.mock.calls[0][0]).toBe(chosen);
    expect(cookie()).toBe('de');
  });

  it('leaves every other action alone', () => {
    const action = { type: 'GET_CONTENT_SUCCESS' };
    expect(run(action).mock.calls[0][0]).toBe(action);
  });

  it('passes an update on when it changes nothing (same language)', () => {
    // Not a switch at all: react-intl-redux replaying the locale it already
    // has. Dropping it would be busywork, and the cookie already agrees.
    expect(run(changeLanguage('en', {})).mock.calls).toHaveLength(1);
  });
});

describe('setAdminLanguage', () => {
  // The action PersonalPreferences dispatches: the toolbar panel's language
  // field is the one place in the admin where this is the editor's own say.
  it('reaches the reducer, with the language it names', () => {
    const next = run(setAdminLanguage('de', { Save: 'Speichern' }), 'en');
    expect(next.mock.calls).toHaveLength(1);
    expect(next.mock.calls[0][0].payload).toEqual({
      locale: 'de',
      messages: { Save: 'Speichern' },
    });
  });

  it('keeps the cookie, so the next boot opens in the chosen language', () => {
    run(setAdminLanguage('de', {}), 'en');
    expect(cookie()).toBe('de');
  });
});

describe('UPDATE', () => {
  it("is the action react-intl-redux's reducer listens for", () => {
    expect(UPDATE).toBe('@@intl/UPDATE');
  });
});
