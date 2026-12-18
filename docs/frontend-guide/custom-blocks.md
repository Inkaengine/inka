---
"@type": Document
UID: docs-custom-blocks-001
allow_discussion: false
contributors: []
creators:
  - admin
description: Define custom block types directly in your frontend configuration
  via the blocks option in initBridge. No editor plugin to deploy. Each block
  type needs an id, title, and a blockSchema with its field properties.
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: custom-blocks
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects:
  - blocks
  - frontend
title: Custom Blocks
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="codeExample">
    <region name="tabs" widget="object_list" idField="@id" typeField="@type">
      <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/textarea}" />
    </region>
  </block>
blocks-tagged: |
  <block is="slateTable">
    <region name="table.rows" idField="key">
      <block is="row" _="${tr}">
        <region name="cells" idField="key" typeField="type">
          <block is="header" value="${th/slate}" />
          <block is="data" value="${td/slate}" />
        </region>
      </block>
    </region>
  </block>
---

# Custom Blocks

Define custom block types directly in your frontend configuration via the `blocks` option in `initBridge`. No editor plugin to deploy. Each block type needs an `id`, `title`, and a `blockSchema` with its field properties.

## `initBridge()` Reference

`initBridge(options)` opens the iframe bridge and registers your frontend's page and block configuration with the admin. Call it once during page setup when running inside the admin iframe.

### Js

```js
import { initBridge } from '@hydra-js/hydra.js';

const bridge = initBridge({
  page:        { /* page-level blocks fields */ },
  blocks:      { /* block type registry */ },
  voltoConfig: { /* other editor settings (Volto config) */ },
  onEditChange: (formData) => { /* re-render on edit */ },
  pathToApiPath: (path) => path,
  debug: false,
});
```

### `page` — page-level blocks fields

Defines the **blocks fields of a page** where blocks can live. `page.schema.properties` is keyed by field name; each `widget: 'blocks_layout'` entry is one blocks field. The field name is the key inside the page's `blocks_layout` dict (the default field is `items`), so they all persist inside the registered `blocks_layout` field.

### Js

```js
page: {
  schema: {
    properties: {
      items:  { widget: 'blocks_layout', title: 'Content', allowedBlocks: ['slate', 'image', 'slider'] },
      header: { widget: 'blocks_layout', title: 'Header',  allowedBlocks: ['slate'], maxLength: 3 },
      footer: { widget: 'blocks_layout', title: 'Footer',  allowedBlocks: ['slate', 'link'] },
    },
  },
}
```

Per-field options:

