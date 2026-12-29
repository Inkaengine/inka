---
"@type": Document
UID: docs-deploy-and-secure-000000001
allow_discussion: false
contributors: []
creators:
  - admin
description: What to run, where to put it on your network, how editors' logins
  reach the front end, and the settings that keep editing private.
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: deploy-and-secure
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects:
  - deployment
  - security
title: Deploy and secure Inka
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="codeExample">
    <region name="tabs" widget="object_list" idField="@id" typeField="@type">
      <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/textarea}" />
    </region>
  </block>
---

# Deploy and secure Inka

What to run, where to put it on your network, how editors' logins reach the front end, and the settings that keep editing private. Read [How Inka works](./architecture.md) first for the three layers.

## What you run

- **The Inka editor.** One Node.js server. Only editors use it.
- **Your CMS**, with its [adapter](./adapters/index.md). Inka does not replace it or store content of its own.
- **An editing front end.** Your front end with the bridge script, which Inka opens in an iframe. This can be a separate editing build of the same code, such as a single-page app build.
- **Your public front end.** Your site as the public sees it. It reads published content from the CMS and never loads Inka or the bridge.

## The MCP server, for AI agents

To let editors' AI assistants [work on the site](./editor-guide/ai-agents.md), run the hosted MCP server. It is one Node.js server that drives the Inka editor in a headless browser, signed in as each person who connects, so an agent is held to their permissions and the editor's rules. Its image is built from `packages/inka-mcp` (its `Dockerfile` says how).

Settings, as environment variables:

- `INKA_ADMIN_URL`: the Inka editor it drives.
- `INKA_API_URL`: the site's API, where the front end fetches a page's images and files from. A preview carries the editor's token to this origin and to no other, so an unpublished page's media loads; set wrongly, a preview reports it rather than drawing a page with its media missing.
- `INKA_MCP_PUBLIC_URL`: the address assistants connect to. Set the editor's `RAZZLE_INKA_MCP_URL` to the same address, so the editor's connect page sends sign-ins there.

  A host of its own (`https://mcp.example.org`) serves the endpoint at `/mcp`, as it always did. The address may instead name a path on a site's own host (`https://example.org/@mcp`), for a deployment that routes that path here at its CDN; that path is then the endpoint itself, and the sign-in paths hang under it (`/@mcp/authorize`, `/@mcp/token`, `/@mcp/register`). Two paths stay at the host's root, because that is where a client looks for them: `/.well-known/oauth-protected-resource/@mcp` and `/.well-known/oauth-authorization-server/@mcp`. So the CDN routes two patterns here — the path itself and `/.well-known/oauth-*` — and the rest of the host stays the site's.
- `INKA_MCP_SECRET`: 32 random bytes, base64. It seals every token the server hands out, so keep it secret, and give every instance the same one.
- `INKA_MCP_POOL_SIZE`: at most how many editor pages it keeps open, so how many calls run at once. It keeps as many as fit in its memory (the container's limit, or the machine's), up to this: about 250 MB for the system, the browser and the server, and 300 MB for each page. A 1 GB machine holds two. It says how many it chose when it starts.
- `INKA_MCP_PAGE_IDLE_SECONDS`: how long a page may sit unused before it is loaded afresh, in case the editor has been redeployed.
- `INKA_MCP_CODES`: where a sign-in waits for the assistant to collect it: `memory` (one instance), `sealed` (any instance, nothing held) or `stored`.
- `PORT`: the port it listens on.

The server keeps no sessions: each request carries its user's sealed token, so instances can be added and removed freely. Only a sign-in's one-time code is held between two requests. With several instances and `INKA_MCP_CODES=memory`, the code must get back to the instance that issued it, and that depends on your platform, so it is code of your own in the server's entry, along with a store for `stored`:

### Javascript

```javascript
import { main, replayBy } from '@inka/mcp/http';

// A proxy that replays a request on the instance a response header names.
await main(process.env, {
    route: { instance: process.env.MY_INSTANCE_NAME, send: replayBy('my-replay-header', 'instance={instance}') },
});
```

`forwardTo(peerUrl)` is the other ready-made route, for instances that can reach each other: the instance that receives the code passes the request on. Sticky sessions can't do this, because the assistant's server sends the code, not the person's browser.

## Where it sits on your network

- Put the Inka editor and the editing front end where only editors can reach them: behind login, and behind a VPN if you want.
- Editors' browsers need to reach the Inka editor, the editing front end and the CMS API.
- The public front end needs read access to published content in the CMS, and nothing else. It never calls Inka.

If Inka is down, the public site is not affected. Only editing stops.

## Configuration

Inka is configured with environment variables:

