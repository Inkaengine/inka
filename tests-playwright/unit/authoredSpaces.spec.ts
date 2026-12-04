/**
 * Spaces the author put in the text survive typing; the browser's don't.
 *
 * In an editable element a browser draws a typed space as a non-breaking space
 * (U+00A0) to keep it visible: at the end of a line, or beside another space,
 * where Chrome alternates them. The bridge reads the page back on every
 * keystroke, so it turns those into the plain spaces that were typed. But a
 * non-breaking space can also be the author's: stored (pasted in, which goes
 * through the admin's slate, or written in the sidebar), or typed as one
 * (Option+Space). Those are kept, as Volto's own editor keeps them. Which is
 * which comes from the value before the keystroke, and from what the keyboard
 * sent (beforeinput's `data`).
 */

import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

const NBSP = ' ';

test.describe('Spaces the author put in the text', () => {
  let helper: AdminUIHelper;

  test.beforeEach(async ({ page, urls }) => {
    helper = new AdminUIHelper(page);
    await page.goto(`${urls.testFrontend}/mock-parent.html`);
    await helper.waitForIframeReady();
    await helper.waitForIframeBlockHandle('mock-block-1');
  });

  /**
   * A block holding `value` (a slate field, or a plain string field), drawn as
   * `html`; then the page changes to `typed` as a keystroke would leave it
   * (after `beforeinput` with `data`, if given), and the bridge reads it back.
   */
  async function typeInto(
    { value, html, typed, data, slate = true }:
      { value: unknown; html: string; typed: string; data?: string; slate?: boolean },
  ) {
    return helper.getIframe().locator('body').evaluate((_el, args) => {
      const bridge = (window as any).bridge;
      const blockId = 'test-authored-spaces';
      bridge.formData = {
        ...bridge.formData,
        blocks: { ...bridge.formData.blocks, [blockId]: { '@type': 'test', value: args.value } },
      };
      bridge.blockPathMap = {
        ...bridge.blockPathMap,
        _schemas: {
          ...(bridge.blockPathMap?._schemas || {}),
          'authored-spaces': { properties: { value: args.slate ? { widget: 'slate' } : { type: 'string' } } },
        },
        [blockId]: { path: ['blocks', blockId], _schemaRef: 'authored-spaces' },
      };
      bridge.selectedBlockUid = blockId;
      bridge.focusedFieldName = 'value';
      bridge.isInlineEditing = true;
      const blockEl = document.createElement('div');
      blockEl.setAttribute('data-block-uid', blockId);
      blockEl.innerHTML = args.html;
      document.body.appendChild(blockEl);
      const field = blockEl.querySelector('[data-edit-text="value"]')!;
      const textEl = (field.querySelector('[data-node-id]') || field) as HTMLElement;
      if (args.data !== undefined) {
        field.dispatchEvent(new InputEvent('beforeinput', {
          inputType: 'insertText', data: args.data, bubbles: true, cancelable: true,
        }));
      }
      textEl.firstChild!.textContent = args.typed;
      bridge.handleTextChange(field, textEl, textEl.firstChild);
      const out = bridge.formData.blocks[blockId].value;
      blockEl.remove();
      return args.slate ? out[0].children[0].text : out;
    }, { value, html, typed, data, slate });
  }

  const para = (text: string) => [{ type: 'p', nodeId: '0', children: [{ text }] }];
  const drawn = (text: string) => `<div data-edit-text="value"><p data-node-id="0">${text}</p></div>`;

  test('a stored non-breaking space stays when typing elsewhere', async () => {
    const text = await typeInto({
      value: para(`The${NBSP}State`), html: drawn(`The${NBSP}State`), typed: `The${NBSP}State is`, data: 's',
    });
    expect(text).toBe(`The${NBSP}State is`);
  });

  test('a typed space the browser draws as non-breaking is a space', async () => {
    const text = await typeInto({ value: para('Hello'), html: drawn('Hello'), typed: `Hello${NBSP}`, data: ' ' });
    expect(text).toBe('Hello ');
  });

  test("Chrome's alternating spaces are the plain spaces typed", async () => {
    // Typing a second space beside a plain one: Chrome redraws the pair as
    // NBSP + space, changing the space that was already there.
    const text = await typeInto({ value: para('a b'), html: drawn('a b'), typed: `a${NBSP} b`, data: ' ' });
    expect(text).toBe('a  b');
  });

  test('a non-breaking space the author types (Option+Space) stays', async () => {
    const text = await typeInto({ value: para('10'), html: drawn('10'), typed: `10${NBSP}`, data: NBSP });
    expect(text).toBe(`10${NBSP}`);
  });

  test('a plain text field keeps its stored non-breaking space too', async () => {
    const value = await typeInto({
      value: `Mr${NBSP}Smith`,
      html: `<div><span data-edit-text="value">Mr${NBSP}Smith</span></div>`,
      typed: `Mr${NBSP}Smith!`,
      data: '!',
      slate: false,
    });
    expect(value).toBe(`Mr${NBSP}Smith!`);
  });
});
