import {
  getSupportedLocales,
  negotiateLocale,
} from '@plone/volto/helpers/Locale/Locale';

/**
 * Guarantee the server can resolve a UI language without asking a CMS.
 *
 * server.jsx picks the render language from
 *   cookie || state.site.data['plone.default_language'] || accept-language
 * and in a bridge session the middle term is always absent — site info is a
 * CMS read the server cannot make. A request that also carries no
 * Accept-Language therefore left the language to the negotiator's fallback,
 * and before Volto had one, toReactIntlLang() called .includes() on
 * undefined. That throw lands in server.jsx's .catch(errorHandler), so the
 * response was an ERROR PAGE with an error status rather than the admin.
 *
 * Naming the language the admin is built with is not a fallback for CMS data:
 * it is a UI preference the CMS never owned in the first place.
 *
 * Header-less requests are not an edge case here. Health checks, curl and
 * monitors make them, and so does every Playwright context that does not ask
 * for a locale — which is the whole admin test suite.
 */
export function adminLanguage(supportedLanguages) {
  // Volto's own negotiator already knows which language to name when a
  // request names none: English, the language the UI strings are WRITTEN in,
  // and the first supported language only when English is not one of them
  // (helpers/Locale/Locale.ts, SOURCE_LANGUAGE). Asking it, rather than
  // taking supportedLanguages[0], is the difference between English and
  // Catalan -- the default list is alphabetical by code, so `ca` leads it.
  return negotiateLocale(undefined, getSupportedLocales(supportedLanguages));
}

export function ensureLanguage(supportedLanguages) {
  return function ensureLanguageMiddleware(req, res, next) {
    if (!req.headers['accept-language']) {
      req.headers['accept-language'] = adminLanguage(supportedLanguages());
    }
    next();
  };
}
