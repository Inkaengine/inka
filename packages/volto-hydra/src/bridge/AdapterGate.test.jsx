/**
 * Where the frontend's adapter signs people in, no page opens before it has
 * said who is signed in. One that did found nobody and went to a login form
 * that cannot sign anybody in to that CMS.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { Router } from 'react-router-dom';
import { createMemoryHistory } from 'history';
import { createStore } from 'redux';

const SIGNS_IN = ['adapter-sign-in'];
const demo = { username: 'demo' };

describe('the gate in front of the admin', () => {
  let AdapterGate;
  let adapterAnnounced;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules(); // the client remembers its adapter for the session
    window.env = { RAZZLE_ADAPTER: 'frontend' };
    ({ adapterAnnounced } = await import('./client'));
    ({ default: AdapterGate } = await import('./AdapterGate'));
  });
  afterEach(() => {
    vi.useRealTimers();
    delete window.env;
  });

  const announce = (capabilities, user) =>
    act(async () => adapterAnnounced({ name: 'x', capabilities, user }, window));

  function open({ token = null, at = '/page/edit', reload = vi.fn() } = {}) {
    const store = createStore((state = { userSession: { token } }, action) =>
      action.type === 'token' ? { userSession: { token: action.token } } : state,
    );
    const history = createMemoryHistory({ initialEntries: [at] });
    render(
      <Provider store={store}>
        <Router history={history}>
          <AdapterGate reload={reload}>
            <p>the page</p>
          </AdapterGate>
        </Router>
      </Provider>,
    );
    return { store, history, reload };
  }

  it('waits for the adapter, then opens for whoever is signed in', async () => {
    const { store } = open();
    expect(screen.queryByText('the page')).toBeNull();
    expect(screen.getByText('Opening the editor…')).toBeTruthy();
    store.dispatch({ type: 'token', token: 't' }); // adapterSession.js
    await announce(SIGNS_IN, demo);
    expect(screen.getByText('the page')).toBeTruthy();
  });

  it('stays shut while nobody is: the adapter is asking them to sign in', async () => {
    open({ token: 'left over' });
    await announce(SIGNS_IN, null);
    expect(screen.queryByText('the page')).toBeNull();
  });

  it('offers the way back in after signing out, to the page they were on', async () => {
    const { store, history, reload } = open({ token: 't', at: '/page/logout' });
    await announce(SIGNS_IN, demo);
    act(() => store.dispatch({ type: 'token', token: null }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(history.location.pathname).toBe('/page');
    expect(reload).toHaveBeenCalled();
  });

  it('says so when the site never answers', async () => {
    open();
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(screen.getByRole('alert').textContent).toMatch(/did not answer/);
  });

  it('leaves an adapter that uses the admin’s own login to it', async () => {
    open();
    await announce([], null);
    expect(screen.getByText('the page')).toBeTruthy();
  });

  it('is not there for the admin’s own Plone adapter', () => {
    window.env = {};
    open();
    expect(screen.getByText('the page')).toBeTruthy();
  });
});
