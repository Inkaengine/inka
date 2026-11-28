import { describe, expect, it } from 'vitest';

import { hiddenRegionOf, type RegionFacts } from './hidden-regions';

/**
 * A container's fieldRules can hide one of its regions: a hero that uses the
 * page's description hides its own intro, a layout with no sidebar hides its
 * rails. The editor offers nothing there, and the frontend draws nothing there,
 * so a block left in such a region is not expected to render.
 */
const facts: RegionFacts = {
  where: {
    hero: { parentId: '_page', region: 'items' },
    intro: { parentId: 'hero', region: 'intro' },
    'intro-child': { parentId: 'intro', region: 'items' },
    heading: { parentId: 'hero', region: 'heading' },
    layout: { parentId: '_page', region: 'items' },
    nav: { parentId: 'layout', region: 'leftSidebar' },
  },
  regions: {
    _page: ['items'],
    hero: ['heading'],
    intro: ['items'],
    // Not asked: a template instance's children are judged by nobody here.
    layout: null,
  },
};

describe('hiddenRegionOf', () => {
  it('names the region its container hides', () => {
    expect(hiddenRegionOf('intro', facts)).toEqual({ container: 'hero', region: 'intro' });
  });

  it('a block inside a hidden region is hidden with it', () => {
    expect(hiddenRegionOf('intro-child', facts)).toEqual({ container: 'hero', region: 'intro' });
  });

  it('a block in a shown region is not hidden', () => {
    expect(hiddenRegionOf('heading', facts)).toBeNull();
    expect(hiddenRegionOf('hero', facts)).toBeNull();
  });

  it('a container that was not asked hides nothing', () => {
    expect(hiddenRegionOf('nav', facts)).toBeNull();
  });

  it('a block the facts do not know is an error, not a pass', () => {
    expect(() => hiddenRegionOf('nowhere', facts)).toThrow(/nowhere/);
  });
});
