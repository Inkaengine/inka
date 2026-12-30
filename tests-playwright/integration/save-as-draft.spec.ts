/**
 * Autosaved drafts.
 *
 * Volto autosaves the form to localStorage as you type and offers it back if
 * you return to a page you left mid-edit. Hydra's shadow of Form had dropped
 * the feature entirely — close the tab, lose the work.
 *
 * Volto drafts the content type's schema fields, and `blocks` /
 * `blocks_layout` are among them, so canvas work is drafted as it is. Almost
 * everything an author does lives there, so these tests are about block work,
 * not the title.
 */
import type { Page, Route } from '@playwright/test';
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

/** Whether a draft in the browser's storage holds `text`. */
const drafted = (page: Page, text: string) =>
  page.evaluate(
    (words) =>
      Object.keys(window.localStorage).some((k) =>
        (window.localStorage.getItem(k) || '').includes(words),
      ),
    text,
  );

test.describe('save as draft', () => {
  test('block work left unsaved is offered back', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');

    // Wait on the BLOCK, not on a page-title element: `#page-title` is the mock
    // frontend's markup, and this feature is admin-side — it has to hold for
    // whichever frontend is in the iframe. Every frontend renders a block with
    // its data-block-uid; that is the readiness signal they share.
    const iframe = helper.getIframe();
    const block = iframe.locator('[data-block-uid="block-1-uuid"]').first();
    await expect(block).toBeVisible({ timeout: 20000 });
    await block.click();
    await page.keyboard.type(' drafted');

    // The draft is debounced; wait for it to reach storage rather than guess.
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).some((k) => {
              const v = window.localStorage.getItem(k) || '';
              return v.includes('drafted') && v.includes('blocks');
            }),
          ),
        { timeout: 15000 },
      )
      .toBe(true);

    // Leave without saving, then come back — a reload is the honest version of
    // "closed the tab and came back": the editor is built again from scratch,
    // which is when a draft has to be noticed.
    await page.reload();
    await expect(
      helper.getIframe().locator('[data-block-uid="block-1-uuid"]').first(),
    ).toBeVisible({ timeout: 25000 });

    // The editor offers the autosaved work back.
    await expect(
      page.getByText(/Autosaved content found|autosaved content/i).first(),
    ).toBeVisible({ timeout: 15000 });
  });

  test('the last field changed is in the draft', async ({ page }) => {
    // The sidebar drafted the form as it was BEFORE each change, so the last
    // one, often the only one, was never in the draft.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await page.goto(helper.contentUrl('', '/add?type=Document'));
    const title = page
      .locator('#field-title input, input[name="title"]')
      .first();
    await expect(title).toBeVisible({ timeout: 20000 });
    await title.fill('A title typed and left');
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).some((k) =>
              (window.localStorage.getItem(k) || '').includes(
                'A title typed and left',
              ),
            ),
          ),
        { timeout: 15000 },
      )
      .toBe(true);

    await page.reload();
    await expect(
      page.getByText(/Autosaved content found|autosaved content/i).first(),
    ).toBeVisible({
      timeout: 15000,
    });
  });

  // Opening a page is not work. The editor fills in its blocks' defaults as it
  // loads (an image's size and alignment, a teaser's overwrite), and that was
  // drafted, so the next visit offered "autosaved content" nobody wrote: on
  // every page with an image or a teaser.
  for (const [pagePath, blockId] of [
    ['/test-page', 'block-1-uuid'],
    ['/template-test-page', 'user-content-1'],
  ])
    test(`a page opened and left unchanged is not offered back: ${pagePath}`, async ({
      page,
    }) => {
      const helper = new AdminUIHelper(page);
      await helper.login();
      await helper.navigateToEdit(pagePath);
      const block = () =>
        helper.getIframe().locator(`[data-block-uid="${blockId}"]`).first();
      await expect(block()).toBeVisible({ timeout: 20000 });

      // Select a block (changing nothing): by the time its settings show, the
      // load's draft, if one is made, has been written. Then come back.
      await helper.clickBlockInIframe(blockId);
      await helper.waitForSidebarOpen();
      await page.reload();
      await expect(block()).toBeVisible({ timeout: 25000 });

      // An edit now is drafted (so the draft machinery is running, and the
      // offer, made 300ms after the page loads, has had its chance)...
      await helper.clickBlockInIframe(blockId);
      const editor = helper.getSlateField(block());
      await expect(editor).toHaveAttribute('contenteditable', 'true', {
        timeout: 5000,
      });
      await editor.click();
      await expect(editor).toBeFocused({ timeout: 2000 });
      await page.keyboard.press('End');
      await page.keyboard.type(' typed after');
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              Object.keys(window.localStorage).some((k) =>
                (window.localStorage.getItem(k) || '').includes('typed after'),
              ),
            ),
          { timeout: 15000 },
        )
        .toBe(true);
      // ...and nothing was offered on the way back.
      await expect(
        page.getByText(/Autosaved content found|autosaved content/i),
      ).toHaveCount(0);
    });

  // Saving ends the draft, as Volto's own form does: a draft is work that was
  // never saved. Left behind, it was offered on the next edit as if someone
  // else had changed the page, so authors learned to dismiss the offer.
  test('a saved edit is not offered back as autosaved content', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    const block = helper
      .getIframe()
      .locator('[data-block-uid="block-1-uuid"]')
      .first();
    await expect(block).toBeVisible({ timeout: 20000 });
    await block.click();
    await page.keyboard.type(' saved now');
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).some((k) =>
              (window.localStorage.getItem(k) || '').includes('saved now'),
            ),
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    await helper.saveContent();

    // Edit it again. The offer is made as the form opens, before the
    // iframe's blocks appear: once they show the saved text, it would be there.
    await page.reload();
    await helper.navigateToEdit('/test-page');
    await expect(
      helper.getIframe().locator('[data-block-uid="block-1-uuid"]').first(),
    ).toContainText('saved now', { timeout: 20000 });
    await expect(
      page.getByText(/Autosaved content found|autosaved content/i),
    ).toHaveCount(0);
  });

  // The save ends the draft when it is made, not a moment later: an author
  // who saves and closes the tab straight away was offered their saved work
  // as "autosaved content" next time.
  test('a saved edit leaves no draft behind, even when the page is left at once', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    const block = helper
      .getIframe()
      .locator('[data-block-uid="block-1-uuid"]')
      .first();
    await expect(block).toBeVisible({ timeout: 20000 });
    await block.click();
    await page.keyboard.type(' saved and left');
    await expect
      .poll(() => drafted(page, 'saved and left'), { timeout: 15000 })
      .toBe(true);

    await page.locator('#toolbar-save').click();
    await page.waitForURL((url) => !url.pathname.endsWith('/edit'), {
      timeout: 15000,
    });
    // Read once, as the page is left: no waiting for the draft to go.
    expect(await drafted(page, 'saved and left')).toBe(false);
  });

  // Only a save the server accepts ends the draft. It went as the save was
  // SENT, so when the server refused it (an expired session, a 500, a dropped
  // connection) the author's only copy was the open tab.
  for (const [how, answer] of [
    [
      'the server refuses',
      (route: Route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'The save was refused' }),
        }),
    ],
    ['never reaches the server', (route: Route) => route.abort('failed')],
  ] as const)
    test(`an edit whose save ${how} is offered back`, async ({ page }) => {
      const helper = new AdminUIHelper(page);
      await helper.login();
      await helper.navigateToEdit('/test-page');
      const block = () =>
        helper
          .getIframe()
          .locator('[data-block-uid="block-1-uuid"]')
          .first();
      await expect(block()).toBeVisible({ timeout: 20000 });
      await block().click();
      await page.keyboard.type(' not lost');
      await expect.poll(() => drafted(page, 'not lost'), { timeout: 15000 }).toBe(true);

      let refuse = true;
      await page.route('**/test-page', (route) =>
        refuse && route.request().method() === 'PATCH'
          ? answer(route)
          : route.fallback(),
      );
      await page.locator('#toolbar-save').click();
      await expect(page.locator('.Toastify__toast--error').first()).toBeVisible({
        timeout: 15000,
      });

      // Closed and come back to: the work is offered, and taking it restores it.
      await page.reload();
      await expect(block()).toBeVisible({ timeout: 25000 });
      const offer = page
        .locator('.Toastify__toast')
        .filter({ hasText: /autosaved content/i });
      await expect(offer).toBeVisible({ timeout: 15000 });
      await offer.locator('button.save').first().click();
      await expect(block()).toContainText('not lost', { timeout: 15000 });

      // Saved for real, the draft ends as ever.
      refuse = false;
      await helper.saveContent();
      expect(await drafted(page, 'not lost')).toBe(false);
    });

  // Save first asks the page in the iframe for typing it has not sent yet. One
  // that never answered (crashed, or cut off) left Save doing nothing, with no
  // message, and autosave off for good.
  test('a save the page in the iframe never answers stops with an error', async ({
    page,
  }) => {
    // First in line, before the bridge's own listener: while `deaf`, the
    // question never reaches the bridge.
    await page.addInitScript(() => {
      window.addEventListener('message', (event) => {
        const w = window as any;
        if (!w.deaf || event.data?.type !== 'FLUSH_BUFFER') return;
        event.stopImmediatePropagation();
        w.unanswered = (w.unanswered || 0) + 1;
      });
    });
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    const block = helper
      .getIframe()
      .locator('[data-block-uid="block-1-uuid"]')
      .first();
    await expect(block).toBeVisible({ timeout: 20000 });
    await block.click();
    await page.keyboard.type(' before it stopped');
    await expect
      .poll(() => drafted(page, 'before it stopped'), { timeout: 15000 })
      .toBe(true);

    // The page stops answering.
    await block.evaluate(() => {
      (window as any).deaf = true;
    });
    let saves = 0;
    page.on('request', (request) => {
      if (request.method() === 'PATCH') saves += 1;
    });
    await page.locator('#toolbar-save').click();
    await expect
      .poll(() => block.evaluate(() => (window as any).unanswered), {
        timeout: 5000,
      })
      .toBe(1);
    await expect(
      page
        .locator('.Toastify__toast--error')
        .filter({ hasText: /not responding/i }),
    ).toBeVisible({ timeout: 20000 });
    expect(saves).toBe(0);
    expect(new URL(page.url()).pathname).toMatch(/\/edit$/);

    // Work done after it is still drafted.
    await block.click();
    await page.keyboard.type(' typed later');
    await expect
      .poll(() => drafted(page, 'typed later'), { timeout: 15000 })
      .toBe(true);

    // Once the page answers again, the same Save works.
    await block.evaluate(() => {
      (window as any).deaf = false;
    });
    await helper.saveContent();
    expect(saves).toBe(1);
  });

  test('a new page whose save the server refuses is offered back', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    const title = page
      .locator('#field-title input, input[name="title"]')
      .first();
    await page.goto(helper.contentUrl('', '/add?type=Document'));
    await expect(title).toBeVisible({ timeout: 20000 });
    await title.fill('A new page refused');
    await expect
      .poll(() => drafted(page, 'A new page refused'), { timeout: 15000 })
      .toBe(true);

    let refused = 0;
    await page.route('**/*', (route) => {
      const request = route.request();
      if (
        request.method() !== 'POST' ||
        !(request.postData() || '').includes('A new page refused')
      )
        return route.fallback();
      refused += 1;
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'The save was refused' }),
      });
    });
    await page.locator('#toolbar-save').click();
    await expect(page.locator('.Toastify__toast--error').first()).toBeVisible({
      timeout: 15000,
    });
    expect(refused).toBe(1);

    await page.reload();
    await expect(
      page.getByText(/Autosaved content found|autosaved content/i).first(),
    ).toBeVisible({ timeout: 15000 });
  });

  test('a new page is not offered the last saved new page as autosaved content', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    const title = page
      .locator('#field-title input, input[name="title"]')
      .first();

    await page.goto(helper.contentUrl('', '/add?type=Document'));
    await expect(title).toBeVisible({ timeout: 20000 });
    await title.fill('First added page');
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).some((k) =>
              (window.localStorage.getItem(k) || '').includes(
                'First added page',
              ),
            ),
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    await helper.saveContent();

    // The add form's draft is gone, so there is nothing to offer the next page
    // added here. (The offer is that stored draft; an empty add form has
    // nothing visible that would show it had been and gone.)
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Object.keys(window.localStorage).some((k) =>
              k.endsWith('/add-Document'),
            ),
          ),
        { timeout: 15000 },
      )
      .toBe(false);
    await page.goto(helper.contentUrl('', '/add?type=Document'));
    await expect(title).toBeVisible({ timeout: 20000 });
    await expect(title).toHaveValue('');
    await expect(
      page.getByText(/Autosaved content found|autosaved content/i),
    ).toHaveCount(0);
  });
});
