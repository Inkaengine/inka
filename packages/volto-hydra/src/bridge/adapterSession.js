/**
 * The admin's session, when the CMS's is kept by the frontend's adapter.
 *
 * Volto asks one question everywhere, "is there a token?", and only Plone's
 * login gives it one. A CMS that signs people in through its adapter leaves it
 * empty, so somebody signed in to WordPress was sent to a login form that
 * cannot sign them in. So when the adapter says who is signed in, the admin
 * gets a token that says the same, and nothing more: it is no credential, and
 * cmsToken() keeps it from the frontend and the CMS.
 */
import jwtDecode from 'jwt-decode';
import { LOGIN } from '@plone/volto/constants/ActionTypes';

/** Who issued it: how one of these is told from a CMS's own. */
const ISSUER = 'hydra-adapter';

/** Volto keeps the token in a cookie for this long; each load renews it. */
const LIFETIME_SECONDS = 24 * 60 * 60;

/** Base64url of the JSON's UTF-8, which is what a JWT's parts are. */
function encode(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function sessionToken(username) {
  const claims = {
    iss: ISSUER,
    sub: username,
    exp: Math.floor(Date.now() / 1000) + LIFETIME_SECONDS,
  };
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.`;
}

const isAdapterSession = (token) => jwtDecode(token).iss === ISSUER;

/** The token to send a frontend or its CMS: theirs, never the admin's own. */
export function cmsToken(token) {
  return token && !isAdapterSession(token) ? token : undefined;
}

/**
 * Open the admin's session whenever `subscribe` reports somebody signed in.
 * A token the CMS itself gave stays: the adapter was signed in with it.
 */
export function keepAdapterSession(store, subscribe) {
  return subscribe((adapter) => {
    if (!adapter?.user) return;
    const { username } = adapter.user;
    const { token } = store.getState().userSession;
    if (token && (!isAdapterSession(token) || jwtDecode(token).sub === username)) {
      return;
    }
    store.dispatch({
      type: `${LOGIN}_SUCCESS`,
      result: { token: sessionToken(username) },
    });
  });
}
