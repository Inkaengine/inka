/**
 * End-to-end for the per-region slate style allow-list (#295).
 *
 * Fixture: /restricted-styles-page. Its `items` region declares
 * `disallowedStyles: ['blockquote', 'b']` and the frontend passes
 * `styleAliases: { b: 'strong' }` via voltoConfig — so this page is restricted
 * while every other admin-mock fixture stays unrestricted, which is also what
 * makes the last test a real guard: the feature has to stay opt-in.
 *
 * The keyboard surfaces (markdown shortcut, format hotkey) are covered
 * deterministically in tests-playwright/unit/slateStyleGating.spec.ts — they
 * turn on a bridge predicate, not on admin rendering.
 */
import { test, expect, URLS } from '../fixtures';
import { randomUUID } from 'node:crypto';
import { AdminUIHelper, previewFrame } from '../helpers/AdminUIHelper';

/** Titles offered by the block-format dropdown for the given block. */
async function formatOptions(page, helper: AdminUIHelper, blockId: string) {
  await helper.clickBlockInIframe(blockId);
  const trigger = page.locator('.quanta-toolbar .format-dropdown-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();
  const menu = page.locator('.format-dropdown-menu');
  await expect(menu).toBeVisible();
  return await menu
    .locator('.format-dropdown-item')
    .evaluateAll((items) => items.map((i) => i.getAttribute('title')));
}

test.describe('slate style allow-list', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('the format dropdown drops a disallowed style and keeps the rest', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const titles = await formatOptions(page, helper, 'target');
    expect(titles.some((t) => t?.toLowerCase().includes('quote'))).toBe(false);
    // The dropdown still works — this is a filter, not an empty menu.
    expect(titles).toContain('Title');
  });

  test('an inline style is filtered out of the toolbar too', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    await helper.clickBlockInIframe('target');
    const toolbar = page.locator('.quanta-toolbar');
    // Bold survives; strikethrough (`del`) is denied. volto-slate models both as
    // inline ELEMENTS, so one allow-list covers block and inline formats alike.
    await expect(toolbar.locator('[data-toolbar-button="bold"]')).toHaveCount(1);
    await expect(toolbar.locator('[data-toolbar-button="strikethrough"]')).toHaveCount(0);
  });

  test('an ALLOWED format still applies on a restricted page', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const iframe = helper.getIframe();
    const block = iframe.locator('[data-block-uid="target"]');
    await expect(block.locator('h2')).toHaveCount(0);

    await helper.clickBlockInIframe('target');
    const editableField = await helper.getEditorLocator('target');
    await editableField.click();

    const toolbar = page.locator('.quanta-toolbar');
    await toolbar.locator('.format-dropdown-trigger').click();
    const dropdownMenu = page.locator('.format-dropdown-menu');
    await expect(dropdownMenu).toBeVisible({ timeout: 5000 });
    await dropdownMenu.getByRole('button', { name: 'Title', exact: true }).click();

    // Filtering the menu must not break applying what's left in it.
    await expect(block.locator('h2')).toBeVisible({ timeout: 5000 });
    expect(await block.locator('h2').textContent()).toContain('paste here');
  });

  test('a format transform driven straight at the admin is refused', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const iframe = helper.getIframe();
    await helper.clickBlockInIframe('target');
    const editableField = await helper.getEditorLocator('target');
    await editableField.click();

    // The toolbar button is gone and the hotkey is swallowed, so nothing a user
    // can do reaches this branch — which is the point of a backstop. Drive the
    // transform the way a NEW surface added later would, and it still has to be
    // refused at the place the format is actually written.
    await iframe.locator('body').evaluate((_el, blockId) => {
      (window as any).bridge.sendTransformRequest(blockId, 'format', { format: 'del' });
    }, 'target');

    const block = iframe.locator('[data-block-uid="target"]');
    // This frontend renders `del` as a line-through span.
    await expect(block.locator('span[style*="line-through"]')).toHaveCount(0);
    await expect(block).toContainText('paste here');
  });

  test('an unrestricted page still offers everything (the feature is opt-in)', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/test-page');
    await helper.waitForIframeReady();

    const titles = await formatOptions(page, helper, 'block-1-uuid');
    expect(titles.some((t) => t?.toLowerCase().includes('quote'))).toBe(true);
  });

  test('a stored node the region disallows is normalized when the page loads', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    // The fixture stores `b`; the alias map renames it to `strong`, which this
    // frontend renders as a font-weight span.
    const legacy = helper.getIframe().locator('[data-block-uid="legacy"]');
    await expect(legacy.locator('span[style*="font-weight: bold"]')).toHaveText('bold');
    await expect(legacy).toContainText('was bold');
  });

  test('a region denying links offers no link button', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();

    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();
    await helper.clickBlockInIframe('target');
    const toolbar = page.locator('.quanta-toolbar');
    await expect(toolbar.locator('[data-toolbar-button="bold"]')).toHaveCount(1);
    await expect(toolbar.locator('[data-toolbar-button="link"]')).toHaveCount(0);
  });

  test('a stored link the region denies unwraps when the page loads, its words kept', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const linked = helper.getIframe().locator('[data-block-uid="linked"]');
    await expect(linked).toHaveText('Read the guide today');
    await expect(linked.locator('a')).toHaveCount(0);
  });

  test('a pasted link lands as its words', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const editor = await helper.enterEditMode('target');
    await helper.selectAllTextInEditor(editor);
    await editor.evaluate((el: HTMLElement) => {
      const dt = new DataTransfer();
      dt.setData('text/html', '<p>go <a href="https://example.com/x">there</a> now</p>');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    const target = helper.getIframe().locator('[data-block-uid="target"]');
    await expect(target).toContainText('go there now');
    await expect(target.locator('a')).toHaveCount(0);
  });

  test('a pasted URL and pasted markdown link stay text', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const editor = await helper.enterEditMode('target');
    await helper.selectAllTextInEditor(editor);
    await editor.evaluate((el: HTMLElement) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'https://example.com/x and [guide](https://example.com/y)');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    const target = helper.getIframe().locator('[data-block-uid="target"]');
    await expect(target).toContainText('https://example.com/x');
    await expect(target.locator('a')).toHaveCount(0);
  });

  // The sidebar's slate editor is Volto's own. Its toolbar is filtered like the
  // canvas's, but a refused style can still get in (pasted) and is visible
  // there until the page is saved. What must hold is what visitors get: the
  // saved value. Each test first checks the link really was made, or "not saved"
  // would also be true of a gesture that did nothing.
  async function savedValueOf(page, helper: AdminUIHelper, blockId: string) {
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await helper.saveContent();
    return JSON.parse((await patch).postData()).blocks[blockId].value;
  }

  async function selectAllInSidebar(helper: AdminUIHelper, blockId: string) {
    await helper.clickBlockInIframe(blockId);
    await helper.waitForSidebarOpen();
    const sidebarEditor = helper.getSidebarSlateEditor('value');
    await expect(sidebarEditor).toBeVisible({ timeout: 10000 });
    await sidebarEditor.click();
    await sidebarEditor.press('ControlOrMeta+a');
    return sidebarEditor;
  }

  test('a region denying links offers no link button in the sidebar either', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    const toolbar = page.locator('.slate-inline-toolbar:not(.quanta-toolbar)');

    // Where links are allowed, the sidebar offers the button — otherwise its
    // absence below would prove nothing.
    await helper.navigateToEdit('/test-page');
    await helper.waitForIframeReady();
    await selectAllInSidebar(helper, 'block-1-uuid');
    await helper.waitForSidebarSlateToolbar();
    await expect(toolbar.locator('[title*="Link" i]')).toBeVisible();

    await helper.cancelEdit();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();
    await selectAllInSidebar(helper, 'target');
    await helper.waitForSidebarSlateToolbar();
    // The toolbar is there, with the buttons the region allows…
    await expect(toolbar.locator('[title*="Italic" i]')).toBeVisible();
    // …and without the one it refuses.
    await expect(toolbar.locator('[title*="Link" i]')).toHaveCount(0);
  });

  test('a link pasted into the sidebar is not saved, its words are', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const sidebarEditor = await selectAllInSidebar(helper, 'target');
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.evaluate(async () => {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob(['<p>side <a href="https://example.com/s">linked</a> text</p>'], { type: 'text/html' }),
          'text/plain': new Blob(['side linked text'], { type: 'text/plain' }),
        }),
      ]);
    });
    await sidebarEditor.press('ControlOrMeta+v');
    await expect(sidebarEditor.locator('a')).toHaveCount(1);

    const saved = await savedValueOf(page, helper, 'target');
    expect(JSON.stringify(saved)).not.toContain('example.com/s');
    expect(saved[0].children.map((c) => c.text).join('')).toBe('side linked text');
  });

  test('pasting a disallowed element lands as a paragraph, text intact', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const editor = await helper.enterEditMode('target');
    await helper.selectAllTextInEditor(editor);

    await editor.evaluate((el: HTMLElement) => {
      const dt = new DataTransfer();
      dt.setData('text/html', '<blockquote>quoted</blockquote><p>after</p>');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });

    const iframe = helper.getIframe();
    await expect(iframe.locator('[data-block-uid]')).toContainText(['quoted']);
    // Nothing was dropped, and nothing arrived as a blockquote.
    await expect(iframe.locator('blockquote')).toHaveCount(0);
    await expect(iframe.locator('body')).toContainText('after');
  });
});

