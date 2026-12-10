import { test, expect } from '../fixtures';
import type { Page, Request } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/**
 * Creating and editing translations as plone.app.multilingual has them.
 *
 * multilingual.spec.ts covers creating, linking and comparing translations.
 * These are what checking the admin against a real Plone 6.2 found it does
 * differently (https://github.com/pretagov/nswdesignsystem.docs/issues/648):
 *
 *   - one content type's schema failing stopped every save;
 *   - a translation's add form sent the original's language-independent
 *     values back, and showed a file as raw JSON;
 *   - the add form offered a Language that Plone ignores: a new item takes
 *     its folder's;
 *   - machine translation (a backend that writes `@translation.by:
 *     "machine"`) makes a machine language's translations itself, so the
 *     admin offers no "create" for one, and says where each language stands.
 *
 * The fixture pair is /en/about ↔ /de/ueber-uns; /en/services has no
 * translation. Each test asks for its site's features first: the admin reads
 * @site once at boot, and the mock answers per session.
 */

async function fromMoreMenu(page: Page, entry: RegExp) {
  await page.locator('#toolbar-body .more').click();
  const link = page.getByRole('link', { name: entry });
  await expect(link, `the More menu offers ${entry}`).toBeVisible({ timeout: 10000 });
  await link.click();
}

/**
 * The mock's site features, for this session. `machineLanguages` says which
 * languages a machine translator fills on this site; the admin reads it from
 * the API however the backend serves it.
 */
async function siteFeatures(page: Page, helper: AdminUIHelper, mockApi: string, features: object) {
  const res = await page.request.post(`${mockApi}/@mock-site-features`, {
    headers: { Authorization: `Bearer ${helper.authToken}` },
    data: features,
  });
  expect(res.ok(), `the mock took ${JSON.stringify(features)}`).toBeTruthy();
}

