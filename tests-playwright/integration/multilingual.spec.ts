import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/**
 * Editing a multilingual site.
 *
 * The site's languages live in language root folders (/en, /de), each item
 * carrying its language and the translations linked to it — plone.app.multilingual's
 * model, which the mock reproduces. These tests are about what an editor can do
 * with it: see what a page is translated into, and make a translation that does
 * not exist yet.
 *
 * The fixture pair is /en/about ↔ /de/ueber-uns. /en/services has no
 * translation, so there is something to create.
 *
 * Every test asks for a multilingual site FIRST: the admin reads @site once at
 * boot, and the mock answers per session so the rest of the suite is unaffected.
 *
 * They also reach the views the way an editor does, from the toolbar. A deep
 * link to /manage-translations cannot work: on a server-rendered load Volto
 * fetches the content and the site's features CONCURRENTLY, so the content
 * request goes out before anything knows the site is multilingual and comes
 * back without the translations its view reads. That is Volto's own race, and
 * it bites the same way against a real Plone.
 */

/** Open the page's More menu and follow one of its entries. */
/**
 * Click the block showing `text` in the other language's pane until the
 * sidebar shows its fields. A click before the pane has the admin's page
 * selects nothing, as it would for a person, who would click again; what is
 * waited on is what they would see, the sidebar.
 */
async function clickInOtherLanguageUntilSidebarFollows(page: import('@playwright/test').Page, text: string) {
  const block = page.frameLocator('#translationSourceIframe').locator('[data-block-uid]').filter({ hasText: text }).last();
  await expect(async () => {
    await block.click();
    await expect(page.locator('.compare-language-fields'), 'the sidebar follows the pane that was clicked').toBeVisible();
  }).toPass();
}

async function fromMoreMenu(page: import('@playwright/test').Page, entry: RegExp) {
  await page.locator('#toolbar-body .more').click();
  const link = page.getByRole('link', { name: entry });
  await expect(link, `the More menu offers ${entry}`).toBeVisible({ timeout: 10000 });
  await link.click();
}
/**
 * A new translation opens its editor with the original's blocks copied in, and
 * they are the translator's to save: Add creates the page without them, since
 * the block definitions come from the frontend, which connects in the editor.
 * Wait for the copy on the canvas, then save it as the translator would.
 */
async function keepTheCopy(page: Page, helper: AdminUIHelper) {
  await helper.waitForIframeReady();
  await expect(helper.getIframe().locator('body'), 'the copy is on the canvas').toContainText(
    'What we do, in English.',
    { timeout: 20000 },
  );
  await helper.saveContent();
}

