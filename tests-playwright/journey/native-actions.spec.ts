import { test, expect } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import { fixtureFor } from './fixtures';
import { seedFor } from './seedFor';

/**
 * The CMS's own screens, in the menus where the admin's are.
 *
 * WordPress has an editor and a settings page of its own, and its adapter links
 * to them: the page's from More, the site's and the person's from the user menu,
 * in place of the admin's Site Setup and Profile, which need Plone.
 *
 * The assertion is the LINK, not the page behind it: that is the CMS's to show,
 * or its login, if the session there has ended.
 */
test.beforeAll(async ({}, testInfo) => {
  await seedFor(testInfo);
});

/** What each CMS's adapter links to. Plone needs none: its screens are here. */
const SCREENS: Record<string, { page: string[]; user: string[] }> = {
  'journey-wordpress': {
    page: ['Edit in WordPress'],
    user: ['Your profile', 'Site settings'],
  },
  'journey-drupal': { page: [], user: ['Your profile'] },
  'journey-strapi': { page: [], user: ['Your profile'] },
  'journey-plone': { page: [], user: [] },
  'journey-plone-seeded': { page: [], user: [] },
};

test("the CMS's own screens are in the More and user menus", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { root } = fixtureFor(testInfo.project.name);
  const screens = SCREENS[testInfo.project.name];

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${root}`);

  await page.locator('#toolbar-more').click();
  const more = page.locator('.menu-more');
  // The page's title, which is there once the page and its actions are.
  await expect(more.locator('h2').first()).not.toBeEmpty({ timeout: 60_000 });
  // Those that open a new window are the CMS's.
  await expect(more.locator('a[target="_blank"]')).toHaveText(
    screens.page,
    { timeout: 30_000 },
  );

  // The first press closes the menu that is open.
  await page.locator('#toolbar-more').click();
  await expect(more).toHaveCount(0);
  await page.locator('#toolbar-personal').click();
  const user = page.locator('.personal-tools');
  await expect(user.locator('#toolbar-logout')).toBeVisible();
  const links = user.locator('a[target="_blank"]');
  await expect(links).toHaveText(screens.user, { timeout: 30_000 });

  const adminOrigin = new URL(helper.adminUrl).origin;
  for (const link of await links.all()) {
    const href = await link.getAttribute('href');
    expect(new URL(href!).origin).not.toBe(adminOrigin);
    // The CMS's page must not be able to navigate the admin.
    await expect(link).toHaveAttribute('rel', /noopener/);
  }
});
