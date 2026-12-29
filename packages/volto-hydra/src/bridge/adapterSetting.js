/**
 * Where the adapter runs: RAZZLE_ADAPTER.
 *
 *   plone (the default) — the admin's own Plone adapter (ploneInAdmin.js), at
 *     the admin's API address. The frontend serves nothing for it.
 *   frontend — the adapter this site's frontend serves at /hydra-proxy.html
 *     (AdapterHost.jsx): any other CMS, or a Plone adapter of the site's own.
 *
 * Said, not detected: an admin that tried the frontend and fell back to Plone
 * would answer a broken WordPress adapter with errors about a Plone.
 *
 * Read from `window.env`, which the server fills when it starts, so one build
 * of the admin serves either.
 */
export function frontendServesAdapter() {
  const setting = window.env?.RAZZLE_ADAPTER || 'plone';
  if (!['plone', 'frontend'].includes(setting)) {
    throw new Error(
      `RAZZLE_ADAPTER must be 'plone' or 'frontend', got '${setting}'`,
    );
  }
  return setting === 'frontend';
}
