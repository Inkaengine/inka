import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * One content type's schema failing must not stop the editor saving.
 *
 * Before saving, the editor loads every content type's schema
 * (`@types/<type>`), for what a listing's mapped site columns hold. Plone
 * answers 500 for a type whose schema plone.restapi can't serialise:
 * `@types/Collection` on Plone 6.2, whose `query` is a bare
 * `zope.schema.Field`. When one type's failure failed the whole load, the
 * save never happened, and the only sign was an uncaught promise in the
 * console.
 *
 * So the types that answer are loaded, the one that doesn't is named, and it
 * is asked for again next time rather than remembered as missing.
 */

const answers = {};
const asked = [];

vi.mock('@plone/volto/helpers/Api/Api', () => ({
  default: class Api {
    get(path) {
      asked.push(path);
      const answer = answers[path];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }
  },
}));

const TYPES = [
  { '@id': 'http://site/@types/Document', id: 'Document', title: 'Page' },
  { '@id': 'http://site/@types/Collection', id: 'Collection', title: 'Collection' },
];
const DOCUMENT = { title: 'Page', properties: { title: { type: 'string' } } };
const COLLECTION = { title: 'Collection', properties: { query: { type: 'array' } } };

/** A fresh copy of the module: it keeps what it loaded for the session. */
const load = async () => (await import('./contentTypeSchemas.js')).loadContentTypeSchemas;

describe('loadContentTypeSchemas', () => {
  beforeEach(() => {
    vi.resetModules();
    asked.length = 0;
    answers['/@types'] = TYPES;
    answers['/@types/Document'] = DOCUMENT;
    answers['/@types/Collection'] = Object.assign(new Error('Internal Server Error'), {
      status: 500,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the types that answer when one type's schema fails", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loadContentTypeSchemas = await load();

    const schemas = await loadContentTypeSchemas();

    expect(schemas.Document, 'the type that answered').toEqual(DOCUMENT);
    expect(schemas, 'the type that failed is left out').not.toHaveProperty('Collection');
  });

  it('names the type whose schema failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loadContentTypeSchemas = await load();

    await loadContentTypeSchemas().catch(() => {});

    const said = [...error.mock.calls, ...warn.mock.calls].flat().map(String).join('\n');
    expect(said, 'reported, so the failure is not silent').toMatch(/Collection/);
  });

  it('asks for a failed type again next time, and keeps it once it answers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loadContentTypeSchemas = await load();

    await loadContentTypeSchemas().catch(() => {});
    answers['/@types/Collection'] = COLLECTION;
    const schemas = await loadContentTypeSchemas();

    expect(
      asked.filter((path) => path === '/@types/Collection'),
      'the failed type is asked for again',
    ).toHaveLength(2);
    expect(schemas.Collection).toEqual(COLLECTION);
    expect(schemas.Document).toEqual(DOCUMENT);
  });
});
