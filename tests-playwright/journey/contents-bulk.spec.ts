import { test, expect, type Page } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import { fixtureFor } from './fixtures';
import { seedFor } from './seedFor';
import { createPage } from './steps';

/**
 * Acting on a SELECTION in the contents view.
 *
 * Single-item cut and paste is already walked by move-page and journey, which
 * go through the row's own menu. What nothing covered is the bulk path: tick
 * several rows, act once, and have it land on all of them. That is a different
 * code path in the admin and a different shape at the adapter — N writes, where
 * a partial failure leaves the selection half-moved and says nothing.
 */
test.beforeAll(async ({}, testInfo) => {
  await seedFor(testInfo);
});

/**
 * The checkbox is the SECOND cell — the first is the drag handle, whose button
 * looks identical to a selector until you click it and nothing is selected.
 *
 * Volto's label on it is also inverted: it reads "Checked" while the row is
 * unselected and "Unchecked" once it is. So this asserts the transition rather
 * than trusting either name to mean what it says.
 */
const selectRow = async (page: Page, name: RegExp) => {
  const row = page.locator('tbody tr').filter({ hasText: name });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  const box = row.locator('td').nth(1).locator('button');
  await box.click();
  await expect(box).toHaveAttribute('aria-label', 'Unchecked', {
    timeout: 10_000,
  });
  return row;
};

const goToContents = async (page: Page, folder: string) => {
  // Client-side, because the clipboard lives in the store and a full load
  // resets it — the same hop moveViaCutPaste makes for the same reason.
  await page.evaluate((url) => {
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `${folder}/contents`);
  await expect(page).toHaveURL(new RegExp(`${folder}/contents$`), {
    timeout: 30_000,
  });
};

test('cut and paste a selection of several documents', async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const { root: ROOT, moveTarget } = fixtureFor(testInfo.project.name);
  const target = moveTarget ?? ROOT;

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);

  const stamp = Date.now();
  const first = `Bulk one ${stamp}`;
  const second = `Bulk two ${stamp}`;
  await createPage(page, helper, ROOT, first);
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await createPage(page, helper, ROOT, second);

  await page.goto(`${helper.adminUrl}${ROOT}/contents`);
  await selectRow(page, new RegExp(first, 'i'));
  await selectRow(page, new RegExp(second, 'i'));

  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await goToContents(page, target);
  await page.getByRole('button', { name: 'Paste', exact: true }).click();

  // BOTH, not just the first. A bulk action that half-lands is the failure
  // worth catching: the listing looks plausible either way.
  for (const title of [first, second]) {
    await expect(
      page.locator('tbody tr').filter({ hasText: new RegExp(title, 'i') }),
      `${title} should have moved`,
    ).toHaveCount(1, { timeout: 30_000 });
  }
});

test('rename a selection, changing every one of them', async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);

  const stamp = Date.now();
  const first = `Rename one ${stamp}`;
  const second = `Rename two ${stamp}`;
  await createPage(page, helper, ROOT, first);
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await createPage(page, helper, ROOT, second);

  await page.goto(`${helper.adminUrl}${ROOT}/contents`);
  await selectRow(page, new RegExp(first, 'i'));
  await selectRow(page, new RegExp(second, 'i'));

  await page.getByRole('button', { name: 'Rename', exact: true }).click();

  // One title field per selected item — the modal is a form over the whole
  // selection, not one document at a time.
  const titles = page.locator('.modal input[id$="_title"], input[id$="_title"]');
  await expect(titles).toHaveCount(2, { timeout: 20_000 });

  const renamedFirst = `${first} renamed`;
  const renamedSecond = `${second} renamed`;
  await titles.nth(0).fill(renamedFirst);
  await titles.nth(1).fill(renamedSecond);

  await page.getByRole('button', { name: /^(Rename|Save|OK)$/ }).last().click();

  for (const title of [renamedFirst, renamedSecond]) {
    await expect(
      page.locator('tbody tr').filter({ hasText: new RegExp(title, 'i') }),
      `${title} should have been renamed`,
    ).toHaveCount(1, { timeout: 30_000 });
  }
});

