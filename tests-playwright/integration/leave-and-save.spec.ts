/**
 * Leaving the editor with changes asks first (Paper 3.7), and Save asks what
 * happens to the page after it is saved (Paper 3.9).
 *
 * Before: Cancel threw away every unsaved change without a word, and Save
 * only saved; moving the page on (publish, submit) was a second trip, through
 * the state menu, after the editor had closed.
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

const PAGE = '/test-page';
const BLOCK = 'block-1-uuid';

async function typeInto(helper: AdminUIHelper, page, blockId: string, words: string) {
  const editor = await helper.enterEditMode(blockId);
  await helper.moveCursorToEnd(editor);
  await editor.pressSequentially(words, { delay: 10 });
  await expect(editor).toContainText(words.trim());
}

/** The page as the session that edits it reads it. */
async function stored(page, urls, helper: AdminUIHelper) {
  const res = await page.request.get(`${urls.mockApi}/_test_data${PAGE}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${helper.authToken}` },
  });
  expect(res.ok()).toBeTruthy();
  return res.json();
}

test.describe('leaving with changes (Paper 3.7)', () => {
  test('Cancel with nothing changed leaves at once', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);

    await page.locator('#toolbar button.cancel').click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    await expect(page.locator('.mineral-leave-dialog')).toHaveCount(0);
  });

  test('Cancel with a change asks, names the change, and Keep editing keeps it', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await typeInto(helper, page, BLOCK, ' and more');

    // Save's corner counts things changed, not keystrokes: one block, one change.
    await expect(page.locator('.mineral-dock-count')).toHaveText('1', { timeout: 5000 });

    await page.locator('#toolbar button.cancel').click();
    const dialog = page.locator('.mineral-leave-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Leave without saving?' }).or(dialog.getByText('Leave without saving?'))).toBeVisible();
    const list = dialog.getByRole('list', { name: 'Changes not saved' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('listitem')).toContainText(/Text “.*” edited/);
    await expect(list.getByRole('listitem')).toContainText('just now');

    await dialog.getByRole('button', { name: 'Keep editing' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/edit$/);
    await expect(helper.getIframe().locator(`[data-block-uid="${BLOCK}"]`)).toContainText('and more');
  });

  test('Leave anyway leaves, and saves nothing', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await typeInto(helper, page, BLOCK, ' never kept');

    await page.locator('#toolbar button.cancel').click();
    await page.locator('.mineral-leave-dialog').getByRole('button', { name: 'Leave anyway' }).click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    expect(JSON.stringify((await stored(page, urls, helper)).blocks[BLOCK])).not.toContain('never kept');
  });

  test("the browser's Back asks too, and Save and leave saves", async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToView(PAGE);
    // In by the Edit link, as an author does, so Back returns to the view.
    await helper.enterEditInPlace(PAGE);
    await typeInto(helper, page, BLOCK, ' kept by leaving');
    // Back is the browser's: it cannot wait for the typing to reach the form,
    // so the author goes back once Save counts the change, as they see it.
    await expect(page.locator('.mineral-dock-count')).toHaveText('1', { timeout: 5000 });

    await page.evaluate(() => window.history.back());
    const dialog = page.locator('.mineral-leave-dialog');
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/\/edit$/);

    await dialog.getByRole('button', { name: 'Save and leave' }).click();
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    expect(JSON.stringify((await stored(page, urls, helper)).blocks[BLOCK])).toContain('kept by leaving');
  });
});

test.describe('Save, then what happens (Paper 3.9)', () => {
  test("Save offers the page's own choices, and Escape closes it without saving", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await typeInto(helper, page, BLOCK, ' one');

    await page.locator('#toolbar-save').click();
    const panel = page.locator('.mineral-save-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('Save one change');
    await expect(panel).toContainText('Published');
    // Keeping the state is chosen; the workflow's transitions are the others.
    await expect(panel.getByRole('radio', { name: 'Keep it published' })).toHaveAttribute('aria-checked', 'true');
    await expect(panel.getByRole('radio', { name: 'Retract', exact: true })).toHaveAttribute('aria-checked', 'false');

    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(/\/edit$/);
  });

  test('saving with a transition saves the page, then moves it', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await typeInto(helper, page, BLOCK, ' then retracted');

    await page.locator('#toolbar-save').click();
    const panel = page.locator('.mineral-save-panel');
    await panel.getByRole('radio', { name: 'Retract', exact: true }).click();
    await expect(panel.locator('.mineral-save-commit')).toHaveText('Save and retract');
    await panel.locator('.mineral-save-commit').click();

    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    await expect.poll(async () => (await stored(page, urls, helper)).review_state, { timeout: 10000 }).toBe('private');
    expect(JSON.stringify((await stored(page, urls, helper)).blocks[BLOCK])).toContain('then retracted');
  });

  test('a publishing transition takes a publishing date', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // Retracted first, so Publish is on offer.
    const retract = await page.request.post(`${urls.mockApi}/_test_data${PAGE}/@workflow/retract`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${helper.authToken}` },
      data: {},
    });
    expect(retract.ok()).toBeTruthy();
    await helper.navigateToEdit(PAGE);

    await page.locator('#toolbar-save').click();
    const panel = page.locator('.mineral-save-panel');
    await panel.getByRole('radio', { name: 'Publish', exact: true }).click();
    await expect(panel.getByText('Publishing date')).toBeVisible();
    await panel.getByRole('button', { name: 'Pick a date' }).click();
    await panel.getByLabel('Publishing date').fill('2031-05-04T09:30');
    await panel.locator('.mineral-save-commit').click();

    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    await expect.poll(async () => (await stored(page, urls, helper)).review_state, { timeout: 10000 }).toBe('published');
    expect(new Date((await stored(page, urls, helper)).effective).getUTCFullYear()).toBe(2031);
  });

  test('Ctrl+S saves at once and leaves the state as it is', async ({ page, urls }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await typeInto(helper, page, BLOCK, ' by shortcut');

    await page.keyboard.press('ControlOrMeta+s');
    await expect(page).not.toHaveURL(/\/edit$/, { timeout: 15000 });
    await expect(page.locator('.mineral-save-panel')).toHaveCount(0);
    const after = await stored(page, urls, helper);
    expect(after.review_state).toBe('published');
    expect(JSON.stringify(after.blocks[BLOCK])).toContain('by shortcut');
  });
});
