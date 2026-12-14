import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';
import { mintToken } from './mock-tokens.js';

/**
 * The multilingual API, as plone.app.multilingual serves it.
 *
 * Language root folders at the site root, each item carrying its language and
 * the translations linked to it. The admin's Manage Translations and Create
 * Translation views are Volto's own — they work against this shape or not at
 * all, so the mock reproduces it rather than an easier one:
 *
 *   GET  /en/about/@translations                      what it is linked to
 *   POST /en/about/@translations {id}                 link an existing page
 *   DEL  /en/about/@translations {language}           unlink one
 *   GET  /en/x/@translation-locator?target_language=de  where a translation goes
 *   POST /de {translation_of, language}               create one, already linked
 *
 * The site advertises `features.multilingual` per SESSION (the mock keys state
 * by auth token). A site-wide flag would turn Volto's `/` redirect, its extra
 * `translations` expander and its toolbar entry on for every other spec in the
 * suite, and parallel workers would race each other through one global.
 */

let server;
let baseUrl;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

const json = async (path, options = {}) => {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};

const asMultilingual = async (token) => {
  const { status } = await json('/@mock-site-features', {
    method: 'POST',
    token,
    body: { multilingual: true, languages: ['en', 'de'] },
  });
  assert.equal(status, 200);
};

describe('language root folders', () => {
  it('serves one folder per language at the site root', async () => {
    for (const [lang, title] of [['en', 'English'], ['de', 'Deutsch']]) {
      const { status, data } = await json(`/${lang}`);
      assert.equal(status, 200, `/${lang} must exist`);
      assert.equal(data.is_folderish, true, `/${lang} is a folder`);
      assert.equal(data.language.token, lang);
      assert.equal(data.title, title);
    }
  });

  it('gives a page its language as Plone does, a token and a title', async () => {
    const { data } = await json('/en/about');
    assert.equal(data.language.token, 'en');
    assert.equal(typeof data.language.title, 'string');
  });
});

describe('@translations', () => {
  it('lists what a page is linked to, both ways', async () => {
    const en = await json('/en/about/@translations');
    assert.equal(en.status, 200);
    assert.deepEqual(
      en.data.items.map((i) => i.language),
      ['de'],
    );
    assert.ok(en.data.items[0]['@id'].endsWith('/de/ueber-uns'));

    const de = await json('/de/ueber-uns/@translations');
    assert.deepEqual(
      de.data.items.map((i) => i.language),
      ['en'],
    );
  });

  it('expands onto the content, which is where Volto reads it', async () => {
    const { data } = await json('/en/about?expand=translations');
    const items = data['@components'].translations.items;
    assert.equal(items.length, 1);
    assert.equal(items[0].language, 'de');
  });

  it('links and unlinks a page, in this session only', async () => {
    const token = 'link-test-token';
    await asMultilingual(token);

    const linked = await json('/en/services/@translations', {
      method: 'POST',
      token,
      body: { id: '/de/angebote' },
    });
    assert.equal(linked.status, 201);

    const after = await json('/en/services/@translations', { token });
    assert.deepEqual(
      after.data.items.map((i) => i.language),
      ['de'],
    );

    // Another session never saw the link.
    const elsewhere = await json('/en/services/@translations', {
      token: 'other-token',
    });
    assert.deepEqual(elsewhere.data.items, []);

    const unlinked = await json('/en/services/@translations', {
      method: 'DELETE',
      token,
      body: { language: 'de' },
    });
    assert.equal(unlinked.status, 204);
    const gone = await json('/en/services/@translations', { token });
    assert.deepEqual(gone.data.items, []);
  });
});

describe('@translation-locator', () => {
  it('names the folder a translation belongs in', async () => {
    const { status, data } = await json(
      '/en/services/@translation-locator?target_language=de',
    );
    assert.equal(status, 200);
    assert.ok(
      data['@id'].endsWith('/de'),
      `expected the German root folder, got ${data['@id']}`,
    );
  });

  it('answers 503 when no target language is given, as Plone does', async () => {
    // plone.restapi reads request.form["target_language"]; the KeyError
    // reaches Zope, which answers 503 (checked on Plone 6.2).
    const { status, data } = await json('/en/services/@translation-locator');
    assert.equal(status, 503);
    assert.equal(data?.type, 'KeyError');
    assert.equal(data?.message, "'target_language'");
  });
});