/**
 * The style menu — how a design system's OWN styles reach an author.
 *
 * Volto ships the menu and both toolbars list it, but hydra's canvas toolbar
 * intercepts mousedown on its buttons to flush the iframe's text buffer before
 * a format applies. A dropdown is not a format button, so "it is in the list"
 * is not evidence that picking a style works. This checks the whole path:
 * the menu opens, a style applies, and the frontend renders the class.
 */
test.describe('design-system style menu', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('a block style applies and reaches the rendered element', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const iframe = helper.getIframe();
    const block = iframe.locator('[data-block-uid="target"]');
    await expect(block.locator('.lead')).toHaveCount(0);

    await helper.clickBlockInIframe('target');
    const editor = await helper.getEditorLocator('target');
    await editor.click();

    // A paragraph style is a kind of paragraph, chosen like a heading: it is in
    // the canvas toolbar's FORMAT dropdown, applied where the cursor is.
    const formats = page.locator('.quanta-toolbar .format-dropdown-trigger');
    await expect(formats).toBeVisible();
    await formats.click();
    const lead = page.locator('.format-dropdown-menu [data-style="lead"]');
    await expect(lead).toBeVisible();
    await lead.click();

    // The class the design system styles on, on the element the author edited.
    const styled = iframe.locator('[data-block-uid="target"] .lead, [data-block-uid="target"].lead');
    await expect(styled).toHaveCount(1, { timeout: 5000 });

    // Choosing a heading replaces it: one kind of block at a time.
    await formats.click();
    await page.locator('.format-dropdown-menu [data-format="h2"]').click();
    await expect(iframe.locator('[data-block-uid="target"] h2')).toHaveCount(1, { timeout: 5000 });
    await expect(styled).toHaveCount(0);
  });

  test('the canvas style menu offers text styles only', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    await helper.clickBlockInIframe('target');
    const editor = await helper.getEditorLocator('target');
    await editor.click();

    const trigger = page.locator('.quanta-toolbar #style-menu');
    await expect(trigger, 'the fixture declares a text style, so the menu renders').toBeVisible();
    await trigger.click();
    await expect(page.locator('.style-dropdown-menu .inline-style-dropcap')).toBeVisible();
    await expect(page.locator('.style-dropdown-menu .block-style-lead')).toHaveCount(0);
  });
});

