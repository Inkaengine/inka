/**
 * What the sidebar opens.
 *
 * On the page, only the page's first fieldset (Default) is open; the rest,
 * Layouts among them, open on a click. Selecting a block closes them all, and shows each parent
 * container as its header only, so the selected block's settings come
 * straight after a row per level rather than at the bottom of every parent's
 * form. A parent's chevron opens its settings; the next block selected
 * closes them again.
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

test('only the page\'s first fieldset starts open', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();
  // The admin opens with the title block selected: the page's fieldsets are
  // closed. Going to the page opens the first.
  await expect.poll(() => pageFieldsets(page).count()).toBeGreaterThan(1);
  await expect(openPageFieldsets(page)).toHaveCount(0);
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

  // Selecting a block closes Layouts with the rest of the page.
  await helper.clickBlockInIframe('text-1a');
  await helper.waitForBlockSelectedInAdmin('text-1a');
  await expect(layoutsTitle(page)).not.toHaveClass(/active/);
});

test('selecting a block closes the page and its parents; a chevron opens a parent', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/container-test-page');
  await helper.waitForSidebarOpen();
  const firstTitle = (await pageFieldsets(page).first().textContent())!.trim();

  await helper.clickBlockInIframe('text-1a');
  await helper.waitForBlockSelectedInAdmin('text-1a');

  // The page's fieldsets are all closed, Layouts too.
  await expect(openPageFieldsets(page)).toHaveCount(0);
  await expect(layoutsTitle(page)).not.toHaveClass(/active/);
  // Each parent shows only its header.
  const columns = parentSection(page, /My Columns Section|Columns/);
  const column = parentSection(page, /Left Column|Column/).last();
  await expect(columns.locator('.parent-block-settings')).toBeHidden();
  await expect(column.locator('.parent-block-settings')).toBeHidden();
  await expect(column.locator('.parent-toggle')).toHaveAttribute('aria-expanded', 'false');
  // The selected block's settings are in view.
  await expect(page.locator('#sidebar-properties')).toBeInViewport();

  // The chevron opens the column's settings, and closes them again.
  await column.locator('.parent-toggle').click();
  await expect(column.locator('.parent-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(column.locator('.parent-block-settings')).toBeVisible();
  await expect(columns.locator('.parent-block-settings')).toBeHidden();

  // Another block selected: its parents start closed again.
  await helper.clickBlockInIframe('text-1b');
  await helper.waitForBlockSelectedInAdmin('text-1b');
  await expect(column.locator('.parent-block-settings')).toBeHidden();

  // Back on the page, its first fieldset opens again.
  await page.locator('.page-header .section-title').click();
  await expect(openPageFieldsets(page)).toHaveCount(1);
  await expect(openPageFieldsets(page)).toContainText(firstTitle);
});
