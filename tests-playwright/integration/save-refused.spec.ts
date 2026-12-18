/**
 * A save the CMS can't take tells the author what happened, in her terms.
 *
 * A production author got "Error: 'dict' object has no attribute 'startswith'"
 * on nine saves running and asked what it meant. Plone's block deserializer
 * calls `.startswith` on every link `@id` in every block, and one that isn't a
 * string crashed the whole save (500) without naming the block.
 *
 * - A link the CMS can't store is refused in the editor, naming the block and
 *   its field, and never sent.
 * - Any save the CMS crashes on says the page wasn't saved and the changes are
 *   still here, and keeps the server's words for whoever supports the site.
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/** Make a page in this login's session: broken on purpose, so never a committed fixture. */
async function createPage(page: any, mockApi: string, id: string, blocks: Record<string, any>) {
  const token = (await page.context().cookies()).find((c: any) => c.name === 'auth_token')!.value;
  const created = await page.request.post(`${mockApi}/_test_data`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    data: {
      '@type': 'Document',
      id,
      title: id,
      blocks,
      blocks_layout: { items: Object.keys(blocks) },
    },
  });
  expect(created.status()).toBe(201);
}

const intro = (text: string) => ({ '@type': 'slate', value: [{ type: 'p', children: [{ text }] }] });

/** Every PATCH of the page itself. */
function pagePatches(page: any, mockApi: string, id: string) {
  const patches: string[] = [];
  page.on('request', (req: any) => {
    if (req.method() === 'PATCH' && req.url().startsWith(mockApi) && new URL(req.url()).pathname.endsWith(`/${id}`)) {
      patches.push(req.url());
    }
  });
  return patches;
}

