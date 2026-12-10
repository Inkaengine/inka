import { describe, test, expect, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { Bridge } from './hydra.src.js';

/**
 * Which way a block's siblings run decides three things at once: which side the
 * '+' sits on, which edges a drag inserts at, and which axis the drop indicator
 * is drawn along. With two or more siblings it is MEASURED off the page. With
 * one child there is nothing to measure, and it used to be GUESSED from nesting
 * depth: count every uid-carrying ancestor to the top of the page, even depth
 * stacks, odd depth is a row.
 *
 * That guess is wrong in a way that has nothing to do with the layout. A cards
 * grid holding one card gives the card depth 1 at page level ('right', right)
 * and depth 2 inside a section ('bottom', wrong) — the same grid, the same flow,
 * flipped by how deep the page happens to nest it. In the DDS a lone card is a
 * third of the row's width (`nsw-col` with Columns=3), so 'bottom' puts the '+'
 * under a narrow column and draws the drop line ACROSS it: a sliver a few pixels
 * tall, which is why dragging a listing in barely worked.
 *
 * So take it from the parent instead: a container's children run opposite to the
 * way the container itself runs, and the parent's own direction is worked out the
 * same way — declared, else measured from its real siblings, else from ITS
 * parent. The page stacks, so that is where it bottoms out.
 */
const rect = (el, { top, left, width, height }) => {
  el.getBoundingClientRect = () => ({
    top, left, width, height, right: left + width, bottom: top + height,
    x: left, y: top, toJSON() { return this; },
  });
  return el;
};

/** A page, its blocks and a bridge that can see them. */
const sceneOf = (html, pathMap, types = {}) => {
  const dom = new JSDOM(`<!DOCTYPE html><body>${html}</body>`, { url: 'http://frontend.test/' });
  const previous = { window: globalThis.window, Node: globalThis.Node };
  globalThis.window = dom.window;
  globalThis.Node = dom.window.Node;
  const doc = dom.window.document;
  const bridge = Object.assign(Object.create(Bridge.prototype), {
    blockPathMap: pathMap,
    templateEditMode: null,
    getBlockData: (uid) => ({ '@type': types[uid] || 'card' }),
    getBlockType: (uid) => types[uid] || 'card',
    queryBlockElement: (uid) => doc.querySelector(`[data-block-uid="${uid}"]`),
  });
  return { doc, bridge, restore: () => Object.assign(globalThis, previous) };
};

/** A grid of `nsw-col` cards inside `depth` stacked section wrappers. */
const gridScene = ({ cards = 1, depth = 0, gridHasSiblings = true, gridAdd = null } = {}) => {
  const cols = Array.from({ length: cards }, (_, i) => `<div class="nsw-col" data-block-uid="card-${i + 1}"></div>`).join('');
  const grid = `<div class="nsw-grid" data-block-uid="grid"${gridAdd ? ` data-block-add="${gridAdd}"` : ''}>${cols}</div>`;
  const sibling = gridHasSiblings ? '<div data-block-uid="prose"></div>' : '';
  let inner = sibling + grid;
  const wrappers = [];
  for (let d = 0; d < depth; d++) {
    const uid = `section-${d + 1}`;
    wrappers.push(uid);
    inner = `<div data-block-uid="${uid}">${inner}</div>`;
  }

  const parentOfGrid = depth ? `section-${depth}` : '_page';
  const pathMap = {
    grid: { parentId: parentOfGrid, region: 'items', siblingCount: gridHasSiblings ? 2 : 1 },
    ...(gridHasSiblings ? { prose: { parentId: parentOfGrid, region: 'items', siblingCount: 2 } } : {}),
  };
  for (let i = 0; i < cards; i++) {
    pathMap[`card-${i + 1}`] = { parentId: 'grid', region: 'items', siblingCount: cards };
  }
  wrappers.forEach((uid, i) => {
    pathMap[uid] = { parentId: i === wrappers.length - 1 ? '_page' : wrappers[i + 1], region: 'items', siblingCount: 1 };
  });

  const types = { grid: 'cards', prose: 'text', ...Object.fromEntries(wrappers.map((u) => [u, 'section'])) };
  const scene = sceneOf(inner, pathMap, types);

  // The rendered page: everything full width and stacked, except the cards,
  // which are columns of a 900px row.
  const full = (uid, top, height) => rect(scene.doc.querySelector(`[data-block-uid="${uid}"]`), { top, left: 0, width: 900, height });
  wrappers.forEach((uid) => full(uid, 0, 600));
  if (gridHasSiblings) full('prose', 0, 100);
  full('grid', 120, 300);
  const span = Math.floor(900 / Math.max(cards, 3));
  for (let i = 0; i < cards; i++) {
    rect(scene.doc.querySelector(`[data-block-uid="card-${i + 1}"]`), {
      top: 120, left: i * span, width: span - 24, height: 300,
    });
  }
  return scene;
};

describe('which way a lone child runs', () => {
  let scene;
  afterEach(() => scene?.restore());

  test('a single card in a grid runs across, like the cards it will be joined by', () => {
    scene = gridScene({ cards: 1 });
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="card-1"]'))).toBe('right');
  });

  test('and still does when the grid sits three sections deep', () => {
    // The bug: depth parity flipped this to 'bottom', putting the '+' under a
    // third-width column and the drop line across it.
    scene = gridScene({ cards: 1, depth: 3 });
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="card-1"]'))).toBe('right');
  });

  test('a lone block in a stacked region stacks, however deep it is', () => {
    scene = gridScene({ cards: 1, depth: 2 });
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="grid"]'))).toBe('bottom');
  });

  test("a parent that declares its own axis decides its children's", () => {
    // The grid says its own siblings run across, so its children stack.
    scene = gridScene({ cards: 1, gridAdd: 'right' });
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="card-1"]'))).toBe('bottom');
  });

  test('two cards are measured, not inferred', () => {
    scene = gridScene({ cards: 3 });
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="card-2"]'))).toBe('right');
  });
});

