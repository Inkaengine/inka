import { describe, it, expect } from 'vitest';
import { folderLanguageFields, languageRootOf } from './index.js';

/**
 * On a multilingual site an item's language is its language folder's.
 * plone.app.multilingual sets it on create whatever the form sends, and an edit
 * that changes it is saved as it is, leaving the item in the other language's
 * folder and in the other language's listings. So the field is shown, not
 * offered.
 */
const schema = {
  fieldsets: [
    { id: 'default', title: 'Default', fields: ['title'] },
    { id: 'categorization', title: 'Categorization', fields: ['subjects', 'language'] },
  ],
  properties: {
    title: { title: 'Title', type: 'string' },
    subjects: { title: 'Tags', type: 'array' },
    language: {
      title: 'Language',
      type: 'string',
      vocabulary: { '@id': 'plone.app.vocabularies.SupportedContentLanguages' },
    },
  },
};

describe('folderLanguageFields', () => {
  it("is the Language field on a multilingual site", () => {
    expect(folderLanguageFields(schema, true)).toEqual(['language']);
  });

  it('is nothing on a site with one language: there, an item may be given any', () => {
    expect(folderLanguageFields(schema, false)).toEqual([]);
  });

  it('is nothing for a type without a Language field', () => {
    const { language, ...properties } = schema.properties;
    expect(folderLanguageFields({ ...schema, properties }, true)).toEqual([]);
  });
});

/**
 * The language an item added at a path will have: its language root's, the
 * folder at the site root named for a language (`/de`). Read from the path,
 * because the add form doesn't load the folder it adds to.
 */
describe('languageRootOf', () => {
  const languages = ['en', 'de'];

  it("is the language root's language, however deep the folder", () => {
    expect(languageRootOf('/de', languages)).toBe('de');
    expect(languageRootOf('/de/ueber-uns/team', languages)).toBe('de');
  });

  it('is nothing outside a language root', () => {
    expect(languageRootOf('/', languages)).toBeUndefined();
    expect(languageRootOf('/assets/logo.jpg', languages)).toBeUndefined();
  });

  it('is nothing for a folder named like a language the site does not have', () => {
    expect(languageRootOf('/fr/accueil', languages)).toBeUndefined();
  });
});
