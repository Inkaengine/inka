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
      // The options come from a list the site keeps while `options_from` is
      // set, and the ones written here aren't shown.
      listChoice: {
        id: 'listChoice',
        title: 'Choice from a list',
        blockSchema: {
          ...choiceSchema,
          properties: {
            ...choiceSchema.properties,
            options_from: { title: 'Options from', type: 'string' },
          },
        },
        searchableFields: ['label', 'options'],
        schemaEnhancer: {
          fieldRules: { options: { when: { options_from: { isNotSet: true } }, else: false } },
        },
      },
      // A form: its questions are list items typed by `field_type`, as
      // formsupport stores them.
      form: {
        id: 'form',
        title: 'Form',
        blockSchema: {
          fieldsets: [{ id: 'default', title: 'Default', fields: ['subblocks'] }],
          properties: {
            subblocks: {
              title: 'Fields',
              widget: 'object_list',
              idField: 'field_id',
              typeField: 'field_type',
              allowedBlocks: ['choice'],
            },
          },
          required: [],
        },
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

  it('makes the labels afresh when the ones it has are not in use', () => {
    // Left from when "Use labels" was on: the words are what the form shows
    // and submits, so the labels are made from them, as machine translation
    // makes them.
    const stale = {
      ...original,
      blocks: {
        q1: {
          ...original.blocks.q1,
          labelled: [{ '@id': 'l1', label: 'Maybe', value: 'maybe' }],
          labelled_on: false,
        },
      },
    };
    let n = 0;
    const { blocks, items } = copyTranslationBlocks(
      stale,
      config.blocks.blocksConfig,
      intl,
      () => `new-${(n += 1)}`,
    );
    const copy = blocks[items[0]];
    expect(copy.labelled).toEqual([
      expect.objectContaining({ label: 'Yes', value: 'Yes' }),
      expect.objectContaining({ label: 'No', value: 'No' }),
    ]);
    expect(copy.labelled_on).toBe(true);
  });

  it("doesn't label words the form isn't showing", () => {
    // As machine translation: it is sent only the words the form shows.
    const fromList = {
      ...original,
      blocks: {
        q1: { ...original.blocks.q1, '@type': 'listChoice', options_from: 'site.answers' },
      },
    };
    const { blocks, items } = copyTranslationBlocks(
      fromList,
      config.blocks.blocksConfig,
      intl,
      () => 'new-1',
    );
    expect(blocks[items[0]].labelled).toBeUndefined();
    expect(blocks[items[0]].labelled_on).toBeUndefined();
  });

  it("labels a form's question, and adds nothing else to it", () => {
    const form = {
      '@id': 'http://site/en/contact',
      blocks: {
        f1: {
          '@type': 'form',
          subblocks: [{ field_id: 'q1', field_type: 'choice', label: 'Do you agree?', options: ['Yes', 'No'] }],
        },
      },
      blocks_layout: { items: ['f1'] },
    };
    let n = 0;
    const { blocks, items } = copyTranslationBlocks(
      form,
      config.blocks.blocksConfig,
      intl,
      () => `new-${(n += 1)}`,
    );
    const question = blocks[items[0]].subblocks[0];
    expect(question.labelled).toEqual([
      expect.objectContaining({ label: 'Yes', value: 'Yes' }),
      expect.objectContaining({ label: 'No', value: 'No' }),
    ]);
    expect(question, 'typed by field_type, as formsupport stores it').not.toHaveProperty('@type');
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