- **\`title\`** — sidebar section title (defaults to the field name).
- **\`allowedBlocks\`** — array of block-type names this region accepts. Acts as a per-region filter on top of the registry.
- **\`allowedTemplates\`** — array of template URLs shown in the BlockChooser's "Templates" group for this field. See [Templates](./templates.md).
- **\`allowedLayouts\`** — array of template URLs shown in the Layout dropdown for this field.
- **\`maxLength\`** — maximum number of blocks in the field.

Defaults and side effects:

- If you don't include `blocks_layout`, it's auto-added with `{ title: 'Blocks' }`.
- The sidebar shows one section per field when no block is selected.
- **Auto-restrict**: any block type that's not in *any* field's `allowedBlocks` is auto-restricted (hidden from the BlockChooser globally). To bypass, set the block's `restricted` to a function instead of `true`/`false`.
- Fields not present in saved page data are auto-initialised with `{ items: [] }` on load.
- You can't currently change the page metadata schema itself — custom content types are created in your CMS (in Plone, under "Site Setup > Content types").

### `blocks` — block type registry

Defines the block types your frontend renders. Each key is the block type name (matching what appears in `allowedBlocks` and `@type` on saved blocks).

Inka's admin registers only two blocks itself: `slate` (the rich text every region's text is written in) and `listing`. Every other block your content uses — a title, an image, a teaser, a table of contents, a search and its facets — is yours to declare here, with its `title`, `group` and `blockSchema`. The editor knows nothing else.

### Js

```js
blocks: {
  slider: {                          // new custom block
    id: 'slider',
    title: 'Slider',
    icon: 'data:...',
    group: 'common',
    mostUsed: true,
    blockSchema: { properties: { /* fields */ } },
  },
  slate: {                           // add rules to Inka's text block
    schemaEnhancer: { /* see "Inka's text block" */ },
  },
}
```

Per-block options (most are passed through to Volto's block config):

- **\`id\`** — block type identifier (matches the key).
- **\`title\`** — display name in the BlockChooser. **Required for every block you declare** — nothing makes one up from the key; a block without one stops the editor loading, with an error naming it.
- **\`icon\`** — icon shown in the BlockChooser (data URL or SVG component).
- **\`description\`** — what the block is for, kept short: the sidebar shows it at the top of the block's settings, and the BlockChooser as the block button's tooltip. It may link to the block's guidance with a markdown link, `[text](url)` (see [Links in advice](#links-in-advice)).
- **\`guidance\`** — how to use the block, for an AI agent: when it suits, and how to fill it in. See [Describing a block to AI agents](#describing-a-block-to-ai-agents).
- **\`examples\`** — the block filled in, as stored blocks, for an AI agent. See [Describing a block to AI agents](#describing-a-block-to-ai-agents).
- **\`group\`** — chooser group (e.g. `'common'`). **Required**, like `title`.
- **\`restricted\`** — `true` hides the block from the chooser; can also be a function for conditional restrictions.
- **\`mostUsed\`** — pin to the top of the chooser.
- **\`disableCustomSidebarEditForm\`** — use only the schema form in the sidebar (no custom edit component). **Defaults to \`true\`.** Set `false` for a block whose fields the page form already edits (see [Title and description blocks](#title-and-description-blocks)), or one with an edit component of its own in the editor, for a sidebar a JSON schema cannot express.
- **\`blockSchema\`** — JSON-schema-style definition of the block's fields. **Required**: the editor reads what a block holds from it (its form, the text a search finds), and a block without one stops the editor loading. A block with no fields of its own sends `{ properties: {} }`. See [Schema Enhancers](#schema-enhancers) below and the [Block reference](../examples/index.md). A field marked `optionalOnCanvas: true` is an optional part of the page: on the canvas when it has a value and gone when empty, and the editor's eye button reveals it to fill it in (see [Optional fields](./visual-editing.md#optional-fields-empty-means-absent)).
- **\`fieldMappings\`** — block-to-block conversion rules. See [Block conversion and fieldMappings](#block-conversion-and-fieldmappings) below.
- **\`schemaEnhancer\`** — recipe-based schema modifier; supports `fieldRules`, `inheritSchemaFrom`, etc. See [Schema Enhancers](#schema-enhancers).

`page` and `blocks` interact via name lookup: a region's `allowedBlocks: ['slate', 'slider']` references keys of the `blocks` registry. You can use one without the other — `page` alone places only Inka's text block (`slate`); `blocks` alone registers custom types and gets a default `blocks_layout` region accepting everything.

### Title and description blocks

A page's title and description are its own fields, not block data. A frontend that draws them as blocks on the canvas declares a block for each whose schema names that page field; its placeholder is the hint an author sees on an empty one. Each sends `disableCustomSidebarEditForm: false`: the page form already edits the field, and a block form beside it would show a second, always-empty copy of it. A lead image block is the same:

### Js

```js
blocks: {
  title: {
    id: 'title', title: 'Title', group: 'text', restricted: true,
    disableCustomSidebarEditForm: false,
    blockSchema: {
      fieldsets: [{ id: 'default', title: 'Default', fields: ['title'] }],
      properties: { title: { title: 'Title', type: 'string', placeholder: 'Type the title…' } },
      required: [],
    },
  },
  description: {
    id: 'description', title: 'Description', group: 'text', restricted: true,
    disableCustomSidebarEditForm: false,
    blockSchema: {
      fieldsets: [{ id: 'default', title: 'Default', fields: ['description'] }],
      properties: {
        description: { title: 'Description', type: 'string', widget: 'textarea', placeholder: 'Add a description…' },
      },
      required: [],
    },
  },
}
```

### Inka's text block

Inka provides one block itself, `slate`: the rich text every region's text is written in. Every other block your site uses, a listing included, is yours to declare. The editor knows no block you don't send: a region whose `allowedBlocks` names one stops the editor loading, with an error saying where, and the content check reports both that and a page holding one.

`slate`'s schema is Inka's: it carries the `value` field that block-sync and inline editing depend on, which a frontend cannot know to send. So you don't declare it. An entry for it carries rules, which add to it:

### Js

```js
blocks: {
  slate: {
    schemaEnhancer: {
      fieldRules: {
        value: { when: { 'value@styles': { contains: 'h5' } }, warning: 'Use Heading 4 or above.' },
      },
    },
  },
}
```

Every other block's entry is the block's whole definition: its schema, its labels (plain strings, in whatever language you want them) and its `variations`, if it has a picker of renderings.

### Other top-level options

- **\`onEditChange(formData)\`** — callback invoked with the new form data whenever the editor changes anything. See [Live Preview › Setting Up the Bridge](./live-preview.md#setting-up-the-bridge).
- **\`pathToApiPath(path)\`** — function transforming a frontend path to the API/admin path on `PATH_CHANGE` messages. Use when your frontend embeds state (paging, filters) in URL segments that don't exist on the CMS side. See [Listings › Path Transformation](./listings.md#path-transformation-pathtoapipath).
- **\`voltoConfig\`** — passes additional Volto config (non-block settings) through to the editor.
- **\`debug\`** — `true` enables verbose console logging in the bridge. Default `false`.

### Returns

The `Bridge` instance. Most front ends don't need it: pass callbacks such as `onEditChange` to `initBridge` instead. `getAccessToken()` and `getAuthHeaders()` are separate exports of the bridge; see [Advanced › Authentication](./advanced.md#authentication).

## Uploading images on Save (`deferImageUploads`)

By default an image dropped or picked in the editor is uploaded straight away, as an Image item beside the page; a cancelled edit leaves it behind. A front end can instead have new images held until the page is saved:

### Js

```js
initBridge({
  // ...
  voltoConfig: { settings: { deferImageUploads: true } },
});
```

Opting in is a promise: **in edit mode, your front end renders an image value that is a complete URL as it is**, a `blob:` URL included, with no `image_scales` beside it. The shared `getImageUrl` (`@volto-hydra/helpers`) already does; so does any code that only builds a URL for a value starting with `/`. If your edit mode sets a Content Security Policy, its `img-src` must allow `blob:`.

What changes:

- A held image shows on the canvas at once. The editor keeps the file itself and sends it to the canvas once, as a `Blob` (a handle to the same bytes, not a copy); the page data your `onEditChange` callback receives holds a `blob:` URL of it, while the page the editor keeps (and sends on every edit) names it by a short reference.
- **Save** uploads each held image the page still uses, then saves the page naming the uploaded images, with their `image_scales`, exactly as an upload at drop time would have left it. If an upload fails, the page is not saved, and images that save had already uploaded are removed.
- **Cancel** uploads nothing.
- A dropped image is checked against the folder it will be uploaded into: if the editor may not add images there, it is refused when it is dropped. The server's own limits, such as its upload size, are met on Save.
- Until it is saved, a held image has no `image_scales`, so a field rule that reads them (an SVG or aspect-ratio rule) has nothing to read yet.
- Held images live in the editor's memory: reloading the editor loses them.
- An agent working through Inka's MCP server can add new images and files to a page change (`stage_media`) only on a front end that opts in. They are held in the same way and uploaded when the agent saves. The MCP's preview renders your front end in view mode with each new file as a `data:` URL, so the same promise holds in view mode too, and a CSP's `img-src` there must allow `data:`.

## Defining a custom block

### Javascript

```javascript
const bridge = initBridge({
    page: {
        schema: {
            properties: {
                blocks_layout: {
                    title: 'Content',
                    allowedBlocks: ['slate', 'picture', 'video', 'slider'],
                },
            },
        },
    },
    blocks: {
        slider: {
            id: 'slider',
            title: 'Slider',
            icon: 'data:...',
            group: 'common',
            restricted: false,
            mostUsed: true,
            disableCustomSidebarEditForm: false,
            blockSchema: {
                properties: {
                    slider_timing: {
                        title: 'Delay',
                        widget: 'float',
                    },
                    slides: {
                        title: 'Slides',
                        widget: 'blocks_layout',
                        allowedBlocks: ['slide', 'picture'],
                        defaultBlockType: 'slide',
                    }
                },
            }
        },
        slide: {
            id: 'slide',
            title: 'Slide',
            blockSchema: {
                properties: {
                    url: { title: 'Link', widget: 'object_browser', mode: 'link', allowExternals: true },
                    title: { title: 'Title' },
                    image: { title: 'Image', widget: 'image' },
                    description: { title: 'Description',
                                   widget: 'slate' },
                },
            },
        },
    },
});
```

Child block types (like `slide` above) must be defined at the top level of `blocks`. You can also:

- Set `restricted: true` to hide a block from the block chooser (only usable as child blocks)
- Set `mostUsed: true` to pin a block to the top of the chooser
- Set `disableCustomSidebarEditForm: true` to use only the schema form in the sidebar (no custom edit component)
- Use `fieldsets` in the schema to organize fields into tabs

**A \`widget: 'slate'\` field always has a node.** With no `default` in its schema it defaults to one empty paragraph, `[{ type: 'p', children: [{ text: '' }] }]`, so a renderer always has a node to draw and the author a node to type into. Hide an optional slate field with `isEmptySlate`, not truthiness — see [Visual Editing › Optional Fields](./visual-editing.md#optional-fields-empty-means-absent).

**A \`widget: 'slate'\` field holds one top-level node.** A slate field — like `description` on the `slide` above — stores a single paragraph, heading, or list, not a document of several. Pasting or typing multiple paragraphs into it flattens them back into one node; only the built-in `slate` *block* splits multi-node content into separate blocks. Design slate fields for single-node content, and use a `blocks_layout`/`object_list` of `slate` blocks when you need several. See [Visual Editing › One top-level node per slate field](./visual-editing.md#one-top-level-node-per-slate-field).

**Worked example:** [Heading Block](../examples/heading.md) — roughly the smallest custom block there is: one field, one annotation.

## Describing a block to AI agents

An AI agent [working on the site](../editor-guide/ai-agents.md) learns each block type from the block's own registration, in this order of detail:

- **\`title\`** and **\`description\`** — what the block is, as the chooser shows it.
- **The schema** — each field's `title` and `description`, which fields are required, and the block's variations.
- **\`guidance\`** — how to use it: when it suits, what each variation is for, how much to put in it. Plain text, written for someone who has never seen the site.
- **\`examples\`** — the block filled in, as stored blocks, each with a `title`. An agent reads them in its own format, and can ask to see each one rendered by your front end.
- **A page that uses it** — the agent is also shown a real block of that type from the site, when one exists.

Guidance and examples matter most for a block whose purpose isn't obvious from its fields, or one with variations that look alike. A site can't be relied on to already hold an example of every block, so declare them with the block:

### Javascript

```javascript
callout: {
    title: 'Callout',
    group: 'common',
    guidance: 'For an aside, a gotcha or a warning inside a page, set apart from the text around it. '
        + 'The level (its variation) says how much it matters: note for background, tip for a helpful aside, '
        + 'warning for something that can bite, important for a must-know. Keep the body short.',
    examples: [
        {
            title: 'A tip',
            block: {
                '@type': 'callout', variation: 'tip',
                blocks: { 'tip-text': { '@type': 'slate', value: [{ type: 'p', children: [{ text: 'Save often.' }] }] } },
                blocks_layout: { items: ['tip-text'] },
            },
        },
    ],
},
```

Both must be plain data (strings, numbers, lists and objects), since they travel to the agent as they are.

## Inline-editable fields: annotation and schema must agree

A field is inline-editable only when BOTH halves are in place. They are easy to get out of step, because each half looks fine on its own.

**1. Your markup renders something to click**, annotated with the field name:

### Html

```html
<h3 data-edit-text="title">Sydney Opera House</h3>
```

An *empty* optional field renders nothing: no data, no element, in edit mode as in view. To let the author fill it on the canvas, mark it `optionalOnCanvas: true` in the schema; the editor's eye button then hands your renderer a placeholder value, and your own guard draws the element. See [Optional fields: empty means absent](./visual-editing.md#optional-fields-empty-means-absent).

Text with no box on screen is not inline-editable at all: a `.sr-only` element is clipped to 1×1, so there is nothing to put a cursor in. Leave it unannotated and let the sidebar edit it.

**2. Your schema declares that field as text.** The bridge will not make a field editable unless its schema says it is one:

### Javascript

```javascript
properties: {
    title:       { title: 'Title', type: 'string' },
    description: { title: 'Description', type: 'string', widget: 'textarea' },
    body:        { title: 'Body', widget: 'slate' },
}
```

`type` is the DATA type (`string`, `array`, `object`, `boolean`) and `widget` is the editor. Do not put a widget name in `type` — `{ type: 'textarea' }` is not a textarea field, and the bridge will silently refuse to make it editable, with no error and no clue in the DOM. Either declare both (`type: 'string', widget: 'textarea'`) or the widget alone.

`block-sanity` checks both halves: every schema text field visible on screen has to be annotated, and every annotated field has to become editable and take the caret when clicked.

It asks the same question of the fields that never reach the canvas. A sidebar OPTION — one offering a choice, so `choices` / a `Choice` factory / a boolean — has no annotation to look for, so it proves itself by being SET in at least one of your content examples. An option no example sets is reported by name: nothing renders it, so nothing can tell you it has stopped working, and no doc page shows an author what it does. Set it somewhere — a content fixture is enough, it does not have to be a page you ship — or drop the option.

## Widgets Inka registers

A schema names a widget by string, so anything in `config.widgets.widget` is available — Volto's own included (`select_querystring_field`, `query_sort_on`, `object_browser`, …). These are the ones Inka adds:

<block is="slateTable" table.fixed table.celled>

| widget | picks | documented |
| --- | --- | --- |
| `blockTypeSelect` | which block type a container's item is | [container blocks](./container-blocks.md#recipe-options) |
| `schemaFieldSelect` | a field of a CONTENT TYPE, from `/@types` | [listings](./listings.md) |
| `vocabularySelect` | WHICH vocabulary (not a term from one) | below |
| `blockPicker` | a block, storing a named field value from it | below |
| `querystringSelect` | catalog indexes, one or several | below |
| `field_mapping` | how one block's fields map onto another's | [fieldMappings](#block-conversion-and-fieldmappings) |

</block>

Three more are swapped in rather than named: `url`, `blocks_layout` and `object_list` replace Volto's own so the bridge can handle them.

Reach for a Volto widget first where one fits; each section below says when it does.

## Picking a vocabulary (`vocabularySelect`)

A field can reference a vocabulary — "suggest this answer from the site's keywords", "offer these states". Volto has widgets for picking a **term from** a vocabulary; it has none for picking **which vocabulary**, and the reason is structural rather than an oversight:

- Vocabularies are named utilities, and `GET /@vocabularies` lists them all.
- But it answers `{"@id", "title"}` per item, while Volto's vocabulary reducer reads `{token, title}` — so a built-in select aimed at the listing shows every name and stores `undefined`.

`vocabularySelect` reads the listing itself and keeps the **name** (the last segment of `@id`), which is what every consumer accepts — `@vocabularies/<name>`, Volto's `getVocabulary`, a schema's `vocabulary: { "@id": … }`.

### Js

```js
suggest_from: {
  title: 'Suggest from',
  widget: 'vocabularySelect',
  // Optional: only offer vocabularies whose NAME matches this expression.
  vocabularyFilter: 'Keywords|Subject',
}
```

The stored value is a name (`plone.app.vocabularies.Keywords`), not a URL, so content does not carry one environment's origin.

### What it deliberately does not offer

**Catalog queries.** A query is not a list of terms. "Content matching these criteria" belongs to a listing's `querystring`, which has its own widget.

**Field-bound sources.** In `zope.schema` a vocabulary *is* a source, and `@sources/<field>` will even enumerate one when it is `IIterableSource` — the same serializer answers both. But a source has no name to store: it is identified by a field on an object (`field.bind(context).source`), so nothing registers it and nothing can list it. `@sources` and `@querysources` also require the `plone.restapi.vocabularies` permission (Manager / Site Administrator), while `@vocabularies` is `zope2.View` — so an anonymous visitor filling in a form can read a vocabulary and can never read a source.

### Searching a vocabulary

`@vocabularies/<name>` supports `?title=` (a case-insensitive substring filter, applied server-side) and `b_start` / `b_size` batching. A type-ahead should send `?title=` per keystroke rather than fetch every term — a long vocabulary is exactly the case where a list is the wrong control.

## Link fields: one reference, or a list where the field holds several

A link field is `widget: "object_browser"` with `mode: "link"`; add `allowExternals: true` when an address outside the site is allowed too.

**What it stores follows `mode`, because `mode` is what decides how many the author can pick.** `mode: "link"` and `mode: "image"` are single pickers, so they store **one** reference: `{ "@id": "/about" }`, whether the link is to a page on the site or an external URL — an address typed in is stored as `{ "@id": "https://example.com", "title": "example.com" }`. `mode: "multiple"` (the widget's own default) is the multi picker, so it stores a **list** of them. A field can also say so outright with `return: "single"` or `return: "multiple"`, which the widget already reads.

A link picked from the site may carry its summary as well (`title`, `@type`, …). Unset, `null`, or an empty list means no link, and a plain string is never written.

Reading: take the references and use the first, rather than indexing into a shape you have assumed. `linkRefs` (`@volto-hydra/helpers/mappingConversions.js`) does that for all of them.

> **Content written before this** holds a list of one on single-picker fields — that was the shape Inka required of every link field, before it was noticed that the list is the picker's own *selection* list rather than how a reference is encoded. Both are read, and a one-item list on a single picker is still accepted, so nothing has to be migrated to keep editing. A list of *several* on a single picker is refused: the widget cannot produce one.

The `url` widget is deprecated: declare a link as above instead.

Read the address from the first entry:

### Javascript

```javascript
import { linkRefs } from '@volto-hydra/helpers/mappingConversions.js';

