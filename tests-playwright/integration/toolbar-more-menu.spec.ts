import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/**
 * The More menu's entries that @actions gates.
 *
 * A Plug registers its children ONCE, on mount — usePlug's effect takes the
 * `dependencies` prop as its whole dependency list, and that defaults to [].
 * With SSR a server render fills the store before the menu mounts, so core
 * never had to think about it. In bridge mode there is no server render: the
 * menu mounts while the content GET carrying @actions is still in flight, so
 * every entry written as `{someAction && <li/>}` registered as `false` and no
 * later render replaced it. Rules and URL Management were simply absent, for
 * every user.
 *
 * controlpanel-content-rules.spec.ts covers Rules through the screen it opens.
 * This is URL Management, which nothing else reaches, and it is deliberately
 * about the MENU: the failure is a missing entry, not a broken destination.
 */
const FOLDER = '/_test_data';

test.describe('Toolbar More menu', () => {
  test('offers the entries @actions gates, which arrive after it mounts', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(`${helper.adminUrl}${FOLDER}`);
    await page
      .locator('#toolbar button[aria-label="More"], #toolbar .more')
      .first()
      .click();
    const menu = page.locator('.menu-more');
    await expect(menu).toBeVisible();

    // object_buttons.redirection — the entry with no other coverage.
    await expect(menu.locator('a[href$="/aliases"]')).toHaveCount(1);
    // object.contentrules, on a folder, which is what can hold rules.
    await expect(menu.locator('a[href$="/rules"]')).toHaveCount(1);
  });

  test('on a phone, a menu opened from it is on the screen', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('/test-page'));
    await page.locator('#toolbar-more').click();
    await page.getByRole('button', { name: 'Personal tools' }).click();
    // It opened to the right of the More menu, off the edge of the screen.
    await expect(page.getByRole('link', { name: 'Site Setup' })).toBeInViewport();
    await page.locator('.personal-tools .back').click();
    await expect(page.locator('.menu-more .state-menu')).toBeInViewport();
  });

  test("a page's state, and who can reach it, are in one menu", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('/test-page'));
    await page.locator('#toolbar-more').click();
    const state = page.locator('.state-menu');
    await expect(state.locator('.state-current')).toHaveText('Published');
    await expect(state.getByRole('radio', { name: /^Retract/ })).toBeVisible();
    // Stays Published, with a field per role: what Sharing was.
    await expect(state.locator('[data-entry-id="update"]')).toBeVisible();
  });

  test('a menu opened while the page is loading stays open', async ({ page }) => {
    // The page takes the keyboard as it loads. A slow one says so late: here,
    // once the menu is open.
    await page.addInitScript(() => {
      if (window.top === window) return;
      const listen = window.addEventListener.bind(window);
      window.addEventListener = (type: string, handler: any, options?: any) => {
        if (type !== 'focus') return listen(type, handler, options);
        listen(type, () => ((window as any).sayFocused = handler), options);
      };
    });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    const frame = page.frames().find((each) => each.name() === 'previewIframe' || each.parentFrame())!;
    await frame.waitForFunction(() => (window as any).sayFocused);

    await page.getByRole('button', { name: /^State: / }).click();
    const retract = page.getByRole('radio', { name: /^Retract/ });
    await expect(retract).toBeVisible();
    await frame.evaluate(() => (window as any).sayFocused());
    await retract.check({ timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Save and retract' })).toBeVisible();
  });

  test('a group is found by name, then given the roles it should have', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('/another-page'));
    const openForm = async () => {
      await page.locator('#toolbar-more').click();
      await page.locator('[data-entry-id="update"]').click();
    };
    const group = page.getByRole('group', { name: 'Site Administrators' });
    await openForm();
    // One search, whatever the number of roles.
    await page.getByLabel('Add a person or group').fill('Site Adm');
    await page.locator('.react-select__option', { hasText: 'Site Administrators' }).click();
    await group.getByText('Can add').click();
    await group.getByText('Can edit').click();
    await group.getByText('Can add').click();
    await page.locator('.state-commit').click();
    await expect(page.locator('.state-menu')).toHaveCount(0);

    // Still there for whoever looks next, with that role and no other.
    await page.reload();
    await openForm();
    await expect(group.getByLabel('Can edit')).toBeChecked();
    await expect(group.getByLabel('Can add')).not.toBeChecked();
    await expect(group.getByLabel('Can view')).not.toBeChecked();
  });

  test('a comment given with a transition is kept in the history', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('/another-page'));
    await page.locator('#toolbar-more').click();
    await page.locator('[data-entry-id="retract"]').click();
    await page.getByLabel('Comment').fill('Out of date');
    await page.locator('.state-commit').click();
    await expect(page.locator('.state-menu')).toHaveCount(0);

    await page.goto(helper.contentUrl('/another-page', '/historyview'));
    await expect(page.getByText('Out of date')).toBeVisible();
  });

  test("Plone's own screens are offered: the profile and Site Setup", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('/test-page'));
    await page.getByRole('button', { name: 'Personal tools' }).click();
    const tools = page.locator('.personal-tools');
    await expect(tools.getByRole('link', { name: 'Profile' })).toBeVisible();
    await tools.getByRole('link', { name: 'Site Setup' }).click();
    await expect(page.getByRole('heading', { name: 'Users and Groups' })).toBeVisible();
  });
});
