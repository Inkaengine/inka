import { getBridgeRpc, whenAdapterReady } from '../../bridge/client';

/** Ask the adapter, once there is one. */
export const request = async (intent, args) => {
  await whenAdapterReady();
  return getBridgeRpc().request(intent, args);
};