/**
 * Design-system styles in the SIDEBAR, where the design system's CSS does not
 * exist.
 *
 * volto-slate applies the classes there (render.jsx puts `styleName` on the
 * element and each `style-*` mark on the leaf), but Volto never loads the site's
 * stylesheet, so they resolve to nothing: the author picks a style and sees no
 * change at all. hydra labels them from what the style menu declares.
 *
 * Asserting the generated CSS *string* proves nothing — the rules can be perfect
 * and still apply to no element, which is exactly the bug an earlier version of
 * this had (the shared appearance hung on an attribute nothing sets). So this
 * reads the COMPUTED pseudo-element content off the real sidebar editor.
 */
test.describe('style markers in the sidebar', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('a styled run is marked at both ends, and names itself when clicked', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    await helper.clickBlockInIframe('styled');
    const sidebarEditor = helper.getSidebarSlateEditor('value');
    await expect(sidebarEditor).toBeVisible({ timeout: 10000 });

    const read = (cls: string, pseudo: string) =>
      sidebarEditor.evaluate(
        (root: HTMLElement, [c, p]: string[]) => {
          const el = root.querySelector(`.${c}`);
          return el ? getComputedStyle(el, p).content : '(no element)';
        },
        [cls, pseudo],
      );

    // WAIT ON THE RIGHT THING. The stylesheet is installed when the frontend's
    // voltoConfig is merged at INIT, which can land after the sidebar editor is
    // visible — so reading a computed marker straight away races it, and the
    // NEGATIVE assertions below would pass for the wrong reason if it lost.
    // Wait until a marker is actually applied; everything else is then readable
    // in one go, with nothing left in flight.
    await expect
      .poll(() => read('lead', '::before'), { timeout: 10000 })
      .toContain('\u00AB');

    const marks = await sidebarEditor.evaluate((root: HTMLElement) => {
      const at = (c: string, p: string) => {
        const el = root.querySelector(`.${c}`);
        return el ? getComputedStyle(el, p).content : '(no element)';
      };
      return {
        leadOpen: at('lead', '::before'),
        leadClose: at('lead', '::after'),
        capOpen: at('dropcap', '::before'),
        capClose: at('dropcap', '::after'),
      };
    });

    // A block style and an inline mark claim different things — a paragraph
    // versus a run inside one — so they are marked differently: doubles for the
    // wider scope, singles for the narrower.
    expect(marks.leadOpen, 'block style opens with «').toContain('\u00AB');
    expect(marks.leadClose, 'block style closes with »').toContain('\u00BB');
    expect(marks.capOpen, 'inline mark opens with ‹').toContain('\u2039');
    expect(marks.capClose, 'inline mark closes with ›').toContain('\u203A');
    // …and neither names itself until it is clicked. Meaningful now: the
    // stylesheet is known applied, so an absent name is a real absence.
    expect(marks.leadClose).not.toContain('Lead');
    expect(marks.capClose).not.toContain('Drop cap');

    // Clicking into the run is when you want to know which style it is.
    await sidebarEditor.locator('.dropcap').click();
    await expect
      .poll(() => read('dropcap', '::after'), { timeout: 5000 })
      .toContain('Drop cap');

    // Only one at a time — clicking elsewhere closes it again.
    await sidebarEditor.locator('.lead').click({ position: { x: 200, y: 5 } });
    await expect
      .poll(() => read('dropcap', '::after'), { timeout: 5000 })
      .not.toContain('Drop cap');
  });
});