describe('creating a translation', () => {
  it('creates the page already linked to its original', async () => {
    const token = 'create-test-token';
    await asMultilingual(token);

    const { data: original } = await json('/en/services', { token });
    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        id: 'dienstleistungen-neu',
        title: 'Dienstleistungen',
        translation_of: original.UID,
        language: 'de',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.language.token, 'de');

    const back = await json('/en/services/@translations', { token });
    assert.deepEqual(
      back.data.items.map((i) => i.language),
      ['de'],
    );
    assert.ok(back.data.items[0]['@id'].endsWith('/de/dienstleistungen-neu'));
  });

  it("accepts the original's PATH, which is what Volto sends", async () => {
    // Volto's add form passes flattenToAppURL(content['@id']) as
    // translation_of, a path — while plone.app.multilingual's own examples use
    // a UID. A mock that took only the UID accepted nothing the real client
    // sends, and the page saved unlinked.
    const token = 'create-by-path-token';
    await asMultilingual(token);

    // /en/services, not /en/about: that one has a German translation already,
    // and Plone refuses a second.
    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        title: 'Über alles',
        translation_of: '/en/services',
        language: 'de',
      },
    });
    assert.equal(created.status, 201);

    const back = await json('/en/services/@translations', { token });
    assert.ok(
      back.data.items.some((i) => i['@id'].endsWith('/de/uber-alles')),
      'the new German page joined the English page\'s translation group',
    );
  });

  it('keeps the fields it was sent, not just the ones it expected', async () => {
    // A language-independent field is carried over by the add form rather than
    // typed again, so nothing in the UI would notice the create silently
    // dropping it: the form showed the inherited tags, the POST carried them,
    // and reading the page back said there were none. Plone stores whatever the
    // type's schema has, and so does this.
    // A MINTED token, not just a session string: these read back the page they
    // created, and a new page is private (simple_publication_workflow's
    // initial state), so the reader has to be someone. An arbitrary token
    // isolates a session but authenticates nobody, and Plone refuses an
    // anonymous reader a private page.
    const token = mintToken('admin');
    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        title: 'Dienstleistungen',
        subjects: ['design', 'build'],
      },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.data.subjects, ['design', 'build']);

    // Read back where it was created: the id is the one Plone chose, made
    // unique if another test in this session took it first.
    const back = await json(new URL(created.data['@id']).pathname, { token });
    assert.deepEqual(
      back.data.subjects,
      ['design', 'build'],
      'the field survived the round trip, not just the create response',
    );
  });

  it('ignores what the server computes, however the client sent it', async () => {
    // Keeping the posted fields must not mean keeping ALL of them. Volto's add
    // form carries `parent` in its form data, and on a translation that parent
    // is the page being translated FROM — so storing it put the German page's
    // parent at /en/services, which is where breadcrumbs, navigation and the
    // navroot all read from.
    // A MINTED token, not just a session string: these read back the page they
    // created, and a new page is private (simple_publication_workflow's
    // initial state), so the reader has to be someone. An arbitrary token
    // isolates a session but authenticates nobody, and Plone refuses an
    // anonymous reader a private page.
    const token = mintToken('admin');
    await asMultilingual(token);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        title: 'Dienstleistungen',
        translation_of: '/en/services',
        language: 'de',
        parent: { '@id': '/en/services' },
      },
    });
    assert.equal(created.status, 201);
    assert.ok(
      !created.data.parent['@id'].includes('/en/'),
      `the parent is not the page it was translated from, got ${created.data.parent['@id']}`,
    );

    const back = await json(pathOf(created.data['@id']), { token });
    assert.ok(
      !back.data.parent['@id'].includes('/en/'),
      `and still is not on the way back, got ${back.data.parent['@id']}`,
    );
  });

  it('derives the id from the title, as Plone does when none is sent', async () => {
    const token = 'id-from-title-token';
    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Grüße und Küsse' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.id, 'grusse-und-kusse');
  });
});

describe('a language is a tree of its own', () => {
  it('roots navigation at the language folder, not the site', async () => {
    // plone.app.multilingual gives each language root folder its own navroot,
    // which is what stops a menu listing the site in two languages at once.
    const { data } = await json('/en/about?expand=navroot');
    assert.ok(
      data['@components'].navroot.navroot['@id'].endsWith('/en'),
      `expected /en as the navroot, got ${data['@components'].navroot.navroot['@id']}`,
    );
  });

  it('offers a language its OWN pages in the menu', async () => {
    const { data } = await json('/en/about?expand=navigation');
    const titles = data['@components'].navigation.items.map((i) => i.title);
    assert.deepEqual(titles.sort(), ['About us', 'Services', 'Team']);

    const german = await json('/de/ueber-uns?expand=navigation');
    assert.deepEqual(
      german.data['@components'].navigation.items.map((i) => i.title).sort(),
      ['Angebote', 'Über uns'],
    );
  });

  it('starts the breadcrumbs at the language folder, as Plone does', async () => {
    // plone.restapi's breadcrumbs run from the navigation root: inside a
    // language folder `root` is the folder, and the trail starts below it.
    // Checked on a Plone 6 site with /en and /fr: /fr/our-reports/x gave
    // root …/fr and items [/fr/our-reports, /fr/our-reports/x].
    const { data } = await json('/en/about?expand=breadcrumbs');
    const crumbs = data['@components'].breadcrumbs;
    assert.equal(new URL(crumbs.root).pathname, '/en');
    assert.deepEqual(
      crumbs.items.map((i) => new URL(i['@id']).pathname),
      ['/en/about'],
    );
  });

  it('gives the language folder itself no trail, as the site root has none', async () => {
    const { data } = await json('/en?expand=breadcrumbs');
    const crumbs = data['@components'].breadcrumbs;
    assert.equal(new URL(crumbs.root).pathname, '/en');
    assert.deepEqual(crumbs.items, []);
  });

  it('answers @breadcrumbs the same as the expanded component', async () => {
    const { data } = await json('/en/about/@breadcrumbs');
    assert.equal(new URL(data.root).pathname, '/en');
    assert.deepEqual(
      data.items.map((i) => new URL(i['@id']).pathname),
      ['/en/about'],
    );
  });

  it('leaves the breadcrumbs outside the language folders rooted at the site', async () => {
    const { data } = await json('/_test_data/test-page?expand=breadcrumbs');
    const crumbs = data['@components'].breadcrumbs;
    assert.equal(new URL(crumbs.root).pathname, '/');
    assert.deepEqual(
      crumbs.items.map((i) => new URL(i['@id']).pathname),
      ['/_test_data', '/_test_data/test-page'],
    );
  });

  it('leaves a single-language site rooted where it always was', async () => {
    // The rest of the suite shares this server: outside a language folder
    // nothing changes.
    const { data } = await json('/_test_data/test-page?expand=navroot,navigation');
    assert.equal(
      new URL(data['@components'].navroot.navroot['@id']).pathname,
      '/',
    );
    const titles = data['@components'].navigation.items.map((i) => i.title);
    assert.ok(titles.includes('Test Data'), `expected the site menu, got ${titles}`);
  });

  it('searches within one language, not across all of them', async () => {
    const { data } = await json(
      '/@search?path.query=/en&path.depth=1&metadata_fields=language',
    );
    const paths = data.items.map((i) => new URL(i['@id']).pathname);
    assert.ok(paths.length > 0, 'the English tree has pages');
    assert.ok(
      paths.every((p) => p.startsWith('/en/')),
      `expected only English pages, got ${paths}`,
    );
  });
});

