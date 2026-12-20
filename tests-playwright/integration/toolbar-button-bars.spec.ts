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

  test('never part of a bar, never past the canvas', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    for (const width of [1280, 1000, 900]) {
      await page.setViewportSize({ width, height: 900 });
      await helper.navigateToEdit('/test-page');
      await helper.clickBlockInIframe('block-2-uuid');
      const toolbar = page.locator('.quanta-toolbar');
      await expect(toolbar).toBeVisible();
      const count = await toolbar.locator('.toolbar-button-bar[data-field="align"] button').count();
      expect([0, 4], `align bar at ${width}px`).toContain(count);
      if (width === 1280) expect(count, 'room for the whole bar at 1280px').toBe(4);
      const toolbarBox = await toolbar.boundingBox();
      const canvasBox = await page.locator('#previewIframe').boundingBox();
      expect(toolbarBox!.x + toolbarBox!.width, `toolbar inside the canvas at ${width}px`).toBeLessThanOrEqual(
        canvasBox!.x + canvasBox!.width + 1,
      );
      // Every button the toolbar holds is fully visible, none clipped.
      const lastButton = toolbar.locator('button:visible').last();
      const lastBox = await lastButton.boundingBox();
      expect(lastBox!.x + lastBox!.width, `last button not clipped at ${width}px`).toBeLessThanOrEqual(
        toolbarBox!.x + toolbarBox!.width + 1,
      );
    }
  });

  test('a bar hidden by a field rule leaves the toolbar', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    await helper.clickBlockInIframe('block-2-uuid');
    const bar = page.locator('.quanta-toolbar .toolbar-button-bar[data-field="align"]');
    await expect(bar.locator('button')).toHaveCount(4);

    // The picture's rule shows Alignment only while it has an image.
    const clearButton = page.locator('#iframeContainer button[title="Clear image"]');
    await expect(clearButton).toBeVisible();
    await clearButton.click();

    await expect(page.locator('#sidebar-properties .field-wrapper-align')).toHaveCount(0);
    await expect(bar).toHaveCount(0);
  });

  test('none on a locked template block, back once the template is unlocked', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/locked-picture-page');
    const bars = page.locator('.quanta-toolbar .toolbar-button-bar');

    await helper.clickBlockInIframe('page-locked-picture');
    await expect(page.locator('.quanta-toolbar')).toBeVisible();
    await expect(bars).toHaveCount(0);

    await helper.clickBlockInIframe('page-editable-picture');
    await expect(page.locator('.quanta-toolbar .toolbar-button-bar[data-field="align"] button')).toHaveCount(4);

    await helper.unlockTemplate('page-locked-picture');
    await helper.clickBlockInIframe('page-locked-picture');
    await expect(page.locator('.quanta-toolbar .toolbar-button-bar[data-field="align"] button')).toHaveCount(4);
  });

  test('none with several blocks selected', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    const iframe = helper.getIframe();
    await helper.clickBlockInIframe('block-2-uuid');
    await expect(page.locator('.quanta-toolbar .toolbar-button-bar')).toHaveCount(1);
    // An image selects on click (no text mode), so no Escape: it would deselect it.
    await helper.waitForIframeBlockHandle('block-2-uuid');

    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await iframe.locator('[data-block-uid="block-5-linked-image"]').click({ modifiers: [modifier] });
    await helper.waitForMultiSelectOutlines(2);

    await expect(page.locator('.quanta-toolbar .toolbar-button-bar')).toHaveCount(0);
  });

  test('the eye stays last', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // A video with no address: its Alignment bar and its empty preview image
    // (optional on the canvas, so the eye) — and no embed to load.
    await helper.navigateToEdit('/locked-picture-page');
    await helper.clickBlockInIframe('plain-video');

    const lastBarButton = page.locator('.quanta-toolbar .toolbar-button-bar[data-field="align"] button').last();
    const eye = page.locator('.quanta-toolbar .optional-fields-toggle');
    await expect(lastBarButton).toBeVisible();
    await expect(eye).toBeVisible();
    const barBox = await lastBarButton.boundingBox();
    const eyeBox = await eye.boundingBox();
    expect(eyeBox!.x).toBeGreaterThan(barBox!.x);
  });
});
