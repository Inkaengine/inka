/**
 * AuthToken helper.
 * @module helpers/AuthToken
 *
 * HYDRA: copied from core to say when the token-RENEWAL timer runs. Everything
 * else is unchanged.
 *
 * In the browser, for the admin's own Plone adapter: the token is the admin's,
 * and an editor whose token ran out mid-page would be signed out of it.
 *
 * Not on the server, where there is no adapter to ask, and not when the
 * frontend serves the adapter: its session is its own to keep, and a Plone one
 * is handed the admin's token in its page's address, so a new token would load
 * that page again, dropping what was in flight.
 *
 * The delay comes from the token's `exp`, and a long-lived token overflows
 * setTimeout's 32-bit range, which fires at once: a token expiring in 2100
 * renewed for ever. Capped at what setTimeout can hold.
 */

import Cookies from 'universal-cookie';
import jwtDecode from 'jwt-decode';
import { loginRenew } from '@plone/volto/actions/userSession/userSession';
import { getCookieOptions } from '@plone/volto/helpers/Cookies/cookies';
import { push } from 'connected-react-router';
import { frontendServesAdapter } from '../../../../bridge/adapterSetting';

/** The longest wait setTimeout can hold, about 24 days. */
const LONGEST_TIMEOUT = 2 ** 31 - 1;

/**
 * Get auth token method (does not work in SSR)
 * @method getAuthToken
 * @returns {undefined}
 */
export function getAuthToken() {
  const cookies = new Cookies();
  return cookies.get('auth_token');
}

/**
 * Persist auth token method.
 * @method persistAuthToken
 * @param {object} store Redux store.
 * @returns {undefined}
 */
export function persistAuthToken(store, req) {
  const cookies = new Cookies();
  let currentValue;
  if (req) {
    // We are in SSR
    currentValue = req.universalCookies.get('auth_token');
  } else {
    currentValue = cookies.get('auth_token');
  }
  /**
   * handleChange method.
   * @method handleChange
   * @param {bool} initial Initial call.
   * @returns {undefined}
   */
  function handleChange(initial) {
    const previousValue = currentValue;
    const state = store.getState();
    currentValue = state.userSession.token;
    if (
      module.hot &&
      module.hot.data &&
      module.hot.data.reloaded &&
      previousValue
    ) {
      currentValue = previousValue;
    }
    if (previousValue !== currentValue || initial) {
      if (!currentValue) {
        if (previousValue) {
          cookies.remove('auth_token', { path: '/' });
          cookies.remove('__ac', { path: '/' });
        }
      } else {
        if (previousValue !== currentValue) {
          cookies.set(
            'auth_token',
            currentValue,
            getCookieOptions({
              expires: new Date(jwtDecode(currentValue).exp * 1000),
            }),
          );
        }
        // HYDRA: see the note at the top.
        if (req || frontendServesAdapter()) return;
        const exp =
          (jwtDecode(store.getState().userSession.token).exp * 1000 -
            new Date().getTime()) *
            0.9 || 3600000;
        setTimeout(() => {
          if (store.getState().userSession.token) {
            if (
              jwtDecode(store.getState().userSession.token).exp * 1000 >
              new Date().getTime()
            ) {
              store.dispatch(loginRenew());
            } else {
              // Logout
              store.dispatch(
                push(
                  `/logout?return_url=${
                    store.getState().router.location.pathname
                  }`,
                ),
              );
            }
          }
        }, Math.min(exp, LONGEST_TIMEOUT));
      }
    }
  }
  store.subscribe(handleChange);
  handleChange(true);
}
if (module?.hot) {
  module.hot.dispose((data) => {
    data.reloaded = true;
  });
}