describe('language-independent fields', () => {
  it('marks no field of a page language independent on a stock site', async () => {
    // Plone marks a field language-independent in its schema, and
    // plone.restapi serialises that as multilingual_options. Volto reads it to
    // copy the value from the original instead of asking for a translation of
    // it, and to show the field as inherited. A stock Plone 6.2 site with
    // plone.app.multilingual marks none of a Document's fields: tags included,
    // each translation has its own.
    const { status, data } = await json('/@types/Document', { token: mintToken('admin') });
    assert.equal(status, 200);
    const marked = Object.keys(data.properties).filter(
      (name) => data.properties[name].multilingual_options?.language_independent,
    );
    assert.deepEqual(marked, []);
  });

  it('says which fields a translation inherits on a site that marks them', async () => {
    // A site can mark a field it doesn't own (the "Language independent field"
    // setting on a type's field): tags, say, when the same tag means the same
    // thing in every language.
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });
    const { data } = await json('/@types/Document', { token });
    assert.equal(data.properties.subjects?.multilingual_options?.language_independent, true);
    assert.notEqual(
      data.properties.title?.multilingual_options?.language_independent,
      true,
      'a title is translated, not inherited',
    );
  });
});

describe('@site features.multilingual', () => {
  it('is off by default, so the rest of the suite is a single-language site', async () => {
    const { data } = await json('/@site');
    assert.notEqual(data.features?.multilingual, true);
  });

  it('is on for a session that asked, and lists its languages', async () => {
    const token = 'site-features-token';
    await asMultilingual(token);
    const { data } = await json('/@site', { token });
    assert.equal(data.features.multilingual, true);
    assert.deepEqual(data['plone.available_languages'], ['en', 'de']);
  });
});

/**
 * collective.blockpagetranslator adds the languages it machine-translates to
 * @site (an ISiteEndpointExpander), under its registry record's name, for an
 * editor's admin: none while translation is off, never the default language.
 * A site without the package has no such key.
 */
describe('@site: the machine languages, as collective.blockpagetranslator adds them', () => {
  const KEY = 'collective.blockpagetranslator.machine_languages';

  it('says nothing about them on a site without the package', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { data } = await json('/@site', { token });
    assert.equal(KEY in data, false);
  });

  it("lists a session's machine languages", async () => {
    const token = mintToken('admin');
    const { status } = await json('/@mock-site-features', {
      method: 'POST',
      token,
      body: { multilingual: true, languages: ['en', 'de', 'fr'], machineLanguages: ['fr'] },
    });
    assert.equal(status, 200);
    assert.deepEqual((await json('/@site', { token })).data[KEY], ['fr']);
    assert.equal(KEY in (await json('/@site', { token: mintToken('admin') })).data, false, 'another session is unaffected');
  });

  it('never lists the default language', async () => {
    const token = mintToken('admin');
    await json('/@mock-site-features', {
      method: 'POST',
      token,
      body: { multilingual: true, languages: ['en', 'fr'], machineLanguages: ['en', 'fr'] },
    });
    assert.deepEqual((await json('/@site', { token })).data[KEY], ['fr']);
  });

  it('lists none while translation is off', async () => {
    const token = mintToken('admin');
    await json('/@mock-site-features', {
      method: 'POST',
      token,
      body: { multilingual: true, languages: ['en', 'fr'], machineLanguages: [] },
    });
    assert.deepEqual((await json('/@site', { token })).data[KEY], []);
  });
});

describe('translating something that is not a page', () => {
  // A site is not only Documents. plone.app.multilingual translates whatever
  // the type is — a folder, an image, a file — and the create path is the same
  // one: `translation_of` says which group to join, `language` says which
  // language the new item is. A create that honours those for Documents alone
  // saves the others unlinked and language-less, and says nothing about it.
  for (const [type, body] of [
    ['Folder', { title: 'Dienste' }],
    ['Image', { title: 'Logo', image: { filename: 'logo.png', 'content-type': 'image/png' } }],
    ['File', { title: 'Preisliste', file: { filename: 'preise.pdf' } }],
  ]) {
    it(`links a ${type} to the item it translates`, async () => {
      const token = `translate-${type}-token`;
      await asMultilingual(token);

      // Something in English to translate: the same create path, untranslated.
      const original = await json('/en', {
        method: 'POST',
        token,
        body: { '@type': type, ...body },
      });
      assert.equal(original.status, 201);
      const originalPath = new URL(original.data['@id']).pathname;

      const translation = await json('/de', {
        method: 'POST',
        token,
        body: {
          '@type': type,
          ...body,
          translation_of: originalPath,
          language: 'de',
        },
      });
      assert.equal(translation.status, 201);
      assert.equal(
        typeof translation.data.language === 'object'
          ? translation.data.language.token
          : translation.data.language,
        'de',
        `a translated ${type} knows which language it is`,
      );

      const group = await json(`${originalPath}/@translations`, { token });
      assert.equal(group.status, 200);
      assert.deepEqual(
        group.data.items.map((i) => i.language),
        ['de'],
        `the ${type} it was translated from lists it`,
      );
    });
  }

  it('gives a folder a path from its title, as it does a page', async () => {
    const token = 'folder-id-token';
    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Folder', title: 'Mannschaft' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.id, 'mannschaft');
  });

  it('refuses a translation_of that names nothing, rather than saving it loose', async () => {
    // Silently dropping the link is the worst outcome: the editor is told the
    // translation was created, and it belongs to no group.
    const token = 'bad-translation-of-token';
    await asMultilingual(token);

    const { status } = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Waise', translation_of: '/en/nonesuch' },
    });
    assert.equal(status, 400);
  });
});

describe('an image is content too', () => {
  it('serves the English image, and can translate it', async () => {
    // The fixture pair so far is pages. An image is the other thing a site is
    // made of, and it translates the same way: a German image joins the
    // English one's group, and is a separate file.
    const token = 'image-translate-token';
    await asMultilingual(token);

    const original = await json('/en/logo.jpg', { token });
    assert.equal(original.status, 200);
    assert.equal(original.data['@type'], 'Image');

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Image',
        title: 'Logo',
        image: { filename: 'logo-de.png', 'content-type': 'image/png' },
        translation_of: '/en/logo.jpg',
        language: 'de',
      },
    });
    assert.equal(created.status, 201);

    const group = await json('/en/logo.jpg/@translations', { token });
    assert.deepEqual(
      group.data.items.map((i) => i.language),
      ['de'],
      'the English image lists its German counterpart',
    );
  });
});

