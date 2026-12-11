/**
 * Admin pages in a headless browser, shared by every user of the MCP server
 * (pagePool.mjs decides who gets which page). One browser; each page has a
 * browser context of its own, signed in as the user it serves.
 *
 * A page handed to another user gets a new context: no cookies, storage,
 * cached responses or open frames carry over from the user before (the
 * editor's clipboard, private content the last user could see). A user's own
 * page is kept for their next call, so it costs a page move, not a load.
 */
import { chromium } from 'playwright';
import { pagePool } from './pagePool.mjs';
import { openAdmin, openForEdit, createPage, park, agentOn, siteOn, EditorRefused } from './adminDriver.mjs';
import { renewThrough, SignedOut } from './signIn.mjs';
import { frontendUrlOf, previewDraft } from './preview.mjs';

/**
 * Requests the API answers: the one origin a preview may send the editor's
 * token to. A draft can name any host -- an image on someone else's site, a
 * host whose name only starts like ours -- and none of them gets the token.
 */
export function onApi(apiUrl) {
  const { origin } = new URL(apiUrl);
  return (url) => url.origin === origin;
}

/**
 * `headers` carrying the editor, unless the request signs itself already
 * (Volto's own API calls do). Plone's JWT plugin takes the token from the
 * Authorization header and nowhere else (plone.restapi/pas/plugin.py reads
 * `request._auth` for "bearer "), so the admin's `auth_token` cookie is no
 * use here: that one is read by Volto's own code, not by Plone.
 */
export function withToken(headers, token) {
  if (!token || headers.authorization) return headers;
  return { ...headers, authorization: `Bearer ${token}` };
}

/** The browser work behind the pool's slots (see pagePool's `slots`). */
export function browserSlots({ adminUrl, apiUrl, frontendUrl, onAdminLoad = () => {} }) {
  if (!apiUrl) {
    throw new Error('browserSlots: `apiUrl` is required, the site\'s API (INKA_API_URL):'
      + " a preview carries the editor's token there, so an unpublished page's media is in the picture");
  }
  let browser;
  const authCookie = (token) => ({ name: 'auth_token', value: token, url: adminUrl, sameSite: 'Lax' });
  return {
    async assign(slot, user) {
      if (slot.context) await slot.context.close();
      browser ??= await chromium.launch();
      slot.context = await browser.newContext();
      // Media on a page visitors can't see yet. A preview is handed the draft
      // through the bridge, so its content needs no fetch, but the front end
      // still fetches each image from the API's own origin -- where the
      // admin's cookie does not reach, and where Plone answers an
      // unpublished page's image with a 302 to require_login. So requests to
      // that one origin carry the editor, as the token stands now: a slot
      // outlives the user it serves (`retoken`, `assign`).
      await slot.context.route(onApi(apiUrl), (route) => route.continue({
        headers: withToken(route.request().headers(), slot.user?.token),
      }));
      await slot.context.addCookies([
        authCookie(user.token),
        // The admin's front-end choice, as its switcher stores it: a cookie
        // named for the admin's port (utils/cookieNames.js).
        ...(frontendUrl ? [{
          name: `iframe_url_${new URL(adminUrl).port || '80'}`, value: frontendUrl, url: adminUrl, sameSite: 'Lax',
        }] : []),
      ]);
      slot.page = await slot.context.newPage();
      slot.page.on('load', onAdminLoad);
      await openAdmin(slot.page, { adminUrl });
      slot.user = user;
    },
    async retoken(slot, user) {
      await slot.context.addCookies([authCookie(user.token)]);
      slot.user = user;
    },
    async park(slot) {
      await park(slot.page);
    },
    async close(slot) {
      await slot.context?.close();
    },
    async closeBrowser() {
      await browser?.close();
    },
  };
}

/**
 * Why the site refused `user` the editor of `path` (EditorRefused), as an error
 * to throw: SignedOut if it no longer accepts their token (`renew` it to ask),
 * which has them asked to sign in again; else they may not edit the page.
 */
export async function refusalOf(renew, user, path) {
  try {
    await renew(user.token);
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    return new SignedOut(`the site no longer accepts ${user.id}'s sign-in (${error.message}): sign in again`);
  }
  return new Error(`${user.id} may not edit ${path}`);
}

/**
 * The admin for the MCP tools: `size` pages shared by every user.
 * `forUser(currentUser)` gives the tools' view of it for one user, where
 * `currentUser()` resolves to { id, token } (the token as renewed now).
 */
export function adminPool({ adminUrl, apiUrl, frontendUrl, size, waitMs, maxIdleMs }) {
  let adminLoads = 0;
  const slots = browserSlots({ adminUrl, apiUrl, frontendUrl, onAdminLoad: () => { adminLoads++; } });
  const pool = pagePool({ size, slots, waitMs, maxIdleMs });
  const as = async (currentUser, work) => {
    const user = await currentUser();
    return pool.use(user, (slot) => work(slot.page, user));
  };
  return {
    forUser(currentUser) {
      return {
        withEditor(path, work) {
          return as(currentUser, async (page, user) => {
            try {
              await openForEdit(page, { path });
            } catch (error) {
              if (!(error instanceof EditorRefused)) throw error;
              throw await refusalOf((token) => renewThrough(adminUrl, token), user, path);
            }
            return work(agentOn(page), {
              // The site-wide API is on every admin page, the editor's included.
              site: siteOn(page),
              // Render a draft of this page as a visitor sees it, in its own page
              // (with `focus`, just that block of it), its picture in `maxChars`.
              render: async (draft, viewport, { maxChars, focus }) => {
                const renderedOn = await frontendUrlOf(page);
                const blockPathMap = await agentOn(page).blockPathMapOf(draft);
                const rendered = await previewDraft(page.context(), { frontendUrl: renderedOn, draft, blockPathMap, viewport, focus, maxChars });
                return { ...rendered, renderedOn: new URL(renderedOn).origin };
              },
            });
          });
        },
        /** Work site-wide, from the parked admin: no editor, and so no lock. */
        withSite(work) {
          return as(currentUser, (page) => work(siteOn(page)));
        },
        /**
         * Add a page through the admin's add form, then work in its editor:
         * `created` is its `{ path, url }`. An item that is a file (`file`)
         * has no editor, and no agent.
         */
        withNewPage({ parent, type, title, file }, work) {
          return as(currentUser, async (page) => {
            const created = await createPage(page, { parent, type, title, file });
            return work(file ? null : agentOn(page), { site: siteOn(page), created });
          });
        },
      };
    },
    /** Pages open and busy, the pool's size, and how many full admin loads there have been. */
    get stats() {
      return { ...pool.stats, adminLoads };
    },
    async close() {
      await pool.close();
      await slots.closeBrowser();
    },
  };
}
