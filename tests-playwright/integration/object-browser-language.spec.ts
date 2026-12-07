/**
 * The object browser keeps to the page's language, with a way out.
 *
 * On a multilingual site each language root folder (/en, /de) is a navigation
 * root, as plone.app.multilingual makes it. Picking a link or an image for a
 * German page, an editor wants German pages: Home takes them to the German
 * root, not the site root with every language, and a search looks in German
 * and the items in no language. A page linking to another language (an
 * "information in other languages" page) still can: a "Search within" choice,
 * defaulting to the language root, offers the whole site, and going up from
 * the language root still reaches the other languages.
 *
 * The link, image and other pickers all open this same browser (Volto's
 * ObjectBrowserBody), so it is opened here the usual way, from a text link's
 * Browse button.
 *
 * Fixtures: /de/ueber-uns and /de/angebote; /en/about and /en/services.
 */
import { test, expect } from '../fixtures';
import type { Locator, Page } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/** Edit /de/ueber-uns and open the browser from a link on its paragraph. */
async function openBrowserOnGermanPage(page: Page, helper: AdminUIHelper): Promise<Locator> {
  await page.goto(`${helper.adminUrl}/de/ueber-uns/edit`);
  await helper.waitForIframeReady();
  // The test frontend draws a strip above this page's paragraph, which the
  // selection outline doesn't cover, so the block is selected by its text and
  // the sidebar is waited on, rather than through clickBlockInIframe's check
  // of the outline.
  const text = helper.getIframe().getByText('Wir bauen Dinge auf Deutsch.');
  await expect(async () => {
    await text.click();
    await expect(page.getByText('Body', { exact: true }).first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await helper.selectAllTextInEditor(await helper.getEditorLocator('slate-2'));
  await helper.clickFormatButton('link');
  await helper.waitForLinkEditorPopup();
  await (await helper.getLinkEditorBrowseButton()).click();
  const browser = await helper.waitForObjectBrowser();
  // A link opens on the page's own fragments; its items list the pages.
  await browser.locator('button[aria-label="Sub items"]').click();
  await helper.waitForObjectBrowserLevel();
  return browser;
}

const listed = (page: Page) => page.locator('.object-listing li');

/** The breadcrumb's Home, then the level it lands on. */
async function goHome(helper: AdminUIHelper, browser: Locator) {
  await browser.getByRole('button', { name: 'Home' }).click();
  await helper.waitForObjectBrowserLevel();
}

/** Type into the browser's search box, opening it first if it's closed. */
async function searchFor(helper: AdminUIHelper, browser: Locator, text: string) {
  const box = browser.locator('header .search input');
  if (!(await box.isVisible())) await browser.locator('button[aria-label="Search SVG"]').click();
  await box.fill(text);
  await helper.waitForObjectBrowserLevel();
}

test.describe('object browser: the page\'s language', () => {
  test('Home is the language root, not the site root', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de']);
    const browser = await openBrowserOnGermanPage(page, helper);

    await goHome(helper, browser);
    await expect(listed(page).filter({ hasText: 'Angebote' })).toHaveCount(1);
    // The site root's own items, every language's folder, are not listed.
    await expect(listed(page).filter({ hasText: /^\s*(English|Deutsch)\s*$/ })).toHaveCount(0);
    await expect(listed(page).filter({ hasText: 'Services' })).toHaveCount(0);
  });

  test("a search looks in the page's language", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de']);
    const browser = await openBrowserOnGermanPage(page, helper);

    await searchFor(helper, browser, 'Angebote');
    await expect(listed(page).filter({ hasText: 'Angebote' })).toHaveCount(1, { timeout: 10000 });

    // An English page is not offered on a German page by default. Waited on
    // until the last search's results are gone, so the new search has landed.
    await searchFor(helper, browser, 'Services');
    await expect(listed(page).filter({ hasText: 'Angebote' })).toHaveCount(0, { timeout: 10000 });
    await expect(listed(page).filter({ hasText: 'Services' })).toHaveCount(0);
  });

  test('"Search within" starts at the language root and can be widened to the whole site', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de']);
    const browser = await openBrowserOnGermanPage(page, helper);

    const within = browser.getByRole('combobox', { name: /search within/i });
    await expect(within, 'the browser says where it searches').toBeVisible();
    await expect(within).toContainText('Deutsch');

    await within.click();
    await page.getByRole('option', { name: /whole site|all languages/i }).click();
    await searchFor(helper, browser, 'Services');
    await expect(listed(page).filter({ hasText: 'Services' })).toHaveCount(1, { timeout: 10000 });
  });

  test('going up from the language root reaches the other languages', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.enableMultilingual(['en', 'de']);
    const browser = await openBrowserOnGermanPage(page, helper);

    await goHome(helper, browser);
    await page.locator('button[aria-label="Back"]').first().click();
    await helper.waitForObjectBrowserLevel();
    await expect(listed(page).filter({ hasText: 'English' })).toHaveCount(1);
    await expect(listed(page).filter({ hasText: 'Deutsch' })).toHaveCount(1);
  });
});

test.describe('object browser: a single-language site', () => {
  test('Home is the site root, and there is no language to search within', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // Not made multilingual: /de is a folder like any other.
    const browser = await openBrowserOnGermanPage(page, helper);

    await goHome(helper, browser);
    await expect(listed(page).filter({ hasText: 'Deutsch' })).toHaveCount(1);
    await expect(browser.getByRole('combobox', { name: /search within/i })).toHaveCount(0);
  });
});