describe('the Language index', () => {
  // How Plone actually keeps the languages apart. Language root folders and a
  // navigation root per language separate what is BROWSED; the catalog's
  // `Language` index separates what is FOUND: a search asks for a language,
  // and leaves the term out to cover them all. Scoping by path alone is not the
  // same mechanism: it agrees only as long as every item sits under its own
  // language folder, and says nothing about a search made from the site root.
  it('answers a search in one language with that language only', async () => {
    const token = 'language-index-token';
    await asMultilingual(token);

    const { status, data } = await json('/@search?Language=de&path.depth=2', {
      token,
    });
    assert.equal(status, 200);
    assert.ok(data.items.length > 0, 'there is German content to find');
    // Searched from the SITE ROOT, so a path-scoped answer would have included
    // the English tree: this is the index doing the work, not the path.
    for (const item of data.items) {
      assert.ok(
        new URL(item['@id']).pathname.startsWith('/de'),
        `${item['@id']} is not German`,
      );
    }
  });

  it('treats Language=all as a language like any other, as Plone 6 does', async () => {
    // LinguaPlone's `Language=all` opt-out has no counterpart in Plone 6:
    // neither plone.app.multilingual nor plone.restapi handles it, so the
    // catalog looks for items in a language called "all" and finds none
    // (checked on a Plone 6.2 site with plone.app.multilingual). Leaving the
    // Language term out is how a search covers every language.
    const token = 'language-all-token';
    await asMultilingual(token);

    const all = await json('/@search?Language=all&path.depth=2', { token });
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.items, []);
  });

  it('leaves a search alone when it does not ask about language', async () => {
    // Every other spec in this suite is a single-language site searching
    // without a Language term; it must keep getting what it always got.
    const { data } = await json('/@search?path.depth=2');
    assert.ok(data.items.length > 0);
  });
});

/*
 * Language-independent fields, end to end, as plone.app.multilingual and
 * plone.restapi handle them: what @types reports, what a translation is
 * created with, what an edit does to the rest of the group, and what a
 * search in one language finds.
 */

// A multilingual site that marks more fields language independent than stock
// Plone does: a site add-on can mark a schema it doesn't own, such as the
// File's `file`. Mock-only, per session, like the rest of @mock-site-features.
const asSiteMarking = async (token, languageIndependent) => {
  const { status } = await json('/@mock-site-features', {
    method: 'POST',
    token,
    body: { multilingual: true, languages: ['en', 'de'], languageIndependent },
  });
  assert.equal(status, 200);
};

const languageIndependent = (schema, field) =>
  schema.properties[field]?.multilingual_options?.language_independent === true;

