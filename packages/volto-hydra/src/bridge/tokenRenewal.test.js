/**
 * An editor's Plone token is renewed before it runs out, or a long edit ends
 * signed out. A frontend's adapter keeps its own session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { persistAuthToken } from '../customizations/volto/helpers/AuthToken/AuthToken';

const NOW = new Date('2026-01-01T00:00:00Z');
const tokenFor = (seconds) =>
  `x.${btoa(JSON.stringify({ sub: 'editor', exp: NOW.getTime() / 1000 + seconds }))}.x`;

const storeWith = (token) => ({
  getState: () => ({
    userSession: { token },
    router: { location: { pathname: '/page' } },
  }),
  subscribe: () => {},
  dispatch: vi.fn(),
});

describe('renewing the editor’s token', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete window.env;
  });

  it('happens before a twelve-hour token runs out', () => {
    const store = storeWith(tokenFor(12 * 3600));
    persistAuthToken(store);
    vi.advanceTimersByTime(10 * 3600_000);
    expect(store.dispatch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1.5 * 3600_000);
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(store.dispatch.mock.calls[0][0].request.path).toBe('@login-renew');
  });

  it('does not happen at once for a token that lasts for years', () => {
    const store = storeWith(tokenFor(50 * 365 * 24 * 3600));
    persistAuthToken(store);
    vi.advanceTimersByTime(3600_000);
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('is left to the frontend when the frontend serves the adapter', () => {
    window.env = { RAZZLE_ADAPTER: 'frontend' };
    const store = storeWith(tokenFor(3600));
    persistAuthToken(store);
    vi.advanceTimersByTime(24 * 3600_000);
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
