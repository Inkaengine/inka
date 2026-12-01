/**
 * An image field's metadata goes beside it, from whichever widget set it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { withImageMetadata } from './imageMetadata';
import { holdImage, releaseImages } from './pendingImages';

const scales = { image: [{ download: 'http://site/img/@@images/image', scales: {} }] };

afterEach(() => releaseImages());

describe('withImageMetadata', () => {
  it('puts the image_field and image_scales the widget handed over beside the field', () => {
    expect(withImageMetadata({ '@type': 'image', url: 'http://site/img' }, 'http://site/img', {
      title: 'img',
      image_field: 'image',
      image_scales: scales,
    })).toEqual({ '@type': 'image', url: 'http://site/img', image_field: 'image', image_scales: scales });
  });

  it("drops the replaced image's metadata for an image held until save", () => {
    const held = holdImage(new File(['x'], 'held.png', { type: 'image/png' }), '/folder');
    expect(withImageMetadata({ url: held, image_field: 'image', image_scales: scales }, held, undefined))
      .toEqual({ url: held });
  });

  it('leaves the field alone when the widget handed over nothing', () => {
    const block = { url: 'http://elsewhere/pic.jpg', image_field: 'image', image_scales: scales };
    expect(withImageMetadata(block, 'http://elsewhere/pic.jpg', undefined)).toBe(block);
  });
});

it('reads a held image through ONE reference object, not just a list of one', () => {
  // The default shape for a custom-named field is a single object, so the
  // pending ref arrives at `@id` with nothing wrapping it. Read as a bare
  // value this looked like a real image, and the replaced image's metadata
  // was left in place to draw over it.
  const held = 'inka-pending:xyz';
  const scales = { image: [{ width: 1 }] };
  expect(
    withImageMetadata({ image_field: 'image', image_scales: scales, image: { '@id': held } }, { '@id': held }, undefined),
  ).toEqual({ image: { '@id': held } });
});