const bytes = async (path, token) => {
  const res = await fetch(`${baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
};

const pathOf = (url) => new URL(url).pathname;

// An English PDF to translate, created in the session like an editor's upload.
const REPORT = Buffer.from('%PDF-1.4 the report');
const createEnglishReport = (token) =>
  json('/en', {
    method: 'POST',
    token,
    body: {
      '@type': 'File',
      title: 'Report',
      file: {
        filename: 'report.pdf',
        'content-type': 'application/pdf',
        encoding: 'base64',
        data: REPORT.toString('base64'),
      },
    },
  });

describe('@types: the fields plone.app.multilingual marks itself', () => {
  it("reports an Event's dates as language independent", async () => {
    // p.a.m. marks IEventBasic's dates itself (dx/languageindependent.py), with
    // the marker interface only: no schema directive. plone.restapi reports
    // them only once it reads the marker as well as the directive.
    const { status, data } = await json('/@types/Event', { token: mintToken('admin') });
    assert.equal(status, 200);
    for (const field of ['start', 'end', 'whole_day', 'open_end']) {
      assert.ok(languageIndependent(data, field), `Event ${field} is language independent`);
    }
    assert.ok(!languageIndependent(data, 'title'), 'an Event title is translated');
  });
});

describe('@types: fields a site marks language independent', () => {
  it("reports the File's file and the Image's image when the site marks them", async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { File: ['file'], Image: ['image'] });
    const file = await json('/@types/File', { token });
    const image = await json('/@types/Image', { token });
    assert.ok(languageIndependent(file.data, 'file'), 'File file');
    assert.ok(languageIndependent(image.data, 'image'), 'Image image');
  });

  it('leaves them translatable on a site that does not, as stock Plone does', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const file = await json('/@types/File', { token });
    const image = await json('/@types/Image', { token });
    assert.ok(!languageIndependent(file.data, 'file'), 'File file');
    assert.ok(!languageIndependent(image.data, 'image'), 'Image image');
  });
});

describe("@types: the Language field, as plone.app.dexterity's Categorization has it", () => {
  // ICategorization (plone.app.dexterity's metadata behaviors) puts `language`
  // beside `subjects` in the Categorization fieldset, for every type with the
  // Dublin Core behaviors. On a multilingual site plone.app.multilingual sets
  // a new item's language to its folder's whatever the form says, so an
  // add form that offers the field offers a choice it ignores. Without the
  // field here the admin can't be tested for that.
  for (const type of ['Document', 'File', 'Image']) {
    it(`gives a ${type} a Language field in Categorization`, async () => {
      const token = mintToken('admin');
      await asMultilingual(token);
      const { status, data } = await json(`/@types/${type}`, { token });
      assert.equal(status, 200);
      const language = data.properties.language;
      assert.ok(language, `${type} has a language field`);
      assert.equal(language.title, 'Language');
      assert.match(
        language.vocabulary?.['@id'] ?? '',
        /plone\.app\.vocabularies\.SupportedContentLanguages$/,
        'its choices are the site’s languages',
      );
      const categorization = data.fieldsets.find((fieldset) => fieldset.id === 'categorization');
      assert.ok(categorization?.fields.includes('language'), 'in the Categorization tab');
    });
  }

  it("offers the site's languages as its choices, each by its own name", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { status, data } = await json(
      '/@vocabularies/plone.app.vocabularies.SupportedContentLanguages',
      { token },
    );
    assert.equal(status, 200);
    assert.deepEqual(
      data.items.map(({ token: code, title }) => [code, title]),
      [
        ['en', 'English'],
        ['de', 'Deutsch'],
      ],
    );
  });
});

describe("creating a translation takes the original's language-independent fields", () => {
  // plone.restapi runs plone.app.multilingual's field copy when a create
  // carries translation_of, as p.a.m.'s own add form does: before the posted
  // data, so the original's values win and a required one can be left out.
  const englishPageWithTags = async (token) => {
    const created = await json('/en', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Tagged', subjects: ['alpha', 'beta'] },
    });
    assert.equal(created.status, 201);
    return pathOf(created.data['@id']);
  };

  it('fills in one the create leaves out', async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });
    const original = await englishPageWithTags(token);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Markiert', translation_of: original, language: 'de' },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.data.subjects, ['alpha', 'beta']);

    const back = await json(pathOf(created.data['@id']), { token });
    assert.deepEqual(back.data.subjects, ['alpha', 'beta'], 'and keeps it');
  });

  it("keeps the original's value over one the create sends", async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });
    const original = await englishPageWithTags(token);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        title: 'Markiert',
        subjects: ['anders'],
        translation_of: original,
        language: 'de',
      },
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.data.subjects, ['alpha', 'beta']);
    assert.equal(created.data.title, 'Markiert', 'a translated field is the one sent');
  });

  it("shares the original's file when the create sends none", async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { File: ['file'] });
    const original = await createEnglishReport(token);
    assert.equal(original.status, 201);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'File',
        title: 'Bericht',
        translation_of: pathOf(original.data['@id']),
        language: 'de',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.file?.filename, 'report.pdf');
    assert.equal(created.data.file?.size, original.data.file.size);
    const download = pathOf(created.data.file.download);
    assert.ok(download.startsWith('/de/'), `served from the translation, got ${download}`);
    const served = await bytes(download, token);
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, REPORT, 'the same bytes as the original');
  });

  it("shares the original's file when the create sends it back as it was read", async () => {
    // The admin's create-translation form starts from the original's
    // serialized fields, so it can post the file as GET gave it: a download
    // URL and no data. That must not leave the translation without a file.
    const token = mintToken('admin');
    await asSiteMarking(token, { File: ['file'] });
    const original = await createEnglishReport(token);
    const read = await json(pathOf(original.data['@id']), { token });

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'File',
        title: 'Bericht',
        file: read.data.file,
        translation_of: pathOf(original.data['@id']),
        language: 'de',
      },
    });
    assert.equal(created.status, 201);
    const served = await bytes(pathOf(created.data.file.download), token);
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, REPORT);
  });

  it("shares the original's image when the create sends none", async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Image: ['image'] });
    const original = await json('/en/logo.jpg', { token });
    const originalBytes = await bytes('/en/logo.jpg/@@download/image', token);
    assert.equal(originalBytes.status, 200);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Image', title: 'Logo', translation_of: '/en/logo.jpg', language: 'de' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.image?.filename, original.data.image.filename);
    const served = await bytes(`${pathOf(created.data['@id'])}/@@download/image`, token);
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, originalBytes.body, 'the same image as the original');
  });

  it('keeps a file of its own where the site does not mark the field', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const original = await createEnglishReport(token);

    const created = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'File',
        title: 'Bericht',
        file: {
          filename: 'bericht.pdf',
          'content-type': 'application/pdf',
          encoding: 'base64',
          data: Buffer.from('%PDF-1.4 der Bericht').toString('base64'),
        },
        translation_of: pathOf(original.data['@id']),
        language: 'de',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.file.filename, 'bericht.pdf');
  });
});

describe('editing a language-independent field keeps its translations in step', () => {
  // plone.app.multilingual's LanguageIndependentModifier: an edit to any item
  // in a group copies its language-independent fields to the others, and each
  // one that changed is modified (its modified date moves), as a translation
  // whose own text did not change.
  it('copies an edit on the original to its translation, which counts as modified', async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });
    const before = await json('/de/ueber-uns', { token });

    const patched = await json('/en/about', {
      method: 'PATCH',
      token,
      body: { subjects: ['neu'] },
    });
    assert.ok(patched.status < 300, `PATCH answered ${patched.status}`);

    const after = await json('/de/ueber-uns', { token });
    assert.deepEqual(after.data.subjects, ['neu']);
    assert.notEqual(after.data.modified, before.data.modified, 'the translation was modified');
    assert.equal(after.data.title, before.data.title, 'and nothing translated changed');
  });

  it('copies an edit on a translation back to the original', async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });

    await json('/de/ueber-uns', { method: 'PATCH', token, body: { subjects: ['zurück'] } });
    const english = await json('/en/about', { token });
    assert.deepEqual(english.data.subjects, ['zurück']);
  });

  it('leaves the translations alone when only translated fields change', async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Document: ['subjects'] });
    const before = await json('/de/ueber-uns', { token });

    await json('/en/about', { method: 'PATCH', token, body: { title: 'About everything' } });
    const after = await json('/de/ueber-uns', { token });
    assert.equal(after.data.title, before.data.title);
    assert.equal(after.data.modified, before.data.modified, 'and not modified');
  });
});

describe('deleting a translation takes it out of its group', () => {
  it('no longer lists it on the original', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Kurzlebig', translation_of: '/en/services', language: 'de' },
    });
    assert.equal(created.status, 201);

    const removed = await fetch(`${baseUrl}${pathOf(created.data['@id'])}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    assert.equal(removed.status, 204);

    const group = await json('/en/services/@translations', { token });
    assert.deepEqual(group.data.items, []);
  });
});

describe('language-neutral items, outside every language folder', () => {
  // plone.app.multilingual's setup leaves what stays at the site root (shared
  // templates, assets) in no language. Indexed as '' (rather than Missing), a
  // search can ask for one language AND the neutral items.
  it('are not found by a search for one language', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { data } = await json('/@search?Language=en&path.depth=1', { token });
    const paths = data.items.map((i) => pathOf(i['@id']));
    assert.ok(paths.includes('/en'), `the English folder is English: ${paths}`);
    assert.ok(!paths.includes('/search'), `a root item is in no language: ${paths}`);
  });

  it("are found by a search for a language and ''", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { data } = await json('/@search?Language=de&Language=&path.depth=1', { token });
    const paths = data.items.map((i) => pathOf(i['@id']));
    assert.ok(paths.includes('/de'), `German: ${paths}`);
    assert.ok(paths.includes('/search'), `neutral: ${paths}`);
    assert.ok(!paths.includes('/en'), `not English: ${paths}`);
  });
});

