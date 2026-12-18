import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import { Bridge } from './hydra.src.js';

/**
 * The caret on the lines after a line break.
 *
 * A line break is one character of a slate text leaf ("\n") and a <br> on the
 * page. The bridge turns a caret on the page into an offset in the leaf
 * (calculateNormalizedOffset) and an offset back into a place on the page
 * (findPositionByVisibleOffset). Both counted the page's text, where a <br> is
 * nothing, so every offset after a break was one short for each break before
 * it: on the second line of a paragraph, bold landed one letter early, and the
 * caret the admin sent back sat one letter early.
 *
 * The <br> that is not a break, the browser's placeholder at the end of a line
 * (isPlaceholderBr), is no character and is not counted.
 */
describe('a line break is one character to the caret', () => {
  const withParagraph = (inner, run) => {
    const { window } = new JSDOM(`<!DOCTYPE html><body><p data-node-id="0">${inner}</p></body>`);
    const names = ['document', 'window', 'Node', 'NodeFilter'];
    const prev = Object.fromEntries(names.map((name) => [name, globalThis[name]]));
    globalThis.document = window.document;
    globalThis.window = window;
    globalThis.Node = window.Node;
    globalThis.NodeFilter = window.NodeFilter;
    try {
      const bridge = Object.create(Bridge.prototype);
      return run(bridge, window.document.querySelector('p'));
    } finally {
      for (const name of names) globalThis[name] = prev[name];
    }
  };

  /** The paragraph's text nodes, in order. */
  const textNodes = (p) => {
    const walker = p.ownerDocument.createTreeWalker(p, 4 /* SHOW_TEXT */);
    const found = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node);
    return found;
  };

  describe('page to text (calculateNormalizedOffset)', () => {
    const offsetAt = (inner, textIndex, domOffset) =>
      withParagraph(inner, (bridge, p) => bridge.calculateNormalizedOffset(textNodes(p)[textIndex], domOffset));

    it('counts nothing extra on the first line', () => {
      expect(offsetAt('line one<br>line two', 0, 4)).toBe(4);
    });

    it('counts the break before the second line', () => {
      // "line one\nline two": the "l" of "line two" is at 9, four letters on is 13.
      expect(offsetAt('line one<br>line two', 1, 0)).toBe(9);
      expect(offsetAt('line one<br>line two', 1, 4)).toBe(13);
    });

    it('counts every break before the caret', () => {
      // "Street\nTown\nPostcode"
      expect(offsetAt('Street<br>Town<br>Postcode', 2, 4)).toBe(16);
    });

    it("does not count the browser's placeholder <br> at the end of the line", () => {
      // "one\ntwo": the last <br> only holds the line open.
      expect(offsetAt('one<br>two<br>', 1, 3)).toBe(7);
    });

    it('counts a break inside the leaf when formatted text follows', () => {
      // The leaf is "one\ntwo "; the bold is its own node.
      expect(offsetAt('one<br>two <strong data-node-id="0.1">bold</strong>', 1, 2)).toBe(6);
    });
  });

  describe('text to page (findPositionByVisibleOffset)', () => {
    const positionAt = (inner, offset) =>
      withParagraph(inner, (bridge, p) => {
        const found = bridge.findPositionByVisibleOffset(p, offset);
        const nodes = textNodes(p);
        return found && {
          text: nodes.includes(found.node) ? nodes.indexOf(found.node) : found.node.nodeName,
          offset: found.offset,
        };
      });

    it('puts an offset on the second line where its letter is', () => {
      expect(positionAt('line one<br>line two', 13)).toEqual({ text: 1, offset: 4 });
    });

    it('keeps the end of a line on that line, not at the start of the next', () => {
      expect(positionAt('line one<br>line two', 8)).toEqual({ text: 0, offset: 8 });
      expect(positionAt('line one<br>line two', 9)).toEqual({ text: 1, offset: 0 });
    });

    it('counts every break on the way', () => {
      expect(positionAt('Street<br>Town<br>Postcode', 16)).toEqual({ text: 2, offset: 4 });
    });

    it('puts the caret after a break that nothing follows yet', () => {
      // "one\n": a break at the very end, shown with the placeholder after it.
      expect(positionAt('one<br><br>', 4)).toEqual({ text: 'P', offset: 2 });
    });
  });

  it('gives back the offset it was asked for, at every place in the text', () => {
    const inner = 'Street<br>Town<br>Postcode';
    const length = 'Street\nTown\nPostcode'.length;
    withParagraph(inner, (bridge, p) => {
      for (let offset = 0; offset <= length; offset++) {
        const { node, offset: domOffset } = bridge.findPositionByVisibleOffset(p, offset);
        expect(bridge.calculateNormalizedOffset(node, domOffset), `offset ${offset}`).toBe(offset);
      }
    });
  });
});