test.describe('style menu in the sidebar toolbar', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('a style can be applied from the sidebar, and shows there', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    await helper.clickBlockInIframe('target');
    await helper.waitForSidebarOpen();

    const sidebarEditor = helper.getSidebarSlateEditor('value');
    await expect(sidebarEditor).toBeVisible({ timeout: 10000 });
    // Nothing is styled yet — otherwise the assertion at the end proves nothing.
    await expect(sidebarEditor.locator('.lead')).toHaveCount(0);

    await sidebarEditor.click();
    await sidebarEditor.press('ControlOrMeta+a');

    const toolbar = await helper.waitForSidebarSlateToolbar();
    const trigger = page.locator('.slate-inline-toolbar:not(.quanta-toolbar) #style-menu');
    await expect(
      trigger,
      'styleMenu is in expandedToolbarButtons — the sidebar toolbar should offer it',
    ).toBeVisible({ timeout: 5000 });
    await trigger.click();

    const lead = page.locator('.style-dropdown-menu .block-style-lead');
    await expect(lead).toBeVisible({ timeout: 5000 });
    await lead.click();

    // Applied to the value, and visible where the author is working — the label
    // is what stands in for the design system's CSS, which Volto never loads.
    const styled = sidebarEditor.locator('.lead');
    await expect(styled).toHaveCount(1, { timeout: 5000 });
    // Marked, so the author can see a style took — the marker stands in for the
    // design system's CSS, which Volto never loads. The NAME is on click, and is
    // covered by the markers test above.
    await expect
      .poll(
        () => styled.evaluate((el) => getComputedStyle(el, '::before').content),
        { timeout: 5000 },
      )
      .toContain('\u00AB');
    expect(toolbar).toBeTruthy();
  });

  test('offers no style the region refuses', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    // `deep` sits in a column whose allowedStyles name no design-system style,
    // so there is nothing to offer and the menu goes, as it does on the canvas.
    // The test above shows the same menu offered where the region allows it.
    await helper.clickBlockInIframe('deep');
    await helper.waitForSidebarOpen();
    const sidebarEditor = helper.getSidebarSlateEditor('value');
    await expect(sidebarEditor).toBeVisible({ timeout: 10000 });
    await sidebarEditor.click();
    await sidebarEditor.press('ControlOrMeta+a');
    await helper.waitForSidebarSlateToolbar();

    const toolbar = page.locator('.slate-inline-toolbar:not(.quanta-toolbar)');
    await expect(toolbar.locator('[title*="Italic" i]')).toBeVisible();
    await expect(toolbar.locator('#style-menu')).toHaveCount(0);
  });
});