describe('@querystring-search and the Language index', () => {
  // How a listing keeps to the page's language: a Language criterion, added
  // when it is rendered (never saved into the block).
  const search = (token, languages) =>
    json('/@querystring-search', {
      method: 'POST',
      token,
      body: {
        query: [
          { i: 'Language', o: 'plone.app.querystring.operation.selection.any', v: languages },
        ],
        b_size: 1000,
      },
    });

  it('answers with that language only', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { status, data } = await search(token, ['de']);
    assert.equal(status, 200);
    assert.ok(data.items.length > 0, 'there is German content to find');
    for (const item of data.items) {
      assert.ok(pathOf(item['@id']).startsWith('/de'), `${item['@id']} is not German`);
    }
  });

  it("takes in the neutral items when asked for ''", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { data } = await search(token, ['de', '']);
    const paths = data.items.map((i) => pathOf(i['@id']));
    assert.ok(paths.includes('/search'), `neutral: ${paths}`);
    assert.ok(!paths.some((p) => p === '/en' || p.startsWith('/en/')), `not English: ${paths}`);
  });
});

describe("one type's schema failing", () => {
  // Plone answers 500 for a type whose schema plone.restapi cannot serialise
  // (@types/Collection, for one). The admin must keep saving when one does.
  it('answers 500 for that type, in that session only', async () => {
    const token = mintToken('admin');
    const { status } = await json('/@mock-site-features', {
      method: 'POST',
      token,
      body: { failingTypes: ['News Item'] },
    });
    assert.equal(status, 200);

    const failing = await json('/@types/News%20Item', { token });
    assert.equal(failing.status, 500);
    assert.ok(failing.data?.message || failing.data?.error, "Plone's error body");
    assert.equal((await json('/@types/Document', { token })).status, 200, 'other types answer');

    const elsewhere = await json('/@types/News%20Item', { token: mintToken('admin') });
    assert.equal(elsewhere.status, 200, 'another session is unaffected');
  });
});

describe('a create that leaves out a required field', () => {
  // plone.restapi validates every field on create (validate_all): a File with
  // no file, or an Image with no image, is refused and nothing is saved. That
  // is also what a translation gets for a field that is NOT language
  // independent: nothing is copied for it, so it has to be sent.
  const refusedFor = (res, field) => {
    assert.equal(res.status, 400);
    assert.equal(res.data?.type, 'BadRequest');
    assert.match(String(res.data?.message), new RegExp(`'field': '${field}'`), 'names the field');
  };

  for (const [type, field] of [['File', 'file'], ['Image', 'image']]) {
    it(`refuses a ${type} with no ${field}, and saves nothing`, async () => {
      const token = mintToken('admin');
      const res = await json('/en', {
        method: 'POST',
        token,
        body: { '@type': type, id: `no-${field}`, title: `No ${field}` },
      });
      refusedFor(res, field);
      assert.equal((await json(`/en/no-${field}`, { token })).status, 404, 'nothing saved');
    });
  }

  it('refuses a translation with no file where the site does not mark it', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const original = await createEnglishReport(token);

    const res = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'File',
        title: 'Bericht',
        translation_of: pathOf(original.data['@id']),
        language: 'de',
      },
    });
    refusedFor(res, 'file');
  });
});

/*
 * plone.restapi's @translations service (services/multilingual/pam.py) and
 * plone.app.multilingual's subscribers, as a Plone 6.2 site with
 * plone.app.multilingual answers them.
 */

const translationsOfPath = async (path, token) => (await json(`${path}/@translations`, { token })).data;

describe('@translations, as plone.restapi shapes it', () => {
  it("names every language's root folder in `root`", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { root } = await translationsOfPath('/en/about', token);
    assert.equal(typeof root, 'object', `a map of language to root folder, got ${JSON.stringify(root)}`);
    assert.deepEqual(
      Object.fromEntries(Object.entries(root).map(([lang, url]) => [lang, pathOf(url)])),
      { en: '/en', de: '/de' },
    );
  });

  it('gives only its @id for an item outside the language folders', async () => {
    // pam.py returns before adding items or root when the item's navigation
    // root is the site root.
    const token = mintToken('admin');
    await asMultilingual(token);
    const data = await translationsOfPath('/search', token);
    assert.deepEqual(Object.keys(data), ['@id']);

    const expanded = await json('/search?expand=translations', { token });
    assert.deepEqual(Object.keys(expanded.data['@components'].translations), ['@id']);
  });

  it('lists the other language root folders for a language root folder', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { items } = await translationsOfPath('/en', token);
    assert.deepEqual(
      items.map((i) => [pathOf(i['@id']), i.language]),
      [['/de', 'de']],
    );
  });

  it('gives each translation its @id and language, and nothing else', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const { items } = await translationsOfPath('/en/about', token);
    assert.ok(items.length > 0);
    for (const item of items) assert.deepEqual(Object.keys(item).sort(), ['@id', 'language']);
  });
});

