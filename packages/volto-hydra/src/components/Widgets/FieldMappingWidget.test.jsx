/**
 * The mapping reads from the ITEM, not from the query.
 *
 * The widget used to draw one row per SOURCE — every field a result carries,
 * plus every metadata column the site's catalog holds (the
 * `plone.app.vocabularies.MetadataFields` vocabulary) — and asked, for each,
 * which of the item's fields it should land on. That is backwards and it is
 * long: forty-odd rows, almost all of them "(none)", to answer a question the
 * author never asks. What they ask is "where does this card's date come from",
 * once per field the card has.
 *
 * So the rows are the item type's fields, and each offers the sources that can
 * fill it. What is STORED is unchanged — `{ source: { field, type } }`, which is
 * what the listing renderer reads — so this is a presentation inversion with no
 * migration, and no frontend change.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-intl-redux';
import configureStore from 'redux-mock-store';
import config from '@plone/volto/registry';

const store = configureStore()({ intl: { locale: 'en', messages: {} } });

// The block whose mapping is being edited, as the sidebar sees it.
let blockData = { '@type': 'listing', variation: 'card' };
vi.mock('../../context/HydraSchemaContext', () => ({
  useHydraSchemaContext: () => ({
    formData: { '@type': 'Document' },
    liveBlockDataRef: { current: { 'listing-1': blockData } },
    blockPathMap: {},
  }),
}));

// A native <select> in place of react-select, so a row can be found by the
// field it fills and read back.
const FakeSelect = ({ value, options, onChange, 'aria-label': label }) => (
  <select
    aria-label={label}
    value={value?.value ?? ''}
    onChange={(e) => onChange(options.find((o) => o.value === e.target.value))}
  >
    {options.map((o) => (
      <option key={o.value} value={o.value}>
        {o.label}
      </option>
    ))}
  </select>
);

// A card: what the DDS card grid gives a listing's results.
const CARD_SCHEMA = {
  fieldsets: [{ id: 'default', title: 'Default', fields: ['title', 'description', 'url', 'date', 'image', 'tag'] }],
  properties: {
    title: { title: 'Title', type: 'string' },
    description: { title: 'Description', type: 'string' },
    url: { title: 'Link', widget: 'url' },
    date: { title: 'Date', type: 'string' },
    image: { title: 'Image', widget: 'image' },
    tag: { title: 'Tag', type: 'string' },
  },
  required: [],
};

// What a result carries, as @querystring-search returns it.
const SOURCE_FIELDS = {
  getURL: { title: 'URL', type: 'string' },
  '@type': { title: 'Content type', type: 'string' },
  title: { title: 'Title', type: 'string' },
  description: { title: 'Description', type: 'string' },
  image: { title: 'Lead image', type: 'image' },
  created: { title: 'Created', type: 'date' },
  effective: { title: 'Published', type: 'date' },
  Creator: { title: 'Author', type: 'string' },
  review_state: { title: 'State', type: 'string' },
  Subject: { title: 'Tags', type: 'array' },
};

let FieldMappingWidget;
beforeEach(async () => {
  blockData = { '@type': 'listing', variation: 'card' };
  config.blocks = {
    ...(config.blocks || {}),
    blocksConfig: {
      ...(config.blocks?.blocksConfig || {}),
      // The typeField is how the widget learns the item type ('variation'),
      // the same recipe the DDS listing declares.
      listing: {
        id: 'listing',
        title: 'Listing',
        schemaEnhancer: {
          inheritSchemaFrom: { typeField: 'variation', mappingField: 'fieldMapping' },
        },
      },
      card: { id: 'card', title: 'Card', blockSchema: CARD_SCHEMA },
    },
  };
  ({ FieldMappingWidget } = await import('./FieldMappingWidget'));
});

const renderWidget = (props = {}) =>
  render(
    <Provider store={store}>
      <FieldMappingWidget
        id="fieldMapping"
        title="Field mapping"
        block="listing-1"
        sourceFields={SOURCE_FIELDS}
        value={{}}
        onChange={vi.fn()}
        reactSelect={{ default: FakeSelect }}
        {...props}
      />
    </Provider>,
  );

describe('the mapping asks once per item field', () => {
  it("draws a row for each of the item type's fields, not for each source", () => {
    renderWidget();
    // The card's fields, by their own titles — the question the author asks.
    for (const label of ['Title', 'Description', 'Link', 'Date', 'Image', 'Tag']) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    // Six rows, not ten: a source with nowhere to go ('State', 'Content type')
    // is not a question.
    expect(screen.getAllByRole('combobox')).toHaveLength(6);
  });

  it('offers only the sources that can fill the field', () => {
    renderWidget();
    const labels = (field) =>
      Array.from(screen.getByLabelText(field).options).map((o) => o.label);

    // The card's date: both of a result's dates, and not an image.
    expect(labels('Date')).toContain('Published');
    expect(labels('Date')).toContain('Created');
    expect(labels('Date')).not.toContain('Lead image');
    // `Tags` IS offered here, and that is right: the card's `date` is a string
    // field, and an array flattens into one — it is how a card's `tag` gets a
    // result's Subject. What a field accepts is the conversion's business
    // (mappingConversions), not a guess about the field's name.
    expect(labels('Date')).toContain('Tags');

    // The card's link takes an address, so only an address source.
    expect(labels('Link')).toContain('URL');
    expect(labels('Link')).not.toContain('Published');
    expect(labels('Link')).not.toContain('Tags');

    // And the image takes the result's image, not its title.
    expect(labels('Image')).toContain('Lead image');
    expect(labels('Image')).not.toContain('Title');
  });

  it("stores the author's pick source-keyed, the shape the renderer reads", () => {
    const onChange = vi.fn();
    renderWidget({ onChange, value: {} });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'effective' } });
    expect(onChange).toHaveBeenCalledWith(
      'fieldMapping',
      expect.objectContaining({ effective: expect.objectContaining({ field: 'date' }) }),
    );
  });

  it('one field takes one source: picking another drops the first', () => {
    const onChange = vi.fn();
    renderWidget({ onChange, value: { created: { field: 'date', type: 'string' } } });
    expect(screen.getByLabelText('Date')).toHaveValue('created');
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: 'effective' } });
    const [, stored] = onChange.mock.calls[0];
    expect(stored.effective).toMatchObject({ field: 'date' });
    expect(stored).not.toHaveProperty('created');
  });

  it('clearing a field sticks, instead of a smart default putting it back', () => {
    const onChange = vi.fn();
    renderWidget({ onChange, value: { effective: { field: 'date', type: 'string' }, title: { field: 'title', type: 'string' } } });
    fireEvent.change(screen.getByLabelText('Date'), { target: { value: '' } });
    const [, stored] = onChange.mock.calls[0];
    expect(stored).not.toHaveProperty('effective');
    expect(stored.title, 'the other rows are left alone').toMatchObject({ field: 'title' });
  });
});
