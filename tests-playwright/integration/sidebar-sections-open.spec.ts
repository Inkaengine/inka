/**
 * What the sidebar opens (Mineral).
 *
 * On the page, only the page's first fieldset (Default) is open; the rest,
 * Layouts among them, open on a click. With a block selected the sidebar is
 * one column read outward from the block: its settings are brought to the
 * top, each parent's settings are open just above them, and above those the
 * page's, every fieldset and Layouts open. Scrolling up shows the parents and
 * then the page, with nothing to click open on the way. A parent's chevron
 * closes its settings, until the next block is selected.
 *
 * Fixture: container-test-page — columns-1 ("My Columns Section") holds
 * col-1 ("Left Column"), which holds text-1a and text-1b.
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import type { Page } from '@playwright/test';

const pageFieldsets = (page: Page) => page.locator('#sidebar-metadata .accordion .title');
const openPageFieldsets = (page: Page) =>
  page.locator('#sidebar-metadata .accordion .title.active');
const layoutsTitle = (page: Page) => page.locator('#sidebar-layouts .accordion .title');
const parentSection = (page: Page, title: RegExp) =>
  page.locator('.parent-block-section').filter({
    has: page.locator('.sidebar-section-header:not([data-is-current="true"]) .parent-nav', {
      hasText: title,
    }),
  });
const scroller = (page: Page) => page.locator('.sidebar-content-wrapper');

test("on the page only its first fieldset starts open", async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();
  await expect.poll(() => pageFieldsets(page).count()).toBeGreaterThan(1);
  await page.locator('.page-header .section-title').click();

  await expect(openPageFieldsets(page)).toHaveCount(1);
  await expect(pageFieldsets(page).first()).toHaveClass(/active/);
  await expect(layoutsTitle(page)).not.toHaveClass(/active/);
});

test('an open Layouts is followed by the Regions list, with no blank space', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();
  await page.locator('.page-header .section-title').click();
  await layoutsTitle(page).click();
  await expect(layoutsTitle(page)).toHaveClass(/active/);

  // With the page selected there are no block settings: their empty boxes
  // take no room, so the Regions list starts where Layouts ends.
  const select = page.locator('#sidebar-layouts select');
  await expect(select).toBeVisible();
  const layoutsBottom = await page
    .locator('#sidebar-layouts')
    .evaluate((el) => el.getBoundingClientRect().bottom);
  const regionsTop = await page
    .locator('#sidebar-order')
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(regionsTop - layoutsBottom).toBeLessThanOrEqual(1);
  // And Layouts' own padding is the sections' 16px, not doubled.
  const rowBottom = await page
    .locator('#sidebar-layouts .page-layout-row')
    .last()
    .evaluate((el) => el.getBoundingClientRect().bottom);
  expect(layoutsBottom - rowBottom).toBeLessThanOrEqual(17);
});

test('a selected block has every parent and the whole page open above it; a chevron closes a parent', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();

  await helper.clickBlockInIframe('text-1a');
  await helper.waitForBlockSelectedInAdmin('text-1a');

  // The page's fieldsets are all open, Layouts too.
  const count = await pageFieldsets(page).count();
  expect(count).toBeGreaterThan(1);
  await expect(openPageFieldsets(page)).toHaveCount(count);
  await expect(layoutsTitle(page)).toHaveClass(/active/);
  // Each parent's settings are open.
  const columns = parentSection(page, /My Columns Section|Columns/);
  const column = parentSection(page, /Left Column|Column/).last();
  await expect(columns.locator('.parent-block-settings')).toBeAttached();
  await expect(column.locator('.parent-block-settings')).not.toBeHidden();
  await expect(column.locator('.parent-toggle')).toHaveAttribute('aria-expanded', 'true');
  // The selected block's settings are in view.
  await expect(page.locator('#sidebar-properties')).toBeInViewport();

  // The chevron closes the column's settings, and opens them again.
  await column.locator('.parent-toggle').click();
  await expect(column.locator('.parent-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(column.locator('.parent-block-settings')).toBeHidden();
  await column.locator('.parent-toggle').click();
  await expect(column.locator('.parent-block-settings')).not.toBeHidden();

  // Closed, then another block selected: its parents start open again.
  await column.locator('.parent-toggle').click();
  await helper.clickBlockInIframe('text-1b');
  await helper.waitForBlockSelectedInAdmin('text-1b');
  await expect(column.locator('.parent-toggle')).toHaveAttribute('aria-expanded', 'true');

  // Back on the page, only its first fieldset is open.
  await page.locator('.page-header .section-title').click();
  await expect(openPageFieldsets(page)).toHaveCount(1);
});

test('scrolling up from a selected block reads outward: its parent, then the page', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();
  await helper.clickBlockInIframe('text-1a');
  await helper.waitForBlockSelectedInAdmin('text-1a');

  // The block's settings are at the top of the sidebar, under the stuck rows,
  // so there is a long way to scroll up.
  await expect(page.locator('#sidebar-properties')).toBeInViewport();
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  const column = parentSection(page, /Left Column|Column/).last();
  const columnSettings = column.locator('.parent-block-settings');
  // ...and the column's settings are above it, behind the stuck rows.
  const current = page.locator('.sidebar-section-header[data-is-current="true"]');
  await expect
    .poll(async () => {
      const settingsBottom = await columnSettings.evaluate((el) => el.getBoundingClientRect().bottom);
      const currentTop = await current.evaluate((el) => el.getBoundingClientRect().top);
      return settingsBottom <= currentTop + 1;
    })
    .toBe(true);

  // A little up: the column's settings, the block's parent.
  const top = await scroller(page).evaluate((el) => el.scrollTop);
  const columnTop = await columnSettings.evaluate((el) => {
    const s = el.closest('.sidebar-content-wrapper')!;
    return el.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop;
  });
  await scroller(page).evaluate((el, y) => el.scrollTo(0, y - 120), columnTop);
  await expect(columnSettings).toBeInViewport();
  expect(await scroller(page).evaluate((el) => el.scrollTop)).toBeLessThan(top);
  // The column is marked as the one being read: its row, and a light line
  // round it in the page. Only a mark: the block stays selected.
  const iframe = helper.getIframe();
  const inViewLine = iframe.locator('.volto-hydra-in-view-outline');
  await expect(column.locator('.sidebar-section-header')).toHaveAttribute('data-in-view', 'true');
  await expect(inViewLine).toBeVisible();
  const lineBox = await inViewLine.boundingBox();
  const columnBox = await iframe.locator('[data-block-uid="col-1"]').first().boundingBox();
  expect(Math.abs(lineBox!.x + 4 - columnBox!.x)).toBeLessThan(2);
  expect(Math.abs(lineBox!.width - 8 - columnBox!.width)).toBeLessThan(2);
  await helper.waitForBlockSelectedInAdmin('text-1a');

  // All the way up: the page's settings, open, and no block marked.
  await scroller(page).evaluate((el) => el.scrollTo(0, 0));
  await expect(openPageFieldsets(page).first()).toBeInViewport();
  await expect(page.locator('.sidebar-section-header[data-in-view]')).toHaveCount(0);
  await expect(inViewLine).toHaveCount(0);
  // Nothing moved the selection.
  await helper.waitForBlockSelectedInAdmin('text-1a');
});