describe('linking a translation (POST @translations)', () => {
  const link = (path, body, token) => json(`${path}/@translations`, { method: 'POST', token, body });
  const badRequest = (res, message) => {
    assert.equal(res.status, 400);
    assert.deepEqual(res.data, { error: { type: 'BadRequest', message } });
  };
  const untranslatedEnglishPage = async (token) => {
    const created = await json('/en', { method: 'POST', token, body: { '@type': 'Document', title: 'Alone' } });
    return pathOf(created.data['@id']);
  };

  it('refuses a target that does not exist', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const page = await untranslatedEnglishPage(token);
    badRequest(await link(page, { id: '/de/nonesuch' }, token), 'Content does not exist');
  });

  it('refuses a language root folder as the target', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const page = await untranslatedEnglishPage(token);
    badRequest(
      await link(page, { id: '/de' }, token),
      'Language Root Folders can only be linked between each other',
    );
    assert.deepEqual((await translationsOfPath(page, token)).items, [], 'and links nothing');
  });

  it('refuses a target that is already a translation of something else', async () => {
    // /de/ueber-uns is /en/about's German translation.
    const token = mintToken('admin');
    await asMultilingual(token);
    const page = await untranslatedEnglishPage(token);
    badRequest(
      await link(page, { id: '/de/ueber-uns' }, token),
      'Target already translated into language de',
    );
    assert.deepEqual((await translationsOfPath(page, token)).items, [], 'and links nothing');
  });

  it('answers a link with 201 and an empty body', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const page = await untranslatedEnglishPage(token);
    const german = await json('/de', { method: 'POST', token, body: { '@type': 'Document', title: 'Allein' } });
    const res = await link(page, { id: pathOf(german.data['@id']) }, token);
    assert.equal(res.status, 201);
    assert.deepEqual(res.data, {});
  });
});

describe('unlinking a translation (DELETE @translations)', () => {
  const unlink = (path, body, token) => json(`${path}/@translations`, { method: 'DELETE', token, body });
  const badRequest = (res, message) => {
    assert.equal(res.status, 400);
    assert.deepEqual(res.data, { error: { type: 'BadRequest', message } });
  };

  it('refuses a request that names no language', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    badRequest(await unlink('/en/about', {}, token), 'You need to provide the language to unlink');
  });

  it('refuses a language the item is not translated into', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    badRequest(await unlink('/en/about', { language: 'fr' }, token), 'This objects is not translated into fr');
  });

  it('refuses to unlink a language root folder', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    badRequest(await unlink('/en', { language: 'de' }, token), 'Language Root Folders cannot be unlinked');
  });
});

describe("a new item's language is its folder's", () => {
  // plone.app.multilingual's createdEvent sets the language of whatever is
  // added, moved or copied to its folder's, whatever was posted: in a language
  // root folder that language, outside them none ('').
  it('ignores a posted language that is not the folder\'s', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Falsch markiert', language: 'en' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.language.token, 'de');
  });

  it('gives an item added outside the language folders no language', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const created = await json('/', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Shared', language: 'de' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.language, '');
  });

  it("links a translation under its folder's language, whatever was posted", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const created = await json('/de', {
      method: 'POST',
      token,
      body: { '@type': 'Document', title: 'Dienste', translation_of: '/en/services', language: 'en' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.language.token, 'de');
    const { items } = await translationsOfPath('/en/services', token);
    assert.deepEqual(items.map((i) => i.language), ['de']);
  });

  for (const action of ['@copy', '@move']) {
    it(`gives an item the language of the folder it is ${action === '@copy' ? 'copied' : 'moved'} into`, async () => {
      const token = mintToken('admin');
      await asMultilingual(token);
      const loose = await json('/', { method: 'POST', token, body: { '@type': 'Document', title: `Loose ${action}` } });
      const res = await json(`/de/${action}`, { method: 'POST', token, body: { source: loose.data['@id'] } });
      assert.equal(res.status, 200);
      const target = new URL(res.data[0].target, baseUrl).pathname;
      assert.equal((await json(target, { token })).data.language.token, 'de');
    });
  }
});

describe('a second translation into the same language', () => {
  it('is refused, and nothing is created', async () => {
    // plone.app.multilingual's register_translation raises "Translation
    // already exists"; plone.restapi lets it through, so Zope answers with an
    // error and the transaction is aborted.
    const token = mintToken('admin');
    await asMultilingual(token);
    const res = await json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': 'Document',
        id: 'zweite-uebersetzung',
        title: 'Noch einmal',
        translation_of: '/en/about',
        language: 'de',
      },
    });
    assert.ok(res.status >= 400, `refused, got ${res.status}`);
    assert.match(JSON.stringify(res.data), /Translation already exists/);
    assert.equal((await json('/de/zweite-uebersetzung', { token })).status, 404, 'nothing created');
  });
});

describe('an item outside the language folders, on a multilingual site', () => {
  it('has no language', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    assert.equal((await json('/search', { token })).data.language, '');
  });
});

