import { describe, it, expect } from 'vitest';
import { sourceFingerprint, translatableFieldIds } from './index.js';

// sourceFingerprint of the text below: an em dash, and a character outside the
// Basic Multilingual Plane (two UTF-16 code units).
const FINGERPRINT_VECTOR = '5646dfa26d09d690';

/**
 * What a translation was made FROM.
 *
 * A translated block records a fingerprint of the source block it was written
 * from. When the source changes, the fingerprints differ and the translator is
 * told which blocks to revisit — the question nothing could answer before:
 * `untranslatedBlockIds` only catches a copy nobody has touched yet, and goes
 * quiet the moment German is typed.
 *
 * Two properties decide whether this is useful or noise:
 *
 *   STABLE  — the same content must hash the same after a round trip through
 *             form state and JSON. An unstable hash marks every block stale at
 *             once, and markers that cry wolf get ignored.
 *   NARROW  — only what a translator would rewrite. Hash an image swap or a
 *             variation id and the same thing happens for a different reason.
 */
const schema = {
  properties: {
    title: { title: 'Headline', type: 'string' },
    description: { title: 'Summary', type: 'string', widget: 'textarea' },
    text: { title: 'Body', type: 'array', widget: 'slate' },
    href: { title: 'Link', type: 'array', widget: 'object_browser' },
    variation: {
      title: 'Variation',
      type: 'string',
      choices: [
        ['default', 'Default'],
        ['summary', 'Summary'],
      ],
    },
    columns: { title: 'Columns', type: 'number' },
    styleName: {
      title: 'Style',
      type: 'string',
      // The same in every language, which is what this already means for a
      // content type's fields.
      multilingual_options: { language_independent: true },
    },
    items: { title: 'Items', type: 'array', widget: 'object_list' },
  },
};

const block = {
  '@type': 'teaser',
  block: 'uid-1',
  title: 'Design',
  description: 'What we do',
  text: [{ type: 'p', children: [{ text: 'We design in English.' }] }],
  href: [{ '@id': '/en/about', title: 'About us' }],
  variation: 'default',
  columns: 3,
  styleName: 'inverted',
  items: [{ field_type: 'card', title: 'A card' }],
  blocks: { child: { '@type': 'slate' } },
  blocks_layout: { items: ['child'] },
};

describe('translatableFieldIds', () => {
  it('names the fields a translator would rewrite, and no others', () => {
    // Prose only: a link, a variation token, a number and a style name are
    // either structure or shared, and a container's children are their own
    // blocks with their own fingerprints.
    expect(translatableFieldIds(schema).sort()).toEqual([
      'description',
      'text',
      'title',
    ]);
  });
});

describe('translatableFieldIds — a widget is prose only if it is for writing', () => {
  // A field with a widget and no type reads as a string, so every custom widget passed:
  // a block's regions, its image, its size and alignment, a variation picker.
  it('leaves out every other widget, known or not', () => {
    const fields = translatableFieldIds({
      properties: {
        title: { title: 'Title' },
        text: { widget: 'text' },
        description: { widget: 'textarea' },
        value: { widget: 'slate' },
        items: { widget: 'blocks_layout' },
        box: { widget: 'object', schema: { properties: {} } },
        image: { widget: 'image' },
        size: { widget: 'size' },
        align: { widget: 'align' },
        variation: { widget: 'blockTypeSelect' },
        field: { widget: 'a_widget_nobody_has_heard_of' },
      },
    });
    expect(fields).toEqual(['title', 'text', 'description', 'value']);
  });
});

describe('sourceFingerprint', () => {
  // The block's search text, as Inka writes it on save (searchableText.js):
  // the words of the fields a translator rewrites, from the block's schema.
  // Hashing that text, not the fields, is what lets a backend with no schemas
  // compute the same fingerprint: a machine translator reads the same text.
  const text = (html) => ({ ...block, searchableText: html });

  it('is a hash of the search text', () => {
    expect(sourceFingerprint(text('<div data-field="title">Design</div>'))).toBe(
      sourceFingerprint({ '@type': 'slate', searchableText: '<div data-field="title">Design</div>' }),
    );
  });

  it('is the value every implementation must give for the same text', () => {
    // collective.blockpagetranslator checks the same pair: change one and the
    // other must change with it, or every machine translation reads as stale.
    expect(sourceFingerprint({ searchableText: 'Design — We design in English. 👋' })).toBe(
      FINGERPRINT_VECTOR,
    );
  });

  it('changes when the words change', () => {
    expect(sourceFingerprint(text('Build'))).not.toBe(sourceFingerprint(text('Design')));
  });

  it('ignores what is not in the text', () => {
    // A link target, a variation, a count, a shared style: not words, so not
    // in the search text, and no reason to re-read the German.
    const same = sourceFingerprint(text('Design'));
    expect(sourceFingerprint({ ...text('Design'), href: [{ '@id': '/en/services' }] })).toBe(same);
    expect(sourceFingerprint({ ...text('Design'), variation: 'summary' })).toBe(same);
  });

  it('says a block with no search text has nothing to translate', () => {
    // A separator, a spacer, an image: no words, so it can never go stale.
    expect(sourceFingerprint({ '@type': 'separator', align: 'left' })).toBeNull();
    expect(sourceFingerprint({ '@type': 'slate', searchableText: '' })).toBeNull();
  });
});

describe('translatableFieldIds — a wrapped field', () => {
  it('is judged by the field it wraps (baseWidget), not by the wrapper', () => {
    // copy-from-target wraps a teaser's title and description so they can be
    // taken from the page linked to; they are still the teaser's prose.
    const wrapped = {
      properties: {
        title: { title: 'Title', widget: 'copyFromTargetField', baseWidget: { title: 'Title' } },
        description: {
          title: 'Description',
          widget: 'copyFromTargetField',
          baseWidget: { title: 'Description', widget: 'textarea' },
        },
        href: { title: 'Target', widget: 'copyFromTargetField', baseWidget: { title: 'Target', widget: 'object_browser' } },
      },
    };
    expect(translatableFieldIds(wrapped)).toEqual(['title', 'description']);
  });
});
