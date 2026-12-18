import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import supportedLanguages from './supportedLanguages';

/**
 * The invariant: the admin offers an interface language only if it ships the
 * words for it. Widening the list without adding a catalogue, or adding a
 * catalogue without widening the list, both break this.
 */
describe('the interface languages the admin offers', () => {
  const shippedCatalogues = fs
    .readdirSync(path.join(process.cwd(), 'locales'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.basename(name, '.json'))
    .sort();

  it('is exactly the set of catalogues the admin ships', () => {
    expect([...supportedLanguages].sort()).toEqual(shippedCatalogues);
  });

  it('includes English, which every message falls back to', () => {
    expect(supportedLanguages).toContain('en');
  });
});