const api = (page: Page, helper: AdminUIHelper, mockApi: string) => {
  const headers = {
    Authorization: `Bearer ${helper.authToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  return {
    read: async (path: string) =>
      (await page.request.get(`${mockApi}${path}`, { headers })).json(),
    create: async (folder: string, data: object) => {
      const res = await page.request.post(`${mockApi}${folder}`, { headers, data });
      expect(res.status(), `created in ${folder}`).toBe(201);
      return res.json();
    },
    patch: async (path: string, data: object) => {
      const res = await page.request.patch(`${mockApi}${path}`, { headers, data });
      expect(res.ok(), `saved ${path}`).toBeTruthy();
    },
  };
};

/** The create a form sends with `translation_of`, whenever it is sent. */
function translationCreate(page: Page): Promise<Request> {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' && (request.postData() ?? '').includes('"translation_of"'),
    { timeout: 20000 },
  );
}

/** Manage translations for `path`, and the row of one language. */
async function manageTranslationsRow(page: Page, helper: AdminUIHelper, path: string, language: RegExp) {
  await page.goto(`${helper.adminUrl}${path}`);
  await fromMoreMenu(page, /manage translations/i);
  const row = page.locator('#page-manage-translations tbody tr', { hasText: language });
  await expect(row).toBeVisible({ timeout: 15000 });
  return row;
}

/** Live "create translation" links in a row: Volto renders a used one disabled. */
const createLinks = (row: ReturnType<Page['locator']>) =>
  row.locator('a[href$="/create-translation"]:not(.disabled)');

/**
 * Translate /en/services into German as an editor does (every block copied
 * as a person's, `by: "manual"`), and save the copy.
 */
async function translateServices(page: Page, helper: AdminUIHelper) {
  const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
  await row.locator('a[href$="/create-translation"]').click();
  await page.locator('#page-add #field-title').fill('Dienstleistungen');
  await page.locator('#toolbar-save').click();
  await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
  await helper.waitForIframeReady();
  await expect(helper.getIframe().locator('body'), 'the copy is on the canvas').toContainText(
    'What we do, in English.',
    { timeout: 20000 },
  );
  await helper.saveContent();
}

/** Every block with a record, at any depth, rewritten by `who`. */
function restamp(blocks: any, who: (block: any) => 'machine' | 'manual'): any {
  const walk = (node: any): any => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const out: any = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value);
    if (node['@translation']) out['@translation'] = { ...node['@translation'], by: who(node) };
    return out;
  };
  return walk(blocks);
}

const isWhatWeDo = (block: any) =>
  block?.['@type'] === 'slate' && JSON.stringify(block.value ?? '').includes('What we do');

test.describe('Saving with a content type whose schema fails', () => {
  test("saving a page is not stopped by another type's schema failing", async ({ page, urls }) => {
    // Plone 6.2 answers 500 for @types/Collection. The mock's @types lists
    // only Document, Folder, Image and File (Plone lists every type), so it
    // fails one of those instead, in this session only.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await siteFeatures(page, helper, urls.mockApi, { failingTypes: ['Folder'] });
    const { read } = api(page, helper, urls.mockApi);

    await helper.navigateToEdit('/test-page');
    const editor = await helper.enterEditMode('block-1-uuid');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Saved with one schema failing');
    await expect(editor).toHaveText('Saved with one schema failing');
    await page.locator('#toolbar-save').click();

    await expect(page, 'the save went through').not.toHaveURL(/\/edit(\?|$)/, { timeout: 20000 });
    const saved = await read('/_test_data/test-page');
    expect(JSON.stringify(saved.blocks['block-1-uuid'])).toContain('Saved with one schema failing');
  });
});

test.describe("A translation's add form and language-independent fields", () => {
  test('a shared file is shown by its name and size, and not sent back', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de'], { languageIndependent: { File: ['file'] } });
    const { create } = api(page, helper, urls.mockApi);
    const report = Buffer.from('%PDF-1.4 the report');
    const english = await create('/en', {
      '@type': 'File',
      title: 'Report',
      file: {
        filename: 'report.pdf',
        'content-type': 'application/pdf',
        encoding: 'base64',
        data: report.toString('base64'),
      },
    });

    const row = await manageTranslationsRow(
      page,
      helper,
      new URL(english['@id']).pathname,
      /deutsch/i,
    );
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=File/, { timeout: 15000 });

    const file = page.locator('#page-add .field-wrapper-file');
    await expect(file, 'the file the translation shares, by name').toContainText('report.pdf', {
      timeout: 15000,
    });
    await expect(file, 'and its size').toContainText(/\b19\s*(B|bytes)\b/i);
    await expect(
      file.locator('a[href*="report.pdf"], a[href*="@@download"]'),
      'a link to the file',
    ).not.toHaveCount(0);
    await expect(file, 'not the stored value as JSON').not.toContainText(/"filename"|"content-type"|"download"/);
    await expect(file.locator('input[type="file"]'), 'nothing to upload: it is shared').toHaveCount(0);

    const sent = translationCreate(page);
    await page.locator('#page-add #field-title').fill('Bericht');
    await page.locator('#toolbar-save').click();
    const body = (await sent).postDataJSON();
    expect(body, 'the original’s file is the server’s to copy').not.toHaveProperty('file');
  });

  test('a shared image is shown, not as JSON, and not sent back', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de'], { languageIndependent: { Image: ['image'] } });
    const { read } = api(page, helper, urls.mockApi);
    const english = await read('/en/logo.jpg');
    const filename: string = english.image.filename;

    const row = await manageTranslationsRow(page, helper, '/en/logo.jpg', /deutsch/i);
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=Image/, { timeout: 15000 });

    const image = page.locator('#page-add .field-wrapper-image');
    await expect(image, 'the image the translation shares, by name').toContainText(filename, {
      timeout: 15000,
    });
    await expect(image, 'not the stored value as JSON').not.toContainText(/"filename"|"content-type"|"scales"/);
    await expect(image.locator('input[type="file"]'), 'nothing to upload: it is shared').toHaveCount(0);

    const sent = translationCreate(page);
    await page.locator('#page-add #field-title').fill('Logo (Deutsch)');
    await page.locator('#toolbar-save').click();
    expect((await sent).postDataJSON()).not.toHaveProperty('image');
  });

  test("a page's shared tags are shown, and not sent back", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de'], { languageIndependent: { Document: ['subjects'] } });

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });

    const sent = translationCreate(page);
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    expect((await sent).postDataJSON()).not.toHaveProperty('subjects');
  });
});

test.describe("A translation's language is its folder's", () => {
  test('the add form shows the language it will have, and sends none', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });

    await page.locator('#page-add .formtabs .item', { hasText: 'Categorization' }).click();
    const language = page.locator('#page-add .field-wrapper-language');
    await expect(language, "the folder's language").toContainText(/deutsch/i, { timeout: 15000 });
    await expect(
      language.locator('input, select, textarea'),
      'nothing to choose: Plone would ignore it',
    ).toHaveCount(0);

    await page.locator('#page-add .formtabs .item', { hasText: 'Default' }).click();
    const sent = translationCreate(page);
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    expect((await sent).postDataJSON()).not.toHaveProperty('language');
  });

  test("an item in a language folder can't be given another language", async ({ page }) => {
    // Changing it would leave the item in the wrong language's folder.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    for (const [path, name] of [
      ['/de/ueber-uns', /deutsch/i],
      ['/en/about', /english/i],
    ] as const) {
      await page.goto(`${helper.adminUrl}${path}/edit`);
      await helper.openSidebarTab('Page');
      const language = page.locator('#sidebar-metadata .field-wrapper-language');
      await expect(language, `${path} shows its folder's language`).toContainText(name, {
        timeout: 20000,
      });
      await expect(language.locator('input, select, textarea')).toHaveCount(0);
      await helper.cancelEdit();
    }
  });
});

