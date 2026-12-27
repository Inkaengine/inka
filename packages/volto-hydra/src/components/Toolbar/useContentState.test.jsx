import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useContentState } from './useContentState';

const request = vi.fn(async (intent) =>
  intent === 'state.get'
    ? { state: { name: 'draft', label: 'Draft' }, transitions: [] }
    : {},
);
vi.mock('../../bridge/client', () => ({
  getBridgeRpc: () => ({ request }),
  whenAdapterReady: async () => {},
  getAdapterInfo: () => ({ capabilities: ['state'] }),
}));

afterEach(() => request.mockClear());

describe('useContentState', () => {
  // Volto's path of the front page is empty.
  it('asks about the front page as the adapter knows it', async () => {
    const { result } = renderHook(() => useContentState(['']));
    await waitFor(() => expect(result.current.pas?.state.name).toBe('draft'));
    await result.current.transition('publish', {});
    expect(new Set(request.mock.calls.map(([, { path }]) => path))).toEqual(
      new Set(['/']),
    );
  });

  it('asks about each of several pages', async () => {
    const { result } = renderHook(() => useContentState(['/a', '/b']));
    await waitFor(() => expect(result.current.pas).toBeTruthy());
    expect(request.mock.calls.map(([, { path }]) => path)).toEqual(['/a', '/b']);
  });
});
