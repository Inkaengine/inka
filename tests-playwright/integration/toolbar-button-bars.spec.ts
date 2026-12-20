/**
 * A block's button-bar settings (fields drawn as a row of buttons: align,
 * buttons and size widgets) are on its toolbar too, when the whole row fits.
 * A click sets the field as the sidebar's buttons do.
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

test.describe('Toolbar button bars', () => {
  test("a picture's alignment is on its toolbar, and a click sets it in the sidebar too", async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    await helper.clickBlockInIframe('block-2-uuid');

    const bar = page.locator('.quanta-toolbar .toolbar-button-bar[data-field="align"]');
    await expect(bar).toHaveAttribute('aria-label', 'Alignment');
    const buttons = bar.locator('button');
    await expect(buttons).toHaveCount(4);
    expect(await buttons.evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label')))).toEqual([
      'Left',
      'Center',
      'Right',
      'Full',
    ]);
    await expect(bar.getByRole('button', { name: 'Center' })).toHaveAttribute('aria-pressed', 'true');

    await bar.getByRole('button', { name: 'Left' }).click();

    await expect(bar.getByRole('button', { name: 'Left' })).toHaveAttribute('aria-pressed', 'true');
    await expect(bar.getByRole('button', { name: 'Center' })).toHaveAttribute('aria-pressed', 'false');
    const sidebarAlign = page.locator('#sidebar-properties .field-wrapper-align');
    await expect(sidebarAlign.getByRole('radio', { name: 'Left' })).toBeChecked();
  });
});