test.describe('Machine languages', () => {
  test('Manage translations offers no create for a machine language, and says it is pending', async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await siteFeatures(page, helper, urls.mockApi, {
      multilingual: true,
      languages: ['en', 'de'],
      machineLanguages: ['de'],
    });

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await expect(row, 'the machine translator makes it').toContainText(/pending/i);
    await expect(createLinks(row), 'nothing for an editor to create').toHaveCount(0);
  });

  test("the toolbar's Add menu offers a translation into a language people translate", async ({
    page,
  }) => {
    // The other half of the next test: without it, a menu that never lists
    // translations would pass that one.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await helper.waitForIframeReady();
    await page.locator('#toolbar-add').click();
    await expect(page.getByRole('link', { name: /translate to deutsch/i })).toBeVisible({
      timeout: 10000,
    });
  });

  test("the toolbar's Add menu offers no translation into a machine language", async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await siteFeatures(page, helper, urls.mockApi, {
      multilingual: true,
      languages: ['en', 'de'],
      machineLanguages: ['de'],
    });

    await page.goto(`${helper.adminUrl}/en/services`);
    await helper.waitForIframeReady();
    await page.locator('#toolbar-add').click();
    await expect(page.locator('#toolbar-add-document, .pastanaga-menu-list').first()).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByRole('link', { name: /translate to deutsch/i })).toHaveCount(0);
  });
});

test.describe('Where each language stands, in Manage translations', () => {
  test('a language a person has not translated yet says so', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await expect(row).toContainText(/missing|not translated/i);
    await expect(createLinks(row), 'and offers to create it').not.toHaveCount(0);
  });

  test('a translation the machine wrote says so', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();
    const { read, patch } = api(page, helper, urls.mockApi);
    await translateServices(page, helper);

    const german = await read('/de/dienstleistungen');
    await patch('/de/dienstleistungen', { blocks: restamp(german.blocks, () => 'machine') });

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await expect(row).toContainText(/machine/i);
    await expect(row).not.toContainText(/manual|review/i);
  });

  test('a translation with one block a person wrote says how many', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();
    const { read, patch } = api(page, helper, urls.mockApi);
    await translateServices(page, helper);

    const german = await read('/de/dienstleistungen');
    await patch('/de/dienstleistungen', {
      blocks: restamp(german.blocks, (block) => (isWhatWeDo(block) ? 'manual' : 'machine')),
    });

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await expect(row).toContainText(/manual/i);
    await expect(row).toContainText(/\b1 block\b/i);
    await expect(row, 'its source has not changed').not.toContainText(/review/i);
  });

  test("a block a person wrote whose original changed since needs review", async ({
    page, urls,
  }) => {
    // A machine block follows its source by itself; a person's doesn't, so
    // a change to its source is theirs to look at.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();
    const { read, patch } = api(page, helper, urls.mockApi);
    await translateServices(page, helper);

    const german = await read('/de/dienstleistungen');
    await patch('/de/dienstleistungen', {
      blocks: restamp(german.blocks, (block) => (isWhatWeDo(block) ? 'manual' : 'machine')),
    });
    const english = await read('/en/services');
    const changed = JSON.parse(
      JSON.stringify(english.blocks).replace('What we do, in English.', 'What we do now, in English.'),
    );
    await patch('/en/services', { blocks: changed });

    const row = await manageTranslationsRow(page, helper, '/en/services', /deutsch/i);
    await expect(row).toContainText(/needs review/i);
    await expect(row).toContainText(/\b1 block\b/i);
  });
});
