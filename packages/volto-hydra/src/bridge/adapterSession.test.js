/**
 * Someone signed in to a CMS through the frontend's adapter is signed in to
 * the admin. Volto asks its Plone token that question, and only Plone gives it
 * one: a WordPress editor was sent to a login form that could not work.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwtDecode from 'jwt-decode';
import userSession from '@plone/volto/reducers/userSession/userSession';
import { cmsToken, keepAdapterSession } from './adapterSession';

function storeWith(token = null) {
  let state = { userSession: userSession({ token, login: {} }, {}) };
  return {
    getState: () => state,
    dispatch: vi.fn((action) => {
      state = { userSession: userSession(state.userSession, action) };
    }),
  };
}

describe('the admin’s session, when the adapter keeps the CMS’s', () => {
  let announce;
  const subscribe = (listener) => {
    announce = listener;
    listener(null);
  };
  const tokenIn = (store) => store.getState().userSession.token;

  beforeEach(() => {
    announce = undefined;
  });

  it('opens when the adapter says who is signed in', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    expect(tokenIn(store)).toBeNull();
    announce({ user: { id: '2', username: 'demo' } });
    expect(jwtDecode(tokenIn(store)).sub).toBe('demo');
    expect(jwtDecode(tokenIn(store)).exp * 1000).toBeGreaterThan(Date.now());
  });

  it('stays closed while nobody is', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    announce({ user: null });
    expect(tokenIn(store)).toBeNull();
  });

  it('carries a name that is not ASCII', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    announce({ user: { username: 'zoë' } });
    expect(jwtDecode(tokenIn(store)).sub).toBe('zoë');
  });

  it('is not opened again for the same person', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    announce({ user: { username: 'demo' } });
    announce({ user: { username: 'demo' } });
    expect(store.dispatch).toHaveBeenCalledTimes(1);
  });

  it('follows someone else signing in', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    announce({ user: { username: 'demo' } });
    announce({ user: { username: 'ana' } });
    expect(jwtDecode(tokenIn(store)).sub).toBe('ana');
  });

  it('leaves a token the CMS gave alone', () => {
    const plone = `x.${btoa(JSON.stringify({ sub: 'editor', exp: 1 }))}.x`;
    const store = storeWith(plone);
    keepAdapterSession(store, subscribe);
    announce({ user: { username: 'editor' } });
    expect(tokenIn(store)).toBe(plone);
    expect(cmsToken(plone)).toBe(plone);
  });

  it('is never sent to the CMS or its frontend: it is not one of theirs', () => {
    const store = storeWith();
    keepAdapterSession(store, subscribe);
    announce({ user: { username: 'demo' } });
    expect(cmsToken(tokenIn(store))).toBeUndefined();
    expect(cmsToken(null)).toBeUndefined();
  });
});
