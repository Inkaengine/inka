import { test, expect, type Page } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import { seedFor } from './seedFor';

/**
 * A site's spaces in Contents: its pages, and its menus.
 *
 * WordPress keeps menus apart from pages. The contract suite arranges one
 * through the adapter; an editor does it here, from the home icon at the start
 * of the Contents breadcrumb.
 */
test.beforeAll(async ({}, testInfo) => {
  await seedFor(testInfo);
});

const row = (page: Page, name: string | RegExp) =>
  page.locator('#page-contents tbody tr').filter({
    has: page.getByRole('link', { name, exact: true }),
  });

const act = async (page: Page, entry: string, action: string) => {
  await page.getByRole('button', { name: `Actions for ${entry}` }).click();
  await page.locator('.dropdown-popup').getByText(action).click();
};

const labels = (page: Page) =>
  page.locator('#page-contents tbody tr td:nth-child(2)');

test('an editor arranges a menu', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'journey-wordpress',
    'its menu is its pages, so it has one space',
  );
  test.setTimeout(400_000);
  // PHP-WASM: a second or more for each request.
  const slow = { timeout: 60_000 };

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}/news/contents`);
  const trail = page.locator('.contents-breadcrumbs');
  await expect(trail).toContainText('Pages', slow);
  await trail.getByTitle('Everything on this site').first().click();

  await expect(row(page, 'Pages')).toBeVisible(slow);
  await row(page, 'Primary').getByRole('link').click();
  await expect(row(page, 'Not in this menu')).toBeVisible(slow);

  await test.step('add links', async () => {
    for (const label of ['Standards', 'Help & advice']) {
      await page.getByText('Add a link').click();
      await page.getByLabel('Label').fill(label);
      await page.getByLabel('Web address').fill('https://example.org/');
      await page.getByRole('button', { name: 'Save' }).click();
      await expect(row(page, label)).toBeVisible(slow);
    }
  });

  await test.step('add a page', async () => {
    await page.getByText('Add a page').click();
    const picker = page.locator('.object-browser');
    await helper.objectBrowserSelectItem(picker, /^archive$/i);
    await expect(row(page, 'Archive')).toContainText('/archive', slow);
  });

  await test.step('reorder', async () => {
    await act(page, 'Help & advice', 'Move up');
    const at = async (label: string) =>
      (await labels(page).allInnerTexts()).indexOf(label);
    await expect
      .poll(async () => (await at('Help & advice')) - (await at('Standards')), slow)
      .toBe(-1);
  });

  await test.step('put one under another, and bring it back', async () => {
    await act(page, 'Standards', 'Put under Help & advice');
    await expect(row(page, 'Standards')).toHaveCount(0, slow);
    await row(page, 'Help & advice').getByRole('link').click();
    await expect(row(page, 'Standards')).toBeVisible(slow);
    await expect(trail).toContainText('Help & advice');
    await act(page, 'Standards', 'Move up a level');
    await expect(page.getByText('Nothing here yet')).toBeVisible(slow);
    await trail.getByRole('link', { name: 'Primary' }).click();
    await expect(row(page, 'Standards')).toBeVisible(slow);
  });

  await test.step('change a label', async () => {
    await act(page, 'Standards', 'Change the label');
    await page.getByLabel('Label').fill('Our standards');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(row(page, 'Our standards')).toBeVisible(slow);
  });

  await test.step('take one out, and put it back', async () => {
    await act(page, 'Archive', 'Remove from menu');
    await expect(row(page, 'Archive')).toHaveCount(0, slow);
    await row(page, 'Not in this menu').getByRole('link').click();
    await act(page, 'Archive', 'Put back in the menu');
    await expect(row(page, 'Archive')).toHaveCount(0, slow);
    await trail.getByRole('link', { name: 'Primary' }).click();
    await expect(row(page, 'Archive')).toBeVisible(slow);
  });

  await test.step('the page itself was never touched', async () => {
    await trail.getByTitle('Everything on this site').first().click();
    await row(page, 'Pages').getByRole('link').click();
    await expect(page.locator('tr[aria-label="/archive"]')).toBeVisible(slow);
  });
});
