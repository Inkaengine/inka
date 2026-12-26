/**
 * HYDRA: copied from core so the admin MOUNTS instead of hydrating.
 *
 * The server renders nothing (see the routes customization): the admin's
 * content comes from an adapter, which runs in the browser, so there is no
 * markup for the server to produce. Hydration expects the server's output to match what the client
 * renders, and against an empty container React discards it and warns on every
 * boot. createRoot is what an app with no server markup is supposed to use.
 *
 * These two customizations only work as a pair. Rendering nothing on the
 * server while still hydrating here, or hydrating markup that was never sent,
 * are both broken — hence the pointer in each direction.
 */
import '@plone/volto/config'; // This is the bootstrap for the global config - client side
import '@root/theme';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { IntlProvider } from 'react-intl-redux';
import { RouterProvider } from 'react-aria-components';
import { ConnectedRouter } from 'connected-react-router';
import { useHistory } from 'react-router-dom';
import { createBrowserHistory } from 'history';
import { ReduxAsyncConnect } from '@plone/volto/helpers/AsyncConnect';
import { loadableReady } from '@loadable/component';
import { CookiesProvider } from 'react-cookie';
import debug from 'debug';
import routes from '@root/routes';
import config from '@plone/volto/registry';

import configureStore from '@plone/volto/store';
import Api from '@plone/volto/helpers/Api/Api';
import { persistAuthToken } from '@plone/volto/helpers/AuthToken/AuthToken';
import ScrollToTop from '@plone/volto/helpers/ScrollToTop/ScrollToTop';
import AdapterGate from '../../bridge/AdapterGate';
import AdapterHost from '../../bridge/AdapterHost';
import { frontendServesAdapter } from '../../bridge/adapterSetting';
import { keepAdapterSession } from '../../bridge/adapterSession';
import { subscribeAdapter } from '../../bridge/client';

function reactIntlErrorHandler(error) {
  debug('i18n')(error);
}

function ReactAriaRouterProvider({ children }) {
  const history = useHistory();

  const navigate = (to, options = {}) => {
    if (options.replace) {
      history.replace(to);
    } else {
      history.push(to);
    }
  };

  return <RouterProvider navigate={navigate}>{children}</RouterProvider>;
}

export default function client() {
  const api = new Api();

  if (window.env.RAZZLE_SUBPATH_PREFIX) {
    config.settings.subpathPrefix = window.env.RAZZLE_SUBPATH_PREFIX;
  }
  const history = createBrowserHistory({
    basename: config.settings.subpathPrefix
      ? config.settings.subpathPrefix
      : '/',
  });

  const store = configureStore(window.__data, history, api);
  persistAuthToken(store);
  // HYDRA: an adapter the frontend serves may keep the CMS's session itself.
  if (frontendServesAdapter()) keepAdapterSession(store, subscribeAdapter);

  // On Cypress we expose the history, the store and the settings
  // so we can access from Cypress and manipulate them
  if (window.Cypress) {
    window.appHistory = history;
    window.store = store;
    window.settings = config.settings;
  }

  // Setup the client registry from the SSR response values, presents in the `window.env`
  // variable. This is key for the Seamless mode to work.
  if (window.env.apiPath) {
    config.settings.apiPath = window.env.apiPath;
  }
  if (window.env.publicURL) {
    config.settings.publicURL = window.env.publicURL;
  }
  // There are some cases that the client needs to know the internal server URL
  // too, as some helpers (isInternalURL and flattenToAppURL) need to be aware of it.
  // This is specially important when the hydration of the store coming from the first SSR
  // request happens, since there all the server URLs might be the internalApiPath ones,
  // and the client should be able to take care of them properly.
  if (window.env.RAZZLE_INTERNAL_API_PATH) {
    config.settings.internalApiPath = window.env.RAZZLE_INTERNAL_API_PATH;
  }
  // TODO: To be removed when the use of the legacy traverse is deprecated.
  if (window.env.RAZZLE_LEGACY_TRAVERSE) {
    config.settings.legacyTraverse = true;
  }

  loadableReady(() => {
    const container = document.getElementById('main');
    // No server markup — mount rather than hydrate.
    createRoot(container).render(
      <CookiesProvider>
        <Provider store={store}>
          {/* HYDRA: the CMS proxy frame, ABOVE IntlProvider.
           *
           * This is the admin's only connection to the CMS, and it must
           * outlive everything else: a frame that is rebuilt is a NEW window,
           * the adapter in it announces itself afresh, and every request the
           * old window still owed is lost ("the preview window was replaced").
           *
           * It cannot live under IntlProvider, which is where it used to sit
           * (inside App). react-intl-redux maps the locale into React's `key`
           *
           *   defaultSelector: ({ intl }) => ({ key: intl.locale, ...intl })
           *
           * and a changed key tells React to DISCARD that element and its
           * whole subtree rather than re-render it. The admin changes locale
           * once on every boot — Volto dispatches changeLanguage when the
           * first content response's language differs from the store's
           * (core middleware/api.js) — so the entire tree, this frame with
           * it, was torn down and rebuilt a second after it was created, and
           * any read in flight across that gap died. Measured: ADAPTER_READY,
           * locale ca -> en 230ms later, teardown 22ms after that, a second
           * ADAPTER_READY 130ms after that with the peer marked replaced.
           *
           * That ca was this addon naming a language for requests that bring
           * no Accept-Language — as supportedLanguages[0], an alphabetical
           * list led by Catalan. Volto's own negotiator answers `en` for
           * those, so that code is gone and the boot no longer changes locale
           * at all. A locale change is still legitimate, though — editing a
           * page in another language is one — so this frame has to be
           * somewhere no locale can reach, not merely somewhere today's
           * locale change does not.
           *
           * It needs the store (useSelector) and nothing from intl: no
           * useIntl, no FormattedMessage. Provider is above IntlProvider, so
           * here it keeps what it uses and sheds what unmounts it.
           */}
          <AdapterHost />
          <IntlProvider onError={reactIntlErrorHandler}>
            <ConnectedRouter history={history}>
              <ReactAriaRouterProvider>
                <ScrollToTop>
                  <AdapterGate>
                    <ReduxAsyncConnect routes={routes} helpers={api} />
                  </AdapterGate>
                </ScrollToTop>
              </ReactAriaRouterProvider>
            </ConnectedRouter>
          </IntlProvider>
        </Provider>
      </CookiesProvider>,
    );
  });
}
