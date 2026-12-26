import { describe, expect, it } from 'vitest';
import { ALL_SPACES, openSpace, spacesOf, spaceUrl } from './spaces';

const pages = { id: 'content', title: 'Pages', main: true, ordered: 'own' };
const menu = { id: 'menu:primary', title: 'Primary', ordered: 'own' };

describe('the spaces of a site', () => {
  it('are its pages, its uploads and its menus', () => {
    const media = { id: 'media', title: 'Media', ordered: 'date' };
    expect(spacesOf({ views: [pages, media, menu] })).toEqual([
      pages,
      media,
      menu,
    ]);
  });

  it('are none where the menu is the pages seen again', () => {
    const navigation = { id: 'menu:navigation', ordered: 'main' };
    expect(spacesOf({ views: [pages, navigation] })).toEqual([]);
  });

  it('are none before the site has loaded, or where it names none', () => {
    expect(spacesOf(undefined)).toEqual([]);
    expect(spacesOf({})).toEqual([]);
  });

  it('each have an address that reads back', () => {
    expect(spaceUrl(pages)).toBe('/contents');
    const at = (url) => openSpace(new URL(url, 'http://admin').search);
    expect(at(spaceUrl(pages))).toBeNull();
    expect(at(spaceUrl(ALL_SPACES)).id).toBe('all');
    expect(at(spaceUrl(menu, '17'))).toEqual({ id: 'menu:primary', entry: '17' });
  });
});