test('give a selection a tag, and leave its state alone', async ({
  page,
}, testInfo) => {
  // Where the fixture's pages have a list of terms the dialog searches.
  const field = {
    'journey-drupal': 'Topic',
    'journey-strapi': 'categories',
  }[testInfo.project.name];
  test.skip(!field, 'pages in this fixture have no such list');
  test.setTimeout(400_000);
  const slow = { timeout: 60_000 };
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  const stamp = Date.now();
  const titles = [`Tag one ${stamp}`, `Tag two ${stamp}`];
  const paths: string[] = [];
  for (const title of titles) {
    await page.goto(`${helper.adminUrl}${ROOT}`);
    paths.push(await createPage(page, helper, ROOT, title));
  }
  await page.goto(`${helper.adminUrl}${ROOT}/contents`);
  for (const title of titles) await selectRow(page, new RegExp(title, 'i'));
  await page.getByLabel('State and settings', { exact: true }).click();

  const dialog = page.locator('.state-dialog');
  const state = await dialog.locator('.state-current').textContent(slow);
  await dialog.getByRole('textbox', { name: field }).fill('Category 7', slow);
  await dialog
    .locator('.react-select__option')
    .getByText('Category 7', { exact: true })
    .click(slow);
  await dialog.getByRole('button', { name: 'Save changes' }).click(slow);
  await expect(dialog).toBeHidden(slow);

  for (const path of paths) {
    await page.goto(`${helper.adminUrl}${path}`);
    await page.locator('#toolbar-more').click(slow);
    await expect(page.locator('.state-current')).toHaveText(state!, slow);
    await page.getByRole('radio', { name: /^Keep it / }).click(slow);
    // By name, not by the id the CMS keeps.
    await expect(
      page.locator('.state-menu').getByText('Category 7', { exact: true }),
    ).toBeVisible(slow);
  }
});

test('change the state of a selection, in the dialog a page has', async ({
  page,
}, testInfo) => {
  test.setTimeout(400_000);
  const slow = { timeout: 60_000 };
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  const stamp = Date.now();
  const titles = [`State one ${stamp}`, `State two ${stamp}`];
  const paths: string[] = [];
  for (const title of titles) {
    await page.goto(`${helper.adminUrl}${ROOT}`);
    paths.push(await createPage(page, helper, ROOT, title));
  }
  await page.goto(`${helper.adminUrl}${ROOT}/contents`);
  for (const title of titles) await selectRow(page, new RegExp(title, 'i'));

  // One button for what were three.
  await expect(page.getByRole('button', { name: 'Tags', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Properties', exact: true })).toHaveCount(0);
  await page.getByLabel('State and settings', { exact: true }).click();

  const dialog = page.locator('.state-dialog');
  await expect(dialog.getByText('State and settings of 2 pages')).toBeVisible(slow);
  const before = await dialog.locator('.state-current').textContent();
  // What they share besides their state is in sight without choosing anything.
  // What that is differs: Plone is the one with all of it.
  if (/plone/.test(testInfo.project.name)) {
    await expect(dialog.getByRole('radio', { name: /^Keep them / })).toBeChecked(slow);
    for (const name of ['Tags', 'Publishing date', 'Who has access here']) {
      await expect(dialog.getByText(name, { exact: true })).toBeVisible(slow);
    }
  }
  // Whichever this CMS offers first of a new page's state.
  await dialog.locator('.state-menu-transition').first().click(slow);
  // What only one page can have is not asked of two.
  await expect(dialog.getByLabel(/Short name|URL slug|Address/)).toHaveCount(0);
  await dialog.locator('.state-commit').click(slow);
  await expect(dialog).toBeHidden(slow);

  // Both, not just the first.
  for (const path of paths) {
    await page.goto(`${helper.adminUrl}${path}`);
    await page.locator('#toolbar-more').click(slow);
    await expect(page.locator('.state-current')).toBeVisible(slow);
    await expect(page.locator('.state-current')).not.toHaveText(before!, slow);
  }
});