/**
 * The parent's axis is whatever it ACTUALLY is — declared by the frontend, or
 * measured from the parent's own siblings. ONE flip from something known, and
 * that is the end of it. A parent whose axis nothing knows gives no basis for
 * an answer, so the page's own stacking is the default rather than a flip
 * chained onto a flip up the tree.
 */
describe('and when the parent itself is not known', () => {
  let scene;
  afterEach(() => scene?.restore());

  test('the page stacks, rather than a flip chained onto a flip', () => {
    // Two panels side by side, so a PANEL's axis is measurable: 'right'. One of
    // them holds a lone grid, which holds a lone card, so neither the grid nor
    // the card has a sibling and neither declares anything.
    //
    // The grid's axis is not known. Chaining would flip the panel's 'right' to
    // give the grid 'bottom', then flip again to give the card 'right' — an
    // answer built out of two inferences and no fact about the grid at all.
    scene = sceneOf(
      `<div data-block-uid="panel-a"><div data-block-uid="grid"><div data-block-uid="card-1"></div></div></div>
       <div data-block-uid="panel-b"></div>`,
      {
        'panel-a': { parentId: '_page', region: 'items', siblingCount: 2 },
        'panel-b': { parentId: '_page', region: 'items', siblingCount: 2 },
        grid: { parentId: 'panel-a', region: 'items', siblingCount: 1 },
        'card-1': { parentId: 'grid', region: 'items', siblingCount: 1 },
      },
      { 'panel-a': 'panel', 'panel-b': 'panel', grid: 'cards' },
    );
    const at = (uid, box) => rect(scene.doc.querySelector(`[data-block-uid="${uid}"]`), box);
    at('panel-a', { top: 0, left: 0, width: 440, height: 400 });
    at('panel-b', { top: 0, left: 460, width: 440, height: 400 });
    at('grid', { top: 20, left: 20, width: 400, height: 300 });
    at('card-1', { top: 20, left: 20, width: 400, height: 300 });

    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="panel-a"]')),
      'the panels are measurable: they sit in a row').toBe('right');
    expect(scene.bridge.getAddDirection(scene.doc.querySelector('[data-block-uid="card-1"]'))).toBe('bottom');
  });
});