const href = linkRefs(block.href)[0]?.['@id'] ?? null;

// Or without the helper — read either shape, rather than the one you assumed:
const first = Array.isArray(block.href) ? block.href[0] : block.href;
const sameHref = first?.['@id'] ?? null;
```

The editor writes the field's own shape everywhere: the sidebar's link widget, an inline link edit, and a block conversion that maps a field onto a link. Anything that names no reference is refused by the editor's save and by the content check, so content from somewhere else (an import, a conversion script) has to name references first. A field meant to hold a plain URL string is a plain string field, not a link field.

A block *conversion* follows the same rule, and the TYPE carries the multiplicity so that a renderer with no schema to ask still knows which: `link` gives one reference, `links` gives the list, and `image_link` gives one image reference. Which type a field takes is derived from its picker's `mode` (`widgetToTargetType`), since that is what decides how many the author can pick.

## Image fields: one reference, with its scales inside

An image field is `widget: "image"`. Whatever the field is called, it stores **one** reference to the image, with the image's scales inside it: `{ "@id": "/images/beach", "image_field": "image", "image_scales": { "image": [ … ] } }`.

Plone resolves the `@id` and puts the image's current `image_scales` inside that object each time the page is read, so a frontend builds its `srcset` from the value alone. A field can ask for another shape with `return`: `"multiple"` for a list of them, or `"string"` for a bare address with `image_field` and `image_scales` beside it on the block.

Don't name a block `image` if its `url` holds an image as an object. Plone runs an extra save step on every block of that type which needs `url` to be a plain string, and the save fails on anything else. Inka's own image block is called `picture` for that reason, and block sanity reports an `image` block whose `url` doesn't declare `return: "string"`.

Still a list, and knowingly so: blockmd's `link` PART (`${a/link}` in a prototype) writes `[{ "@id": url }]`. A prototype and a conversion can therefore disagree on the same field until the two are brought together — which waits on the example renderers and the block-sanity shape check, both of which read the list today.

## Picking a block, and a value from it (`blockPicker`)

A field that names **another block** — "show this question when THAT one is answered" — should offer a menu, not ask for a uid. `blockPicker` reads `blockPathMap`, the same container/region map the editor uses, and stores a **field of the block chosen**.

### Js

```js
show_when_when: {
  title: 'Show when',
  widget: 'blockPicker',
  scope: 'siblings',      // 'siblings' (default) | '..' (parent's siblings) | '<region>'
  direction: 'before',    // only blocks earlier than this one
  blockTypes: ['text', 'select', 'single_choice'],
  valueField: 'field_id', // what to STORE (default: the block's own id)
  labelField: 'label',    // what to SHOW  (optional — see below)
}
```

`valueField` is the part worth understanding. A rule is evaluated against the value a field submits — a form question's `field_id` — so storing the block's uid would produce a rule that reads correctly in the sidebar and never matches anything. Name the field the consumer actually resolves.

`direction: 'before'` is what keeps skip logic honest: a question cannot depend on an answer given after it, and the first question has nothing to depend on at all (the menu is then empty rather than wrong).

### What a candidate reads as

`labelField` only nominates where THIS kind of block keeps its name. Without it, a block is named by the shared `blockDisplayTitle` — `title`, then `label`, then the block's own rich text read live, then the block type's configured title, then the raw type.

The rich text is read as it is now (`slateNodesText`), never from a copy stored on save, so a heading renamed on the canvas is named by its new words straight away.

That is the same function the sidebar's child list uses, deliberately: a question that reads "Your name" in one list and "Text" in another is confusing in a way nobody reports. Set `labelField` when a block's name lives somewhere the chain would not look — a form question's `label` beats the words of its description.

### Not the same as `schemaFieldSelect`

<block is="slateTable" table.fixed table.celled>

|  | `schemaFieldSelect` | `blockPicker` |
| --- | --- | --- |
| choices | the CONTENT TYPE's schema fields, from `/@types` | blocks on the page, from `blockPathMap` |
| scope | the whole type | relative — siblings, `..`, a named region |
| stores | the field name | any field of the chosen block |

</block>

They share only their tail (build choices, hand them to the select). One asks the backend what a content type looks like; the other walks the block tree in the editor.

## Picking a catalog index (`querystringSelect`)

A field that names a catalog index — what a listing sorts on, what a facet filters by — should offer the site's indexes, not a text box. A typo in a text box produces a sort option that appears in the menu and silently sorts nothing.

One widget covers both shapes: `multiple: false` (the default) stores one index name, `multiple: true` stores a chosen subset in the author's order.

`indexes: "sortable"` (also the default) offers only what the catalog can sort on. That list is worth taking as given rather than deriving: index type sets the floor — a KeywordIndex like `Subject` is multi-valued and has no single key to sort by, a ZCTextIndex is ranked text — but Plone layers judgment on top. In its registry `portal_type` and `review_state` are both `FieldIndex`, and only `review_state` is flagged sortable. Filtering an index list by type would offer things Plone deliberately does not.

**Volto's own widgets, for comparison.** Both are registered and pass straight through an Inka schema:

<block is="slateTable" table.fixed table.celled>

| widget | for |
| --- | --- |
| [\`query_sort_on\`](https://github.com/plone/volto/blob/main/packages/volto/src/components/manage/Widgets/QuerySortOnWidget.jsx) | ONE index to sort by — a menu grouped by the registry's `group` |
| `select_querystring_field` | ONE index to query on (what the facet examples use) |

</block>

Prefer `query_sort_on` for a single sort field in a schema that also carries a `querystring` field, where its grouped menu is nicer and the data is already loaded. Prefer this widget otherwise, and for every `multiple` case.

The reason for "already loaded": `query_sort_on` reads `state.querystring.sortable_indexes` but never dispatches `getQuerystring()` — in Volto's listing sidebar the `QueryWidget` beside it does the asking. Alone in a hydra schema it renders an empty menu with no error. This widget asks for itself.

Volto has no declarative answer at all for the `multiple` case: its search block builds that field imperatively in `SearchBlockEdit`, which writes `sortOnOptions.items.choices` before rendering — a route a JSON schema cannot take.

### Json

```json
"sortOnOptions": {
  "title": "Sort-by options",
  "type": "array",
  "widget": "querystringSelect",
  "indexes": "sortable",
  "multiple": true
}
```

<block is="slateTable" table.fixed table.celled>

| option | meaning |
| --- | --- |
| `indexes` | `"sortable"` (default) offers only what the catalog can sort on; `"all"` offers every queryable index |
| `multiple` | `true` stores an array — a chosen subset, in the author's order, which is what a "sort by" menu is |
| `emptyLabel` | wording of the "none" entry in single mode (default `— no sorting —`). Single mode needs one: no sorting is a real answer, usually the default. Ignored when `multiple`, where an empty list says it already |

</block>

The stored value is the index NAME (`effective`, `sortable_title`), because that is what a query is built from; the title is only what the author reads.

`@querystring` is loaded once for the whole editor, so the widget asks for it only if nothing else has, and shows an empty menu — not a crash — while it is still in flight.

## Schema Enhancers

Schema enhancers modify block schemas dynamically:

### Javascript

```javascript
const bridge = initBridge({
    blocks: {
        myBlock: {
            blockSchema: {
                properties: {
                    mode: {
                        title: 'Mode', widget: 'select',
                        choices: [['simple', 'Simple'], ['advanced', 'Advanced']],
                    },
                    advancedOptions: { title: 'Advanced Options', type: 'string' },
                },
            },
            schemaEnhancer: {
                fieldRules: {
                    advancedOptions: { when: { mode: 'advanced' }, else: false },
                },
            },
        },
    },
});
```

`fieldRules` goes on the **`schemaEnhancer`**, as above — never inside `blockSchema`. Nothing reads a schema's own `fieldRules` key, so rules written there are dead, and they look right sitting next to `properties` and `required`. A real site lost its button's mode-dependent fields this way: the search fields showed in link mode and the link field in search mode, with the rules that say otherwise in the config the whole time. Hydra now warns on INIT naming the block and the schema it found them in.

**\`fieldRules\`** — add, remove, or conditionally modify field definitions. The value for each rule key can be:

- `false` — always hide the field
- `{ set: { title: '...', widget: '...' } }` — always add or replace the field definition
- `{ when: { fieldName: value }, else: false }` — show only when condition met
- `{ when: { fieldName: { gte: 2 } }, set: { ... } }` — conditional definition override
- `[rule, rule, ...]` — switch: first matching rule wins. A bare `false` in the array is a catch-all hide: `[{ when: A }, { when: B }, false]` shows on A or B, hides otherwise.
- `'parent.child': false` — hide a field inside a widget's inner schema
- `{ when: { ... }, error: 'message' }` — mark the field invalid when the condition holds

Condition operators: `is`, `isNot`, `isSet`, `isNotSet`, `oneOf`, `notOneOf`, `contains`, `notContains`, `containsAny`, `notContainsAny`, `containsAll`, `notContainsAll`, `regex`, `notRegex`, `gt`, `gte`, `lt`, `lte`, `firstOf`. A bare value (`{ mode: 'advanced' }`) is shorthand for `is`. An operand may be a literal or `{ field: '<path>' }` — see [compare against another field](#compare-against-another-field).

Each operator is driven by the field's **declared type**, never the value shape. A field reduces to one of four **surfaces**, and an operator used off its surface raises an error (a mis-authored rule fails loudly rather than silently mismatching):

<block is="slateTable" table.fixed table.celled>

| surface | fields | operators |
| --- | --- | --- |
| **string** | text, textarea, url, Choice, **slate** (its plaintext) | `is`/`isNot`, `isSet`, `oneOf`/`notOneOf`, `contains`/`notContains` = **substring**, `regex`/`notRegex` |
| **number** | integer, float, number, `<field>@chars` / `<field>@words` (its text's [length](#how-long-the-text-is)) | `is`/`isNot`, `oneOf`, `isSet`, `gt`/`gte`/`lt`/`lte` = compare |
| **boolean** | boolean | `is`/`isNot`, `isSet` |
| **array** | multiselect (its values), **region** (its child block **types**) | `isSet`, `is`/`isNot` = **set-equality**, `contains`/`notContains` = membership, `containsAny`/`containsAll` (+inverses), `gt`/`gte`/`lt`/`lte` = **count** |

</block>

`oneOf` (scalar value ∈ set) and `containsAny` (array shares any with a set) differ only on the field side — `oneOf` is for a single-valued field, `containsAny` for a multiselect; `oneOf` on an array throws (use `containsAny`).

### `error` — a rule that refuses a value

A rule can raise a validation error instead of showing or hiding something:

### Javascript

```javascript
fieldRules: {
    maxItems: {
        when: { maxItems: { isSet: true, lt: { field: 'minItems' } } },
        error: 'The maximum is below the minimum.',
    },
},
```

The message lands on the field, and everything an author sees is Volto's own: the widget goes red, the form shows its error summary, and **the save is blocked** (`Form.onSubmit` validates every block against its enhanced schema and refuses to submit while any block has errors).

This holds for a rule on a **region** too — one counting its children, say "at least two" (`items: { when: { items: { lt: 2 } }, error: '…' }`): the region's children live in `blocks_layout`, not on the field Volto validates, so hydra's own block validation adds the error there and the save is blocked the same way. A region has no widget to turn red, so its error is shown at the top of the block's settings, beside any warnings, as soon as the rule holds, and the refused save's toast names it.

An `error` composes with a `set` in the same rule — the field can be re-titled *and* marked — and it is skipped entirely when the rule's `when` does not match, so a form that has not been filled in yet is not scolded for it.

**Write a cross-field rule on the field that should show the error.** There is no block-level address, and adding one would do less: an error keyed to a field is the only shape Volto acts on, so a block-level error would show a banner and let the save through. If a constraint genuinely belongs to no single field, list the same rule under each field it concerns.

### `warning` — a rule that says something rather than refusing it

Not every constraint should stop a save:

### Javascript

```javascript
fieldRules: {
    image: {
        when: { image: { regex: '\\.png$' } },
        warning: 'A pictogram should be an SVG drawn to the 48×48 grid.',
    },
},
```

An `error` is **refused** — a registered validator turns it into a form error and `Form.onSubmit` will not submit. A `warning` is **said**: it is deliberately not a validator, so nothing blocks. The sidebar shows it beside the field, and the page saves.

A warning can point to the guidance it comes from with a markdown link in its message — see [Links in advice](#links-in-advice).

Use a warning when the value may well be right and the author should simply know: artwork a little off the 48×48 grid is still the right artwork, and refusing to save over it would be hostile. Use an error when the value cannot work at all — a raster where the design system inlines an SVG.

Both actions compose with `set`, and both work in a switch (`[rule, rule, …]`), where the first matching entry wins — so a rule can refuse one case and merely advise on another.

### What an agent is told about the rules

An author meets a rule through the editor: the field appears, the widget goes red, the advice shows beside it. An agent has none of that, and it cannot read the config either, so `describe_block` states the part of the rules that the schema alone cannot show.

The schema an agent reads is resolved **once, against no data**, so an unconditional rule is already in it: a field hidden by `false` is absent, and a bare `set` is part of the definition. Those are not repeated. What is reported is everything conditional, keyed exactly as the rule was declared (a dotted path stays a dotted path):

### Json

```json
"fieldRules": {
    "advancedOptions": { "shownWhen": [{ "mode": "advanced" }] },
    "maxItems": { "errors": [{ "when": { "maxItems": { "lt": 1 } }, "message": "Too few." }] },
    "image": { "warnings": [{ "when": { "image": { "regex": "\\.png$" } }, "message": "Prefer an SVG." }] }
}
```

- **`shownWhen`** — the conditions under which the field is there at all, any one of them being enough (a switch takes the first that matches). Without this an agent cannot know the field exists: resolved against no data, a conditionally shown field is simply missing from the schema.
- **`errors`** — the save is **refused** while one of these holds.
- **`warnings`** — said, not refused: the page still saves.

A conditional `set` on its own is not reported. It re-titles or re-widgets a field that is there either way, which changes nothing about what an agent may write.

### Links in advice

A block's `description` and a rule's `warning` are plain strings that may contain markdown links, `[text](url)`. The sidebar draws each as a link that opens in a new tab, so the author does not leave the edit:

### Javascript

```javascript
warning: 'Link text should say where it goes. [Writing links](https://example.com/guidance/links)',
```

Nothing else in the string is markup. Only `http(s):`, `mailto:` and relative URLs become links. A tooltip (the BlockChooser's) cannot hold a link, so it shows the link's words without the URL, and the content validator reports the string as written.

### Compare against another field

Any operand may name a field instead of a literal, written `{ field: '...' }`:

### Javascript

```javascript
{ when: { maxItems: { lt: { field: 'minItems' } } } }        // this block
{ when: { b_size:   { gt: { field: '../pageSize' } } } }     // parent's field
```

The reference goes through the same path grammar as a `when` key, so `../` steps work in an operand exactly as they do in a key.

### Reading into a value, and arithmetic

A `when` path may continue INTO the field's value, and an operand may do basic arithmetic:

### Javascript

```javascript
fieldRules: {
    image: [
        {
            when: { 'image_scales.image.0.content-type': { isNot: 'image/svg+xml' } },
            error: 'A pictogram must be an SVG: it is inlined and takes its colour from the page.',
        },
        {
            when: {
                'image_scales.image.0.width': {
                    gt: { field: 'image_scales.image.0.height', times: 1.1 },
                },
            },
            warning: 'A pictogram is drawn square, on a 48×48 grid.',
        },
    ],
},
```

Some of what a rule needs to ask about is not a field at all. Volto stores an image's mime type and dimensions ALONGSIDE the reference, in `image_scales`, so "is this an SVG" and "is it square" are answerable from data the block already carries — no fetching, no extra state.

- **A sub-path's surface comes from the VALUE**, because no schema describes `image_scales.image.0.width`. This is the one place the rule engine reads a value's shape, and only because a declared type does not exist to consult.
- **A sub-path that leads nowhere is UNSET**: every comparison is false, and only `isSet`/`isNotSet` answer. A rule must not fire on a block whose image has not been chosen yet.
- **\`times\` and \`plus\`** apply to a field reference, so a comparison can carry a tolerance — "square, within a tenth" rather than exactly equal, which no real measurement is.

Two things to know:

- **Surfaces still apply.** A reference does not smuggle a value past the operator table — `lt` on a `string` surface throws whether the operand is a literal or a field. Comparing two date strings is therefore not expressible; that needs a date surface, which is a separate question from where the operand comes from.
- **An empty reference makes the condition false.** If the named field holds nothing there is no value to compare against, and reading that as "no constraint" would fire the rule on every form where the other field has not been filled in yet.

Two extras drive **position-** and **type-**&#x61;ware rules:

- The virtual field **\`@index\`** reads a block's ordinal position within its parent `object_list` region (a `number` surface) — `{ '@index': { lt: 1 } }` means "first in my region", and `../@index` is the parent block's index. Distinct from a region's `count` (which counts children).
- A rule whose **\`set\` is a block-type NAME** (a string) rather than a field definition is a **\`@type\` rule** — it changes the item's *type* by position, not a field. Declared as `typeRule` on a typed `object_list`; see [\`typeRule\` — position picks a typed item's \`@type\`](#typerule-position-picks-a-typed-items-type). The retype is applied by CONVERSION (a schema enhancer can't rewrite stored `@type`), which brings up the confirm described under [Drag / paste via conversion](#drag-and-paste-via-conversion).

### Javascript

```javascript
schemaEnhancer: {
    fieldRules: {
        // multiselect `elements: ['image','date','tag']` — reveal each option's field
        date: { when: { elements: { contains: 'date' } }, else: false },
        media: { when: { elements: { containsAny: ['image', 'video'] } }, else: false },
        layout: { when: { elements: { containsAll: ['image', 'date'] } }, else: false },
        // scalar Choice
        invert: { when: { colour: { oneOf: ['brand-dark', 'black'] } }, else: false },
        // text: substring / pattern
        cta: { when: { title: { contains: 'Sale' } }, else: false },
        year: { when: { title: { regex: { pattern: '\\b20\\d\\d\\b', flags: 'i' } } }, else: false },
    },
}
```

For a **region** (an `object_list` field, or a single `blocks_layout` region named by its region key), the array surface is its **child block types**, and the numeric operators **count** that region's children — only its own, never a cross-region total:

### Javascript

```javascript
schemaEnhancer: {
    fieldRules: {
        // reveal a caption field only when the `body` region has an image block
        caption: { when: { body: { contains: 'image' } }, else: false },
        // offer "columns layout" only once the `columns` region has ≥2 blocks
        columnsLayout: { when: { columns: { gte: 2 } }, else: false },
        // "carousel options" only when the `slides` object_list has >1 item
        carouselOptions: { when: { slides: { gt: 1 } }, else: false },
    },
}
```

To condition on a block's **position** rather than a field value, use the virtual field **\`@index\`** — a block's ordinal index within its parent `object_list` region (a `number` surface). It composes with the block-step grammar, so `../@index` is the parent block's index. Unlike the region's numeric ops (which *count* children), `@index` is *where this block sits*:

### Javascript

```javascript
schemaEnhancer: {
    fieldRules: {
        // a table cell's blocks region: cap at one block when this cell is in the
        // first row (a header row) — `../@index` is the cell's ROW index
        blocks: [
            { when: { '../../headerMode': { oneOf: ['row', 'both'] }, '../@index': { lt: 1 } }, set: { maxLength: 1 } },
            { when: { '../../headerMode': { oneOf: ['col', 'both'] }, '@index':    { lt: 1 } }, set: { maxLength: 1 } },
        ],
    },
}
```

A block that isn't an `object_list` item yields an unset `@index`, so comparisons are simply false (never an error). `lt: 1` is "first"; `lt: 2` is "first two", etc.

Field paths: `../field` for the parent block's field (and `@index` / `../@index` for position), `/field` for a page metadata field.

### Reading order and text structure

A rule can also ask what a block's **text** is made of, and what comes **before or after it** on the page. These virtual fields are lists (an `array` surface), so `contains`, `containsAny` and the counts work on them:

- **`<field>@styles`** — the element types in a slate field, in document order: a paragraph with bold text in it is `['p', 'strong']`.
- **`@stylesBefore`** / **`@stylesAfter`** — the element types of all text before / after this block, **nearest first**.
- **`@typesBefore`** / **`@typesAfter`** — the block types before / after this block, nearest first.

Before and after follow the page's **reading order**: regions in the order the parent's data lists them, each region's blocks in order, and a container before the blocks inside it — across every region and container on the page, not just this block's siblings.

**`firstOf: [types]`** narrows a list to its first item that is in the set, and the other operators then apply to that one item; when no item is in the set it is unset, so only `isSet` / `isNotSet` can match. "The nearest heading before me" is `{ '@stylesBefore': { firstOf: ['h2', 'h3', 'h4'] } }`.

### Javascript

```javascript
schemaEnhancer: {
    fieldRules: {
        value: [
            // A level-3 heading needs a level-2 heading somewhere above it.
            { when: { 'value@styles': { contains: 'h3' },
                      '@stylesBefore': { firstOf: ['h2', 'h3', 'h4'], isSet: false } },
              warning: 'A Heading 3 needs a Heading 2 above it.' },
            // A level-4 heading must not come straight after a level-2 one.
            { when: { 'value@styles': { contains: 'h4' },
                      '@stylesBefore': { firstOf: ['h2', 'h3', 'h4'], oneOf: ['h2'] } },
              warning: 'A Heading 4 needs a Heading 3 above it.' },
        ],
    },
}
```

Block types work the same way — a button that opens the page, an image with a caption block after it:

### Javascript

```javascript
fieldRules: {
    href: { when: { '@typesBefore': { isSet: false } },
            warning: 'A button is rarely the first thing on a page.' },
}
```

Without a block path map and the page's data (the generic schema pass), these fields are unset.

### How long the text is

Two more virtual fields measure a field's text, as a `number` surface, so `gt`, `gte`, `lt` and `lte` work on them:

- **`<field>@chars`** — its text's length in characters.
- **`<field>@words`** — its length in words.

A text, textarea or slate field is measured whole: a textarea's line breaks count, and slate's paragraphs are a space apart. A **region** — a `blocks_layout` or an `object_list` — is measured as the text of everything in it, at any depth, a space between blocks. That text is a block's text as search reads it (see [Search text](#search-text)): the fields a person writes, so an image's URL or a token field is not counted, nor is text a locked template block owns. An empty field or region is `0`. A region needs the block path map to find what is in it, so in the generic schema pass its length is unset and no comparison holds.

Use it for advice on length — a design system's "keep it under 170 characters" — on a field or on a whole region:

### Javascript

```javascript
fieldRules: {
    heading: { when: { 'heading@chars': { gt: 50 } },
               warning: 'A heading should be short: 50 characters at most.' },
    // A region of paragraphs, counted together.
    intro: { when: { 'intro@chars': { gt: 170 } },
             warning: 'An intro should be short: 170 characters at most in total.' },
}
```

**Worked examples:** two blocks in the reference carry rules for their own reasons — the [Teaser Block](../examples/teaser.md) has nothing to ask for while it borrows the linked page's wording (`overwrite` off), and the [Image Block](../examples/image-block.md) offers no size for a full-width image, written as a list of rules with a bare `false` as the catch-all.

## Block conversion and fieldMappings

`fieldMappings` (plural) on a block config defines how fields map between block types (and from linked content). This enables:

- **"Convert to..." UI action** — editors can convert a block to another type (e.g. teaser → image).
- **Listing item types** — query results are mapped to item blocks via `@default` (see [Listings](./listings.md)).
- **Synchronised container children** — a parent controls child type, all children convert together (see [Container Blocks › Synchronised Block Types](./container-blocks.md#synchronised-block-types-in-a-container)).
- **Drag / paste via conversion** — a block can be dropped or pasted into a container that only accepts a *convertible* type; it's converted on drop (see below).
- **Copy from a linked target** — a block pulls fields from the content item its link field points at, with a per-field linked/custom toggle (see [\`@target\`](#copy-from-a-linked-content-item-target)).

Each key in `fieldMappings` is either a **specific block type name**, **\`@default\`**, or **\`@target\`**.

**Worked example:** [Teaser Block](../examples/teaser.md) — `@default` mappings, so a converted or dragged block keeps its title, description and image.

### `@default` — the canonical content shape

`@default` is a virtual type representing a linked content item's fields — what a catalog **search** returns: `getURL` (its address), `title`, `description`, `image`, `Subject` (tags), `created`/`effective` dates, and so on. A block with `fieldMappings['@default']` is saying "I can be populated from a content item." The keys are these catalog field names — not this block's own field names (e.g. `label`, `field`, `required` are not content metadata and are invalid).

Inka knows the catalog fields every Plone site has: `getURL`, `title`, `description`, `image`, `hasPreviewImage`, `Subject`, `created`, `modified`, `effective`, `expires`, `start` and `end`. It can't know your site's own: a site adds metadata columns (a file's type, a page count). Declare those where your mapping widget offers its sources, in its `sourceFields`, with the type of value they hold; a `@default` key may then name them, and that type decides how they convert:

### Js

```js
fieldMapping: {
  widget: 'field_mapping',
  sourceFields: {
    getURL: { title: 'Address', type: 'string' },
    title: { title: 'Title', type: 'string' },
    mime_type: { title: 'File type', type: 'string' },   // the site's own column
  },
},
```

A `@default` key that is neither stops the editor loading, naming it.

The address is `getURL`, not `@id`, though a result carries it as `@id`: Plone reads every `@id` in a block's stored data as a link, and a listing stores its mapping, so a mapping keyed `@id` couldn't be saved. A config that still maps from `@id` stops the editor loading, naming the entry; a stored mapping keyed `@id` makes the listing throw.

### Explicit type-to-type mappings

Use these when blocks share fields that aren't part of the `@default` set — for example, facet types sharing `{ title, field, hidden }` or form field types sharing `{ label, description, required }`.

### Javascript

```javascript
// Content item types: use @default (canonical fields) + explicit cross-mappings
teaser: {
    fieldMappings: {
        '@default': { getURL: 'href', 'title': 'title', 'image': 'preview_image' },
        picture: { 'href': 'href', 'alt': 'title', 'url': 'preview_image' },
    },
},
picture: {
    fieldMappings: {
        '@default': { getURL: 'href', 'title': 'alt', 'image': 'url' },
        teaser: { 'href': 'href', 'title': 'alt', 'preview_image': 'url' },
    },
},

