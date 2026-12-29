import { describe, expect, it } from 'vitest';
import { imagePickMeta } from '@volto-hydra/helpers/linkItem.js';
import { plonify } from '@volto-hydra/helpers';
import { pickableSpaces, pickOfEntry, pickOfFile } from './pickFrom';

const pages = { id: 'content', main: true, ordered: 'own' };
const media = { id: 'media', ordered: 'date', holdsAssets: true };
const menu = { id: 'menu:primary', ordered: 'own' };
const site = { views: [pages, media, menu] };

describe('where a picker looks', () => {
  it('is everywhere, for a link', () => {
    expect(pickableSpaces(site, { mode: 'link' })).toEqual([pages, media, menu]);
  });

  it('is the uploads, for an image', () => {
    expect(pickableSpaces(site, { mode: 'image' })).toEqual([media]);
  });

  it('is the pages alone, for a field that takes only those', () => {
    for (const options of [
      { mode: 'multiple' },
      { mode: 'link', selectableTypes: ['page'] },
      { mode: 'link', onlyFolderishSelectable: true },
      { mode: 'link', pagesOnly: true },
    ]) {
      expect(pickableSpaces(site, options)).toEqual([]);
    }
  });

  it('is the pages alone, on a site with nowhere else', () => {
    const plone = { views: [pages, { id: 'menu', ordered: 'main' }] };
    expect(pickableSpaces(plone, { mode: 'image' })).toEqual([]);
    expect(pickableSpaces(plone, { mode: 'link' })).toEqual([]);
  });
});

describe('what a pick stores', () => {
  const file = (contentType) => ({
    id: '7',
    path: '/@@media/7',
    title: 'Harbour',
    fields: {
      url: 'https://cms.example/up/harbour.png',
      filename: 'harbour.png',
      contentType,
      scales: { medium: { source_url: 'https://cms.example/up/h-300.png' } },
    },
  });

  it('is the same for an image as uploading it', () => {
    const picked = pickOfFile(file('image/png'));
    const uploaded = plonify('asset.upload', file('image/png'));
    expect(picked['@id']).toBe('https://cms.example/up/harbour.png');
    expect(picked['@type']).toBe('Image');
    expect(imagePickMeta(picked).image_scales).toEqual({
      image: [uploaded.image],
    });
  });

  it('is its address, for any other file', () => {
    expect(pickOfFile(file('application/pdf'))).toEqual({
      '@id': 'https://cms.example/up/harbour.png',
      '@type': 'File',
      title: 'Harbour',
    });
  });

  it('is the page a menu entry is for, never the entry', () => {
    const entry = {
      path: '/@@views/primary/12',
      title: 'About',
      fields: { reference: '/about', url: 'https://cms.example/about' },
    };
    expect(pickOfEntry(entry)).toEqual({ reference: '/about' });
  });

  it('is the address of an entry that is one', () => {
    const entry = {
      path: '/@@views/primary/13',
      title: 'Standards',
      fields: { reference: null, url: 'https://example.org/' },
    };
    expect(pickOfEntry(entry)).toEqual({
      item: { '@id': 'https://example.org/', '@type': 'Link', title: 'Standards' },
    });
  });

  it('is nothing, for an entry that leads nowhere', () => {
    expect(pickOfEntry({ fields: { reference: null, url: null } })).toBeNull();
  });
});