describe('the language-independent assets folder', () => {
  // plone.app.multilingual's setup puts a language-independent folder (LIF)
  // in every language root folder. Each folder is its own object, in its
  // language folder's language, linked to no other; none of them is in
  // navigation. What is added to one is in all of them: one object, in no
  // language, whose UID at each path is its own UID with that language added
  // (`<uid>-en`, `<uid>-de`), each of which resolves to that path (checked on
  // Plone 6.2 with plone.app.multilingual).
  const assetsFolderOf = async (language, token) => {
    const { data } = await json(`/${language}`, { token });
    const lifs = (data.items || []).filter((i) => i['@type'] === 'LIF');
    assert.equal(lifs.length, 1, `/${language} has one assets folder`);
    return pathOf(lifs[0]['@id']);
  };

  it('is in every language root folder, and in no navigation', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    for (const language of ['en', 'de']) {
      const assets = await assetsFolderOf(language, token);
      const nav = await json(`/${language}/@navigation`, { token });
      const navPaths = JSON.stringify(nav.data);
      assert.ok(!navPaths.includes(assets), `${assets} is not in /${language}'s navigation`);
    }
  });

  it("is in its language folder's language, a folder of its own, linked to no other", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const uids = [];
    for (const language of ['en', 'de']) {
      const assets = await assetsFolderOf(language, token);
      const { data } = await json(assets, { token });
      assert.equal(data.language?.token, language, `${assets} is in ${language}`);
      uids.push(data.UID);
      const translations = await json(`${assets}/@translations`, { token });
      assert.deepEqual(translations.data.items, [], `${assets} is linked to no other`);
    }
    assert.notEqual(uids[0], uids[1], 'each is its own object');
  });

  it('holds the same content in every language, in no language', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const english = await assetsFolderOf('en', token);
    const german = await assetsFolderOf('de', token);

    const created = await json(english, {
      method: 'POST',
      token,
      body: { '@type': 'Document', id: 'shared-asset', title: 'Shared asset' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.language, null, 'in no language');

    const fromGerman = await json(`${german}/shared-asset`, { token });
    assert.equal(fromGerman.status, 200, 'the German assets folder has it too');
    assert.equal(fromGerman.data.language, null, 'in no language there either');

    // One object: an edit through one path is seen at the other.
    await json(`${german}/shared-asset`, { method: 'PATCH', token, body: { title: 'Geteilt' } });
    assert.equal((await json(`${english}/shared-asset`, { token })).data.title, 'Geteilt');
  });

  it('gives an item its UID with the language added at each path, each resolving there', async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const english = await assetsFolderOf('en', token);
    const german = await assetsFolderOf('de', token);
    const created = await json(english, {
      method: 'POST',
      token,
      body: { '@type': 'Document', id: 'uid-asset', title: 'UID asset' },
    });
    assert.equal(created.status, 201);

    const englishUid = created.data.UID;
    assert.match(englishUid, /-en$/, `the UID at /en ends -en: ${englishUid}`);
    const base = englishUid.slice(0, -'-en'.length);
    const germanUid = (await json(`${german}/uid-asset`, { token })).data.UID;
    assert.equal(germanUid, `${base}-de`, 'the same object, with -de at /de');

    for (const [uid, path] of [
      [englishUid, `${english}/uid-asset`],
      [germanUid, `${german}/uid-asset`],
    ]) {
      const resolved = await json(`/resolveuid/${uid}`, { token });
      assert.equal(resolved.status, 200, `resolveuid/${uid}`);
      assert.equal(pathOf(resolved.data['@id']), path);
    }
    assert.equal((await json(`/resolveuid/${base}`, { token })).status, 404, 'the bare UID resolves nowhere');
  });

  it("is found by a search for '', once for each language's folder", async () => {
    const token = mintToken('admin');
    await asMultilingual(token);
    const english = await assetsFolderOf('en', token);
    await json(english, {
      method: 'POST',
      token,
      body: { '@type': 'Document', id: 'findable-asset', title: 'Findable asset' },
    });

    const neutral = await json('/@search?Language=&SearchableText=Findable', { token });
    const found = neutral.data.items.map((i) => pathOf(i['@id'])).filter((p) => p.endsWith('/findable-asset'));
    assert.equal(found.length, 2, `under /en and /de: ${found}`);
    const german = await json('/@search?Language=de&SearchableText=Findable', { token });
    assert.deepEqual(german.data.items, [], 'and not by a search for one language');
  });
});

describe('a language-independent file or image, after the translation is made', () => {
  // Checked on a Plone 6.2 site with plone.app.multilingual, File's `file`
  // and Image's `image` marked language independent: the translation is
  // created with the original's file, named after it, and an edit replacing
  // the original's file replaces the translation's too.
  const PNG = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415478da63f8cfc000000301010018dd8db00000000049454e44ae426082',
    'hex',
  );
  const BLUE_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415478da636060f80f0001030100a9d0e2a60000000049454e44ae426082',
    'hex',
  );
  const cases = {
    File: {
      field: 'file',
      filename: 'report.pdf',
      replacement: 'report-v2.pdf',
      type: 'application/pdf',
      bytes: REPORT,
      newBytes: Buffer.from('%PDF-1.4 the new report'),
    },
    Image: {
      field: 'image',
      filename: 'logo.png',
      replacement: 'logo-v2.png',
      type: 'image/png',
      bytes: PNG,
      newBytes: BLUE_PNG,
    },
  };
  const upload = ({ filename, type, bytes }) => ({
    filename,
    'content-type': type,
    encoding: 'base64',
    data: bytes.toString('base64'),
  });
  const createEnglish = (token, type) =>
    json('/en', {
      method: 'POST',
      token,
      body: { '@type': type, title: `English ${type}`, [cases[type].field]: upload(cases[type]) },
    });
  const translate = (token, type, original, extra = {}) =>
    json('/de', {
      method: 'POST',
      token,
      body: {
        '@type': type,
        title: `Deutsch ${type}`,
        translation_of: pathOf(original.data['@id']),
        language: 'de',
        ...extra,
      },
    });

  for (const type of Object.keys(cases)) {
    const { field, filename, replacement, type: mime, newBytes, bytes: originalBytes } = cases[type];

    it(`gives a ${type} translation the original's id, from the file's name, not its own title`, async () => {
      const token = mintToken('admin');
      await asSiteMarking(token, { [type]: [field] });
      const original = await createEnglish(token, type);
      assert.equal(original.status, 201);

      const created = await translate(token, type, original);
      assert.equal(created.status, 201);
      assert.equal(created.data.id, original.data.id, `named after ${filename}, as the original is`);
    });

    it(`replaces a ${type} translation's ${field} when the original's is replaced`, async () => {
      const token = mintToken('admin');
      await asSiteMarking(token, { [type]: [field] });
      const original = await createEnglish(token, type);
      const created = await translate(token, type, original);
      assert.equal(created.status, 201);

      const patched = await json(pathOf(original.data['@id']), {
        method: 'PATCH',
        token,
        body: { [field]: upload({ filename: replacement, type: mime, bytes: newBytes }) },
      });
      assert.ok(patched.status < 300, `PATCH answered ${patched.status}`);

      const after = await json(pathOf(created.data['@id']), { token });
      assert.equal(after.data[field].filename, replacement);
      const served = await bytes(`${pathOf(created.data['@id'])}/@@download/${field}`, token);
      assert.equal(served.status, 200);
      assert.deepEqual(served.body, newBytes, 'the new bytes');
      assert.notDeepEqual(served.body, originalBytes);
    });
  }

  it("shares the original's image when the create sends it back as it was read", async () => {
    const token = mintToken('admin');
    await asSiteMarking(token, { Image: ['image'] });
    const original = await createEnglish(token, 'Image');
    const read = await json(pathOf(original.data['@id']), { token });

    const created = await translate(token, 'Image', original, { image: read.data.image });
    assert.equal(created.status, 201);
    const served = await bytes(`${pathOf(created.data['@id'])}/@@download/image`, token);
    assert.equal(served.status, 200);
    assert.deepEqual(served.body, PNG);
  });
});
