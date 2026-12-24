/**
 * The Plone adapter is the default, and the admin runs it itself: a site that
 * configures nothing needs no adapter page on its frontend. Its requests take
 * the same route as any adapter's, only the far end is here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectPloneInAdmin } from './ploneInAdmin';
import { getAdapterInfo, getBridgeRpc } from './client';

// A JWT whose `sub` is `editor`; only the payload is read.
const TOKEN = `x.${btoa(JSON.stringify({ sub: 'editor' }))}.x`;

const plone = (answers) =>
  vi.fn(async (url) => {
    const path = new URL(url).pathname.replace('/++api++', '');
    if (!(path in answers)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(answers[path]), {
      headers: { 'Content-Type': 'application/json' },
    });
  });

describe('the Plone adapter in the admin', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      plone({
        '/@users/editor': { id: 'editor', username: 'editor', roles: [] },
        '/news': { '@id': 'http://plone.test/news', title: 'News' },
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers the admin with no frame on the page', async () => {
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => TOKEN,
    });

    expect(document.querySelector('iframe')).toBeNull();
    expect(getAdapterInfo()).toMatchObject({
      name: 'plone',
      cmsBaseUrl: 'http://plone.test',
      user: { username: 'editor' },
    });
    await expect(
      getBridgeRpc().request('http', { op: 'get', path: '/news' }),
    ).resolves.toMatchObject({ title: 'News' });
  });

  it('announces nobody when nobody is signed in', async () => {
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => undefined,
    });
    expect(getAdapterInfo().user).toBeNull();
  });

  it('still answers, with the reason, when Plone cannot say who this is', async () => {
    const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 503 })),
    );
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => TOKEN,
    });
    await expect(
      getBridgeRpc().request('http', { op: 'get', path: '/news' }),
    ).rejects.toMatchObject({ status: 503 });
    expect(reported).toHaveBeenCalled();
    reported.mockRestore();
  });

  it('hands over copies, so a caller cannot change what the adapter keeps', async () => {
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => TOKEN,
    });
    const first = await getBridgeRpc().request('content.get', {
      path: '/news',
    });
    first.title = 'changed by the admin';
    const second = await getBridgeRpc().request('content.get', {
      path: '/news',
    });
    expect(second.title).toBe('News');
  });

  it('waits for a slow Plone: there is no window to lose the answer', async () => {
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => TOKEN,
    });
    vi.useFakeTimers();
    let finish;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => (finish = resolve))),
    );
    const upload = getBridgeRpc().request('http', {
      op: 'post',
      path: '/news',
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    finish(new Response(JSON.stringify({ '@id': '/news/big-file' })));
    await expect(upload).resolves.toEqual({ '@id': '/news/big-file' });
  });

  it('lets the latest sign-out stand over an earlier, slower answer', async () => {
    let answer;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((resolve) => (answer = resolve))),
    );
    const signedIn = connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => TOKEN,
    });
    await vi.waitFor(() => expect(answer).toBeDefined());
    await connectPloneInAdmin({
      cmsBaseUrl: 'http://plone.test',
      getAuthToken: () => undefined,
    });
    answer(new Response(JSON.stringify({ id: 'editor', username: 'editor' })));
    await signedIn;
    expect(getAdapterInfo().user).toBeNull();
  });
});