- `RAZZLE_API_PATH`: the URL of the CMS API that editors' browsers use.
- `RAZZLE_INTERNAL_API_PATH` (optional): the address the Inka server uses to reach the same API from inside your network.
- `RAZZLE_ADAPTER`: leave it out for Plone. `frontend` when the CMS is another one, and your front end serves its adapter ([CMS adapter guide](./adapters/index.md)).
- `RAZZLE_DEFAULT_IFRAME_URL`: the front ends offered in the front-end switcher, as `Name|EditURL[|PublishURL],…`. The optional publish URL is for a public site on a different origin from its editing build. If this is set when the editor is built, that value is fixed into the browser code and wins; otherwise the value at run time is used.
- `PORT`: the port the server listens on.

Where **Make Template** saves a new template, and as what, isn't set here: each front end sends it (see [Making templates](./frontend-guide/templates.md#making-templates)).

Don't set `RAZZLE_PUBLIC_URL`. Inka follows whichever front end the editor has selected; pinning one public URL breaks link handling for the others. See [URL flattening](./architecture.md#url-flattening-and-publicurl).

Build with `pnpm build` and run with `pnpm start:prod`. It needs Node.js 22 or 24.

## Behind a CDN or caching proxy

Every page the Inka editor's server sends is marked `Cache-Control: no-store`, so a shared cache never keeps one. Each page is for one signed-in editor and carries the deployment's settings, such as which front ends it frames. A CDN that kept a page would go on serving the old settings after a deploy. Volto itself leaves page caching to the proxy, and most CDNs keep a page without a `Cache-Control` header for days or weeks.

The build's assets (`/static/…`) keep their long cache lifetime, because their names change with every build. You can cache those at the CDN.

## A Content Security Policy for Inka

Inka's pages have inline scripts: Volto writes the deployment's settings (`window.env`) and the page's first state (`window.__data`) into each one. A policy that allows them by `'unsafe-inline'` also allows a script someone manages to inject. Allow them by a nonce instead:

- **The proxy in front makes the nonce**, new for each request, and puts it in the policy it adds to the response.
- **It sends Inka the same policy**, as the request's `Content-Security-Policy` header. Inka takes the nonce from that header's `script-src` (or `default-src`), as Next.js does, and puts it on every script the page has.
- **Add `'strict-dynamic'`**, so the scripts that carry the nonce can load Inka's other code as it's needed.
- **Replace any `Content-Security-Policy` header a client sends**, so only yours reaches Inka.

Styles still need `'unsafe-inline'`: the editor's widgets add `<style>` elements as they run.

### nginx

```text
set $csp "default-src 'self'; script-src 'self' 'nonce-$request_id' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; frame-src https://edit.example.org; frame-ancestors 'none'; object-src 'none'; base-uri 'self'";
add_header Content-Security-Policy $csp always;

location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Content-Security-Policy $csp;
}
```

`$request_id` is 128 random bits, and the same for the response's header and the request's. Pages are never cached (see above), so each one keeps the nonce it was sent with. Without the request header, Inka's scripts carry no nonce, and a nonce policy blocks them.

## Stateless, so it can scale to zero

Inka keeps no content, no database and no files. Content, users and history stay in the CMS. Each editor's own settings, such as the front ends they have added, are kept in their browser.

- **Scale to zero.** Stop the server between editing sessions and start it on the next request.
- **Scale out.** Run more than one instance behind a load balancer. There is no shared state to synchronise.
- **Recover by redeploying.** There is nothing to back up or restore in Inka itself. Back up the CMS as you do now.

## Deploy a site's content without taking it down

A Plone site whose content ships with its code, as a plone.exportimport layout, is often deployed by deleting the site and importing the layout again. While that import runs there is no site: every page is a 404 to visitors, on every machine that shares the database.

