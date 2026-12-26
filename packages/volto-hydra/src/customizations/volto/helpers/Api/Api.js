/**
 * Api helper.
 * @module helpers/Api
 *
 * VOLTO-HYDRA SHADOW.
 * The same five methods as Volto's, answered by the adapter instead of by a
 * request of the admin's own (bridge/BridgeApi.js). `formatUrl` is Volto's.
 */

import config from '@plone/volto/registry';
import { stripSubpathPrefix } from '@plone/volto/helpers/Url/Url';
import { BridgeApi } from '../../../../bridge/BridgeApi';
import { getAdapterInfo, whenAdapterReady } from '../../../../bridge/client';

const methods = ['get', 'post', 'put', 'patch', 'del'];

/**
 * Format the url.
 * @function formatUrl
 * @param {string} path Path (or URL) to be formatted.
 * @returns {string} Formatted path.
 */
export function formatUrl(path) {
  const { settings } = config;
  const apiSuffix = settings.legacyTraverse ? '' : '/++api++';

  if (path.startsWith('http://') || path.startsWith('https://')) return path;

  let apiPath = '';
  if (settings.internalApiPath && __SERVER__) {
    apiPath = settings.internalApiPath;
  } else if (settings.apiPath) {
    apiPath = settings.apiPath;
  }

  const contentPath = stripSubpathPrefix(path[0] !== '/' ? `/${path}` : path);
  return `${apiPath}${apiSuffix}${contentPath}`;
}

/**
 * Api class.
 * @class Api
 */
class Api {
  /**
   * Constructor
   * @method constructor
   * @constructs Api
   */
  constructor(req) {
    const bridgeApis = new WeakMap();

    /**
     * EVERY CMS call goes to the adapter. There is no fallback, deliberately:
     * for a WordPress site a request of the admin's own would be aimed at a
     * Plone that does not exist, and fail confusingly far from its cause.
     * Anything the adapter cannot serve is a bug — either
     * a UI affordance that should have been capability-gated, or a control
     * panel that should be delegating to the CMS's own admin — an action the
     * adapter declares with a `panel`, which the toolbar links to — instead of
     * calling an API at all.
     *
     * SSR is not an exception. The server renders nothing (see routes.js), so
     * nothing should be
     * asking for CMS content while rendering on the server. If something does,
     * it must say so: silently answering it from `apiPath` sends the admin to
     * whatever CMS that happens to point at — for a WordPress or Drupal site,
     * a Plone that does not exist, and for a Plone site the WRONG Plone, which
     * returns 200 and looks entirely correct.
     */
    const bridge = () => {
      if (req || typeof window === 'undefined') {
        throw new Error(
          '[hydra] a CMS request was made during server-side rendering, where ' +
            'there is no adapter to answer it. Load its data in the browser.',
        );
      }
      const rpc = window.__hydraBridgeRpc;
      if (!rpc) {
        // Published at module load (bridge/client.js), before any route can
        // dispatch, so this means there is no bridge at all.
        throw new Error(
          '[hydra] no bridge client is present. ' +
            'The admin cannot reach a CMS by itself.',
        );
      }
      if (!bridgeApis.has(rpc))
        bridgeApis.set(rpc, new BridgeApi(rpc, { getAdapterInfo, whenAdapterReady }));
      return bridgeApis.get(rpc);
    };

    methods.forEach((method) => {
      this[method] = (path, options = {}) => bridge()[method](path, options);
    });
  }
}

export default Api;
