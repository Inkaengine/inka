/**
 * The ring Inka draws round the selected block is two lines close together
 * and no fill: 2px of Inka's teal, which shows on a light page, and 2px of a
 * pale teal just outside it, which shows on a dark one. The site's colours
 * are not known, so one fixed colour can't be seen on every page; nor is it
 * the editor's to pick.
 *
 * Before: the selected block was washed in Inka's teal (multiplied over the
 * block), which clashed with a site's own colours, and on a dark page the
 * teal line was hard to see.
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

const PAGE = '/test-page';
const BLOCK = 'block-1-uuid';
const TEAL = 'rgb(47, 127, 115)';
const HALO = 'rgb(205, 238, 230) 0px 0px 0px 2px';

const outlineStyle = (outline) =>
  outline.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      border: s.borderTopColor,
      width: s.borderTopWidth,
      halo: s.boxShadow,
      background: s.backgroundColor,
      blend: s.mixBlendMode,
    };
  });

test.describe('selection ring', () => {
  test('the selected block gets a teal line with a pale one outside it, and no fill', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    await helper.clickBlockInIframe(BLOCK);

    const outline = page.locator('.volto-hydra-block-outline').first();
    await expect(outline).toBeVisible();
    expect(await outlineStyle(outline)).toEqual({
      border: TEAL,
      width: '2px',
      halo: HALO,
      background: 'rgba(0, 0, 0, 0)',
      blend: 'normal',
    });
  });

  test('blocks picked together get the same two lines', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit(PAGE);
    // Shift+Click picks a range only in block mode, out of the text.
    await helper.clickBlockInIframe(BLOCK);
    await helper.waitForIframeBlockHandle(BLOCK);
    await helper.escapeFromEditing();
    await helper.getIframe().locator('[data-block-uid="block-3-uuid"]').click({ modifiers: ['Shift'] });
    await helper.waitForMultiSelectOutlines(3);

    const rings = page.locator('.volto-hydra-block-outline[data-block-uid]');
    await expect(rings).toHaveCount(3);
    for (const ring of await rings.all()) {
      const style = await outlineStyle(ring);
      expect(style.border).toBe(TEAL);
      expect(style.halo).toBe(HALO);
    }
  });

  test('Preferences has no colour to pick for it', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToView(PAGE);
    await page.locator('#toolbar-personal').click();
    await page.locator('#toolbar .personal-tools li > button').first().click();
    await expect(page.getByText('Your preferred language')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('Selection line', { exact: true })).toHaveCount(0);
  });
});
