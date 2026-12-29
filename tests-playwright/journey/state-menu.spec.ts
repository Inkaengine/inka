import { test, expect } from '@playwright/test';
import { AdminUIHelper } from '../helpers/AdminUIHelper';
import { fixtureFor } from './fixtures';
import { seedFor } from './seedFor';
import { seedWordPress } from './seedWordPress';
import { browseListing, createPage, waitForBlocks } from './steps';

/**
 * Status and access, in one menu.
 *
 * The claim being tested is not that a transition works — the contract suite
 * covers that against each CMS directly. It is the thing only a browser can
 * show: that opening the menu and choosing an entry does NOT change anything
 * until you commit, and that the two entries this absorbed are gone from the
 * menu they used to live in.
 *
 * Volto's own control fired the transition on selection, so "chose it and
 * nothing happened yet" is precisely the regression to guard.
 */
test.beforeAll(async ({}, testInfo) => {
  await seedFor(testInfo);
});

const openMore = async (page: import('@playwright/test').Page) => {
  const more = page.locator('#toolbar-more');
  await more.waitFor({ state: 'visible', timeout: 30_000 });
  await more.click();
};

test('the state menu shows what the adapter offered', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await openMore(page);

  const menu = page.locator('.state-menu');
  const present = await menu
    .waitFor({ state: 'visible', timeout: 30_000 })
    .then(() => true)
    .catch(() => false);

  // An adapter without `state` renders nothing here, same as Volto does for
  // content with no workflow. Say which path ran rather than pass silently.
  // eslint-disable-next-line no-console
  console.log(`[state-menu] menu present: ${present}`);
  if (!present) return;

  // The current state, named. This comes from the adapter's own label, not
  // from a table in the admin.
  await expect(page.locator('.state-current')).not.toBeEmpty();

  // Transitions come from state.get and are there immediately; the access
  // entry arrives with state.getForms, which is deliberately a second request
  // made when the menu opens. Reading the list before it lands sees only half
  // the menu — which is what this spec did first time out.
  const update = page.locator('[data-entry-id="update"]');
  const hasUpdate = await update
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);

  const entries = page.locator('.state-menu-entry');
  // eslint-disable-next-line no-console
  console.log(
    `[state-menu] entries: ${(await entries.allTextContents()).join(' | ')}`,
  );
  expect(await entries.count()).toBeGreaterThan(0);

  // Only a CMS with per-document grants has one, so its absence is a real
  // answer rather than a failure — but if it is there it must open like any
  // other entry, because it IS one.
  // eslint-disable-next-line no-console
  console.log(`[state-menu] stay-here entry: ${hasUpdate}`);
  if (hasUpdate) {
    await update.click();
    await expect(page.locator('.state-commit')).toBeVisible({ timeout: 15_000 });
  }
});

test('choosing an entry changes nothing until it is committed', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await openMore(page);

  const menu = page.locator('.state-menu');
  if (
    !(await menu
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false))
  ) {
    return;
  }

  const before = await page.locator('.state-current').textContent();
  const entry = page.locator('.state-menu-entry').first();
  const label = await entry.textContent();
  await entry.click();

  // The choice stays in sight.
  await expect(entry).toBeVisible();

  // The whole point. Volto's control dispatched the transition from its
  // select's onChange; this one waits, and says what it is about to do.
  const commit = page.locator('.state-commit');
  await expect(commit).toBeVisible({ timeout: 15_000 });

  await page.reload();
  await openMore(page);
  // The page is loaded again from the start, which against WordPress is slow.
  await expect(page.locator('.state-current')).toHaveText(before ?? '', {
    timeout: 60_000,
  });
  // eslint-disable-next-line no-console
  console.log(`[state-menu] "${label?.trim()}" chosen and left cleanly`);
});

test('sharing and working copy no longer sit beside it', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await openMore(page);

  const menu = page.locator('.state-menu');
  if (
    !(await menu
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => true)
      .catch(() => false))
  ) {
    // Nothing absorbed them, so they must still be reachable. Withdrawing an
    // entry with nothing to replace it would remove the feature outright.
    return;
  }

  // These are Volto's own entries, withdrawn by the component that took over
  // what they did. Two ways to reach sharing is worse than either alone.
  await expect(page.locator('#toolbar-more a[href$="/sharing"]')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: /working copy/i }),
  ).toHaveCount(0);
});

/**
 * The working-copy round trip, through the menu.
 *
 * This is the design's sharpest claim: checking out a draft is a STATE CHANGE,
 * not a separate screen. So it has to behave like every other entry — open a
 * dialog, change nothing until committed — and then do the one thing no other
 * transition does, which is leave you somewhere else.
 *
 * Only Plone has working copies of the three, so this asserts nothing where
 * they are absent rather than being skipped.
 */
