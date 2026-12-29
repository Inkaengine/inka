import { test, expect, type Page } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import { fixtureFor } from './fixtures';
import { seedFor } from './seedFor';
import {
  findImageBlockUid,
  reloadsListing,
  waitForBlocks,
  waitForEditorSchema,
} from './steps';

/**
 * A site's spaces in Contents: its pages, its uploads, and its menus.
 *
 * WordPress keeps the last two apart from pages. The contract suite reaches
 * them through the adapter; an editor does it here, from the home icon at the start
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

  await test.step('reorder by dragging', async () => {
    const handle = (label: string) =>
      row(page, label).getByRole('button', { name: 'Drag to reorder' });
    const from = (await handle('Standards').boundingBox())!;
    const to = (await handle('Help & advice').boundingBox())!;
    await page.mouse.move(from.x + 5, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 5, to.y + to.height / 2, { steps: 10 });
    await reloadsListing(page, () => page.mouse.up());
    // As WordPress has it, not only as it was dropped.
    await page.reload();
    await expect(row(page, 'Standards')).toBeVisible(slow);
    const names = await labels(page).allInnerTexts();
    expect(names.indexOf('Standards')).toBe(names.indexOf('Help & advice') - 1);
    await act(page, 'Help & advice', 'Move up');
    await expect
      .poll(async () => (await labels(page).allInnerTexts()).indexOf('Standards'), slow)
      .toBe(names.indexOf('Help & advice'));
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

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('an editor looks after the uploads', async ({ page }, testInfo) => {
  test.skip(
    testInfo.project.name !== 'journey-wordpress',
    'its uploads are not a space of their own',
  );
  test.setTimeout(300_000);
  const slow = { timeout: 60_000 };
  const file = (name: string) =>
    page.locator('#page-contents tbody tr').filter({ hasText: name });

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}/contents?space=all`);
  await row(page, 'Media').getByRole('link').click(slow);

  await test.step('upload two', async () => {
    const files = ['harbour.png', 'lighthouse.png'].map((name) => ({
      name,
      mimeType: 'image/png',
      buffer: PNG_1X1,
    }));
    // Uploading is behind the loading screen until the files are listed.
    await expect(page.getByText(/^\d+ of \d+ files$/)).toBeVisible(slow);
    await page.locator('#page-contents input[type="file"]').setInputFiles(files);
    await expect(file('harbour.png')).toBeVisible(slow);
    await expect(file('lighthouse.png')).toBeVisible(slow);
    // Drawn, not only listed.
    await expect
      .poll(
        () =>
          file('harbour.png')
            .locator('img')
            .evaluate((img: HTMLImageElement) => img.naturalWidth),
        slow,
      )
      .toBeGreaterThan(0);
  });

  await test.step('find one', async () => {
    await page.getByLabel('Search files').fill('harbour');
    await expect(file('lighthouse.png')).toHaveCount(0, slow);
    await expect(file('harbour.png')).toBeVisible();
  });

  await test.step('describe it', async () => {
    await file('harbour.png').getByRole('button', { name: /^Edit/ }).click();
    await page.getByLabel('Name').fill('Boats in the harbour');
    await page.getByLabel(/^What it shows/).fill('Two boats');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(file('Boats in the harbour')).toBeVisible(slow);
    await file('harbour.png').getByRole('button', { name: /^Edit/ }).click();
    await expect(page.getByLabel(/^What it shows/)).toHaveValue('Two boats');
    await page.getByRole('button', { name: 'Cancel' }).click();
  });

  await test.step('delete it', async () => {
    await file('harbour.png').getByRole('button', { name: /^Delete/ }).click();
    const dialog = page.locator('.ui.modal');
    await expect(dialog).toContainText('deleted for good');
    await dialog.getByRole('button', { name: 'Delete' }).click(slow);
    await expect(file('harbour.png')).toHaveCount(0, slow);
  });

  await page.getByLabel('Search files').fill('');
  await expect(file('lighthouse.png')).toBeVisible(slow);
});

test('an editor picks from the uploads and from a menu', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'journey-wordpress',
    'its picker has the pages alone, which hold its uploads and its menu',
  );
  test.setTimeout(400_000);
  const slow = { timeout: 60_000 };

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}/contents?space=media`);
  // Uploading is behind the loading screen until the files are listed.
  await expect(page.getByText(/^\d+ of \d+ files$/)).toBeVisible(slow);
  await page
    .locator('#page-contents input[type="file"]')
    .setInputFiles(
      ['the-harbour-wall-at-low-tide.png', 'quay.png'].map((name) => ({
        name,
        mimeType: 'image/png',
        buffer: PNG_1X1,
      })),
    );
  const stored = page.getByRole('link', { name: 'quay.png' });
  await expect(stored).toBeVisible(slow);
  const address = (await stored.getAttribute('href'))!;

  await page.goto(`${helper.adminUrl}/contents?space=menu:primary`);
  await page.getByText('Add a page').click(slow);
  // A menu takes pages, so there is nowhere else to pick from.
  await expect(page.locator('.object-browser .breadcrumbs')).not.toContainText(
    'Pages',
  );
  await helper.objectBrowserSelectItem(page.locator('.object-browser'), /^news$/i);
  await expect(row(page, 'News').first()).toContainText('/news', slow);

  await page.goto(
    `${helper.adminUrl}${fixtureFor(testInfo.project.name).withImage}/edit`,
  );
  await waitForBlocks(helper);
  await waitForEditorSchema(page);
  const block = (await findImageBlockUid(helper))!;
  await helper.clickBlockInIframe(block);

  const sidebar = page.locator('#sidebar-properties');
  const link = sidebar.locator('.field-wrapper-href').first();
  const picker = page.locator('.object-browser');
  const place = (name: string) =>
    picker.getByRole('button', { name, exact: true });

  await test.step('an image, from the uploads', async () => {
    await sidebar.getByRole('button', { name: 'Clear image' }).click();
    await sidebar
      .locator('.field-wrapper-url')
      .first()
      .getByRole('button', { name: 'Open object browser' })
      .click();
    // Images are uploads here, so it opens on them and has nowhere else to go.
    await expect(picker.locator('.breadcrumbs')).toContainText('Media', slow);
    await expect(place('Home')).toHaveCount(0);
    await picker.locator('[title^="' + address + '"]').click(slow);
    await expect(picker).toHaveCount(0);
    await expect(
      helper.getIframe().locator(`[data-block-uid="${block}"] img`),
    ).toHaveAttribute('src', address, slow);
  });

  await test.step('from the keyboard, in rows that line up', async () => {
    await helper.openObjectBrowserFromField(link);
    await place('Home').press('Enter');
    await place('Pages').press('Enter');
    // The top of the pages has a Home of its own.
    await expect(picker.locator('.breadcrumbs')).not.toContainText(
      'with-image',
      slow,
    );
    await place('Home').press('Enter');
    await place('Media').press('Enter');
    const files = picker.locator('.object-listing li');
    await expect(files.filter({ hasText: 'quay' }).first()).toBeVisible(slow);
    // However long its title, a file's icon is under the one above it.
    const icons = files.locator('svg');
    const lefts = await icons.evaluateAll((all) =>
      all.map((icon) => Math.round(icon.getBoundingClientRect().left)),
    );
    expect(lefts.length).toBeGreaterThan(1);
    expect([...new Set(lefts)]).toHaveLength(1);
  });

  await test.step('the page an entry of a menu is for', async () => {
    await place('Home').press('Enter');
    await place('Primary').click();
    const entries = picker.locator('.object-listing li');
    await expect(entries.first()).toBeVisible(slow);
    // The bucket is where a menu keeps what was taken out of it.
    await expect(picker).not.toContainText('Not in this menu');
    await entries.filter({ hasText: '/news' }).first().locator('.ob-place').click();
    await expect(picker).toHaveCount(0, slow);
    await expect(link).toContainText('News', slow);
  });

  await test.step('they are what WordPress keeps', async () => {
    await page.locator('#toolbar-save').click();
    await expect(page).not.toHaveURL(/\/edit$/, slow);
    await expect(
      helper.getIframe().locator(`a[href$="/news"] img[src="${address}"]`),
    ).toBeVisible(slow);
  });
});
