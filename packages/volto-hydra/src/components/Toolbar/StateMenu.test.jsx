/**
 * One dialog: every choice in sight with what it does, and under them what the
 * CMS asks for the one chosen, whose form can still be on its way.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
const Menu = (props) => (
  <Provider store={store}>
    <MemoryRouter>
      <StateMenu pathname="/news" {...props} />
    </MemoryRouter>
  </Provider>
);

const transition = vi.fn(async () => ({ redirect: '/news' }));
const state = (forms) => ({
  pas: {
    state: {
      name: 'published',
      label: 'Published',
      description: 'Visitors can see it.',
    },
    transitions: [
      { id: 'retract', label: 'Retract', description: 'Takes it off the site.' },
      {
        id: 'checkout',
        label: 'Work on a draft copy',
        relocates: true,
        edits: 'copied',
      },
    ],
  },
  forms,
  error: null,
  loadForms: () => {},
  transition,
});

const asking = (...names) => ({
  schema: {
    fieldsets: [{ id: 'default', fields: names }],
    properties: Object.fromEntries(names.map((name) => [name, {}])),
    required: [],
  },
  data: { effective: 'today' },
});
const pick = (name) => fireEvent.click(screen.getByRole('radio', { name }));

describe('StateMenu', () => {
  it('says what each choice does, and offers no button until one is chosen', () => {
    useContentState.mockReturnValue(state({}));
    render(<Menu />);
    expect(screen.getByText('Takes it off the site.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('waits for the form of the transition that was chosen, and sends what is changed', async () => {
    useContentState.mockReturnValue(state(null));
    const { rerender } = render(<Menu />);
    pick(/^Retract/);
    expect(screen.getByRole('button', { name: 'Retract' }).disabled).toBe(true);

    useContentState.mockReturnValue(
      state({ retract: asking('comment', 'effective') }),
    );
    rerender(<Menu />);
    expect(screen.getByLabelText('effective').value).toBe('today');
    fireEvent.change(screen.getByLabelText('comment'), {
      target: { value: 'Out of date' },
    });
    // Looking at another choice loses nothing, and all of them stay in sight.
    pick(/^Work on a draft copy/);
    expect(screen.queryByLabelText('comment')).toBeNull();
    pick(/^Retract/);
    fireEvent.click(screen.getByRole('button', { name: 'Retract' }));
    // Not the date, which was never touched.
    expect(transition).toHaveBeenCalledWith('retract', {
      comment: 'Out of date',
    });
  });

  describe('for several pages', () => {
    const pages = [
      { path: '/a', title: 'First' },
      { path: '/b', title: 'Second' },
    ];
    const open = (refused) => {
      const transitionEach = vi.fn(async () => refused);
      const onDone = vi.fn();
      useContentState.mockReturnValue({ ...state({}), transitionEach });
      render(<Menu pages={pages} onDone={onDone} />);
      expect(screen.getByText('State and settings of 2 pages')).toBeTruthy();
      pick(/^Retract/);
      fireEvent.click(screen.getByRole('button', { name: 'Retract' }));
      return { transitionEach, onDone };
    };

    it('opens with what they share in sight, and saves that once it is changed', async () => {
      const transitionEach = vi.fn(async () => []);
      const onDone = vi.fn();
      const theirs = { ...state({ update: asking('effective') }), transitionEach };
      useContentState.mockReturnValue(theirs);
      render(<Menu pages={pages} onDone={onDone} />);
      expect(screen.getByRole('radio', { name: /^Keep them Published/ }).checked).toBe(true);
      const save = screen.getByRole('button', { name: 'Save changes' });
      expect(save.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText('effective'), {
        target: { value: 'tomorrow' },
      });
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
      await waitFor(() => expect(onDone).toHaveBeenCalledWith([]));
      expect(transitionEach).toHaveBeenCalledWith('update', { effective: 'tomorrow' });
    });

    it('does it to each, and says so when all are done', async () => {
      const { transitionEach, onDone } = open([]);
      await waitFor(() => expect(onDone).toHaveBeenCalledWith([]));
      expect(transitionEach).toHaveBeenCalledWith('retract', {});
    });

    it('names the page that refused, and why', async () => {
      const { onDone } = open([{ path: '/b', message: 'It is locked.' }]);
      expect(await screen.findByText('Changed 1 of 2. These were not:')).toBeTruthy();
      expect(screen.getByText('Second')).toBeTruthy();
      expect(screen.getByText(/It is locked/)).toBeTruthy();
      fireEvent.click(screen.getByText('Close'));
      expect(onDone).toHaveBeenCalledWith(['/b']);
    });
  });

  describe('while editing', () => {
    const open = (forms, props) => {
      useContentState.mockReturnValue(state(forms));
      transition.mockClear();
      render(<Menu {...props} />);
      expect(screen.getByText('Save this page and…')).toBeTruthy();
    };

    it('starts at keeping the state, with what can be changed in it', async () => {
      const save = vi.fn(async () => '/news');
      open({ update: asking('effective') }, { save });
      expect(screen.getByRole('radio', { name: /^Keep it Published/ }).checked).toBe(true);
      fireEvent.change(screen.getByLabelText('effective'), {
        target: { value: 'tomorrow' },
      });
      fireEvent.click(screen.getByText('Save and keep it Published'));
      await waitFor(() =>
        expect(save).toHaveBeenCalledWith({
          id: 'update',
          data: { effective: 'tomorrow' },
        }),
      );
    });

    it('only saves, where the CMS asks nothing of a page that stays as it is', async () => {
      const save = vi.fn(async () => '/news');
      open({}, { save });
      fireEvent.click(screen.getByText('Save and keep it Published'));
      await waitFor(() => expect(save).toHaveBeenCalledWith(null));
    });

    it('saves with the transition rather than making it alone', async () => {
      const save = vi.fn(async () => '/news');
      const closeMenu = vi.fn();
      open({}, { save, closeMenu });
      pick(/^Retract/);
      fireEvent.click(screen.getByText('Save and retract'));
      await waitFor(() => expect(closeMenu).toHaveBeenCalled());
      expect(save).toHaveBeenCalledWith({ id: 'retract', data: {} });
      expect(transition).not.toHaveBeenCalled();
    });

    it('stays open and says why, when it could not be saved', async () => {
      const closeMenu = vi.fn();
      const save = vi.fn(async () => {
        throw new Error('The site refused.');
      });
      open({}, { save, closeMenu });
      fireEvent.click(screen.getByText('Save and keep it Published'));
      expect(await screen.findByText('The site refused.')).toBeTruthy();
      expect(closeMenu).not.toHaveBeenCalled();
    });
  });
});
