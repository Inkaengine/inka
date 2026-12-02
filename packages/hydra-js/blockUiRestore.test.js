import { describe, test, expect, afterEach, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { Bridge } from './hydra.src.js';

/**
 * Hiding the block UI is a STATE the admin cannot leave on its own.
 * `HIDE_BLOCK_UI` sets blockUI to null there — toolbar, outline, handles, all
 * of it — while the block stays selected in Redux, and only a BLOCK_SELECTED
 * puts it back. So every path that hides owes a restore.
 *
 * The scroll handler hides on the first scroll event and restores 150ms after
 * the last one. That restore looked up the selected block's element and, if it
 * was not there, did nothing: no message, no warning. The element can easily be
 * absent at that moment — a frontend re-rendering while the page scrolls (a
 * resize reflow, new form data) replaces its nodes, and the timer fires 150ms
 * after the last scroll event, not after the render.
 *
 * What that looks like from outside is the editor losing its toolbar and
 * outline for good, with the block still selected, and nothing in the logs. It
 * was reported as a flaky test: `toolbar position updates after sidebar toggle`
 * failing with "Overlays not visible: toolbar=false, outline=false", passing on
 * retry. The same bug was already fixed once in this file for selector
 * navigation ("puts the selection it hid back"); this is the scroll path.
 */
describe('overlays the frontend hid', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A bridge with a selected block whose element comes and goes. */
  const hiddenBridge = (overrides = {}) => {
    const sent = [];
    let element = null;
    const bridge = Object.assign(Object.create(Bridge.prototype), {
      _blockUiHidden: true,
      selectedBlockUid: 'text-after',
      multiSelectedBlockUids: [],
      getAllBlockElements: () => (element ? [element] : []),
      sendBlockSelected: (src, el, opts) => sent.push({ src, blockUid: opts?.blockUid }),
      ...overrides,
    });
    return {
      bridge,
      sent,
      render: () => {
        element = { nodeName: 'DIV' };
      },
    };
  };

  test('come back once the element is in the DOM again', () => {
    vi.useFakeTimers();
    const { bridge, sent, render } = hiddenBridge();

    bridge.restoreHiddenBlockUi();
    expect(sent, 'nothing to restore onto while the frontend re-renders').toEqual([]);

    render();
    vi.advanceTimersByTime(50);

    expect(sent).toEqual([{ src: 'blockUiRestore', blockUid: 'text-after' }]);
    expect(bridge._blockUiHidden).toBe(false);
  });

  test('are restored at once when the element never went away', () => {
    const { bridge, sent, render } = hiddenBridge();
    render();
    bridge.restoreHiddenBlockUi();
    expect(sent).toEqual([{ src: 'blockUiRestore', blockUid: 'text-after' }]);
  });

  test('stop polling and say so rather than waiting forever', () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { bridge, sent } = hiddenBridge();

    bridge.restoreHiddenBlockUi();
    vi.advanceTimersByTime(50 * 45);

    expect(sent).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('block UI stayed hidden'), 'text-after');
    warn.mockRestore();
  });

  test('are left to a drag or a selector navigation, which restore their own', () => {
    const { bridge, sent, render } = hiddenBridge({ _isDragging: true });
    render();
    bridge.restoreHiddenBlockUi();
    expect(sent).toEqual([]);
    expect(bridge._blockUiHidden, 'still hidden, and still owed').toBe(true);
  });

  test('are not chased when nothing is selected', () => {
    const { bridge, sent } = hiddenBridge({ selectedBlockUid: null });
    bridge.restoreHiddenBlockUi();
    expect(sent).toEqual([]);
  });
});

/**
 * The wiring: a scroll that hides the UI, and a frontend mid-render when the
 * settle fires. Before the fix this sent HIDE_BLOCK_UI and then nothing.
 */
describe('a scroll while the frontend re-renders', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('hides the UI and still restores it afterwards', () => {
    vi.useFakeTimers();
    const dom = new JSDOM('<!DOCTYPE html><body></body>', { url: 'http://frontend.test/' });
    const posted = [];
    const sent = [];
    let element = null;
    dom.window.parent = { postMessage: (msg) => posted.push(msg.type) };

    const previousWindow = globalThis.window;
    globalThis.window = dom.window;
    try {
      const bridge = Object.assign(Object.create(Bridge.prototype), {
        // Any origin: the postMessage target is stubbed, so no port belongs here.
        adminOrigin: 'http://admin.test',
        selectedBlockUid: 'text-after',
        multiSelectedBlockUids: [],
        getAllBlockElements: () => (element ? [element] : []),
        sendBlockSelected: (src, el, opts) => sent.push({ src, blockUid: opts?.blockUid }),
      });
      bridge.setupScrollHandler();

      dom.window.dispatchEvent(new dom.window.Event('scroll'));
      expect(posted, 'the overlays are hidden while scrolling').toEqual(['HIDE_BLOCK_UI']);

      // 150ms later the frontend is still re-rendering: no element yet.
      vi.advanceTimersByTime(150);
      expect(sent).toEqual([]);

      // The render lands.
      element = { nodeName: 'DIV' };
      vi.advanceTimersByTime(50);
      expect(sent).toEqual([{ src: 'blockUiRestore', blockUid: 'text-after' }]);
    } finally {
      globalThis.window = previousWindow;
    }
  });
});
