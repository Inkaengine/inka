/**
 * inka#987: a page using a template that has been deleted, or that can't be
 * loaded, opened blank in the editor with no message, so nothing on it could be
 * changed, the template included.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect, URLS } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

const text = (words: string) => [{ type: 'p', children: [{ text: words }] }];
const headers = (token: string) => ({
  Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
});

/** A page of the test's own, holding what it stored of `template`: a locked heading and its own text. */
async function pageUsing(token: string, template: string, { inserted = false } = {}): Promise<string> {
  const member = (slot: string, locked = false) =>
    ({ '@id': template, instance: 'i1', slot, ...(locked && { fixed: true, readOnly: true }) });
  const response = await fetch(`${URLS.mockApi}/_test_data`, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({
      '@type': 'Document', id: `missing-template-${randomUUID()}`, title: 'A page whose template is missing',
      blocks: {
        head: { '@type': 'slate', '@template': member('head', true), value: text('Heading it stored') },
        body: { '@type': 'slate', '@template': member('default'), value: text('Page text') },
        ...(inserted && { own: { '@type': 'slate', value: text('Outside the template') } }),
      },
      blocks_layout: { items: ['head', 'body', ...(inserted ? ['own'] : [])] },
    }),
  });
  expect(response.status).toBe(201);
  // As navigateToEdit takes it: it adds the mount itself.
  return new URL((await response.json())['@id']).pathname.replace(/^\/_test_data/, '');
}

const stored = async (path: string, token: string) =>
  (await fetch(`${URLS.mockApi}/_test_data${path}`, { headers: headers(token) })).json();

/** The editor's own requests for `path` get `status`; the frontend's are left alone. */
const failInEditor = (page: Page, path: string, status: number) =>
  page.route((url) => url.pathname.endsWith(path), (route) =>
    route.request().method() === 'GET' && route.request().frame() === page.mainFrame()
      ? route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ message: `status ${status}` }) })
      : route.fallback());

const message = (page: Page, words: string | RegExp) => page.locator('.Toastify__toast').filter({ hasText: words });

/** Save, and no more: what the page then shows visitors, with its template missing, is the frontend's choice. */
async function save(page: Page) {
  await page.locator('#toolbar-save').click();
  await expect(page).not.toHaveURL(/\/edit$/);
}

/** The template's section of the sidebar, from its locked heading. */
async function openTemplateSection(helper: AdminUIHelper, page: Page) {
  await helper.clickBlockInIframe('head');
  await helper.waitForBlockSelectedInAdmin('head');
  await page.locator('.quanta-toolbar .template-lock-toggle').click();
  return page.locator('.template-missing-info');
}

for (const inserted of [false, true]) {
  test(`a page whose ${inserted ? 'inserted template' : 'layout'} was deleted opens, says so, and can be edited`, async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    const template = `/_test_data/templates/gone-${randomUUID()}`;
    const path = await pageUsing(helper.authToken, template, { inserted });
    await helper.navigateToEdit(path);

    await helper.waitForBlockByContent('Heading it stored');
    await expect(message(page, 'no longer exists')).toContainText(template);
    await helper.waitForBlockReadonly('head');

    const about = await openTemplateSection(helper, page);
    await expect(about).toContainText('no longer exists');
    await expect(about).toContainText(template);
    await expect(page.locator('.template-unlock-button')).toHaveCount(0);

    const editor = await helper.enterEditMode('body');
    await helper.moveCursorToEnd(editor);
    await editor.pressSequentially(' edited', { delay: 10 });
    await save(page);

    // Still the template's: it follows it again if the template comes back.
    const saved = await stored(path, helper.authToken);
    expect(JSON.stringify(saved.blocks.body.value)).toContain('Page text edited');
    expect(saved.blocks.body['@template']['@id']).toContain(template);
    expect(saved.blocks.head['@template']).toMatchObject({ slot: 'head', fixed: true, readOnly: true });
    expect(JSON.stringify(saved.blocks.head.value)).toContain('Heading it stored');
  });
}

test('the template can be taken off and its blocks kept, as ordinary ones', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  const path = await pageUsing(helper.authToken, `/_test_data/templates/gone-${randomUUID()}`, { inserted: true });
  await helper.navigateToEdit(path);
  await helper.waitForBlockByContent('Heading it stored');

  const about = await openTemplateSection(helper, page);
  await about.getByRole('button', { name: 'Keep the blocks without the template' }).click();

  await helper.waitForBlockEditable('head');
  const editor = await helper.enterEditMode('head');
  await helper.moveCursorToEnd(editor);
  await editor.pressSequentially(' edited', { delay: 10 });
  await save(page);

  const saved = await stored(path, helper.authToken);
  expect(saved.blocks_layout.items).toEqual(['head', 'body', 'own']);
  expect(JSON.stringify(saved.blocks.head.value)).toContain('Heading it stored edited');
  for (const block of Object.values<any>(saved.blocks)) expect(block['@template']).toBeUndefined();
});

test('a deleted layout can be switched for another', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  const path = await pageUsing(helper.authToken, `/_test_data/templates/gone-${randomUUID()}`);
  await helper.navigateToEdit(path);
  await helper.waitForBlockByContent('Heading it stored');

  await page.locator('.sidebar-section-header .section-title').click();
  await helper.openPageLayouts();
  await page.locator('.layout-selector select').selectOption('Header Footer Layout');
  await page.locator('.apply-layout-btn').click();

  await helper.waitForBlockByContent('Layout Header');
  await helper.waitForBlockByContent('Page text');
  await expect(helper.getIframe().getByText('Heading it stored')).toHaveCount(0);
});

test("a template the site fails to give says it couldn't be loaded, not that it is gone", async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await failInEditor(page, '/templates/test-layout', 500);
  const path = await pageUsing(helper.authToken, '/_test_data/templates/test-layout');
  await helper.navigateToEdit(path);

  await helper.waitForBlockByContent('Heading it stored');
  await expect(message(page, "couldn't be loaded")).toContainText('/_test_data/templates/test-layout');
  await expect(message(page, 'no longer exists')).toHaveCount(0);
  await expect(await openTemplateSection(helper, page)).toContainText("couldn't be loaded");
});

test('a missing forced layout leaves its region empty, and the page can be edited', async ({ page }) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await failInEditor(page, '/templates/footer-layout', 404);
  await helper.navigateToEdit('/another-page');

  await expect(message(page, 'no longer exists')).toContainText('/templates/footer-layout');
  await helper.waitForIframeReady();
  await helper.waitForBlockEditable('block-1-uuid');
});
