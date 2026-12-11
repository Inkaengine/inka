/**
 * A preview sends the editor's token to one origin, the one INKA_API_URL
 * names (adminPool's `onApi`). Set to the wrong origin it would do nothing
 * and a preview of an unpublished page would quietly show its media broken,
 * so a preview reads Plone's own answer to an unauthenticated request --
 * a redirect to its login -- as a configuration it must report, not draw.
 */
import { describe, it, expect } from 'vitest';
import { challengedBy } from './preview.mjs';

const LOGIN = 'https://api.example.org/acl_users/credentials_cookie_auth/require_login?came_from=/news/first';

describe('challengedBy', () => {
  it('an image of an unpublished page, asked for as a stranger', () => {
    expect(challengedBy('https://api.example.org/news/first/@@images/image-1200-abc.svg', 302, LOGIN))
      .toBe('https://api.example.org');
  });

  it('a redirect that is not a login: a page that simply moved', () => {
    expect(challengedBy('https://api.example.org/news/old', 301, 'https://api.example.org/news/new'))
      .toBe(null);
  });

  // A 302 to somewhere that is not the login: the status alone must not
  // stand for a challenge, or a site that redirects normally would stop
  // every preview.
  it('a 302 of its own, to a page and not a login form', () => {
    expect(challengedBy('https://api.example.org/news/old', 302, 'https://api.example.org/news/new'))
      .toBe(null);
  });

  it('not a path that merely contains the login\'s name', () => {
    expect(challengedBy('https://api.example.org/news/old', 302, 'https://api.example.org/require_login/elsewhere'))
      .toBe(null);
  });

  it('the image the token did fetch', () => {
    expect(challengedBy('https://api.example.org/news/first/@@images/image-1200-abc.svg', 200, null))
      .toBe(null);
  });

  it('the origin is the one that was asked, not the one it points at', () => {
    expect(challengedBy('https://media.example.net/logo.svg', 302, LOGIN))
      .toBe('https://media.example.net');
  });

  it('a relative location, as a server may send', () => {
    expect(challengedBy('https://api.example.org/news/first/@@images/image', 302, '/acl_users/credentials_cookie_auth/require_login?came_from=/news/first'))
      .toBe('https://api.example.org');
  });
});
