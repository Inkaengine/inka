/**
 * The Plone adapter, run by the admin itself.
 *
 * Another CMS's adapter runs on the frontend's origin, because that is where
 * its credentials are. Plone's session is the admin's own token, so there is
 * nothing to keep from the admin and no reason for the frontend to serve a
 * page: the adapter answers the same requests, over the same BridgeRPC, from
 * here.
 */
import {
  BridgeRPC,
  BRIDGE_PROTOCOL_VERSION,
} from '@volto-hydra/hydra-js/bridgeRpc';
import { PloneAdapter } from '@volto-hydra/hydra-adapters-plone';
import { adapterAnnounced, getBridgeRpc } from './client';

/** The connection asked for last: only that one may speak for the admin. */
let latest = null;

/**
 * Serve Plone's adapter and say who is signed in. Called again when that
 * changes: an adapter keeps what it read, which is one user's view of the site.
 */
export async function connectPloneInAdmin({ cmsBaseUrl, getAuthToken }) {
  const adapter = new PloneAdapter({ cmsBaseUrl, getAuthToken });
  latest = adapter;
  // Copied, as postMessage copies: Volto's reducers change what they are
  // handed, and the adapter keeps the same objects to answer from again.
  const adapterSide = new BridgeRPC({
    send: (msg) => getBridgeRpc().handleMessage(structuredClone(msg)),
  });
  adapterSide.serve(adapter);

  await adapter.init({ cmsBaseUrl, emit: () => {} });
  const user = await adapter.whoami().catch((err) => {
    // Signed out is an answer. Anything else is Plone failing, and each of the
    // admin's requests will say so where it was made; holding them all back
    // behind this one would say nothing.
    if (err.code !== 'UNAUTHORIZED') {
      // eslint-disable-next-line no-console
      console.error('[hydra] Plone could not say who is signed in:', err);
    }
    return null;
  });

  // Someone signed in or out while Plone was answering.
  if (latest !== adapter) return;

  adapterAnnounced(
    {
      name: adapter.name,
      capabilities: adapter.capabilities,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      cmsBaseUrl,
      user,
    },
    adapterSide,
  );
}
