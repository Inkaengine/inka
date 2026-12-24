/**
 * What follows a save (publish the page, go on to where the author was going)
 * follows that save alone: refused, by the form or by the server, it is
 * dropped, and the author's next save starts without it.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { saveNow, savedSince, saveRequest, takeFollowUp } from './leaving';

/** The part of a redux store the saves use, with Volto's request states. */
const fakeStore = () => {
  let content = { update: { loaded: false }, create: { loaded: false } };
  const listeners = new Set();
  return {
    getState: () => ({ content }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set: (op, state) => {
      content = { ...content, [op]: state };
      [...listeners].forEach((fn) => fn());
    },
    listeners,
  };
};

const PENDING = { loading: true, loaded: false, error: null };
const DONE = { loading: false, loaded: true, error: null };
const FAILED = { loading: false, loaded: false, error: { status: 500 } };

describe('what follows a save', () => {
  let store;
  let refuses;
  // The form: Ctrl+S submits, it may refuse, and else the request is sent.
  const form = (isEditForm) => () => {
    const followSave = takeFollowUp();
    if (refuses) return;
    followSave();
    store.set(isEditForm ? 'update' : 'create', { ...PENDING });
  };
  let submit;

  const listenTo = (isEditForm) => {
    submit = form(isEditForm);
    vi.stubGlobal('document', { dispatchEvent: () => submit() });
    vi.stubGlobal('KeyboardEvent', class {});
  };

  beforeEach(() => {
    vi.useFakeTimers();
    store = fakeStore();
    refuses = false;
    listenTo(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('runs once, after the save has gone through', () => {
    const then = vi.fn();
    saveNow({ store, isEditForm: true, then });
    vi.runAllTimers();
    expect(then).not.toHaveBeenCalled();
    store.set('update', { ...DONE });
    vi.runAllTimers();
    expect(then).toHaveBeenCalledTimes(1);
    saveNow();
    store.set('update', { ...DONE });
    vi.runAllTimers();
    expect(then).toHaveBeenCalledTimes(1);
    expect(store.listeners.size).toBe(0);
  });

  test('refused by the form: a plain save after it runs nothing', () => {
    const then = vi.fn();
    refuses = true;
    saveNow({ store, isEditForm: true, then });
    refuses = false;
    saveNow();
    store.set('update', { ...DONE });
    vi.runAllTimers();
    expect(then).not.toHaveBeenCalled();
  });

  test('refused by the server: a plain save after it runs nothing', () => {
    const then = vi.fn();
    saveNow({ store, isEditForm: true, then });
    store.set('update', { ...FAILED });
    saveNow();
    store.set('update', { ...DONE });
    vi.runAllTimers();
    expect(then).not.toHaveBeenCalled();
    expect(store.listeners.size).toBe(0);
  });

  test('no form to save: nothing is left for a later save', () => {
    const then = vi.fn();
    submit = () => {};
    saveNow({ store, isEditForm: true, then });
    submit = form(true);
    submit();
    store.set('update', { ...DONE });
    vi.runAllTimers();
    expect(then).not.toHaveBeenCalled();
  });

  test('a page being added is saved by its create', () => {
    listenTo(false);
    const mark = saveRequest(store, false);
    const then = vi.fn();
    saveNow({ store, isEditForm: false, then });
    expect(savedSince(store, false, mark)).toBe(false);
    store.set('create', { ...DONE });
    expect(savedSince(store, false, mark)).toBe(true);
    vi.runAllTimers();
    expect(then).toHaveBeenCalledTimes(1);
  });
});
