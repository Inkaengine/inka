/**
 * What the site refusing an editor means (adminDriver's EditorRefused). Plone
 * refuses (401) both a token it no longer accepts and a user it does accept
 * who may not edit the page; only the first is a reason to sign in again.
 */
import { describe, it, expect } from 'vitest';
import { refusalOf, onApi, withToken, browserSlots } from './adminPool.mjs';
import { SignedOut } from './signIn.mjs';

const jane = { id: 'jane', token: 'jane-token' };

describe('refusalOf', () => {
  it('a token the site no longer accepts: sign in again', async () => {
    const renew = async () => { throw new SignedOut('the CMS no longer accepts the token'); };
    const refusal = await refusalOf(renew, jane, '/news');
    expect(refusal).toBeInstanceOf(SignedOut);
    expect(refusal.message).toMatch(/sign in again/);
  });

  it('a user the site accepts: they may not edit the page', async () => {
    const refusal = await refusalOf(async () => 'renewed', jane, '/news');
    expect(refusal).not.toBeInstanceOf(SignedOut);
    expect(refusal.message).toBe('jane may not edit /news');
  });
});

/**
 * The one origin a preview may send the editor's token to, and how it sends
 * it. Plone's JWT plugin reads the token from the Authorization header only
 * (plone.restapi/pas/plugin.py), so a cookie on the API's origin would do
 * nothing; the admin's `auth_token` cookie is read by Volto's own code.
 */
describe('onApi', () => {
  const onIt = onApi('https://api.example.org');

  it('an image the front end fetches from the API', () => {
    expect(onIt(new URL('https://api.example.org/news/first/@@images/image-1200-abc.svg'))).toBe(true);
  });

  it('not the front end, which needs no token and is not ours to sign', () => {
    expect(onIt(new URL('https://www.example.org/news/first'))).toBe(false);
  });

  it('not a host that only starts like the API: a draft may name any host', () => {
    expect(onIt(new URL('https://api.example.org.attacker.test/@@images/image'))).toBe(false);
  });

  it('not the same name over plain http', () => {
    expect(onIt(new URL('http://api.example.org/@@images/image'))).toBe(false);
  });

  // A site that answers on a port of its own: the port belongs to the
  // origin, so the front end's port is not the API's.
  it('a port is part of the origin', () => {
    const onPort = onApi('https://example.org:8443');
    expect(onPort(new URL('https://example.org:8443/@@images/image'))).toBe(true);
    expect(onPort(new URL('https://example.org:9443/@@images/image'))).toBe(false);
    expect(onPort(new URL('https://example.org/@@images/image'))).toBe(false);
  });

  it('a trailing slash is not a different site', () => {
    expect(onApi('https://api.example.org/')(new URL('https://api.example.org/@@images/image'))).toBe(true);
  });
});

describe('withToken', () => {
  it('carries the editor, so an unpublished page gives up its image', () => {
    expect(withToken({ accept: 'image/*' }, 'jane-token'))
      .toEqual({ accept: 'image/*', authorization: 'Bearer jane-token' });
  });

  it('leaves a request that signs itself alone', () => {
    const own = { authorization: 'Bearer volto-sent-this' };
    expect(withToken(own, 'jane-token')).toEqual(own);
  });

  it('no one signed in yet: the request goes as it was', () => {
    expect(withToken({ accept: 'image/*' }, null)).toEqual({ accept: 'image/*' });
  });
});

describe('browserSlots', () => {
  // It threw where the token is used instead, deep in a page's assignment,
  // and said only "Invalid URL".
  it('says what is missing when it is made, not when a preview runs', () => {
    expect(() => browserSlots({ adminUrl: 'https://admin.example.org' }))
      .toThrow(/INKA_API_URL/);
  });
});