test.describe('Multilingual editing', () => {
  test('a page shows what it is translated into', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about`);
    await fromMoreMenu(page, /manage translations/i);

    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row, 'the German translation is listed').toBeVisible({
      timeout: 15000,
    });
    await expect(row).toContainText('/de/ueber-uns');
  });

  test('the admin keeps the editor\'s own language when the page has another', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // The Contents listing prints each item's Last modified, formatted from
    // the admin's locale by Intl itself: 12/17/2026 in English, 17.12.2026 in
    // German. No message catalogue is involved -- Inka ships only
    // locales/en.json -- so a date is what an editor can actually SEE of the
    // language the admin is in.
    const DAY_IN_ENGLISH = /\d{1,2}\/\d{1,2}\/\d{4}/;
    const DAY_IN_GERMAN = /\d{1,2}\.\d{1,2}\.\d{4}/;
    const listing = page.locator('table tbody');

    // Opening the German folder's own listing is already a German content
    // read, and a content read is the whole trigger: Volto dispatches
    // changeLanguage whenever a response's language differs from the store's.
    // So this first assertion is the one that catches it -- unwire the
    // middleware and the rows read 1.1.2025, in the admin's own chrome.
    await page.goto(`${helper.adminUrl}/de/contents`);
    await expect(listing, 'the listing dates a German folder in English').toContainText(
      DAY_IN_ENGLISH,
      { timeout: 15000 },
    );
    await expect(listing).not.toContainText(DAY_IN_GERMAN);

    // Then the way an editor actually meets it: the page itself.
    await page.goto(`${helper.adminUrl}/de/ueber-uns`);
    await expect(
      page.locator('#toolbar'),
      'the German page is open in the admin',
    ).toBeVisible({ timeout: 15000 });

    await page.goto(`${helper.adminUrl}/de/contents`);
    await expect(listing, 'still English after reading a German page').toContainText(
      DAY_IN_ENGLISH,
      { timeout: 15000 },
    );
    await expect(listing).not.toContainText(DAY_IN_GERMAN);

    // And it did not follow the editor home. changeLanguage writes
    // I18N_LANGUAGE on its way past, and that cookie is the first thing the
    // next boot negotiates from, so a switch that stuck here would open every
    // later session in German too.
    await page.reload();
    await expect(listing, 'and still English on the next load').toContainText(
      DAY_IN_ENGLISH,
      { timeout: 15000 },
    );
    await expect(listing).not.toContainText(DAY_IN_GERMAN);
  });

  test('a page with no translation offers to create one', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);

    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row).toBeVisible({ timeout: 15000 });
    // By destination, not by name: the control is an icon-only link with no
    // accessible name — Volto gives the unlink button an aria-label and this
    // one none, so a screen reader announces nothing to translate with.
    await expect(
      row.locator('a[href$="/create-translation"]'),
      'an untranslated language offers a way to translate it',
    ).toBeVisible();
  });

  test('an existing page can be linked as a translation, and unlinked again', async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // /de/angebote exists already and is nobody's translation: the
    // other way a pair comes about, when both pages were written separately.
    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row).toBeVisible({ timeout: 15000 });

    await row.getByRole('button', { name: /link/i }).click();
    const browser = await helper.waitForObjectBrowser();
    await helper.objectBrowserNavigateToFolder(browser, /Deutsch/);
    // A Document is folderish, as Plone serves it, so clicking its row browses
    // into it; the select control is what picks it.
    await helper.objectBrowserSelectItem(browser, /Angebote/);
    // The table shows the link once it is made.
    await expect(row).toContainText('/de/angebote');

    // Linked, both ways — the point of a translation group.
    const token = helper.authToken;
    const translations = async (path: string) =>
      (
        await page.request.get(`${urls.mockApi}${path}/@translations`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        })
      ).json();
    expect((await translations('/en/services')).items.map((i: any) => i.language)).toEqual(['de']);
    expect((await translations('/de/angebote')).items[0].language).toBe('en');

    // And unlinked again, from the same table — re-entered through the
    // toolbar, because a fresh load of this view races Volto's own site
    // features (see the note at the top of this file).
    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    const linkedRow = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(linkedRow).toContainText('/de/angebote', { timeout: 15000 });
    await linkedRow.getByRole('button', { name: /unlink/i }).click();
    // The table shows the link gone once it is.
    await expect(linkedRow).not.toContainText('/de/angebote');
    expect((await translations('/en/services')).items).toHaveLength(0);
  });

  test('a language-independent field is inherited, not asked for again', async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // A stock Plone shares no tag: this site marks them, as a site can.
    await helper.enableMultilingual(['en', 'de'], { languageIndependent: { Document: ['subjects'] } });

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });

    // Tags are the same in every language, so the schema says so and the form
    // inherits them: the translator SEES the canonical's tags, and has nothing
    // to type — read-only here means the value is rendered, not an input that
    // is merely faded (which is all Volto's `pointer-events: none` does).
    await page
      .locator('#page-add .formtabs .item', { hasText: 'Categorization' })
      .click();
    const tags = page.locator('#page-add .field-wrapper-subjects');
    await expect(
      tags,
      'the field is marked as one the translation inherits',
    ).toHaveClass(/language-independent-field/, { timeout: 15000 });
    await expect(tags.locator('input'), "the canonical's tags, carried over").toHaveValue(
      /design.*build/,
    );
    await expect(
      tags.locator('input:not([readonly]), textarea, select, [contenteditable="true"]'),
      'nothing to type into: there is one home for this value',
    ).toHaveCount(0);

    await page
      .locator('#page-add .formtabs .item', { hasText: 'Default' })
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });

    // And the value came across without anyone typing it.
    const german = await (
      await page.request.get(`${urls.mockApi}/de/dienstleistungen`, {
        headers: {
          Authorization: `Bearer ${helper.authToken}`,
          Accept: 'application/json',
        },
      })
    ).json();
    expect(german.subjects?.sort()).toEqual(['build', 'design']);
  });

  test('translating a page creates it linked, and lands in the editor', async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row).toBeVisible({ timeout: 15000 });
    await row.locator('a[href$="/create-translation"]').click();
    // The add form under the German language root. Inka has no specialist
    // create view — you create, then you edit, as for every other type.
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });

    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();

    // Saved where German belongs, and straight into the editor.
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    const token = helper.authToken;
    const read = async (path: string) =>
      (await page.request.get(`${urls.mockApi}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      })).json();

    // Linked, which is the point of translating rather than adding.
    const linked = await read('/en/services/@translations');
    expect(linked.items.map((i: { language: string }) => i.language)).toEqual(['de']);
    expect(linked.items[0]['@id']).toContain('/de/dienstleistungen');

    // The blocks came with it under ids of their own — including the ones
    // NESTED in a container. A uid naming a block on both pages would leave
    // selection, inline editing and the bridge unable to say which page is
    // meant. `@canonical` is the link back to the original.
    const english = await read('/en/services');
    const german = await read('/de/dienstleistungen');
    const nested = (doc: any) => {
      const grid: any = Object.values(doc.blocks).find(
        (b: any) => b['@type'] === 'gridBlock',
      );
      return { grid, childIds: grid.blocks_layout.items as string[] };
    };
    const sourceGrid = nested(english);
    const copy = nested(german);
    expect(copy.grid['@canonical']).toBe(
      Object.keys(english.blocks).find(
        (id) => english.blocks[id]['@type'] === 'gridBlock',
      ),
    );
    expect(copy.childIds).toHaveLength(2);
    for (const childId of copy.childIds) {
      expect(sourceGrid.childIds, 'a nested block gets an id of its own').not.toContain(
        childId,
      );
      expect(sourceGrid.childIds).toContain(copy.grid.blocks[childId]['@canonical']);
    }
  });

  test('a saved translation renders, and leaves the original alone', async ({
    page, urls,
  }) => {
    // The test above proves the copy is CORRECT in the API. It never looks at
    // the page, so a copy that saved cleanly and rendered as nothing — a block
    // whose uid the frontend can't resolve, a container whose children were
    // copied into the wrong field — would pass it. A translation nobody can
    // read is not a translation.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    // Viewed, not edited: the saved page as a reader gets it. Asserted on the
    // rendered text rather than any one frontend's markup, since every frontend
    // runs this spec.
    await page.goto(`${helper.adminUrl}/de/dienstleistungen`);
    await helper.waitForIframeReady();
    // Which page is on screen, stated — the block text below is copied, so it
    // reads the same on the English original and would pass there too.
    await expect(page.locator('#previewIframe')).toHaveAttribute(
      'src',
      /\/de\/dienstleistungen/,
    );
    const iframe = helper.getIframe();
    await expect(iframe.locator('body'), 'the title that was typed').toContainText(
      'Dienstleistungen',
      { timeout: 15000 },
    );
    // The copied blocks, including the two NESTED in the grid — the ones whose
    // ids were rewritten on the way over, and so the ones a broken copy loses.
    // Still in English: a fresh translation is work to do, not work done.
    await expect(iframe.locator('body'), 'a top-level block came across').toContainText(
      'What we do, in English.',
    );
    await expect(iframe.locator('body'), 'the grid came across').toContainText(
      'What we do',
    );
    for (const nested of ['We design in English.', 'We build in English.']) {
      await expect(iframe.locator('body'), 'a nested block came across').toContainText(
        nested,
      );
    }

    // And the page it was translated FROM is untouched — same blocks, same
    // title. Copying by reference would have shown up here.
    const english = await (
      await page.request.get(`${urls.mockApi}/en/services`, {
        headers: {
          Authorization: `Bearer ${helper.authToken}`,
          Accept: 'application/json',
        },
      })
    ).json();
    expect(english.title).toBe('Services');
    expect(english.language?.token ?? english.language).toBe('en');
  });

  test('editing a page can show it in another language, side by side', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // /en/about is translated into German already.
    await page.goto(`${helper.adminUrl}/en/about/edit`);

    const compare = page.locator('.compare-languages');
    await expect(compare, 'the editor offers the languages this page has').toBeVisible({
      timeout: 20000,
    });
    await compare.getByRole('button', { name: 'de' }).click();

    // The other language is read-only beside the page being edited, drawn by
    // the frontend like everything else in Inka.
    await expect(
      page.frameLocator('#translationSourceIframe').locator('body'),
      'the German page is there to translate from',
    ).toContainText('Wir bauen Dinge auf Deutsch.', { timeout: 20000 });
    // Both panes are editing frames. What makes the compared one read-only is
    // its CONTENT — every block in it is marked read-only — so the bridge
    // collects no editable field and there is nothing to type into.
    await expect(page.locator('#previewIframe')).toHaveAttribute('src', /_edit=true/);
    await expect(
      page.frameLocator('#translationSourceIframe').locator('[contenteditable="true"]'),
      'nothing in the compared page may be typed into',
    ).toHaveCount(0);
  });

  test('selecting the other language shows its fields, read only', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about/edit`);
    await helper.waitForIframeReady();
    await page.locator('.compare-languages').getByRole('button', { name: 'de' }).click();

    // One sidebar, two panes — the same bargain Volto strikes with its two
    // forms: whichever you select is the one the sidebar belongs to.
    const fields = page.locator('.compare-language-fields');
    await expect(fields, 'the sidebar starts on the page being edited').toHaveCount(0);

    // Clicking a block in the other language selects it there — the pane is an
    // editing frame whose blocks are all read-only — and the sidebar shows
    // that block, read-only.
    await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');

    // Working in the page being edited takes the sidebar back.
    await helper.getIframe().locator('[data-block-uid]').first().click();
    await expect(fields).toHaveCount(0);
  });

  // Which pane has control — whose fields the sidebar shows — is the pane the
  // author last pressed or typed in. Both panes report selections the author
  // didn't make: a re-announcement on a resize, scroll or re-render, and the
  // other language answering the admin, which selects there the block that
  // matches the one selected in the page being edited. None of them is the
  // author, and none may move control.
  test.describe('which pane has control', () => {
    const german = (page: Page) => page.frameLocator('#translationSourceIframe');
    const fields = (page: Page) => page.locator('.compare-language-fields');

    async function sideBySide(page: Page) {
      const helper = new AdminUIHelper(page);
      await helper.login();
      await helper.enableMultilingual();
      await page.goto(`${helper.adminUrl}/en/about/edit`);
      await helper.waitForIframeReady();
      await page.locator('.compare-languages').getByRole('button', { name: 'de' }).click();
      // The other language's page is there, as the author sees it before
      // working in it.
      await expect(german(page).locator('body')).toContainText('Über uns', { timeout: 20000 });
      await expect(fields(page), 'the page being edited starts with control').toHaveCount(0);
      return helper;
    }

    /** Which element of the admin page has focus: a pane's frame, or other. */
    const focused = (page: Page) =>
      page.evaluate(() => document.activeElement?.id || document.activeElement?.className || '');

    /** Press `key` until focus is in the frame `id`, as an author tabbing would. */
    async function tabInto(page: Page, key: string, id: string) {
      for (let i = 0; i < 12 && (await focused(page)) !== id; i++) {
        await page.keyboard.press(key);
      }
      expect(await focused(page), `${key} reaches #${id}`).toBe(id);
    }

    /** The admin's next frame: any message a pane sent before it is handled. */
    const nextFrame = (page: Page) =>
      page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    test('the other language re-announcing its selection does not take control back', async ({ page }) => {
      const helper = await sideBySide(page);
      await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');
      await helper.getIframe().locator('[data-block-uid]').first().click();
      await expect(fields(page), 'a click in the page being edited takes control').toHaveCount(0);

      // As on a resize, while the click in that pane is still recent.
      await german(page).locator('body').evaluate(() => window.dispatchEvent(new Event('resize')));
      await nextFrame(page);
      await expect(fields(page), 'control stays with the page being edited').toHaveCount(0);
    });

    test('the page being edited re-announcing its selection does not take control back', async ({ page }) => {
      const helper = await sideBySide(page);
      await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');

      await helper.getIframe().locator('body').evaluate(() => window.dispatchEvent(new Event('resize')));
      await nextFrame(page);
      await expect(fields(page), 'control stays with the other language').toContainText(/\(de\)/);
    });

    test('clicking the block already selected in the page being edited takes control back', async ({ page }) => {
      const helper = await sideBySide(page);
      const selected = helper.getIframe().locator('[data-block-uid="title-1"]');
      await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');

      await selected.click();
      await expect(fields(page), 'the page being edited has control again').toHaveCount(0);
    });

    test('opening the other language leaves focus where the author was', async ({ page }) => {
      const helper = new AdminUIHelper(page);
      await helper.login();
      await helper.enableMultilingual();
      await page.goto(`${helper.adminUrl}/en/about/edit`);
      await helper.waitForIframeReady();
      const button = page.locator('.compare-languages').getByRole('button', { name: 'de' });
      await button.click();
      await expect(german(page).locator('body')).toContainText('Über uns', { timeout: 20000 });
      await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
      // The other language's page focused itself as it loaded.
      expect(await focused(page), 'focus is not taken by the page that opened').not.toBe('translationSourceIframe');
      await expect(fields(page), 'the page being edited keeps control').toHaveCount(0);
    });

    test('tabbing from one pane into the other moves control with it', async ({ page }) => {
      const helper = await sideBySide(page);
      await helper.getIframe().locator('[data-block-uid="title-1"]').click();

      // The other language's pane comes before the page being edited.
      await tabInto(page, 'Shift+Tab', 'translationSourceIframe');
      await expect(fields(page), 'the other language has control').toBeVisible();

      await tabInto(page, 'Tab', 'previewIframe');
      await expect(fields(page), 'the page being edited has control again').toHaveCount(0);
    });
  });

  // The page being edited, loading slowly, settles AFTER a click in the
  // other language: its bridge focuses a field on its own, so by the time the
  // click's BLOCK_SELECTED is handled the editing frame has focus. The click
  // was the author's all the same; judged by focus, it was lost (CI, 1 in
  // many). This page moves focus to the editing frame at exactly that moment.
  test('a click in the other language counts even if the page being edited takes focus as it is handled', async ({ page }) => {
    await page.addInitScript(() => {
      // Registered before the admin's own handler, so it runs first.
      window.addEventListener('message', (event) => {
        const pane = document.getElementById('translationSourceIframe') as HTMLIFrameElement | null;
        if (event.data?.type !== 'BLOCK_SELECTED' || !pane || event.source !== pane.contentWindow) return;
        (document.getElementById('previewIframe') as HTMLIFrameElement).focus();
      });
    });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about/edit`);
    await helper.waitForIframeReady();
    await page.locator('.compare-languages').getByRole('button', { name: 'de' }).click();
    // Before the fix every click was lost here, so this never passed.
    await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');
  });

  test('a block in the other language can be inspected, but not changed', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about/edit`);
    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'de' }).click();

    const german = page.frameLocator('#translationSourceIframe');
    await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');

    // The sidebar shows what was picked, by its type — a block, not the page.
    const fields = page.locator('.compare-language-fields');
    await expect(fields).toContainText(/\(de\)/);

    // Inspectable, not editable: the bridge collects no editable field for a
    // read-only block, so nothing in that pane can be typed into.
    await expect(german.locator('[contenteditable="true"]')).toHaveCount(0);
  });

  test('the page being edited taking focus itself does not take the sidebar from the other language', async ({
    page,
  }) => {
    // The editor focuses a field of its own when it settles on the block it
    // opened with, which on a slow load can come after a click in the other
    // language's pane. Focus the bridge gives itself is not the person working
    // in that pane, and must not take the sidebar back.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about/edit`);
    const edited = helper.getIframe();
    // The editor has settled on its opening block: its field is editable.
    await expect(edited.locator('[contenteditable="true"]').first()).toBeAttached({ timeout: 20000 });
    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'de' }).click();

    await clickInOtherLanguageUntilSidebarFollows(page, 'Über uns');
    const fields = page.locator('.compare-language-fields');

    // What the editor's settling does: select its opening block, focusing
    // its field, from script.
    const announced = page.waitForEvent('console', (msg) =>
      /BLOCK_SELECTED received: title-1 src: selectionChangeListener/.test(msg.text()),
    );
    await edited.locator('body').evaluate(() => {
      const bridge = (window as any).__hydraBridge;
      bridge.selectedBlockUid = null;
      bridge.selectBlock('title-1');
    });
    await announced;

    await expect(fields).toBeVisible();
    await expect(fields).toContainText(/\(de\)/);
  });

  test('selecting a block shows the same block in the other language', async ({
    page, urls,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // A translation made here, so its blocks are copies that record where they
    // came from — the pairing Volto writes and never reads.
    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);
    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);
    await helper.waitForIframeReady();

    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'en' }).click();

    // Pick the block by id, not by what it looks like: each frontend renders
    // this page its own way, and the test is about the pairing.
    const token = helper.authToken;
    const german = await (
      await page.request.get(`${urls.mockApi}/de/dienstleistungen`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      })
    ).json();
    const grid: any = Object.values(german.blocks).find(
      (b: any) => b['@type'] === 'gridBlock',
    );
    const [teaserUid] = grid.blocks_layout.items as string[];
    const canonicalOfSelected = grid.blocks[teaserUid]['@canonical'];
    expect(canonicalOfSelected, 'the copy records where it came from').toBeTruthy();

    const teaser = helper.getIframe().locator(`[data-block-uid="${teaserUid}"]`).first();
    // The other pane shows the block this one was copied from. A click before
    // the page has the admin's data selects nothing (the pane then sits on the
    // title, selected when the page loaded), so click until it shows.
    const pane = page.locator('.source-preview-pane');
    await expect(async () => {
      await teaser.click();
      await expect(pane).toHaveAttribute('data-showing-block', canonicalOfSelected);
    }).toPass();

    // Following along doesn't take the keyboard: the other pane selects its
    // block, and focus stays in the page the author clicked. It used to move
    // there — that pane's blocks are read-only, and the bridge focused a block
    // with nothing to type into so that keys would reach it.
    await page.evaluate(() => new Promise((r) => setTimeout(r, 500)));
    expect(
      await page.evaluate(() => document.activeElement?.id),
      'focus stays in the page the author clicked',
    ).toBe('previewIframe');
    await expect(page.locator('.compare-language-fields'), 'and so does the sidebar').toHaveCount(0);
  });

  test('a block with no counterpart in the other language says so', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // /en/about and /de/ueber-uns were LINKED, not copied from one another, so
    // no block of either records where it came from — there is no pairing to
    // follow. The same happens to a block added after a copy, or one whose
    // original has since been deleted.
    await page.goto(`${helper.adminUrl}/en/about/edit`);
    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'de' }).click();

    await helper
      .getIframe()
      .locator('[data-block-uid]')
      .filter({ hasText: 'We build things in English.' })
      .last()
      .click();

    await expect(
      page.locator('.compare-no-counterpart'),
      'the editor is told, rather than left with a pane that looks broken',
    ).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.source-preview-pane')).toHaveAttribute(
      'data-showing-block',
      '',
    );
  });

  test('a container says when the blocks inside it are still untranslated', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    // Make the translation first: its blocks are copies of the English ones,
    // which nobody has translated yet.
    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);
    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);

    // Read it beside the English original — which is what makes
    // "untranslated" answerable at all.
    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'en' }).click();

    // Select a block INSIDE the grid: that is how an editor gets a blind for
    // the container, and the blind is what hides the copies.
    const teaser = helper
      .getIframe()
      .locator('[data-block-uid]')
      .filter({ hasText: 'We design in English.' })
      .last();
    const marker = page
      .locator('.parent-block-section')
      .filter({ has: page.locator('.nav-title', { hasText: /^Grid$/ }) })
      .locator('.nested-status[data-nested-status="untranslated"]');
    // A click before the page has the admin's data selects nothing, no blind
    // opens, and the marker never renders: click until it shows.
    await expect(async () => {
      await teaser.click();
      await expect(
        marker.first(),
        "the container's blind marks that blocks inside still read as the original",
      ).toBeVisible();
    }).toPass();
    // Both teasers, counted — the marker is a roll-up, not a flag.
    await expect(marker.first()).toHaveAttribute('data-nested-count', '2');
  });

  test('a language shows its own menu, not the whole site in two languages', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about`);
    await helper.waitForIframeReady();
    // Every frontend builds its menu its own way, so this asks the navigation
    // landmarks rather than one frontend's markup.
    const menus = async () =>
      (
        await helper
          .getIframe()
          .locator('nav')
          .evaluateAll((navs) => navs.map((n) => n.textContent || ''))
      ).join(' ');

    // The English tree, and only it: a language root folder is the navigation
    // root for everything inside it, which is what keeps one site's two
    // languages out of each other's menus.
    await expect(helper.getIframe().locator('nav').filter({ hasText: 'Services' }).first()).toBeVisible({ timeout: 15000 });
    expect(
      await menus(),
      'the German pages belong to the German menu',
    ).not.toContain('Angebote');
  });

  test('the site root takes an editor to the default language, as Volto does', async ({ page }) => {
    // plone.app.multilingual sets the root's view to `language-switcher`, a
    // classic Plone view; over the REST API the root is just the root, and
    // Volto's MultilingualRedirector sends `/` to `/<default language>`. The
    // root's own blocks are the home page as it was before the site had
    // language folders: an editor landing there would edit a page no visitor
    // sees.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/`);
    await expect(page).toHaveURL(new RegExp(`^${helper.adminUrl}/en/?$`), { timeout: 15000 });
  });

  test('on a single-language site the root stays the root', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();

    await page.goto(`${helper.adminUrl}/`);
    await helper.waitForIframeReady();
    await expect(page).toHaveURL(new RegExp(`^${helper.adminUrl}/?$`));
  });

  test('the frontend offers the page in its other language, and following it moves the admin', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/about`);
    // Wait for the preview to have rendered before reading anything out of it:
    // a frontend still compiling (Nuxt in dev) is not a missing switcher.
    await helper.waitForIframeReady();
    const iframe = helper.getIframe();

    const switcher = iframe.locator('#language-switcher');
    await expect(switcher, 'the page offers its languages').toBeVisible();
    await expect(
      switcher.locator('[aria-current="true"]'),
      'the language being read is marked as current',
    ).toHaveText(/english/i);

    const german = switcher.getByRole('link', { name: /deutsch/i });
    await expect(german).toHaveAttribute('href', '/de/ueber-uns');
    await german.click();

    // Following it is ordinary navigation inside the preview, which the bridge
    // reports — so the admin ends up on the German page, not just the iframe.
    await expect(page).toHaveURL(/\/de\/ueber-uns/, { timeout: 15000 });
    // The German page is what the preview now shows — asserted on the rendered
    // text rather than any one frontend's markup, since every frontend runs
    // this spec.
    await expect(iframe.locator('body')).toContainText('Über uns', { timeout: 15000 });
  });

  test('a language with no translation offers its language root instead', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await helper.waitForIframeReady();
    const switcher = helper.getIframe().locator('#language-switcher');
    await expect(switcher).toBeVisible();
    // Nothing to read in German yet, so the offer is the German site itself —
    // what Volto's own language selector falls back to.
    await expect(switcher.getByRole('link', { name: /deutsch/i })).toHaveAttribute(
      'href',
      '/de',
    );
  });

  test('translating the copy saves, and the original keeps its own words', async ({
    page, urls,
  }) => {
    // Creating a translation is half the job: the copy arrives in the language
    // it came from, and the point is to type over it. Nothing so far edits a
    // translation at all, so a copy that saved and rendered but could not be
    // EDITED — blocks whose uids the bridge cannot address, a save that wrote
    // back over the original — would pass every test above.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await expect(page).toHaveURL(/\/de\/add\?type=/, { timeout: 15000 });
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });

    const read = async (path: string) =>
      (
        await page.request.get(`${urls.mockApi}${path}`, {
          headers: {
            Authorization: `Bearer ${helper.authToken}`,
            Accept: 'application/json',
          },
        })
      ).json();

    // The copied paragraph, by the text it still carries from the original:
    // translated where the copy opens, and saved once, as a translator does.
    await helper.waitForIframeReady();
    const copied = helper
      .getIframe()
      .locator('[data-block-uid]', { hasText: 'What we do, in English.' })
      .last();
    await expect(copied, 'the copied paragraph is there to translate').toBeVisible({
      timeout: 20000,
    });
    const slateId = await copied.getAttribute('data-block-uid');
    await helper.editBlockTextInIframe(slateId!, 'Was wir machen, auf Deutsch.');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen$/, { timeout: 20000 });

    // It reads that way on the page...
    await helper.waitForIframeReady();
    await expect(helper.getIframe().locator('body')).toContainText(
      'Was wir machen, auf Deutsch.',
      { timeout: 15000 },
    );
    // ...because what was typed is what was saved.
    expect(JSON.stringify((await read('/de/dienstleistungen')).blocks[slateId!].value)).toContain(
      'Was wir machen, auf Deutsch.',
    );

    // The English page is untouched — the copy has ids of its own, so typing
    // into it cannot reach back. This is what `@canonical` being a REFERENCE
    // rather than a shared uid buys.
    const english = await read('/en/services');
    expect(JSON.stringify(english.blocks)).toContain('What we do, in English.');
    expect(JSON.stringify(english.blocks)).not.toContain('Was wir machen');
  });

  test('a folder can be translated too, and lands on its view', async ({ page, urls }) => {
    // A site is not only pages. plone.app.multilingual translates whatever the
    // type is, through the same create — `translation_of` and `language` — and
    // everything above this test happens to be a Document. A folder has no
    // blocks to copy and no visual editor to land in, which is exactly why it
    // is worth walking: the paths that assume both are the ones that break.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/team`);
    await fromMoreMenu(page, /manage translations/i);
    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row, 'a folder offers its languages like anything else').toBeVisible({
      timeout: 15000,
    });
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=Folder/, { timeout: 15000 });

    await page.locator('#page-add #field-title').fill('Mannschaft');
    await page.locator('#toolbar-save').click();

    // A type with no blocks has no canvas to edit, so it lands on its view —
    // not /edit, which for a folder is Volto's flat form and not what the
    // bridge drives.
    await expect(page).toHaveURL(/\/de\/mannschaft$/, { timeout: 20000 });

    const read = async (path: string) =>
      (
        await page.request.get(`${urls.mockApi}${path}`, {
          headers: {
            Authorization: `Bearer ${helper.authToken}`,
            Accept: 'application/json',
          },
        })
      ).json();

    // Linked and in German — the two things a create does for a translation,
    // which the API did for Documents only until this test asked.
    const group = await read('/en/team/@translations');
    expect(group.items.map((i: { language: string }) => i.language)).toEqual(['de']);
    expect(group.items[0]['@id']).toContain('/de/mannschaft');

    const german = await read('/de/mannschaft');
    expect(german['@type']).toBe('Folder');
    expect(german.language?.token ?? german.language).toBe('de');
  });

  test('an image can be translated, and gets a file of its own', async ({ page, urls }) => {
    // A folder has nothing to upload; an image is the other shape of
    // non-Document — a type whose whole point is a binary, where translating
    // means a DIFFERENT file (German screenshot, German poster), not a copy of
    // the same one.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/logo.jpg`);
    await fromMoreMenu(page, /manage translations/i);
    const row = page.locator('#page-manage-translations tbody tr', {
      hasText: /deutsch|german/i,
    });
    await expect(row, 'an image offers its languages like a page').toBeVisible({
      timeout: 15000,
    });
    await row.locator('a[href$="/create-translation"]').click();
    await expect(page).toHaveURL(/\/de\/add\?type=Image/, { timeout: 15000 });

    await page.locator('#page-add #field-title').fill('Logo (Deutsch)');
    // A 1x1 PNG: the German image is its own file, not the English one.
    await page.locator('#page-add input[type="file"]').setInputFiles({
      name: 'logo-de.png',
      mimeType: 'image/png',
      buffer: Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
        0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00,
        0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
        0x00, 0x05, 0xfe, 0x02, 0xfe, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
        0x44, 0xae, 0x42, 0x60, 0x82,
      ]),
    });
    await page.locator('#toolbar-save').click();

    // An image has no blocks, so like a folder it lands on its view — not the
    // add form it came from, and not /edit.
    await expect(page).not.toHaveURL(/\/add\b/, { timeout: 20000 });
    await expect(page).toHaveURL(/\/de\/[^/?#]+$/);

    const group = await (
      await page.request.get(`${urls.mockApi}/en/logo.jpg/@translations`, {
        headers: {
          Authorization: `Bearer ${helper.authToken}`,
          Accept: 'application/json',
        },
      })
    ).json();
    expect(group.items.map((i: { language: string }) => i.language)).toEqual(['de']);
    expect(group.items[0]['@id'], 'the German image is a separate item').toContain(
      '/de/',
    );
  });

  test('a container says when the ORIGINAL has changed since it was translated', async ({
    page, urls,
  }) => {
    // The other half of the same question. `untranslated` finds a copy nobody
    // has touched, and goes quiet the moment German is typed — after that,
    // nothing said the English had moved on, and a translator had to re-read
    // the page to find out. The copy records a fingerprint of what it was made
    // from, so the two can be compared without a diff.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    // The add form has no preview of its own: the copies' fingerprints are
    // taken with the block schemas THIS page's frontend sent. Its preview is
    // showing the page before the translation is made.
    await helper.waitForIframeReady();
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    const auth = {
      Authorization: `Bearer ${helper.authToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    // Translate the two copied teasers, so neither is "untranslated" any more
    // and only the fingerprint can answer.
    const german = await (
      await page.request.get(`${urls.mockApi}/de/dienstleistungen`, { headers: auth })
    ).json();
    const germanGrid: any = Object.values(german.blocks).find(
      (b: any) => b['@type'] === 'gridBlock',
    );
    const germanTeasers = germanGrid.blocks_layout.items as string[];
    // Each copy records a fingerprint of ITS original: the two originals say
    // different things, so the two fingerprints differ.
    const fingerprints = germanTeasers.map(
      (uid) => germanGrid.blocks[uid]['@translation']?.fingerprint,
    );
    expect(fingerprints).toHaveLength(2);
    for (const fp of fingerprints) expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(fingerprints[0]).not.toBe(fingerprints[1]);
    for (const [i, uid] of germanTeasers.entries()) {
      germanGrid.blocks[uid].title = `Deutscher Titel ${i + 1}`;
      germanGrid.blocks[uid].description = `Deutsche Beschreibung ${i + 1}`;
    }
    await page.request.patch(`${urls.mockApi}/de/dienstleistungen`, {
      headers: auth,
      data: { blocks: german.blocks },
    });

    // Now the ENGLISH changes: someone rewrites one teaser.
    const english = await (
      await page.request.get(`${urls.mockApi}/en/services`, { headers: auth })
    ).json();
    const englishGrid: any = Object.values(english.blocks).find(
      (b: any) => b['@type'] === 'gridBlock',
    );
    const [firstEnglishTeaser] = englishGrid.blocks_layout.items as string[];
    englishGrid.blocks[firstEnglishTeaser].description =
      'We design in English, but differently now.';
    await page.request.patch(`${urls.mockApi}/en/services`, {
      headers: auth,
      data: { blocks: english.blocks },
    });
    // One English teaser changed, the other did not.
    const englishAfter = await (
      await page.request.get(`${urls.mockApi}/en/services`, { headers: auth })
    ).json();
    const gridAfter: any = Object.values(englishAfter.blocks).find(
      (b: any) => b['@type'] === 'gridBlock',
    );
    const [firstAfter, secondAfter] = gridAfter.blocks_layout.items as string[];
    expect(gridAfter.blocks[firstAfter].description).toBe('We design in English, but differently now.');
    expect(gridAfter.blocks[secondAfter].description).toBe(
      englishGrid.blocks[secondAfter].description,
    );

    // Re-open the translation beside its original.
    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);
    const compare = page.locator('.compare-languages');
    await expect(compare).toBeVisible({ timeout: 20000 });
    await compare.getByRole('button', { name: 'en' }).click();

    await helper.waitForIframeReady();
    const teaser = helper
      .getIframe()
      .locator('[data-block-uid]')
      .filter({ hasText: 'Deutscher Titel' })
      .last();
    await expect(teaser).toBeVisible({ timeout: 20000 });
    await teaser.click();

    const marker = page
      .locator('.parent-block-section')
      .filter({ has: page.locator('.nav-title', { hasText: /^Grid$/ }) })
      .locator('.nested-status[data-nested-status="stale"]');
    await expect(
      marker.first(),
      "the container's blind marks that a block's original has changed",
    ).toBeVisible({ timeout: 10000 });
    // ONE of the two teasers was rewritten in English; the other is current.
    await expect(marker.first()).toHaveAttribute('data-nested-count', '1');
    // And an editor can SEE it: `toBeVisible` passes an 8px box with no
    // colour, which is what this marker was until it had a style of its own.
    await expect(marker.first()).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });

  test('bringing a block up to date moves its fingerprint forward', async ({
    page, urls,
  }) => {
    // The half that makes the markers usable. A stale marker nobody can clear
    // is worse than none: translators learn to ignore it, and the ones that
    // matter go unseen with it. Doing the work has to be what clears it — and
    // the record of that has to be in the CONTENT, not just on screen.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    const auth = {
      Authorization: `Bearer ${helper.authToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };
    const read = async (path: string) =>
      (await page.request.get(`${urls.mockApi}${path}`, { headers: auth })).json();
    const slateOf = (doc: any) => {
      const id = Object.keys(doc.blocks).find(
        (key) =>
          doc.blocks[key]['@type'] === 'slate' &&
          JSON.stringify(doc.blocks[key].value ?? '').includes('What we do'),
      );
      return { id, block: id ? doc.blocks[id] : null };
    };

    const germanBefore = await read('/de/dienstleistungen');
    const { id: slateUid, block: slateBefore } = slateOf(germanBefore);
    expect(slateUid, 'the copied paragraph is there').toBeTruthy();
    const fingerprintBefore = slateBefore['@translation'].fingerprint;
    expect(fingerprintBefore, 'the copy recorded what it was made from').toBeTruthy();
    // A block with words nobody touches: a teaser in the grid. (The grid
    // itself holds no words of its own, so it has nothing to fingerprint.)
    const teaserOf = (doc: any) => {
      const grid: any = Object.values(doc.blocks).find(
        (b: any) => b['@type'] === 'gridBlock',
      );
      return Object.values(grid.blocks).find(
        (b: any) => b['@type'] === 'teaser' && JSON.stringify(b).includes('Design'),
      ) as any;
    };
    const untouched = teaserOf(germanBefore);
    const untouchedFingerprint = untouched['@translation'].fingerprint;
    expect(untouchedFingerprint, 'the teaser recorded what it was made from').toBeTruthy();

    // The English paragraph is rewritten, which is what makes the copy stale.
    const english = await read('/en/services');
    const { id: englishSlate } = slateOf(english);
    english.blocks[englishSlate!].value = [
      { type: 'p', children: [{ text: 'What we do, said differently.' }] },
    ];
    await page.request.patch(`${urls.mockApi}/en/services`, {
      headers: auth,
      data: { blocks: english.blocks },
    });

    // The translator rewrites the German to match, on the page, and saves.
    // Note there is no comparison open: catching up is recorded whether or not
    // the editor happened to be reading the other language.
    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);
    await helper.waitForIframeReady();
    await helper.editBlockTextInIframe(slateUid!, 'Was wir machen, anders gesagt.');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen$/, { timeout: 20000 });

    const germanAfter = await read('/de/dienstleistungen');
    const { block: slateAfter } = slateOf(germanAfter);
    expect(
      slateAfter?.['@translation']?.fingerprint ??
        germanAfter.blocks[slateUid!]['@translation'].fingerprint,
      'the block that was rewritten records the English it has caught up with',
    ).not.toBe(fingerprintBefore);

    const untouchedAfter = teaserOf(germanAfter);
    expect(
      untouchedAfter['@translation'].fingerprint,
      'a block nobody touched keeps the fingerprint it had',
    ).toBe(untouchedFingerprint);
  });

  test('a block a person wrote can be handed back to machine translation', async ({
    page, urls,
  }) => {
    // Inka's Translate copies blocks as a person's (`by: "manual"`), which a
    // machine translator never writes over. Handing one back makes it the
    // machine's, with no fingerprint, so the machine translates it afresh.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    const auth = { Authorization: `Bearer ${helper.authToken}`, Accept: 'application/json' };
    const read = async (path: string) =>
      (await page.request.get(`${urls.mockApi}${path}`, { headers: auth })).json();
    const slateOf = (doc: any) =>
      Object.keys(doc.blocks).find(
        (key) =>
          doc.blocks[key]['@type'] === 'slate' &&
          JSON.stringify(doc.blocks[key].value ?? '').includes('What we do'),
      )!;

    const before = await read('/de/dienstleistungen');
    const slateUid = slateOf(before);
    expect(before.blocks[slateUid]['@translation'].by, 'a copy is a person\'s').toBe('manual');

    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);
    await helper.waitForIframeReady();
    await helper.clickBlockInIframe(slateUid);
    await page.locator('.sidebar-section-header[data-is-current="true"] .menu-trigger').click();
    await page.locator('[data-action="hand-back"]').click();
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen$/, { timeout: 20000 });

    const after = await read('/de/dienstleistungen');
    expect(after.blocks[slateUid]['@translation']).toEqual({ by: 'machine' });
    expect(after.blocks[slateUid]['@canonical']).toBe(before.blocks[slateUid]['@canonical']);
  });

  test('the markers do not wait for a comparison to be switched on', async ({
    page,
  }) => {
    // A translator opening a German page wants to know what needs doing
    // BEFORE deciding to read the English beside it. The answers come from the
    // page this one was translated from, which the form already reads when the
    // page opens — so nothing here needs the comparison pane.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual();

    await page.goto(`${helper.adminUrl}/en/services`);
    await fromMoreMenu(page, /manage translations/i);
    await page
      .locator('#page-manage-translations tbody tr', { hasText: /deutsch/i })
      .locator('a[href$="/create-translation"]')
      .click();
    await page.locator('#page-add #field-title').fill('Dienstleistungen');
    await page.locator('#toolbar-save').click();
    await expect(page).toHaveURL(/\/de\/dienstleistungen\/edit/, { timeout: 20000 });
    await keepTheCopy(page, helper);

    // Re-opened cold: no comparison, nothing clicked but the block itself.
    await page.goto(`${helper.adminUrl}/de/dienstleistungen/edit`);
    await helper.waitForIframeReady();
    await expect(
      page.locator('.compare-language.active'),
      'no comparison is open',
    ).toHaveCount(0);

    const teaser = helper
      .getIframe()
      .locator('[data-block-uid]')
      .filter({ hasText: 'We design in English.' })
      .last();
    const marker = page
      .locator('.parent-block-section')
      .filter({ has: page.locator('.nav-title', { hasText: /^Grid$/ }) })
      .locator('.nested-status[data-nested-status="untranslated"]');
    await expect(async () => {
      await teaser.click();
      await expect(
        marker.first(),
        'the copies are flagged without anyone opening the other language',
      ).toBeVisible();
    }).toPass();
    await expect(marker.first()).toHaveAttribute('data-nested-count', '2');
  });

  test('a shared field is inherited on a translation, and owned by the default language', async ({
    page,
  }) => {
    // The add form shows a language-independent field as inherited. It is the
    // same value afterwards — one value for the whole translation group — so
    // the edit form has to say the same thing, or the editor gets a second
    // place to type it that quietly disagrees with the first.
    const helper = new AdminUIHelper(page);
    await helper.login();
    // A stock Plone shares no tag: this site marks them, as a site can.
    await helper.enableMultilingual(['en', 'de'], { languageIndependent: { Document: ['subjects'] } });

    await page.goto(`${helper.adminUrl}/de/ueber-uns/edit`);
    await helper.openSidebarTab('Page');
    const germanTags = page.locator('#sidebar-metadata .field-wrapper-subjects');
    await expect(germanTags, 'the translation inherits the tags').toHaveClass(
      /language-independent-field/,
      { timeout: 20000 },
    );
    await expect(germanTags.locator('input')).toHaveValue(/design/);
    await expect(
      germanTags.locator('input:not([readonly]), textarea, select'),
      'nothing to type into on a translation',
    ).toHaveCount(0);

    // The page in the site's default language is where that value lives, so
    // there it is an ordinary field.
    await page.goto(`${helper.adminUrl}/en/about/edit`);
    await helper.openSidebarTab('Page');
    const englishTags = page.locator('#sidebar-metadata .field-wrapper-subjects');
    await expect(
      englishTags.locator('input').first(),
      'the default language owns it, and can change it',
    ).toBeVisible({ timeout: 20000 });
    await expect(englishTags).not.toHaveClass(/readonly-field/);
  });
});
