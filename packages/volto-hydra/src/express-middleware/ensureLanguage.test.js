import { describe, it, expect, vi } from 'vitest';
import languages from '@plone/volto/constants/Languages.cjs';
import { adminLanguage, ensureLanguage } from './ensureLanguage';

describe('adminLanguage', () => {
  it('is the language the admin is built with', () => {
    // Volto's default supportedLanguages is every language it ships a
    // catalogue for, keyed by code: an ALPHABETICAL list whose first entry is
    // Catalan. Taking the first one made every header-less request Catalan,
    // and the admin then corrected itself to the content's language a second
    // later -- a locale change on every boot, which discards the whole admin
    // tree (see customizations/volto/start-client.jsx).
    expect(adminLanguage(Object.keys(languages))).toBe('en');
  });

  it('falls back to the first supported language when English is not one', () => {
    expect(adminLanguage(['de', 'ca'])).toBe('de');
  });
});

describe('ensureLanguage', () => {
  it('names a language when the request asks for none', () => {
    const req = { headers: {} };
    const next = vi.fn();
    ensureLanguage(() => Object.keys(languages))(req, {}, next);
    expect(req.headers['accept-language']).toBe('en');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('leaves the request its own preference', () => {
    const req = { headers: { 'accept-language': 'de-DE,de;q=0.9' } };
    ensureLanguage(() => Object.keys(languages))(req, {}, () => {});
    expect(req.headers['accept-language']).toBe('de-DE,de;q=0.9');
  });
});