// Non-content types: use explicit hub-type mappings (NOT @default).
// All facet types map through checkboxFacet as a hub:
selectFacet:  { fieldMappings: { checkboxFacet: { title: 'title', field: 'field' } } },
checkboxFacet: { fieldMappings: { selectFacet: { /* ... */ }, daterangeFacet: { /* ... */ } } },
```

### Copy from a linked content item: `@target`

`@target` maps a **linked** content item's attributes onto this block's own fields — the generic version of the Volto teaser's "copy from target" button. It maps *source content attributes* (`title`, `description`, `image`, …) to *this block's fields*.

The item is whichever the block's **source link field** points at, and that field is **declared, never guessed**: `'@source': 'href'` in an explicit `@target`, or — for a `@default` mapping — the field the target's `getURL` is mapped to, which already says where the link lands. Only a mapping pulls, so a block with none has no source to declare (a video's address and poster image are both links, and neither is pulled from). A block that maps fields, has several link fields and declares none of them is an error: picking the first one in schema order is not a rule, and in a real site config it picked a hero's *video file* over its button link, and a button's `url: 'Link (legacy)'` over the `href` the author picks with.

### Javascript

```javascript
button: {
    // The Label (title) syncs from the linked item's title.
    fieldMappings: {
        '@target': {
            title: 'title',
            description: 'description',
            // image: the conversion is derived from the destination field's
            // widget, so the value is assembled into the shape it expects.
            image: 'preview_image',
        },
    },
},
```

It is **available by default** for a block with a link field and a `fieldMappings['@default']`: the `@default` mapping doubles as the `@target` one (`getURL` aside, since that is the link itself). Declare `@target` to map differently; either way there is no per-block enhancer wiring. Each mapped field then shows a small **🔗 pull from linked** toggle in the sidebar (only when a target is selected).

**A block SAYS which of its fields a link owns, in `_pullFrom`:**

### Javascript

```javascript
{
    "@type": "teaser",
    "href": [{ "@id": "/about", "title": "About us" }],
    "title": "Design",
    "_pullFrom": { "href": ["description"] }
}
```

read as "pull `description` from `href`". So `description` tracks the linked item and `title` is this block's own, whoever wrote it.

- **Owned by the link** (toggle ticked) — listed in `_pullFrom`. Filled from the target's snapshot when the page opens for editing and re-pulled when the link changes, so it mirrors the linked content.
- **The author's** (toggle unticked) — everything else, *including a block that says nothing at all*. Editing an owned field claims it: the field drops out of the list, keeping what you typed. Unticking the toggle does the same without changing the value; re-ticking hands it back and re-pulls.

**Nothing is pulled unless the block says so.** The record used to be the inverse — `_customFields` listed the exceptions, so a field absent from it was pulled — and absence is what every writer that is not the editor's own form produces. `plone.exportimport`, the restapi and `edit_blocks` over MCP all write a title and no record, so an authored title was replaced by the linked item's on the next page open ([inka#595](https://github.com/Inkaengine/inka/issues/595)). The editor can carry meaning in code and in a sidebar label; an agent has neither channel, so what decides whether an author's words survive is a value on the block.

Two consequences worth knowing:

- **An empty list is not absence.** `{"href": []}` means "the source is `href` and it owns nothing" — the state after unticking every toggle — and it is what lets the sidebar still offer re-linking. Absence means nobody has decided yet, and *picking a link* decides: a fresh pick hands the link the mapped fields that are still **empty**, so it never overwrites words already written (Volto's own guard on its teaser, kept).
- **A block-type conversion drops the record.** It names the source type's field names, which mean nothing on the destination, and the fields the conversion just filled are the author's.
- **There is one source per block, and it is the mapping's.** Nothing can choose another: the toggle is per *destination* field, and every path asks the mapping. The record is keyed by link field so it says which link it means, but a key naming a different link is bad data rather than a second source, and it raises an error instead of pulling from a link nobody mapped.

An agent sees this too: `describe_block` marks each owned field with `pullsFrom: '<link field>'`, so a field whose value a link can replace says so without reading any code, and `_pullFrom` is a list of strings an agent can edit directly.

#### Upgrading from `_customFields`

A block that relied on the old default — mapped fields with no record, mirroring the link — **stops mirroring**. Its stored values stay exactly as they are; nothing is lost, and nothing is overwritten. To hand a field back to the link, re-tick its toggle, or list it under the source link in `_pullFrom`.

An old `_customFields` array is simply ignored. It was already the state "these are the author's", and that is now what every unlisted field means, so a block carrying one behaves the same with or without it.

### Container ⇄ value (region-crossing paths)

A `fieldMappings` value is usually a sibling **field name**. It may instead be a **region-crossing path** `<region>/<type|*>/<field>`, which reaches the `<field>` of a container region's children — the one place the path grammar crosses a region boundary. This bridges a **container** block (a region of child blocks) and a **value** block (a scalar field), so a block can convert between the two shapes:

### Javascript

```javascript
tableHeaderCell: {                                   // the value form: one slate
    blockSchema: { properties: { value: { widget: 'slate' } } },
    // Declared ONCE on the value block; works both directions.
    fieldMappings: { tableCell: { value: 'blocks/slate/value' } },
},
tableCell: {                                         // the container form
    blockSchema: { properties: {
        blocks: { widget: 'object_list', typeField: '@type',
                  allowedBlocks: ['slate', 'picture', 'video'] },
    } },
},
```

- **container → value (collapse)** — gather the region's matching children's

`<field>`; slate values are **merged** into one (lossless), not truncated.

- **value → container (expand)** — wrap the value in **one** child of `<type>` in

the region.

- `<type>` selects a child type; `*` = any child that exposes `<field>` (siblings without it — an `image` for a `value` path — are skipped). A **concrete** type (`blocks/slate/value`) makes expand unambiguous, so use it for a two-way bridge; `*` suits read-only cross-region reads (e.g. a `when` condition).

Non-region scalar fields (`key`, `width`, …) carry over unchanged. This is the `convertValueContainer` helper; DnD/paste and the block chooser reuse it via the same `fieldMappings` graph. See `proposals/container-value-conversion.md`.

#### typeRule: position picks a typed item's type

The bridge converts on demand; a **\`@type\` rule** on a typed `object_list` field decides *when*, by **position**. It is an ordinary `when`-based fieldRule (same grammar — `@index`, `../@index`, `../../<field>`, `oneOf`, `lt`, …) whose `set` is a block-**type name** instead of a field definition:

### Javascript

```javascript
cells: {
    widget: 'object_list', typeField: '@type',
    allowedBlocks: ['tableCell', 'tableHeaderCell'],
    typeRule: [
        // header row OR header column → the value form
        { when: { '../../headerMode': { oneOf: ['row', 'both'] }, '../@index': { lt: 1 } }, set: 'tableHeaderCell' },
        { when: { '../../headerMode': { oneOf: ['col', 'both'] }, '@index': { lt: 1 } },     set: 'tableHeaderCell' },
        { set: 'tableCell' },                                // otherwise the container form
    ],
},
```

The rule is evaluated in the same pass that applies field defaults (run on every edit): each typed item's target `@type` is re-resolved, and when it differs from the stored `@type` the item is **converted in place** via the bridge above. So moving a row to/from row 0 flips its cells between `tableHeaderCell` (a slate `value`) and `tableCell` (a `blocks` container), losslessly — no imperative "re-type the cells" code. Only meaningful on a **typed** object_list (a `typeField` item has an `@type` to rewrite); it settles in one pass (the target type re-resolves to itself once the item is in place).

Each field's value is converted by the [mapping rule](#which-fields-map-onto-which): the conversion the entry names, else the one its destination field's widget calls for, else the one its source needs (a list into text is joined). An attribute of the linked page that isn't a catalog field takes its destination widget's.

The pull is **snapshot-based** — there is no separate live fetch. When you pick or type a link, the url widget stores the target's **full** metadata onto the link field (the object browser already fetches every item with `metadata_fields: '_all'`, and the field's `selectedItemAttrs` keeps the whole canonical set), so the block carries its own source data. Every mapped field then pulls straight from that stored snapshot: **on page open** (all blocks fill at once) and again whenever you change the link.

Only an **internal** link is a pull source. An external URL has no catalog item to search, so a field linked to one can't pull — the toggle is hidden and the field behaves as a plain editable field. (Unfurling external links via OpenGraph is a future enhancement.)

### Conversion graph rules

- Explicit `fieldMappings[typeName]` always creates a conversion edge.
- `@default` only creates edges between types that both have valid `@default` mappings (keys from the catalog fields above). A `@default` key that isn't one stops the editor loading.
- Types without `fieldMappings` never appear in the "Convert to..." menu.
- Transitive conversions use paths through intermediate types (e.g. hero → teaser → image).
- Unmapped fields are kept in the data so converting back restores them.

### Converting outside the editor

A program that makes content without the editor (a site converter, a migration) converts a block the editor's way with `plone-content convert-block --schemas <schemas> --to <type>`: the block as JSON on stdin, the converted block as JSON on stdout. It follows the same conversion graph, so a type the block doesn't convert to is an error, never an empty block of that type. Unlike the editor it keeps only the fields the new type declares: there is no converting back, and the content check refuses a field its block doesn't declare.

### Drag and paste via conversion

The same conversion graph gives drag-and-drop (and paste) more valid destinations: a block can be dropped or pasted into a container whose `allowedBlocks` only admits a type the block can *convert* to.

**Every drop/paste is TRIALLED before it commits.** The candidate result is normalised (the same pass that applies field defaults and evaluates [\`@type\` rules](#typerule-position-picks-a-typed-items-type)), then each block's `@type` is diffed against what was dropped. If **anything** converted — because the dropped block had to convert to fit the container, **or** because a rule re-typed a block by its new position (e.g. a table row moved to row 0 turns its cells into header cells) — a **"Convert blocks?"** confirm lists each `from → to` and waits: **Convert** commits the already-converted result, **Cancel** aborts the whole drop. Nothing converted → it commits silently.

The chooser popup survives only for the genuinely ambiguous case: a single block reachable to *several* target types, where you pick which one (cancelling leaves it untouched). Zero reachable types rejects the drop; multi-block selections are auto-only (every member must reach exactly one type). On mobile, conversion happens via cut → paste (drag/chevron move stays native-only). External-link and other type restrictions are unaffected; only the container's `allowedBlocks` gate is relaxed to "allowed or convertible".

**A pasted image is an `@img` source.** Pasting text that holds an `<img>` makes a block from it the same way: the image is a source of type `@img`, whose fields are its attributes, and it becomes the block that maps from it. Declare that on your image block:

### Js

```js
picture: {
  fieldMappings: {
    '@img': { src: 'url', alt: 'alt' },
  },
},
```

Inka names no block for an image: a frontend with no block mapping from `@img` where the image lands gets none, and one with several leaves the image out rather than guess.

### Which fields map onto which

One rule decides which source can fill which field, and with which conversion (`@volto-hydra/helpers/mappingConversions.js`). The mapping widget offers by it, the editor checks every config mapping against it when it loads, and the content check applies it to every stored listing mapping.

A field's conversion is derived from its widget (`widgetToTargetType`: the one derivation converting a block, pulling from a linked page and storing a listing's mapping all use). Where that wouldn't give what the field holds, the source decides:

<block is="slateTable" table.fixed table.celled>

| Source | Can fill | Conversion |
| --- | --- | --- |
| text (`title`, `description`, a vocabulary column) | a text, textarea or slate field | `string`, `textarea`, `slate` |
| the address (`getURL`) | a link field (`object_browser` link, `url`) | `link` |
| the address | a text or textarea field | `string`, `textarea` |
| an image (`image`) | an image or link field | `image_link` (its scales kept) |
| a date (`created`, `effective`, …) | a date, text or textarea field | `string`, `textarea` |
| a list (`Subject`) | a list field | `array` |
| a list | a text, textarea or slate field (joined) | `string`, `textarea`, `slate` |
| yes/no | a yes/no field | `boolean` |

</block>

Nothing maps onto a choice field (a result's value needn't be one of its tokens), a region, an object or a number. A `url` field holds the object-browser link list, `[{ "@id": url }]`, as the editor's url widget writes it, so it takes `link`; a field meant to hold a plain URL string is a plain string field.

### Mapping value format

A value in a block config's `fieldMappings` is a field name, or `{ field, type }` to name a conversion the field's widget wouldn't call for (a list into text, an image into a link field). It is read with the schema, so the conversion of a plain field name is derived:

### Json

```json
{
    "getURL": "href",
    "title": "title",
    "Subject": { "field": "title", "type": "string" },
    "image": { "field": "url", "type": "image_link" }
}
```

A listing's stored `fieldMapping` is different: it is expanded where there is no schema, so **every entry is `{ field, type }`**, and `expandListingBlocks` refuses one without a type rather than passing its value through. The editor stores every entry that way.

<block is="slateTable" table.fixed table.celled>

| Type | Conversion |
| --- | --- |
| `string` | Text; a list joined with `", "`, slate as its text |
| `textarea` | Text, slate as its text with line breaks |
| `slate` | A slate value; text wrapped in a paragraph |
| `link` | `{ "@id": value }` — ONE reference, for a single picker (`mode: "link"`) |
| `links` | `[{ "@id": value }, …]` — the list, for a multi picker (`mode: "multiple"`, the widget's default) |
| `image_link` | `{ "@id", image_field, image_scales }` — one image reference, its scales kept (only ever `mode: "image"`, a single picker) |
| `image` | A plain image URL, for an image widget's value inside a block conversion |
| `array` | A list; a lone value wrapped in `[value]` |
| `boolean` | The value as it is |

</block>

### FieldMappingWidget

When a parent block has `mappingField` set in its `inheritSchemaFrom` recipe, the admin sidebar shows a widget that lets editors configure field mappings visually:

- Shows the source fields on the left: the listing schema's `sourceFields` (each with a `type`: `string`, `image`, `date`, `array` or `boolean`) and the columns of the vocabulary it names.
- A vocabulary column (a site's own catalog column, as `plone.app.vocabularies.MetadataFields` lists them) has no type of its own: the catalog fills it from the object attribute of the same name. So it holds what the content types' field of that exact name holds, as each type's `@types/<type>` schema says: the edited page's own type first, else the site's other types (an event's `start` is a field of events only). A list field gives a list, a date or datetime a date, a yes/no a boolean, any other text field text. A column no type has a field for (one an indexer fills) is text. A column whose types hold it differently, or whose field Inka has no conversion for (rich text, a number, an image), isn't offered.
- For each source, offers only the selected child type's fields it [can fill](#which-fields-map-onto-which).
- Saves each entry as `{ field, type }`, with the conversion from the rule, as `fieldMapping` (singular) on the block data — also when the item type changes and the mapping is reset to that type's `@default`.

The saved `fieldMapping` is read at render time by `expandListingBlocks` — no block registry access needed at render time, which is why it carries every conversion.

### Checked when the editor loads

The editor refuses to load a frontend config whose mappings don't make sense, listing every problem (`[HYDRA] initBridge config error`); the content check runs the same checks in CI. A mapping is refused when:

- its source or destination is a field the schemas don't have, or a `@default` source isn't a catalog field;
- it writes onto an id, a type or a template key — `@id`, `@type`, Inka's own keys, or the `idField` / `typeField` of a list its block is an item of (a region path's too);
- its conversion isn't one Inka has, or can't give what its field holds;
- it maps from `@id` (the address is `getURL`), or a mapping widget offers a source of a type Inka can't convert.

A block field may not be **named** `@id`, at any depth (in an object field, in a list's items): Plone reads every `@id` in stored block data as a link, so it would rewrite or refuse the value. A link keeps its `@id` inside the field's value, which is fine.

## Search text

A page is found by the text of its blocks. When the page is saved, Inka stores each block's text as its `searchableText`, which plone.restapi's indexer reads. It visits a block's `blocks` and `data.blocks` itself, so a block carries only its own text, plus whatever that visit can't reach: object lists, such as table cells and form questions, and regions in any other object. Search text belongs to the page, so on a page a block a layout owns (`fixed` and `readOnly`, from a template a region names in `allowedLayouts`) gets no words, only the HTML's guide to its ids (see below): the layout frames every page that uses it. A template an editor inserts into the page's content is the page's content, so its blocks get their text, locked or not. In a template's own document, the one its blocks' `@template` `@id` names by path or as `resolveuid/<its UID>`, they are its own and get their text: a translator reads them there (a frontend leaves templates out of search results). `plone-content search-text` finds the path of a template stored by uid among the pages it reads. The core text block is no exception: its paragraphs and list items are separate words, and inline formatting runs on with the words around it. Save removes the `plaintext` Volto keeps on a text block, which plone.restapi would otherwise read as an old copy of its words.

Content that never goes through the editor gets its search text the same way. A markdown tree is given it as it is read, from the frontend's block schemas (`CONTENT_SCHEMAS` for the mock API, which refuses to export markdown without them), and `plone-content search-text <content-dir> --schemas <schemas>` writes it into an exported tree.

A block's own text is the fields a person writes, in schema order: fields with no widget or a `text`, `textarea` or `slate` widget, with no fixed set of choices and not marked `multilingual_options.language_independent`. Mark a plain string that holds a token, such as a width or an anchor, with that flag. A field its `fieldRules` hide is left out. If another order suits your block, or its text is in a picked item's title or a list of strings, name its fields:

### Javascript

```javascript
const initBlocks = {
  card: {
    searchableFields: ['title', 'description'],
    // ...
  },
};
```

Content that never passes through the editor, such as an import, has no `searchableText` until it's saved. To fill it, run `plone-content search-text <content-dir> --schemas <schemas>` over the content before importing it. It reads every page under the folder, at any depth, and writes only the pages it changes, each in its file's own indentation. Run `plone-content field-mappings` too: a listing's stored mapping is the other thing the editor stores that an import doesn't have (see [Listings › Where the mapping lives](./listings.md#where-the-mapping-lives)).

### Search text as HTML, for translation

A frontend can ask for each block's `searchableText` as HTML that marks each field, so the same value is what search reads and what a machine translator translates: set `searchableTextFormat: 'html'` in its settings (`voltoConfig: { settings: { searchableTextFormat: 'html' } }` in `initBridge`). The default, `'text'`, is the plain words. Content that never passes through the editor takes the same choice: `plone-content search-text … --format html`, and `SEARCHABLE_TEXT_FORMAT=html` for the mock API.

plone.restapi indexes `searchableText` as it is, so a Plone backend needs an add-on that reads it as HTML, such as [collective.blockpagetranslator](https://github.com/collective/collective.blockpagetranslator), installed before the editor writes HTML. Search then finds the same words as with plain text.

Each field is an element holding its text, with the field's place in the block in `data-field`, for example `<div data-field="title">Annual report</div>`:

- **`data-field`** is the field's path in the block, as a JSON Pointer writes it without its leading slash: object keys and list positions (`table/rows/0/cells/1/value`), never an object list's item ids, so a reader needs no schema. A block in a region the indexer doesn't visit is under its key in `blocks` (`box/blocks/<key>/title`). A `~` or `/` in a key is written `~0` or `~1`.
- **Plain text** is the element's text. A textarea keeps its line breaks.
- **`data-format="slate"`** holds rich text as HTML, its words and structure only: each element is marked with its position in the value in document order (`data-slate="0"`), and a text leaf with marks of its own with its position among the leaves (`data-slate-leaf`). What an element holds besides its words, such as a link's address, is not in the text: a reader takes it from the slate it writes into. So the text changes only when the words or the structure do.
- **`data-format="reference"`** is a picked item's title. It is found, but it is the item's own, so it is marked `translate="no"`.
- **`data-labels`** is on each word of a list of words that are values as well as words, such as a form's plain options, each the answer it submits. Its schema says so on the field: `multilingual_options: { labels: "display_values", switch: "set_values" }`, naming fields beside it. `data-labels` is the path of the object list a translation's labels go in, and `data-switch`, if declared, the path of a field turned on to use them, both written as `data-field`'s. A reader that writes a translation keeps the source's words where they were, so what is stored is the same in every language, and writes `{ label, value }` to `data-labels` in the words' order, the translated words the labels and the source's the values, and turns `data-switch` on. Neither attribute is sent to a translator.
- **A guide to the block's ids.** A translation's blocks are copies, at every depth: Inka's Translate gives every block in a region a new id, and an object list's items keep theirs (other fields name them by id, such as a form's rules and the keys its answers are filed under), each with `@canonical` naming its source (see [A translated block's record](#a-translated-blocks-record)). A reader that writes translations has no schema to find them by, so the HTML names each container in the block whose items have ids, as an empty element, whether they hold words or not:
  - **`<div data-regions="box"></div>`**: the object at that path holds `blocks`, and every list in its `blocks_layout` names keys of them. `""` is the block itself, `data` its `data`.
  - **`<div data-list="table/rows" data-id-field="key"></div>`**: an object list, its items keyed by their `key` field.

The guide's paths are written as `data-field`'s, from the block, with the keys and positions the block has. A block the indexer visits carries its own guide, so a container's guide names its `blocks` and `data.blocks` regions but not what the blocks in them hold. A block with no words but with children has search text all the same: its guide. Plain text has no guide.

A block element or a line break parts words; any other element runs on with the text around it, so a bold syllable or a link stays inside its word. `htmlText` in `@volto-hydra/helpers/searchableText.js` gives the words.

### A translated block's record

Each block of a translation records where it came from, beside its own fields:

- **`@canonical`** is the id of the block it was translated from, on the page in the language it was translated from.
- **`@translation`** is `{ fingerprint, by }`:
  - **`fingerprint`** is the fingerprint of that block's search text when the translation was written (`sourceFingerprint` in `@volto-hydra/helpers`). When the original block's text changes, the fingerprints differ, and the editor marks the translated block as needing another look.
  - **`by`** says who wrote the words: `"manual"` for a person, `"machine"` for a machine translator. Inka's Translate copies blocks as `manual`, and an editor who changes a block's words makes it `manual`. An editor can hand a `manual` block back to the machine from its menu (**Hand back to machine translation**), which makes it `{ by: "machine" }` with no fingerprint, so the machine translator translates it afresh. A block with no words to translate has no `@translation`.

A frontend can read these from the page it is drawing. For example, to tell visitors a page is machine translated, it can check whether any block has `@translation.by` set to `"machine"`.

A machine translator that writes translations into the backend, such as [collective.blockpagetranslator](https://github.com/collective/collective.blockpagetranslator), writes the same record. It computes the fingerprint from the block's stored `searchableText` with the same hash, and never writes over a block that is `manual`.
