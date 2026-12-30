import { describe, expect, it } from 'vitest';
import { contentSaved } from './contentSaved';

const LOADING = { loading: true, loaded: false, error: null };
const SAVED = { loading: false, loaded: true, error: null };
const REFUSED = { loading: false, loaded: false, error: { status: 500 } };

/** The two parts of a redux store the wait uses. */
const storeOf = (update) => {
  const listeners = new Set();
  let state = { content: { update, create: { ...SAVED } } };
  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    answer: (next) => {
      state = { content: { ...state.content, update: next } };
      [...listeners].forEach((listener) => listener());
    },
    listeners,
  };
};

const settled = async (promise) => {
  const waiting = Symbol('waiting');
  const value = await Promise.race([promise, Promise.resolve(waiting)]);
  return value === waiting ? 'waiting' : value;
};

describe('contentSaved', () => {
  it('waits for the answer, whatever else changes meanwhile', async () => {
    const store = storeOf(LOADING);
    const saved = contentSaved(store, 'update');
    store.answer({ ...LOADING });
    expect(await settled(saved)).toBe('waiting');
    store.answer(SAVED);
    expect(await saved).toBe(true);
  });

  it('is false when the save is refused', async () => {
    const store = storeOf(LOADING);
    const saved = contentSaved(store, 'update');
    store.answer(REFUSED);
    expect(await saved).toBe(false);
  });

  it('keeps the first answer, and stops listening', async () => {
    const store = storeOf(LOADING);
    const saved = contentSaved(store, 'update');
    store.answer(REFUSED);
    store.answer(SAVED);
    expect(await saved).toBe(false);
    expect(store.listeners.size).toBe(0);
  });

  it('is true at once for a form that sent no content save (a comment)', async () => {
    expect(await contentSaved(storeOf(REFUSED), 'update')).toBe(true);
  });
});
