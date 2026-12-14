import { describe, it, expect } from 'vitest';
import { cspNonce, currentNonce, nonceFromPolicy } from './cspNonce';

describe('nonceFromPolicy', () => {
  it('takes the nonce from script-src', () => {
    expect(
      nonceFromPolicy(
        "default-src 'self'; script-src 'self' 'nonce-0a1b2c3d4e5f' 'strict-dynamic'; style-src 'self' 'unsafe-inline'",
      ),
    ).toBe('0a1b2c3d4e5f');
  });

  it('takes base64 and base64url nonces', () => {
    expect(nonceFromPolicy("script-src 'nonce-AbC+/9=='")).toBe('AbC+/9==');
    expect(nonceFromPolicy("script-src 'nonce-AbC-_9'")).toBe('AbC-_9');
  });

  it('falls back to default-src only when there is no script-src', () => {
    expect(nonceFromPolicy("default-src 'self' 'nonce-abc'")).toBe('abc');
    expect(
      nonceFromPolicy("default-src 'nonce-abc'; script-src 'self'"),
    ).toBeUndefined();
  });

  it("ignores another directive's nonce", () => {
    // A nonce on styles only would put a nonce on scripts the policy doesn't
    // expect one on: harmless, but not what was asked for.
    expect(
      nonceFromPolicy("script-src 'self'; style-src 'nonce-abc'"),
    ).toBeUndefined();
  });

  it('has none without a policy, or a malformed one', () => {
    expect(nonceFromPolicy(undefined)).toBeUndefined();
    expect(nonceFromPolicy('')).toBeUndefined();
    expect(nonceFromPolicy("script-src 'nonce-'")).toBeUndefined();
    expect(nonceFromPolicy("script-src 'nonce-a\"b'")).toBeUndefined();
    expect(nonceFromPolicy('script-src nonce-abc')).toBeUndefined();
  });

  it('reads directive names in any case, the first of a name winning', () => {
    expect(nonceFromPolicy("SCRIPT-SRC 'nonce-abc'")).toBe('abc');
    expect(
      nonceFromPolicy("script-src 'nonce-first'; script-src 'nonce-second'"),
    ).toBe('first');
  });
});

describe('cspNonce', () => {
  const request = (policy) => ({
    headers: policy ? { 'content-security-policy': policy } : {},
  });

  it("keeps the request's nonce for the rest of the request, across awaits", async () => {
    let seen;
    await new Promise((resolve) =>
      cspNonce(request("script-src 'nonce-abc123'"), {}, async () => {
        await new Promise((r) => setTimeout(r, 5));
        seen = currentNonce();
        resolve();
      }),
    );
    expect(seen).toBe('abc123');
    expect(currentNonce()).toBeUndefined();
  });

  it('keeps each of two requests at once to its own nonce', async () => {
    const seen = {};
    const handle = (nonce, delay) =>
      new Promise((resolve) =>
        cspNonce(request(`script-src 'nonce-${nonce}'`), {}, async () => {
          await new Promise((r) => setTimeout(r, delay));
          seen[nonce] = currentNonce();
          resolve();
        }),
      );
    await Promise.all([handle('first', 20), handle('second', 1)]);
    expect(seen).toEqual({ first: 'first', second: 'second' });
  });

  it('has no nonce for a request without a policy', () => {
    let seen = 'unset';
    cspNonce(request(), {}, () => {
      seen = currentNonce();
    });
    expect(seen).toBeUndefined();
  });
});
