/**
 * A region kept inside a widget:'object' field (`content.blocks`, not `blocks`):
 * changing one of its blocks from the sidebar keeps the others (inka#973).
 */
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

test('a sidebar edit to a block in an object field keeps its siblings, on the page and in the save', async ({
  page,
}) => {
  const helper = new AdminUIHelper(page);
  await helper.login();
  await helper.navigateToEdit('/object-blocks-page');

  await helper.clickBlockInIframe('child-2');
  await helper.waitForSidebarOpen();
  await helper.openSidebarTab('Block');
  const value = helper.getSidebarSlateEditor('value');
  await value.click();
  await value.fill('Changed in the sidebar');

  const iframe = helper.getIframe();
  await expect(iframe.locator('[data-block-uid="child-2"]')).toContainText('Changed in the sidebar');
  await expect(iframe.locator('[data-block-uid="child-1"]')).toContainText('First body block');

  const save = page.waitForRequest(
    (request) =>
      request.method() === 'PATCH' &&
      new URL(request.url()).pathname.endsWith('/object-blocks-page'),
  );
  await helper.saveContent();
  const { content } = (await save).postDataJSON().blocks['ob-1'];
  expect(content.blocks_layout.body).toEqual(['child-1', 'child-2']);
  expect(content.blocks['child-1'].value[0].children[0].text).toBe('First body block');
  expect(content.blocks['child-2'].value[0].children[0].text).toBe('Changed in the sidebar');
});