[collective.ploneexportimportdelta](https://github.com/collective/collective.ploneexportimportdelta) applies only what the layout changed, in one transaction, so visitors see the old content until the new content is complete:

- **Plan the change where the code is.** `plone-delta-plan` compares the layout the site was last deployed from with the new one, and writes a partial export: the items that changed, plus the deletes, review-state changes and redirects.
- **Apply it on the site.** `@import-delta` (or `import_delta` from a release script) imports just those items through plone.exportimport's own importer. A change of review state alone is a workflow transition, so the item's text, a PDF's included, is not indexed again. Moves keep the item's UID and leave a redirect from the old path; a deleted item's address answers 404.
- **Refuse if the site has moved on.** Send the site's catalog counter from when the layout was exported. If an editor changed anything since, the counter differs and the delta is refused: export the site, bring the change into the layout, and plan again.

Its README covers the options.

## Self-hosted or managed

Inka is open source under the MIT licence, and you can run it on your own infrastructure. Nothing phones home.

PretaGov, which develops Inka, also runs it as a managed service: a dedicated instance for each customer, kept up to date, in front of your CMS.

## How an editor's login reaches the front end

This is how the code does it today:

1. The editor signs in to Inka. Inka gets a token from the CMS (for Plone, a JSON Web Token from `@login`) and keeps it in a cookie on the Inka origin.
2. Inka opens the editing front end in an iframe. It adds the token to the iframe URL as the `access_token` parameter, and names the iframe `hydra-edit:<Inka origin>` (or `hydra-view:` when previewing).
3. The bridge reads `access_token`, keeps it in `sessionStorage` so client-side navigation keeps working, and sets an `access_token` cookie on the front end's host (12 hours, `SameSite=None; Secure`) so your server-side code can read it too.
4. Your front end sends the token to the CMS API as `Authorization: Bearer <token>`, with the editor's own permissions. That is how the preview can show unpublished pages. `getAccessToken()` and `getAuthHeaders()` from the bridge return it.

The token is the editor's CMS session token, so its lifetime is set by the CMS. Plone's default is 12 hours.

**The token is passed as a URL parameter, and that has costs.** A URL can end up in the editing front end's access logs, in the iframe's browser history, and in the `Referer` header of requests the page makes. To reduce this:

- Keep the editing front end private, as above. The token is only ever sent to it.
- Don't log query strings on the editing front end, or strip `access_token` from its logs.
- Send `Referrer-Policy: same-origin` from the editing front end. It sends no `Referer` to any other site, and the only one it sends goes to the editing front end itself, which already has the URL. Don't use `no-referrer`: under it the browser sends `Origin: null` with a form's plain POST, so a form the editor submits before the page's JavaScript has loaded is refused by a server that checks the origin (Next.js server actions do, as protection against cross-site requests).
- Serve everything over HTTPS.
- Keep the CMS token lifetime short, and let editors sign out when they finish.

## A demo site's "try editing" link

A public demo can send visitors straight into editing a page, without a login form: link to your Inka's `/login?demo&return_url=/some/page/edit`. Inka signs the visitor in as the site's demo editor and opens the page in the editor.

The demo editor is the CMS's: a login option the site lists (`GET @login`), which signs in with no password. For Plone, that is [plone.demoeditor](https://github.com/pretagov/plone.demoeditor): it makes a `demo` account whose saves are all thrown away, and offers "Try it as a demo editor" among the site's login options. Inka's login page shows it as a button beside the form, and the `?demo` link presses it. Inka holds no demo password, and none reaches the browser.

A site whose CMS offers no demo editor shows the login form, with a message saying so.

## Pin the bridge to Inka's origin

The bridge learns Inka's origin from the iframe name. It sends messages only to that origin, and accepts messages only from that origin or from its own page. Inka, for its part, acts only on messages from the origin of the front end it opened.

A page that frames your editing front end could set a different iframe name. So pin the origin yourself:

- **Pass `adminOrigin`** to `initBridge`. It takes priority over the iframe name.
- **Send `frame-ancestors`** from the editing front end, naming only your Inka origin, so no other site can frame it.

### Javascript

```javascript
initBridge({
  adminOrigin: 'https://inka.example.org',
  onEditChange: (formData) => renderPage(formData),
});
```

### Headers

```text
Content-Security-Policy: frame-ancestors https://inka.example.org
Referrer-Policy: same-origin
```

## Keep the bridge out of the public build

The public site doesn't need the bridge. Either build a separate editing version of your front end that includes it, or load it only when the page is inside Inka's iframe (see [lazy loading the bridge](./frontend-guide/advanced.md#lazy-load-the-bridge)). If one build serves both, send the `frame-ancestors` header above from it as well.

## Secure the server-render endpoint

A [server-rendered front end](./frontend-guide/server-rendered-frontends.md) has a render endpoint that the bridge posts to on every edit. The request carries the whole page as it is being edited, including content that is not published. Treat it as part of editing, not the public site:

- Serve it only from the editing front end, never from the public site.
- Check the caller. With the endpoint on the same origin as the page, the bridge's request carries the `access_token` cookie the bridge set. Verify that token (check its signature, or ask the CMS and cache the answer for a short time) and refuse requests without one.
- Don't log or store the request body.
- Render only the block types you know, and escape what you output.

## Report a vulnerability

Report security problems privately, as described in [SECURITY.md](https://github.com/Inkaengine/inka/blob/main/SECURITY.md): through GitHub's private vulnerability reporting, or by email to <security@pretagov.com>. Please don't open a public issue.

## Supported versions and fix times

Security fixes go into the latest release, and into the previous minor release for 6 months after the next one. The published fix times are:

- actively exploited: within 72 hours;
- critical or high: within 14 days;
- medium or low: in the next scheduled release.

PretaGov offers an optional security and maintenance subscription. It gives you security fixes on the version you run, to the same timescales, with advance notice of security releases, dependencies kept current and monthly reporting. Contact <security@pretagov.com>.
