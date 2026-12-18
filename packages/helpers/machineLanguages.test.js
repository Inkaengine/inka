import { describe, it, expect } from 'vitest';
import { machineLanguagesOf } from './index.js';

/**
 * The languages a site machine-translates, as collective.blockpagetranslator
 * adds them to plone.restapi's `@site`. An editor creates a translation only
 * in the others.
 */
describe('machineLanguagesOf', () => {
  it("is the site's machine languages", () => {
    expect(
      machineLanguagesOf({ 'collective.blockpagetranslator.machine_languages': ['fr'] }),
    ).toEqual(['fr']);
  });

  it('is none on a site without the package', () => {
    expect(machineLanguagesOf({ 'plone.default_language': 'en' })).toEqual([]);
    expect(machineLanguagesOf(undefined)).toEqual([]);
  });
});
