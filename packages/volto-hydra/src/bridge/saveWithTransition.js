import { nestContent } from '@plone/volto/helpers/Content/Content';
import { getBridgeRpc, whenAdapterReady } from './client';
import { routeToIntent } from './intentRouter';

/**
 * Save a page's edits and change its state, as one request: its form's data as
 * Volto would PATCH it, and the transition with it. Answers `{ redirect }` where
 * the session should follow, or null.
 */
export async function saveWithTransition({ path, data, lockToken, transition }) {
  await whenAdapterReady();
  const { intent, args } = routeToIntent({
    op: 'patch',
    path: path || '/',
    data: nestContent(data),
  });
  return getBridgeRpc().request(intent, { ...args, transition, lockToken });
}
