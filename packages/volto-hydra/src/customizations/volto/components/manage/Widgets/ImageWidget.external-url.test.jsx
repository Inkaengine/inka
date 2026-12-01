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
  default: ({ onChangeValue }) => (
    <button type="button" onClick={() => onChangeValue(EXTERNAL_URL)}>
      paste a url
    </button>
  ),
}));

import { UnconnectedImageInput } from './ImageWidget';

const EXTERNAL_URL = 'https://example.com/photo.jpg';

const store = configureStore()({
  intl: { locale: 'en', messages: {} },
  content: { subrequests: {} },
});

const paste = (props) => {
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
  const button = screen.queryByText('paste a url');
  if (!button) throw new Error(`picker not rendered. DOM:\n${document.body.innerHTML.slice(0, 1200)}`);
  fireEvent.click(button);
  return onChange;
};

// -----------------------------------------------------------------------------
// An external URL has no uid and no scales, so the only question is what shape
// the FIELD stores — and on Volto's image block that is not a free choice:
// restapi's ImageBlockDeserializer calls path2uid() on `url` with no type
// check, so an object there makes every later save of the page 500.
// -----------------------------------------------------------------------------

describe('pasting an external URL', () => {
  test('stores a bare string on a field the server resolves (image.url)', () => {
    const onChange = paste({ id: 'url' });
    expect(onChange).toHaveBeenCalledWith('url', EXTERNAL_URL);
  });

  test('stores the object shape on a custom-named field (hero_block.image)', () => {
    const onChange = paste({ id: 'image' });
    expect(onChange).toHaveBeenCalledWith('image', [
      { '@id': EXTERNAL_URL, title: 'example.com/photo.jpg' },
    ]);
  });

  test('an explicit `return` on the schema wins over the name', () => {
    const onChange = paste({ id: 'image', return: 'string' });
    expect(onChange).toHaveBeenCalledWith('image', EXTERNAL_URL);
  });
});
