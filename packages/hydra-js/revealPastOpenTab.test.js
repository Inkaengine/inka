import { describe, test, expect, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { Bridge } from './hydra.src.js';

/**
 * A search's results are drawn only once a search runs, so a block in its
 * results region is revealed by filling the search's declared input and
 * submitting its form. When the search sits on a tab, the walk up its ancestors
 * finds that tab's link, which names the search (reveal-on-select). A tab that is
 * already open is a container already open: clicking its link again reveals
 * nothing, and the reveal must go on to submit the search.
 */
describe('tryMakeBlockVisible — past an open tab to the search inside it', () => {
  let prev;

  const setup = ({ tabOpen }) => {
    const { window } = new JSDOM(`<!DOCTYPE html><body>
      <div data-block-uid="tabs">
        <a class="tab-link" href="#tab-1" data-block-selector="tab-1 search"
           aria-selected="${tabOpen}">Filters</a>
        <section data-block-uid="tab-1">
          <form data-block-uid="search"><input name="SearchableText" /></form>
        </section>
      </div>
    </body>`);
    const { document } = window;
    const input = document.querySelector('input');
    const form = document.querySelector('form');
    const calls = { tabClicks: 0, submits: 0 };
    // Clicking a tab's link opens that tab, as the frontend's tabs do.
    document.querySelector('.tab-link').addEventListener('click', (e) => {
      e.preventDefault();
      calls.tabClicks += 1;
      e.currentTarget.setAttribute('aria-selected', 'true');
    });
    form.requestSubmit = () => { calls.submits += 1; };

    prev = {
      document: globalThis.document, window: globalThis.window, Node: globalThis.Node,
      NodeFilter: globalThis.NodeFilter, performance: globalThis.performance,
      requestAnimationFrame: globalThis.requestAnimationFrame,
    };
    globalThis.document = document;
    globalThis.window = window;
    globalThis.Node = window.Node;
    globalThis.NodeFilter = window.NodeFilter;
    globalThis.performance = { now: () => 0 };
    globalThis.requestAnimationFrame = (cb) => { cb(0); return 0; };

    const bridge = Object.assign(Object.create(Bridge.prototype), {
      blockPathMap: {
        tabs: { parentId: null },
        'tab-1': { parentId: 'tabs', region: 'items' },
        search: { parentId: 'tab-1', region: 'items' },
        // The search's results listing: not drawn until a search runs.
        results: { parentId: 'search', region: 'listing' },
      },
      queryBlockElement: (uid) => document.querySelector(`[data-block-uid="${uid}"]`),
      isElementHidden: (el) => !el || el.getAttribute('data-hidden') === 'true',
      getBlockData: () => undefined,
      handlesFor: () => [],
      fillersFor: (uid) => (uid === 'results' ? [input] : []),
      fillDeclaredInputs: (uid) => (uid === 'results' ? [input] : []),
    });
    return { bridge, calls };
  };

  afterEach(() => {
    Object.assign(globalThis, prev);
  });

  test('the search on an open tab is submitted, the open tab not clicked', () => {
    const { bridge, calls } = setup({ tabOpen: true });
    expect(bridge.tryMakeBlockVisible('results')).toBe(true);
    expect(calls.tabClicks).toBe(0);
    expect(calls.submits).toBe(1);
  });

  test('a tab not yet open is opened first', () => {
    const { bridge, calls } = setup({ tabOpen: false });
    bridge.tryMakeBlockVisible('results');
    expect(calls.tabClicks).toBe(1);
    expect(calls.submits).toBe(1);
  });
});
