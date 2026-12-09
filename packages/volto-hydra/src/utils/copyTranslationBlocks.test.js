import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import config from '@plone/volto/registry';
import { copyTranslationBlocks } from './copyTranslationBlocks';

/**
 * A list of words that are values as well as words, translated by a person.
 *
 * A form's plain options are each the answer the form submits. Machine
 * translation keeps them as they are and writes the translated words as
 * `{ label, value }` beside them (the field the schema's
 * `multilingual_options.labels` names), turning on the field its `switch`
 * names, so a French visitor reads French and the form still submits the
 * source's answers. Rules and the inbox match in every language.
 *
 * A person translating the page with Translate gets the same shape to work
 * on: the labels seeded from the source's words, each value the source's
 * word, the switch on. Without it they translate the options themselves, and
 * the French form submits French answers.
 */
const intl = { formatMessage: (message) => message.defaultMessage ?? message.id ?? '' };

const choiceSchema = {
  fieldsets: [
    { id: 'default', title: 'Default', fields: ['label', 'options', 'labelled', 'labelled_on'] },
  ],
  properties: {
    label: { title: 'Question', type: 'string' },
    options: {
      title: 'Options',
      type: 'array',
      multilingual_options: { labels: 'labelled', switch: 'labelled_on' },
    },
    labelled: {
      title: 'Labelled options',
      widget: 'object_list',
      idField: '@id',
      schema: {
        fieldsets: [{ id: 'default', title: 'Default', fields: ['label', 'value'] }],
        properties: {
          label: { title: 'Label', type: 'string' },
          value: {
            title: 'Value',
            type: 'string',
            multilingual_options: { language_independent: true },
          },
        },
      },
    },
    labelled_on: { title: 'Use labels', type: 'boolean' },
  },
  required: [],
};

const original = {
  '@id': 'http://site/en/contact',
  blocks: {
    q1: { '@type': 'choice', label: 'Do you agree?', options: ['Yes', 'No'] },
  },
  blocks_layout: { items: ['q1'] },
};

describe('copyTranslationBlocks: words that are values', () => {
  let saved;
  beforeAll(() => {
    saved = config.blocks.blocksConfig;
    config.blocks.blocksConfig = {
      ...saved,
      choice: {
        id: 'choice',
        title: 'Choice',
        blockSchema: choiceSchema,
        searchableFields: ['label', 'options'],
      },
    };
  });
  afterAll(() => {
    config.blocks.blocksConfig = saved;
  });

  it("seeds the labels from the source's words, each value the source's word", () => {
    let n = 0;
    const { blocks, items } = copyTranslationBlocks(
      original,
      config.blocks.blocksConfig,
      intl,
      () => `new-${(n += 1)}`,
    );
    const copy = blocks[items[0]];

    expect(copy.options, 'the answers it submits stay the source’s').toEqual(['Yes', 'No']);
    expect(copy.labelled, 'one label per word, to translate').toEqual([
      expect.objectContaining({ label: 'Yes', value: 'Yes' }),
      expect.objectContaining({ label: 'No', value: 'No' }),
    ]);
    expect(copy.labelled_on, 'the labels are used').toBe(true);
  });

  it('leaves the source page as it was', () => {
    const before = JSON.stringify(original);
    copyTranslationBlocks(original, config.blocks.blocksConfig, intl, () => 'new-1');
    expect(JSON.stringify(original)).toBe(before);
  });

  it('leaves alone a block whose labels are already filled in', () => {
    const labelled = {
      ...original,
      blocks: {
        q1: {
          ...original.blocks.q1,
          labelled: [
            { '@id': 'l1', label: 'Yes, I agree', value: 'Yes' },
            { '@id': 'l2', label: 'No, I do not', value: 'No' },
          ],
          labelled_on: true,
        },
      },
    };
    const { blocks, items } = copyTranslationBlocks(
      labelled,
      config.blocks.blocksConfig,
      intl,
      () => 'new-1',
    );
    expect(blocks[items[0]].labelled).toEqual([
      expect.objectContaining({ label: 'Yes, I agree', value: 'Yes' }),
      expect.objectContaining({ label: 'No, I do not', value: 'No' }),
    ]);
  });
});