/**
 * Inheritance, through a real nested container.
 *
 * The fold is unit-tested, but "deny accumulates, allow replaces" is the rule an
 * author actually meets, and it had never been driven through the editor. The
 * page denies `blockquote`; the COLUMN's own region re-lists it in
 * `allowedStyles`. A nested region must not be able to re-allow what an ancestor
 * banned — and its allow half must still work, or the test proves only that
 * everything is off.
 */
test.describe('region rules inherit into nested containers', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('a nested region cannot re-allow what the page denied', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const titles = await formatOptions(page, helper, 'deep');
    // The allow half took effect for this subtree…
    expect(titles, 'the column allows h2').toContain('Title');
    // …but the page-level deny survived two levels of nesting, even though the
    // column's own allowedStyles names blockquote.
    expect(
      titles.some((t) => t?.toLowerCase().includes('quote')),
      'blockquote was denied by the page and must stay denied inside the column',
    ).toBe(false);
  });
});

/**
 * Leaf MARKS. Nothing in the default toolbar produces one — the inline formats
 * are elements — so `allowedMarks`/`disallowedMarks` had no end-to-end cover at
 * all, only the normalizer's unit tests. Stored content can still carry them
 * (an import, a plugin), which is exactly when normalize-on-load matters.
 */
test.describe('disallowed leaf marks', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('are stripped on load, keeping their text', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    // Content stored with a mark the page refuses, made here: a fixture holding
    // it would be content that is wrong on purpose, and block sanity rightly
    // fails stored information the frontend never draws. A page of its own, under
    // the restricted-styles page so the frontend declares the same rules for it.
    const marked = { '@type': 'slate', value: [{ type: 'p', children: [
      { text: 'kept ', highlight: true },
      { text: 'and kept', underline: true },
    ] }] };
    const auth = { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${helper.authToken}` };
    const created = await fetch(`${URLS.mockApi}/_test_data/restricted-styles-page`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        '@type': 'Document', id: `marks-${randomUUID()}`, title: 'Marks on load',
        blocks: { marked }, blocks_layout: { items: ['marked'] },
      }),
    });
    expect(created.status).toBe(201);
    const pageUrl = (await created.json())['@id'];
    // The refused mark has to be STORED, or this passes by never having had one.
    const stored = await (await fetch(pageUrl, { headers: auth })).json();
    expect(stored.blocks.marked.value[0].children[0].highlight, 'the refused mark is stored').toBe(true);

    await helper.navigateToEdit(new URL(pageUrl).pathname);
    await helper.waitForIframeReady();
    await helper.waitForBridgeConnected();

    // Ask the bridge for the block as the editor now holds it — the mark is a
    // data concern, and this frontend has no rendering for it to observe.
    // previewFrame(), not "the frame that isn't main": with the adapters there
    // is a second frame in the page (the CMS proxy), so that search picks one
    // of two at random.
    const frame = await previewFrame(page);
    const leaves = await frame.evaluate(() => {
      const data = (window as any).__hydraBridge?.getBlockData('marked');
      const out: any[] = [];
      const walk = (n: any) => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (!n || typeof n !== 'object') return;
        if (typeof n.text === 'string') out.push({ ...n });
        (n.children || []).forEach(walk);
      };
      walk(data?.value);
      return out;
    });

    const texts = leaves.map((l: any) => l.text).join('');
    expect(texts, 'no text may be lost').toContain('kept');
    for (const leaf of leaves) {
      expect(Object.keys(leaf), 'the denied mark is gone').not.toContain('highlight');
    }
    // The allowed one is untouched — otherwise this passes by stripping everything.
    expect(leaves.some((l: any) => l.underline === true), 'an allowed mark survives').toBe(true);
  });
});

/**
 * The renderer's half of the contract.
 *
 * A frontend has to emit BOTH storage shapes or half a style menu silently does
 * nothing — `styleName` on the element, and the `style-<cssClass>` leaf marks
 * inline styles use. hydra's example frontend demonstrates it, and that was only
 * ever exercised through the sidebar tests, which read the ADMIN's rendering,
 * not the frontend's.
 */
test.describe('a frontend rendering design-system styles', () => {
  // The restricted-styles fixture's rules, its style menu and its column
  // override are declared by the MOCK test frontend only — a page-path switch in
  // its index.html. On admin-nuxt / admin-nextjs / admin-f7 the same content is
  // served by a frontend that declares none of it, so every assertion here is
  // about a configuration that isn't present. Same idiom as dnd-convert's
  // mock-only conversion blocks.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the restricted-styles configuration is declared by the mock frontend',
    );
  });
  test('emits the class for both storage shapes', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/restricted-styles-page');
    await helper.waitForIframeReady();

    const block = helper.getIframe().locator('[data-block-uid="styled"]');
    // Block style: styleName on the element the block renders as — which may be
    // the block's own root, so ask the DOM rather than assuming a descendant.
    expect(
      await block.evaluate(
        (el: HTMLElement) => el.classList.contains('lead') || !!el.querySelector('.lead'),
      ),
      'the block style class is emitted',
    ).toBe(true);
    // Inline style: a leaf mark needs an element to hang the class on, so the
    // renderer has to wrap it — a bare text leaf has nowhere to put it.
    await expect(block.locator('.dropcap')).toHaveCount(1);
    await expect(block.locator('.dropcap')).toHaveText('D');
    // And the text either side is untouched.
    await expect(block).toContainText('Design-system styles');
  });
});

test.describe('block formats declared as data', () => {
  // Declared by the mock test frontend only, for /block-formats-page.
  test.beforeEach(({}, testInfo) => {
    test.skip(
      testInfo.project.name !== 'admin-mock',
      'the block formats are declared by the mock frontend',
    );
  });

  test('the dropdown offers exactly the declared formats, by their labels', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/block-formats-page');
    await helper.waitForIframeReady();

    const titles = await formatOptions(page, helper, 'target');
    // Paragraph is always first; then the declared formats in their order —
    // h5 included, which volto-slate has no button for — then the paragraph
    // styles (this frontend declares "Lead"). Nothing of volto-slate's own
    // ("Title", "Subtitle", lists) is left.
    expect(titles).toEqual(['Paragraph', 'Heading 2', 'Heading 3', 'Heading 5', 'Lead']);
    await expect(page.locator('.format-dropdown-menu [data-format="h2"] svg path')).toHaveCount(1);
  });

  test('a list style is offered in a list, and keeps it a list', async ({ page }) => {
    // Declared `appliesTo: ['ul', 'ol']`. On a paragraph it is not offered (the
    // menu above is exactly Paragraph, the headings and Lead); here it is, and
    // choosing it styles the list instead of turning it into a paragraph.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/block-formats-page');
    await helper.waitForIframeReady();

    const titles = await formatOptions(page, helper, 'list-target');
    expect(titles).toContain('Spaced list');
    await page.locator('.format-dropdown-menu [data-style="list-spaced"]').click();
    const list = helper.getIframe().locator('[data-block-uid="list-target"] ul, ul[data-block-uid="list-target"]').first();
    await expect(list).toHaveClass(/\blist-spaced\b/);
    await expect(list.locator('li')).toHaveText('A list item to style');
  });

  test('a declared format applies', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/block-formats-page');
    await helper.waitForIframeReady();

    await formatOptions(page, helper, 'target');
    await page.locator('.format-dropdown-menu [data-format="h5"]').click();
    const iframe = helper.getIframe();
    await expect(iframe.locator('[data-block-uid="target"] h5')).toHaveText('Some text to format');
  });

  test("a block's description and a warning link to their guidance", async ({ page }) => {
    // This page's frontend says what its text block is for, and both that
    // description and its Heading 5 warning carry a markdown link to guidance.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/block-formats-page');
    await helper.waitForIframeReady();

    await formatOptions(page, helper, 'target');
    const about = page.locator('#sidebar-properties .hydra-block-about');
    await expect(about).toHaveText('Paragraphs, headings and lists. Text guidance');
    await expect(about.getByRole('link', { name: 'Text guidance' })).toHaveAttribute(
      'href',
      'https://example.com/guidance/text',
    );

    await page.locator('.format-dropdown-menu [data-format="h5"]').click();
    const warning = page.locator('.hydra-field-warning').filter({ hasText: /Heading 5 is advice-worthy/ });
    await expect(warning.getByRole('link', { name: 'Heading guidance' })).toHaveAttribute(
      'href',
      'https://example.com/guidance/headings',
    );
  });

  test("a rule's warning shows for a block with its own edit component", async ({ page }) => {
    // The text block's sidebar is its own Edit component, not a form built
    // from its schema — and the warnings were only drawn beside the latter, so
    // advice about a text block (the validator reports it) never reached the
    // author. This page's frontend warns about a Heading 5.
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/block-formats-page');
    await helper.waitForIframeReady();

    const warning = page.locator('.hydra-field-warning').filter({ hasText: /Heading 5 is advice-worthy/ });
    await formatOptions(page, helper, 'target');
    await expect(warning).toHaveCount(0);
    await page.locator('.format-dropdown-menu [data-format="h5"]').click();
    await expect(helper.getIframe().locator('[data-block-uid="target"] h5')).toHaveCount(1);
    await expect(warning).toHaveCount(1);

    // And it goes when the heading does.
    await formatOptions(page, helper, 'target');
    await page.locator('.format-dropdown-menu [data-format="h2"]').click();
    await expect(helper.getIframe().locator('[data-block-uid="target"] h2')).toHaveCount(1);
    await expect(warning).toHaveCount(0);
  });
});
