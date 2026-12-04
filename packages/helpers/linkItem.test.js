/**
 * What a link field keeps of the item picked for it: the same whether the
 * author picked it in the object browser or Markdown named it and loading put
 * the snapshot back. One function, so the two cannot drift apart.
 */
import { describe, expect, test } from 'vitest';

import { imagePickMeta, objectBrowserSnapshot } from './linkItem.js';

// A catalog entry as the object browser's search (metadata_fields: '_all') gives it.
const item = {
  '@id': 'http://site/reports/annual.pdf',
  '@type': 'File',
  title: 'Annual report',
  description: 'The year in review',
  getObjSize: '19.5 KB',
  mime_type: 'application/pdf',
  review_state: 'published',
};

describe('objectBrowserSnapshot', () => {
  test('keeps everything the search returned', () => {
    expect(objectBrowserSnapshot(item, {})).toEqual(item);
  });

  test("a field's selectedItemAttrs keeps only those, with @id and title", () => {
    expect(objectBrowserSnapshot(item, { selectedItemAttrs: ['description', 'getObjSize'] })).toEqual({
      '@id': item['@id'],
      title: 'Annual report',
      description: 'The year in review',
      getObjSize: '19.5 KB',
    });
  });

  test('a catalog entry with no @id is refused: a snapshot names what it links to', () => {
    expect(() => objectBrowserSnapshot({ title: 'x' }, {})).toThrow(/@id/);
  });
});

describe('imagePickMeta', () => {
  // What the image widget keeps of a picked image beside its address: its
  // title and where its scales are. Loading Markdown puts back the same.
  test('the title, the image field and its scales', () => {
    const scales = { image: [{ width: 400, download: '@@images/image-400-abc.png', scales: {} }] };
    expect(imagePickMeta({ '@id': 'http://site/a.png', title: 'A', image_field: 'image', image_scales: scales, getObjSize: '1 KB' }))
      .toEqual({ title: 'A', image_field: 'image', image_scales: scales });
  });

  test('an item that names no image field has its scales under `image`, as the widget stores it', () => {
    expect(imagePickMeta({ title: 'A' })).toEqual({ title: 'A', image_field: 'image', image_scales: undefined });
  });
});
