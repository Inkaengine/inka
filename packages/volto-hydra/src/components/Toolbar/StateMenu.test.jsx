/**
 * A transition's form can still be on its way when the transition is chosen.
 * The menu used to keep the entry as it was at the click, so it said the CMS
 * asked for nothing, and never showed the form.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import configureStore from 'redux-mock-store';
import { Provider } from 'react-intl-redux';
import { MemoryRouter } from 'react-router-dom';
import StateMenu from './StateMenu';
import { useContentState } from './useContentState';

vi.mock('./useContentState', () => ({ useContentState: vi.fn() }));
vi.mock('@plone/volto/components/manage/Form/InlineForm', () => ({
  default: ({ schema, formData, onChangeField }) =>
    schema.fieldsets[0].fields.map((name) => (
      <input
        key={name}
        aria-label={name}
        value={formData[name] ?? ''}
        onChange={(e) => onChangeField(name, e.target.value)}
      />
    )),
}));

const store = configureStore()({ intl: { locale: 'en', messages: {} } });
const Menu = () => (
  <Provider store={store}>
    <MemoryRouter>
      <StateMenu pathname="/news" />
    </MemoryRouter>
  </Provider>
);

const transition = vi.fn(async () => ({ redirect: '/news' }));
const state = (forms) => ({
  pas: {
    state: { name: 'published', label: 'Published' },
    transitions: [{ id: 'retract', label: 'Retract' }],
  },
  forms,
  error: null,
  loadForms: () => {},
  transition,
});

describe('StateMenu', () => {
  it('waits for the form of the transition that was chosen, and sends what is typed', async () => {
    useContentState.mockReturnValue(state(null));
    const { rerender } = render(<Menu />);
    fireEvent.click(screen.getByText('Retract'));
    expect(screen.queryByText(/asks for nothing else/)).toBeNull();
    expect(screen.getByText('Retract').disabled).toBe(true);

    useContentState.mockReturnValue(
      state({
        retract: {
          schema: {
            fieldsets: [{ id: 'default', fields: ['comment', 'effective'] }],
            properties: { comment: {}, effective: {} },
            required: [],
          },
          data: { effective: 'today' },
        },
      }),
    );
    rerender(<Menu />);
    fireEvent.change(screen.getByLabelText('comment'), {
      target: { value: 'Out of date' },
    });
    fireEvent.click(screen.getByText('Retract'));
    expect(transition).toHaveBeenCalledWith('retract', {
      effective: 'today',
      comment: 'Out of date',
    });
  });
});
