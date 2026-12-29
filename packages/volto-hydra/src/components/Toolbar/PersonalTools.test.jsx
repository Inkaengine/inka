/**
 * Preferences holds one choice, the admin's language. With one language it
 * opened a panel with nothing to choose, which reads as a button that does
 * nothing.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import configureStore from 'redux-mock-store';
import { Provider } from 'react-intl-redux';
import { MemoryRouter } from 'react-router-dom';
import config from '@plone/volto/registry';
import PersonalTools from '../../customizations/volto/components/manage/Toolbar/PersonalTools';

vi.mock('@plone/volto/components/manage/Pluggable', () => ({
  Pluggable: () => null,
}));

const store = configureStore()({
  intl: { locale: 'en', messages: {} },
  userSession: { token: null },
  users: { user: { fullname: 'Demo editor' } },
  actions: { actions: {} },
});
const menu = () =>
  render(
    <Provider store={store}>
      <MemoryRouter>
        <PersonalTools
          loadComponent={() => {}}
          unloadComponent={() => {}}
          theToolbar={{ current: null }}
        />
      </MemoryRouter>
    </Provider>,
  );

const { supportedLanguages } = config.settings;
afterEach(() => {
  config.settings.supportedLanguages = supportedLanguages;
});

describe('Preferences in the user menu', () => {
  it('is there when there is a language to choose', () => {
    config.settings.supportedLanguages = ['en', 'de'];
    menu();
    expect(screen.queryByRole('button', { name: 'Preferences' })).not.toBeNull();
  });

  it('is not there when there is only one', () => {
    config.settings.supportedLanguages = ['en'];
    menu();
    expect(screen.queryByRole('button', { name: 'Preferences' })).toBeNull();
  });
});
