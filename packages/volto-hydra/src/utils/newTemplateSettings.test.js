/**
 * What "Make template" can make, and how each is saved: the frontend's
 * `templateKinds` (its settings, sent with the rest of its config). Inka has
 * no folder or type of its own.
 */
import { describe, it, expect } from 'vitest';
import { templateKinds } from './newTemplateSettings';

describe('templateKinds', () => {
  it('takes each kind the frontend offers, with what a new one is saved as', () => {
    expect(
      templateKinds({
        templateKinds: [
          { title: 'Layout', create: { '@type': 'Layout', folder: '/fr/templates/' } },
          {
            title: 'Snippet',
            create: { '@type': 'Snippet', folder: '/fr/templates', exclude_from_nav: true },
          },
        ],
      }),
    ).toEqual([
      { title: 'Layout', type: 'Layout', folder: '/fr/templates', fields: {} },
      { title: 'Snippet', type: 'Snippet', folder: '/fr/templates', fields: { exclude_from_nav: true } },
    ]);
  });

  it('offers none when the frontend names none', () => {
    expect(templateKinds({})).toEqual([]);
    expect(templateKinds(undefined)).toEqual([]);
  });

  it('refuses a kind with no type or no folder, naming it', () => {
    expect(() =>
      templateKinds({ templateKinds: [{ title: 'Snippet', create: { folder: '/templates' } }] }),
    ).toThrow(/Snippet.*@type/);
    expect(() =>
      templateKinds({ templateKinds: [{ title: 'Snippet', create: { '@type': 'Snippet' } }] }),
    ).toThrow(/Snippet.*folder/);
    expect(() =>
      templateKinds({ templateKinds: [{ create: { '@type': 'Snippet', folder: '/t' } }] }),
    ).toThrow(/title/);
  });

  it('refuses a list that is not one', () => {
    expect(() => templateKinds({ templateKinds: { title: 'Snippet' } })).toThrow(/templateKinds/);
  });
});
