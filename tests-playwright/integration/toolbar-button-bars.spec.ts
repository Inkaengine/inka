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
      // At 900px the toolbar has room for the bar: only what it draws counts.
      if (width !== 1000) expect(count, `room for the whole bar at ${width}px`).toBe(4);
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
    // A video with a local address and no preview image: its Alignment bar
    // and its empty preview image (optional on the canvas, so the eye), and no
    // embed to load from elsewhere.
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

  test('text typed just before a click on a bar is kept', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/locked-picture-page');
    const heading = await helper.getEditorLocator('aligned-heading', 'heading');

    await helper.clickBlockInIframe('aligned-heading');
    await heading.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' now');
    // Straight away, before the page sends what was typed.
    await page.locator('.quanta-toolbar .toolbar-button-bar[data-field="alignment"]').getByRole('button', { name: 'Left' }).click();

    await expect(
      page.locator('.quanta-toolbar .toolbar-button-bar[data-field="alignment"]').getByRole('button', { name: 'Left' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(heading).toHaveText('Heading to align now');
    await expect(page.locator('#sidebar-properties .field-wrapper-heading input')).toHaveValue('Heading to align now');
  });

  test('a text button is as wide as its label, and the ⋯ still fits', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/locked-picture-page');
    await helper.clickBlockInIframe('aligned-heading');
    const toolbar = page.locator('.quanta-toolbar');
    const wide = toolbar.locator('.toolbar-button-bar[data-field="spacing"]').getByRole('button', { name: 'Extra spacious' });
    await expect(wide).toHaveText('Extra spacious');
    // The whole label shows inside its button: nothing spills over its edge.
    const fits = await wide.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
    const menuBox = await toolbar.locator('.volto-hydra-menu-trigger').boundingBox();
    const toolbarBox = await toolbar.boundingBox();
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(toolbarBox!.x + toolbarBox!.width);

    await wide.click();
    await expect(wide).toHaveAttribute('aria-pressed', 'true');
  });

  test('stepping up to a template instance logs no error', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/locked-picture-page');
    await helper.clickBlockInIframe('page-editable-picture');
    await page.locator('.quanta-toolbar .step-up-btn').click();
    // The template instance is selected: its settings are in the sidebar.
    await expect(page.locator('.quanta-toolbar .toolbar-button-bar')).toHaveCount(0);
    await expect(page.locator('#sidebar-properties')).toContainText('Unlock template');
    expect(errors.filter((e) => e.includes('No cached resolvedBlockSchema'))).toEqual([]);
  });

  test('a bar never pushes the ⋯ menu out', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // A picture in a right-hand column: its toolbar starts mid-canvas, so the
    // room to the canvas's edge runs out as the window narrows.
    await helper.navigateToEdit('/locked-picture-page');
    await helper.clickBlockInIframe('right-col-picture');
    const toolbar = page.locator('.quanta-toolbar');
    const menu = toolbar.locator('.volto-hydra-menu-trigger');
    const bar = toolbar.locator('.toolbar-button-bar[data-field="align"] button');
    // Narrower step by step, through the widths where the alignment bar stops
    // fitting: the image's own media and link buttons count too. (Where the
    // column is too narrow even for those and the toolbar's own controls, the
    // ⋯ is cut off with no bar at all: not the bars' doing, so only widths
    // showing a bar are held to it.)
    let sawBar = false;
    let sawNoBar = false;
    for (let width = 1400; width >= 600; width -= 4) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(async () => {
          if ((await bar.count()) === 0) return true;
          const t = await toolbar.boundingBox();
          const m = await menu.boundingBox();
          return !!t && !!m && m.x + m.width <= t.x + t.width + 1;
        }, { message: `with a bar, ⋯ inside the toolbar at ${width}px`, timeout: 2000 })
        .toBe(true);
      const count = await bar.count();
      sawBar ||= count === 4;
      sawNoBar ||= count === 0;
    }
    expect(sawBar && sawNoBar, 'the widths cover the bar fitting and not fitting').toBe(true);
  });

  test('separators set each bar apart, and the right-hand controls from the rest', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/locked-picture-page');
    // What the toolbar holds, left to right: a separator as '|', a bar as its
    // field, the eye, step-up and ⋯; the drag handle and the media and link
    // buttons as 'other'.
    const sequence = () =>
      page.locator('.quanta-toolbar').evaluate((t) =>
        [...t.children]
          .filter((c) => getComputedStyle(c).display !== 'none')
          .map((c) =>
            c.classList.contains('toolbar-separator')
              ? '|'
              : c.classList.contains('toolbar-button-bar')
                ? (c as HTMLElement).dataset.field
                : c.querySelector('.optional-fields-toggle')
                  ? 'eye'
                  : c.classList.contains('step-up-btn')
                    ? 'step-up'
                    : c.classList.contains('volto-hydra-menu-trigger')
                      ? '⋯'
                      : 'other',
          )
          .filter((x, i, all) => !(x === 'other' && all[i - 1] === 'other')),
      );

    await helper.clickBlockInIframe('page-editable-picture');
    await expect.poll(sequence).toEqual(['other', '|', 'align', '|', 'step-up', '⋯']);

    await helper.clickBlockInIframe('plain-video');
    await expect.poll(sequence).toEqual(['other', '|', 'align', '|', 'eye', '|', 'step-up', '⋯']);

    // A text block: formatting, then the right-hand controls set apart.
    await helper.clickBlockInIframe('intro');
    await expect.poll(sequence).toEqual(['other', '|', 'step-up', '⋯']);
  });
});

