---
"@type": Document
UID: docs-testing-content-001
allow_discussion: false
contributors: []
creators:
  - admin
description: Preview content locally by serving the Markdown through the mock
  API, and check it with the block sanity test — which discovers every block on
  the served content and verifies it renders across frontends.
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: testing-content
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects:
  - content
  - testing
title: Previewing and Testing Content
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="codeExample">
    <region name="tabs" widget="object_list" idField="@id" typeField="@type">
      <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/textarea}" />
    </region>
  </block>
---

# Previewing and Testing Content

Content is authored as Markdown — see [Content as Markdown](./blockmd.md). To see how it renders and to check that every block works, you serve those same files through the mock API and run the block sanity test. Both read the content directly, so there is nothing to generate first.

## Serving content with the mock API

The mock API turns a content tree into a Plone REST API. It reads the `.md` files live, with no build step, so editing a page and refreshing the admin shows the change immediately.

These commands run from a checkout of the Inka repository, where the mock API serves Inka's own content, as `mock-api.env` at the repository root sets it:

- **`/docs`** — the documentation pages (this site's own source).
- **`/_test_data`** — fixtures used by the automated tests.
- **`/`** — the demo site root.

The mock API itself has no default content: `CONTENT_MOUNTS` is required, in the environment or in a `mock-api.env` file in the directory it's started from (paths relative to that directory; the environment wins). To serve your own content, set it, for example `CONTENT_MOUNTS=/:/path/to/your/content`, or commit a `mock-api.env` of your own.

Mounts at the same path are layers, for a site built on a starter, say: `CONTENT_MOUNTS=/:site,/:starter`. Where both hold a page, the mount listed first serves it, whatever either's format, and the other's page there is not served at all. A folder lists the pages of every layer, and `@export` takes each page from the layer that serves it, so it writes the combined site. A JSON `@export` stores each link to an item in it by the item's uid (`resolveuid/<uid>`), as Plone stores a link an editor saves: Plone's import keeps blocks as they are, so a link exported as a path would stay a path, follow no move, and never be switched to a translation's page.

Before it starts, the mock checks the content it will serve, and refuses to start on content with a broken link, a list item without an id, and the like. To have your blocks checked against their schemas too (each field's value against its widget, and every field against what the block declares), set `CONTENT_SCHEMAS` to the file your frontend keeps its block schemas in: a JavaScript module (its default export, plain data your config also imports, so a field set shared by several blocks is written once) or a JSON file, shaped `{ "blockType": { "blockSchema": …, "schemaEnhancer": … } }`. The same schemas are used for every mount, for a code example that shows a block's schema, and to check what `@export` writes. Without it, the content gets only the structural checks. A `CONTENT_SCHEMAS` in `mock-api.env` is only used together with that file's `CONTENT_MOUNTS`: when the environment sets `CONTENT_MOUNTS`, the file is not read at all. `inka-mock-api --check` runs the same check without starting a server.

A site whose Plone has types of its own (a Template type, say) keeps them in a GenericSetup profile folder. Set `CONTENT_PROFILE` to that folder, and the check also fails any item whose `@type` is neither one of Plone's own (with plone.volto) nor one its `types.xml` lists: content of a type the site doesn't have would import into nothing. `@types` then answers for the profile's types too. Without it, types go unchecked.

A site that filters on a keyword index gives it a vocabulary with collective.indexvocabularies: Plone itself gives a visitor no values for one (`Subject`'s vocabulary, Keywords, is closed to anonymous), so a Tags filter would have no options. Name those indexes in `MOCK_INDEX_VOCABULARIES` (`MOCK_INDEX_VOCABULARIES=Subject,Topic`) and the mock does what the add-on does. Each index gets a vocabulary `collective.indexvocabularies.<index>` of the values the content holds in it, private content's included, readable by a visitor. Its query field in `@querystring` names that vocabulary with the values inline, created when Plone has no field for the index, and searches filter on it. An index's values are the content's field of that name (`subjects` for `Subject`).

The scripts take their ports from environment variables and have no defaults, so set them first:

### Shell

```shell
export HYDRA_MOCK_API_PORT=8888 HYDRA_VOLTO_SSR_PORT=3001 HYDRA_TEST_FRONTEND_PORT=8889 \
  HYDRA_NUXT_PORT=3003 HYDRA_NEXTJS_PORT=3007 HYDRA_F7_PORT=3008
```

`pnpm start:mock-api` needs `HYDRA_MOCK_API_PORT`. `pnpm start:test` needs all six: it lists the test frontend, Nuxt, Next.js and F7 example front ends in the editor's front-end switcher, whether or not they are running.

Start the mock API:

### Shell

```shell
pnpm start:mock-api
```

Then start the admin, which is configured to talk to the mock API, and open a page to edit:

### Shell

```shell
pnpm start:test
```

The admin renders the page through whichever frontend you select and updates the live preview as you edit — the same round trip a real editor gets, backed by your local Markdown. The [test suite README](https://github.com/Inkaengine/inka/tree/main/tests-playwright) covers the full harness.

## Testing with the block sanity test

The **block sanity** test is the safety net for content. It does not hard-code a list of blocks to check — instead it **discovers every block on the served content** and, for each one, verifies that it renders, that its sub-blocks render, and that its editable fields carry the annotations the admin needs. Because discovery reads the live content, authoring a new example is all it takes to put a block under test — there is no separate test to write.

That is the working rule: **every block type needs an example somewhere in the content**, and a block type with no example is treated as a gap to fix, not something to skip.

Text styles are covered the same way. A block type's example is usually a plain paragraph, so discovery also takes an example of each text style in the content that no block example already shows: a heading, a list, a style your design system adds. The run fails if a style's text renders nowhere, or renders just like body text.

The test runs each discovered block against several frontends. A core set — the mock frontend, Nuxt, and Next.js — is **enforced**: a block that fails to render there fails the suite. The remaining example frontends carry partial coverage on purpose and are checked on a best-effort basis.

Run it from the root of the Inka checkout, with every `HYDRA_*_PORT` variable set (the full list is in the [CI example](./index.md#test-your-blocks-in-your-own-ci)):

### Shell

```shell
pnpm exec playwright test block-sanity
```

A failure names the block and the frontend, and points at the page it was found on, so the fix is usually either the renderer for that block in that frontend or the content that produced an unexpected shape.

To run it against your own front end and content, in your own CI, see [Test your blocks in your own CI](./index.md#test-your-blocks-in-your-own-ci).

## How the pieces fit

You edit a `.md` file; the mock API serves it as block JSON; the admin previews it through a frontend; and the sanity test confirms — across frontends — that every block on it renders and stays editable. One source of content feeds all three, so what you preview is what is tested and what ships.

## Where to look next

- [Content as Markdown](./blockmd.md) — the authoring format itself.
- The block reference under [Examples](../examples/index.md) — a worked example of every block, and the corpus the sanity test discovers.
- The test suite README (linked above) — running the full Playwright harness, ports, and per-frontend projects.
