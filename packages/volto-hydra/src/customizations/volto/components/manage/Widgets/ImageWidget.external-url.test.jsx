import React from 'react';
import { describe, test, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Provider } from 'react-intl-redux';
import { MemoryRouter } from 'react-router-dom';
import configureStore from 'redux-mock-store';

// react-dropzone is loaded lazily, so in a test it renders nothing and the
// picker inside its render prop never appears. Stand in for it by calling that
// render prop straight away with the props the widget spreads onto its input.
vi.mock('@loadable/component', () => ({
  default: () =>
    ({ children }) =>
      children({
        getRootProps: () => ({}),
        getInputProps: () => ({}),
        open: () => {},
      }),
}));

// The picker form, reduced to a button that hands the widget an external URL —
// the one path that still had to choose a shape for itself.
vi.mock('../AnchorPlugin/components/LinkButton/AddLinkForm', () => ({
  default: ({ onChangeValue, onSelectItem }) => (
    <>
      <button type="button" onClick={() => onChangeValue(EXTERNAL_URL)}>
        paste a url
      </button>
      <button type="button" onClick={() => onSelectItem(PICKED['@id'], PICKED)}>
        pick an image
      </button>
    </>
  ),
}));

import { UnconnectedImageInput } from './ImageWidget';

const EXTERNAL_URL = 'https://example.com/photo.jpg';
const SCALES = { image: [{ width: 120, download: '@@images/image-120-abc.png' }] };
const PICKED = {
  '@id': '/images/a-photo',
  title: 'A photo',
  image_field: 'image',
  image_scales: SCALES,
};

const store = configureStore()({
  intl: { locale: 'en', messages: {} },
  content: { subrequests: {} },
});

const act = (label, props) => {
  const onChange = vi.fn();
  render(
    <Provider store={store}>
      <MemoryRouter>
      <UnconnectedImageInput
        widget="image"
        onChange={onChange}
        request={{}}
        openObjectBrowser={() => {}}
        {...props}
      />
      </MemoryRouter>
    </Provider>,
  );
  const button = screen.queryByText(label);
  if (!button) throw new Error(`picker not rendered. DOM:\n${document.body.innerHTML.slice(0, 1200)}`);
  fireEvent.click(button);
  return onChange;
};

const paste = (props) => act('paste a url', props);
const pick = (props) => act('pick an image', props);

// -----------------------------------------------------------------------------
// An external URL has no uid and no scales, so the only question is what shape
// the FIELD stores: one reference, whatever the field is called, unless its
// `return` says otherwise. Volto's own Image block declares `return: 'string'`
// on `url`: restapi's ImageBlockDeserializer runs on every block of type
// `image` and calls path2uid() on `url` with no type check, so an object there
// makes every later save of the page 500.
// -----------------------------------------------------------------------------

describe('pasting an external URL', () => {
  test('stores a bare string where the field returns one (Volto\'s image.url)', () => {
    // The title travels as onChange's third argument rather than being stored:
    // it is what core's Edit.jsx seeds `alt` from, and imageMetadata.js keeps
    // only image_field/image_scales, so nothing writes it into the content.
    const onChange = paste({ id: 'url', return: 'string' });
    expect(onChange).toHaveBeenCalledWith('url', EXTERNAL_URL, {
      title: 'example.com/photo.jpg',
    });
  });

  test.each(['image', 'url'])('stores ONE object, whatever the field is called (%s)', (id) => {
    const onChange = paste({ id });
    expect(onChange).toHaveBeenCalledWith(
      id,
      { '@id': EXTERNAL_URL, title: 'example.com/photo.jpg' },
      undefined,
    );
  });

  test('`return: multiple` still gives a list, for a field that holds several', () => {
    const onChange = paste({ id: 'gallery', return: 'multiple' });
    expect(onChange).toHaveBeenCalledWith(
      'gallery',
      [{ '@id': EXTERNAL_URL, title: 'example.com/photo.jpg' }],
      undefined,
    );
  });
});

// -----------------------------------------------------------------------------
// Picking an existing image: the same question. A bare string loses the
// scales -- Plone strips them on save and puts them back inside an object's
// `@id` on read -- so the front end would fall back to one URL with no srcset.
// -----------------------------------------------------------------------------

describe('picking an existing image', () => {
  test('a field returning a string keeps it, with the metadata beside it', () => {
    const onChange = pick({ id: 'url', return: 'string' });
    expect(onChange).toHaveBeenCalledWith('url', '/images/a-photo', {
      title: 'A photo',
      image_field: 'image',
      image_scales: SCALES,
    });
  });

  test('any other field gets ONE object carrying its own metadata', () => {
    const onChange = pick({ id: 'image' });
    expect(onChange).toHaveBeenCalledWith(
      'image',
      {
        '@id': '/images/a-photo',
        title: 'A photo',
        image_field: 'image',
        image_scales: SCALES,
      },
      undefined,
    );
  });
});

// -----------------------------------------------------------------------------
// On the canvas this widget is rendered with a synthetic id,
// `inline-image-<field>` (SyncedSlateToolbar), because it is not a sidebar
// field there. The shape comes from the field's definition, so the id makes no
// difference to what is stored.
// -----------------------------------------------------------------------------

describe('rendered inline, with a synthetic id', () => {
  test('takes the shape of the FIELD\'s definition', () => {
    const onChange = paste({ id: 'inline-image-url', fieldName: 'url', return: 'string' });
    expect(onChange).toHaveBeenCalledWith('inline-image-url', EXTERNAL_URL, {
      title: 'example.com/photo.jpg',
    });
  });

  test('and any other field still gets one reference', () => {
    const onChange = paste({ id: 'inline-image-url', fieldName: 'url' });
    expect(onChange).toHaveBeenCalledWith(
      'inline-image-url',
      { '@id': EXTERNAL_URL, title: 'example.com/photo.jpg' },
      undefined,
    );
  });
});