test('checking out a draft moves the session to it, and back again', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const { root: ROOT } = fixtureFor(testInfo.project.name);

  const helper = new AdminUIHelper(page);
  await helper.login();
  await page.goto(`${helper.adminUrl}${ROOT}`);
  await openMore(page);

  const checkout = page.locator('[data-entry-id="checkout"]');
  const offered = await checkout
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true)
    .catch(() => false);

  // eslint-disable-next-line no-console
  console.log(`[working-copy] checkout offered: ${offered}`);
  if (!offered) return;

  await checkout.click();

  // Said before it happens, not discovered after.
  await expect(page.locator('.state-relocates')).toBeVisible({
    timeout: 10_000,
  });
  // Still on the original: opening the dialog must not have checked anything
  // out.
  expect(new URL(page.url()).pathname).toBe(ROOT);

  await page.locator('.state-commit').click();

  // The copy lives somewhere else and the editor follows it there.
  await page.waitForURL((url) => url.pathname !== ROOT, { timeout: 30_000 });
  const copyPath = new URL(page.url()).pathname;
  // eslint-disable-next-line no-console
  console.log(`[working-copy] landed on ${copyPath}`);
  expect(copyPath).not.toBe(ROOT);

  // And on the copy the menu offers the other half of the round trip, which is
  // how we know the adapter is reading the CMS rather than remembering what it
  // just did.
  await openMore(page);
  const discard = page.locator('[data-entry-id="cancel-checkout"]');
  await expect(discard).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-entry-id="checkin"]')).toBeVisible();

  await discard.click();
  await page.locator('.state-commit').click();

  // Discarding ends the draft, so the session goes back to what it was a copy
  // of.
  await page.waitForURL((url) => url.pathname === ROOT, { timeout: 30_000 });
});

/**
 * The state, beside Save.
 *
 * Publishing on its own publishes what is stored. While someone is editing that
 * is not what they are looking at, so there the two go together.
 */
test.describe('while editing', () => {
  const slow = { timeout: 60_000 };
  const title = (page: import('@playwright/test').Page) =>
    page.locator('input[id="field-title"]').first();
  // Selecting a block, which opening the editor does, folds the page's fields.
  const retitle = async (page: import('@playwright/test').Page, to: string) => {
    await expect(async () => {
      if (!(await title(page).isVisible())) {
        await page
          .locator('#sidebar-metadata')
          .getByText('Default', { exact: true })
          .click({ timeout: 2000 });
      }
      await title(page).fill(to, { timeout: 2000 });
    }).toPass(slow);
  };
  const stateButton = (page: import('@playwright/test').Page) =>
    page.getByRole('button', { name: /^State: / });

  test('an edit is saved with the change of state', async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const { root: ROOT } = fixtureFor(testInfo.project.name);
    const helper = new AdminUIHelper(page);
    await helper.login();
    await browseListing(page, helper, ROOT);
    const path = await createPage(page, helper, ROOT, `Unsaved ${Date.now()}`);

    const edited = `Saved with its state ${Date.now()}`;
    await retitle(page, edited);
    await expect(stateButton(page)).toBeVisible(slow);
    const before = await stateButton(page).getAttribute('aria-label');
    await stateButton(page).click();

    // One that stays on this page, whichever this CMS offers first.
    await page
      .locator('.state-menu-transition:not([data-entry-id="checkout"])')
      .first()
      .click(slow);
    await page.getByRole('button', { name: /^Save and [^…]*$/ }).click(slow);

    // Out of the editor, on the page, as after any save.
    await expect(page).toHaveURL((url) => url.pathname === path, slow);
    await openMore(page);
    await expect(page.locator('.menu-more h2')).toHaveText(edited, slow);
    await expect(page.locator('.state-current')).not.toHaveText(
      before!.replace('State: ', ''),
      slow,
    );
  });

  test('the front page has its state too', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const isWordPress = testInfo.project.name === 'journey-wordpress';
    test.skip(
      !isWordPress && testInfo.project.name !== 'journey-plone-seeded',
      'this fixture has no front page to edit',
    );
    // A site chooses its home page in Settings > Reading. The next spec's own
    // seeding puts posts back.
    if (isWordPress) await seedWordPress({ frontPage: '/with-image' });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(`${helper.adminUrl}/edit`);
    await waitForBlocks(helper);
    await stateButton(page).click(slow);
    await expect(page.getByRole('button', { name: /^Save and keep it / })).toBeEnabled(slow);

    await page.goto(helper.adminUrl);
    await openMore(page);
    await expect(page.locator('.state-menu-entry').first()).toBeVisible(slow);
  });

  test('edits to a live page can go in a copy of it instead', async ({
    page,
  }, testInfo) => {
    test.setTimeout(240_000);
    const { root: ROOT } = fixtureFor(testInfo.project.name);
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(`${helper.adminUrl}${ROOT}/edit`);
    await expect(title(page)).not.toHaveValue('', slow);
    await waitForBlocks(helper);
    const live = await title(page).inputValue();
    await stateButton(page).click(slow);

    // Only Plone keeps a copy beside the live page.
    await expect(page.locator('.state-menu-entry').first()).toBeVisible(slow);
    const copy = page.getByRole('radio', { name: /^Work on a draft copy/ });
    test.skip(!(await copy.isVisible()), 'this CMS keeps no copy of a live page');
    // The button closes what it opened.
    await stateButton(page).click();
    await expect(copy).toBeHidden();

    await retitle(page, 'Only in the copy');
    await stateButton(page).click();
    await copy.click();
    await expect(page.getByText('Your changes go in the copy')).toBeVisible();
    await page.getByRole('button', { name: /^Save and [^…]*$/ }).click(slow);

    await expect(page).not.toHaveURL(new RegExp(`${ROOT}(/edit)?$`), slow);
    await openMore(page);
    await expect(page.locator('.menu-more h2')).toHaveText('Only in the copy', slow);

    await page.goto(`${helper.adminUrl}${ROOT}`);
    await openMore(page);
    await expect(page.locator('.menu-more h2')).toHaveText(live, slow);
  });
});
