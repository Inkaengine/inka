import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/**
 * The link picker's Downloads level: an item with files offers each of them as
 * a link target, `<item>/@@download/<field>`, beside its sub items and
 * fragments. Clicking the item's row still links to its page; the downloads are
 * one level in, opened from the row's arrow.
 *
 * The type schema decides what is a download: the Resource fixture type has two
 * file fields and a preview image, and no primary field.
 */
test.describe('link picker downloads', () => {
  test('a File offers its file; picking it links to the download', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    const iframe = await openButtonPicker(helper, page);
    await openItem(page, /^Annual report$/);

    const rows = page.locator('.ob-download-item');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('File');
    await expect(rows).toContainText('annual-report.pdf');
    await expect(rows).toContainText('19.5 KB');

    await rows.click();
    await reopenLinkEditor(page, iframe);
    await expect(page.locator('input[name="link"]')).toHaveValue(
      /\/annual-report\/@@download\/file$/,
    );
  });

  test('two files are two downloads, and a preview image is not one', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await openButtonPicker(helper, page);
    await openItem(page, /^Talk with transcript$/);

    await expect(page.locator('.ob-download-title')).toHaveText([
      'Attachment',
      'Transcript',
    ]);
  });

  test('an empty file field is not offered', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await openButtonPicker(helper, page);
    await openItem(page, /^Talk slides only$/);

    await expect(page.locator('.ob-download-title')).toHaveText(['Attachment']);
  });

  test('clicking the row itself still links to the page', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    const iframe = await openButtonPicker(helper, page);
    await rowFor(page, /^Annual report$/).click();

    await reopenLinkEditor(page, iframe);
    await expect(page.locator('input[name="link"]')).toHaveValue(/\/annual-report$/);
  });

  test('a download link reopens on its item’s downloads, its file selected', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    const iframe = await openButtonPicker(helper, page);
    await openItem(page, /^Talk with transcript$/);
    await page.locator('.ob-download-item').filter({ hasText: 'Transcript' }).click();

    // Picking a download closes the picker. Wait for it to be GONE, not merely
    // closed, before opening the next one: SidebarPopup keeps a closed popup
    // mounted for its 500ms exit transition (`unmountOnExit`), and each one is
    // portalled into document.body, so reopening inside that window leaves two
    // `.object-browser` panels in the document and every unscoped locator here
    // resolves to both of them. Which way that lands is a matter of how fast
    // the machine is, so it reads as a flake; on CI it failed with "strict mode
    // violation: resolved to 2 elements" and passed on the retry. Same idiom as
    // inline-editing-links.spec.ts, which waits for this count to reach zero.
    await expect(page.locator('.object-browser')).toHaveCount(0);

    await reopenLinkEditor(page, iframe);
    await expect(page.locator('input[name="link"]')).toHaveValue(
      /\/talk-with-transcript\/@@download\/transcript$/,
    );
    const browse = await helper.getLinkEditorBrowseButton();
    await browse.click();
    // It opens on the item, not the site root that waitForObjectBrowser expects.
    // The newest browser is the last: the one closed by picking the download
    // stays in the page for its 500ms exit, so a quick reopen finds two.
    const ob = page.locator('.object-browser').last();
    await expect(ob).toBeVisible();
    await expect(ob.locator('.ob-level-mode-downloads')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(ob.locator('.ob-download-item.selected')).toContainText(
      'Transcript',
    );
  });
});

// Log in, edit the deep-link page, and open the picker for its button's link,
// browsed to Test Data, where the File and Resource fixtures live.
async function openButtonPicker(helper, page) {
  await helper.login();
  await helper.navigateToEdit('/deep-link-page');
  const iframe = helper.getIframe();
  await iframe.locator('[data-block-uid="btn"] [data-edit-link="href"]').click();
  await page.locator('.quanta-toolbar button[title*="Edit link"]').click();
  const browse = await helper.getLinkEditorBrowseButton();
  await browse.click();
  const ob = await helper.waitForObjectBrowser();
  await helper.objectBrowserNavigateToFolder(ob, /Test Data/);
  return iframe;
}

function rowFor(page, titleRe) {
  return page
    .locator('.object-listing li')
    .filter({ has: page.getByText(titleRe, { exact: true }) })
    .first();
}

// Open an item's own level from its row's arrow (the row itself selects it).
async function openItem(page, titleRe) {
  await rowFor(page, titleRe).locator('.ob-open-item').click();
}

async function reopenLinkEditor(page, iframe) {
  await iframe.locator('[data-block-uid="btn"] [data-edit-link="href"]').click();
  await page.locator('.quanta-toolbar button[title*="Edit link"]').click();
}