test.describe('a save the CMS cannot take', () => {
  test("a link the CMS can't store is refused in the editor, naming its block", async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // The production traceback put the bad value one level into a block: a field
    // holding `{ '@id': <not a string> }`. It sits on a text block here because
    // the check doesn't depend on a block's type, and the test frontend's own
    // renderers can't draw such a link either (its teaser throws on it).
    await createPage(page, urls.mockApi, 'unstorable-link-page', {
      'intro-1': {
        ...intro('This block holds a link whose address is an object, not text.'),
        link: { '@id': { '@id': '/_test_data/test-page', title: 'Test page' } },
      },
    });
    const patches = pagePatches(page, urls.mockApi, 'unstorable-link-page');
    await helper.navigateToEdit('/unstorable-link-page');
    await expect(helper.getIframe().locator('[data-block-uid="intro-1"]')).toBeVisible({ timeout: 15000 });

    await page.locator('#toolbar-save, button:has-text("Save")').first().click();

    const alert = page.getByRole('alert').filter({ hasText: "Can't save yet" });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText('1 block needs fixing.');
    // It goes to the block, and says why beside its toolbar.
    await helper.waitForBlockSelectedInAdmin('intro-1');
    await expect(page.locator('.quanta-toolbar-errors')).toContainText("This link can't be saved");
    await expect(page).toHaveURL(/\/edit(\?|$)/);
    expect(patches, 'the page is never sent').toEqual([]);
  });

  // Found by the bridge's block map, not by markup: each frontend draws them its own way.
  const navItemsIn = (iframe: ReturnType<AdminUIHelper['getIframe']>) => () =>
    iframe.locator('body').evaluate(() => {
      const map = (window as any).__hydraBridge?.blockPathMap || {};
      return Object.keys(map).filter(
        (uid) => map[uid]?.blockType === 'navItem' && map[uid]?.parentId === 'nav-1',
      );
    });

  test('a block left empty says what is missing and how to fix it', async ({ page }) => {
    // An author added a block by accident, left it empty and couldn't save:
    // "URL: Required input is missing." under an "Open the Link block" button
    // told her a field was empty, but not what to do. The wording is general,
    // for any block and field: fill in what's missing, or delete the block if
    // it isn't wanted. It is said beside the block's toolbar, where she is
    // looking; the alert only says the save didn't happen. A navItem's label
    // is required and a new one starts empty.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/context-navigation-test-page');
    const iframe = helper.getIframe();
    await expect(iframe.locator('[data-block-uid="item-test-page"]')).toBeVisible({ timeout: 15000 });
    const navItems = navItemsIn(iframe);
    const before = await navItems();
    await helper.clickBlockInIframe('item-test-page');
    await helper.clickAddBlockButton();
    await helper.selectBlockType('navItem');
    await expect.poll(navItems).toHaveLength(before.length + 1);
    const added = (await navItems()).find((uid) => !before.includes(uid))!;

    await page.locator('#toolbar-save, button:has-text("Save")').first().click();

    // The alert is short, however many blocks: the save didn't happen, and how many to fix.
    const alert = page.locator('.Toastify__toast--error').filter({ hasText: "Can't save yet" });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText('1 block needs fixing.');
    await expect(alert).not.toContainText('Required input is missing');
    await expect(page).toHaveURL(/\/edit(\?|$)/);

    // The refusal selects the block, and says why just above its toolbar.
    await helper.waitForBlockSelectedInAdmin(added);
    const toolbar = page.locator('.quanta-toolbar');
    const onBlock = page.locator('.quanta-toolbar-errors');
    await expect(toolbar).toBeVisible();
    await expect(onBlock).toBeVisible();
    await expect(onBlock).toContainText('Label: Required input is missing');
    await expect(onBlock).toContainText("Fill it in or correct it, or delete the block if you don't need it.");
    // One block: nothing to step through.
    await expect(onBlock.locator('.quanta-toolbar-errors-next')).toHaveCount(0);
    const toolbarBox = (await toolbar.boundingBox())!;
    const onBlockBox = (await onBlock.boundingBox())!;
    expect(Math.abs(onBlockBox.x - toolbarBox.x), 'lined up with the toolbar').toBeLessThanOrEqual(1);
    // It ends on the toolbar's top and grows upward, never over the block.
    expect(onBlockBox.y + onBlockBox.height, 'above the toolbar').toBeLessThanOrEqual(toolbarBox.y + 1);

    // Once she changes the block, the message is the old save's, so it goes:
    // the next save checks again.
    await helper.enterEditMode(added, 'label');
    await page.keyboard.type('Contact us');
    await expect(onBlock).toHaveCount(0);
  });

  test('several blocks to fix are stepped through beside the toolbar, not listed', async ({ page }) => {
    // Many blocks at fault would make a long list in the alert. The alert
    // gives the count; the message beside the toolbar says "1 of 2" and Next
    // goes to the next block, wrapping round. A block she fixes drops out.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/context-navigation-test-page');
    const iframe = helper.getIframe();
    await expect(iframe.locator('[data-block-uid="item-test-page"]')).toBeVisible({ timeout: 15000 });
    const navItems = navItemsIn(iframe);
    const before = await navItems();
    await helper.clickBlockInIframe('item-test-page');
    await helper.clickAddBlockButton();
    await helper.selectBlockType('navItem');
    await expect.poll(navItems).toHaveLength(before.length + 1);
    const first = (await navItems()).find((uid) => !before.includes(uid))!;
    await helper.clickBlockInIframe(first);
    await helper.clickAddBlockButton();
    await helper.selectBlockType('navItem');
    await expect.poll(navItems).toHaveLength(before.length + 2);
    const second = (await navItems()).find((uid) => !before.includes(uid) && uid !== first)!;
    // The add has settled (the new block selected) before saving: a selection
    // still on its way from the page would otherwise land after the refusal's.
    await helper.waitForBlockSelectedInAdmin(second);

    await page.locator('#toolbar-save, button:has-text("Save")').first().click();

    const alert = page.locator('.Toastify__toast--error').filter({ hasText: "Can't save yet" });
    await expect(alert).toContainText('2 blocks need fixing.', { timeout: 10000 });
    await expect(alert.locator('button.block-save-error-link')).toHaveCount(0);

    const onBlock = page.locator('.quanta-toolbar-errors');
    const next = onBlock.locator('.quanta-toolbar-errors-next');
    await helper.waitForBlockSelectedInAdmin(first);
    await expect(onBlock).toContainText('1 of 2');
    // Three lines now: it grows upward, still clear of the block it is about.
    // (A box inside the iframe is measured in the page's coordinates.)
    const blockTop = (await iframe.locator(`[data-block-uid="${first}"]`).boundingBox())!.y;
    const stepBox = (await onBlock.boundingBox())!;
    expect(stepBox.y + stepBox.height, 'above the block').toBeLessThanOrEqual(blockTop + 1);
    await next.click();
    await helper.waitForBlockSelectedInAdmin(second);
    await expect(onBlock).toContainText('2 of 2');
    await expect(onBlock).toContainText('Label: Required input is missing');
    await next.click();
    await helper.waitForBlockSelectedInAdmin(first);
    await expect(onBlock).toContainText('1 of 2');

    // Fixing the first leaves one: no count, no Next.
    await helper.enterEditMode(first, 'label');
    await page.keyboard.type('Contact us');
    await expect(onBlock).toHaveCount(0);
    await helper.clickBlockInIframe(second);
    await expect(onBlock).toContainText('Label: Required input is missing');
    await expect(onBlock).not.toContainText('of 2');
    await expect(next).toHaveCount(0);
  });

  test("a save the CMS crashes on says the page wasn't saved and the work is still here", async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await createPage(page, urls.mockApi, 'server-crash-page', {
      'intro-1': intro('Saving this page fails on the server.'),
    });
    // The CMS crashes on this page's save, as Plone did: a 500 with its JSON error.
    await page.route(
      (url: URL) => url.origin === urls.mockApi && url.pathname.endsWith('/server-crash-page'),
      (route: any) => route.request().method() === 'PATCH'
        ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ type: 'AttributeError', message: "'dict' object has no attribute 'startswith'" }),
        })
        : route.fallback(),
    );
    await helper.navigateToEdit('/server-crash-page');
    const editor = await helper.enterEditMode('intro-1');
    await helper.moveCursorToEnd(editor);
    await editor.pressSequentially(' edited', { delay: 10 });

    await page.locator('#toolbar-save, button:has-text("Save")').first().click();

    const alert = page.getByRole('alert').filter({ hasText: "wasn't saved" });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await expect(alert).toContainText('changes are still here');
    await expect(alert).toContainText("AttributeError: 'dict' object has no attribute 'startswith'");
    await expect(page).toHaveURL(/\/edit(\?|$)/);
    await expect(helper.getIframe().locator('[data-block-uid="intro-1"]')).toContainText('edited');
  });
});
