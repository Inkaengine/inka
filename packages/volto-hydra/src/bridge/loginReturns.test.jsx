/**
 * Signing in on the login page an edit page sent you to takes you back to it.
 * Volto marks that redirect as a sign-out (Unauthorized.jsx), so a session the
 * CMS has just refused is not sent straight back: only a NEW one goes.
 */
import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Provider } from 'react-redux';
import { IntlProvider } from 'react-intl';
import { Router } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import { legacy_createStore as createStore } from 'redux';
import Login from '../customizations/volto/components/theme/Login/Login';

const TOKEN = 'a.b.c';
const SIGNED_IN = 'signed in';

function open({ token = null, state }) {
  const store = createStore(
    (current = { userSession: { token, login: {} } }, action) =>
      action.type === SIGNED_IN
        ? { userSession: { token: action.token, login: {} } }
        : current,
  );
  const dispatch = store.dispatch;
  store.dispatch = (action) => {
    dispatch(action);
    return Promise.resolve({ options: [] });
  };
  const history = createMemoryHistory({
    initialEntries: [
      { pathname: '/page/edit/login', search: '?return_url=/page/edit', state },
    ],
  });
  render(
    <Provider store={store}>
      <IntlProvider locale="en" onError={() => {}}>
        <Router history={history}>
          <Login />
        </Router>
      </IntlProvider>
    </Provider>,
  );
  return { store, history };
}

describe('the login page', () => {
  beforeEach(() => {
    window.env = {};
  });
  afterEach(() => {
    delete window.env;
  });

  it('goes back once somebody signs in, wherever they were sent from', async () => {
    const { store, history } = open({ state: { isLogout: true } });
    await act(() => store.dispatch({ type: SIGNED_IN, token: TOKEN }));
    expect(history.location.pathname).toBe('/page/edit');
  });

  it('does not send a session the CMS refused straight back', async () => {
    const { history } = open({ token: TOKEN, state: { isLogout: true } });
    await act(async () => {});
    expect(history.location.pathname).toBe('/page/edit/login');
  });
});
