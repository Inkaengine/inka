---
"@type": Document
UID: docs-templates-001
allow_discussion: false
contributors: []
creators:
  - admin
description: Templates allow editors to centrally control content and reuse
  content. They allow a developer to not have to hard code layout decisions and
  instead use rules to apply user layouts in template content stored separately
  from the page, or give the user a choice on which layout they want.
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: templates
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects:
  - templates
title: Templates & Layouts
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="separator" _="${hr}" :styles='{"align":"full"}' />
  <block is="codeExample">
    <region name="tabs" widget="object_list" idField="@id" typeField="@type">
      <block is="tab" label="${h3/text}" language="${pre/lang}" code="${pre/textarea}" />
    </region>
  </block>
blocks-tagged: |
  <block is="callout">
    <region name="items" widget="blocks_layout">
      <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
    </region>
  </block>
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

# Templates & Layouts

Templates allow editors to centrally control content and reuse content. They allow a developer to not have to hard code layout decisions and instead use rules to apply user layouts in template content stored separately from the page, or give the user a choice on which layout they want.

<block is="separator" />

## Template Concepts

Templates:

- Can be created from any blocks
- Are always edited in-context in the current page (user can switch in and out of template edit mode)
- Are saved alongside the page into normal content so editing template permissions can use content permissions
- `allowedTemplates` and `allowedLayouts` applied to the blocks schema let the developer control loading templates: which templates are available for use, which are automatically applied as layouts, and which the editor can switch between
- During rendering, the frontend can use the provided helper (`expandTemplates` / `expandTemplatesSync`) to refresh templates found in the page content from the template content, and apply layouts based on rules (such as forcing a layout based on content type or metadata). Alternatively the frontend can write its own merge logic.

Templates are analogous to blocks themselves but are made up of blocks with special properties. Each block in a template can be one of:

- **Fixed + ReadOnly** — can't be edited or moved (e.g. branded headers/footers). Similar to fixed hard-coded HTML in a block.
- **Fixed** — can be edited but not moved (e.g. required sections). Similar to a block field.
- **Slot** (`fixed: false` / unset) — a named region (its `slot`) where editors can add their own blocks. Similar to a block field. The `"default"` slot receives leftover content, so a layout's main content slot must be called `"default"`: it is the one slot every layout shares.
- **Empty slot** — a slot nobody has filled yet: an `@type: "empty"` block naming it, `{ "@type": "empty", "@template": { "slot": "links", "fixed": false } }`. A template stores it, so the slot keeps its place (a hero's links before any page has added one); a page never does. The editor shows it as a place to add to. A visitor's page never receives one: the merge a frontend runs leaves it out.

### How a block keeps its membership

A block's template membership is one object, `@template`, beside the block's own fields:

- `@id`: the template the block comes from, as its path. A page's blocks name it; a template's own blocks need not (see below). plone.restapi treats it as a link: it stores `resolveuid/<uid>` and serves a URL, so a template can move or be renamed, link integrity counts it, and a translation can name its language's template.
- `instance`: which use of the template on the page the block belongs to.
- `slot`: the slot the block sits in.
- `fixed`: placed by the template, so it can't be moved. `true` or `false`, as written.
- `readOnly`: the template's content, not the page's. `true` or `false`, as written.

A block outside any template has no `@template`. Code reads and writes it only through `@volto-hydra/helpers/templateMembership.js` (`templateIdOf`, `instanceOf`, `slotOf`, `isFixed`, `isReadOnly`, `templateOf`, `withTemplate`, `assignTemplate`), so it never depends on the stored shape. `templateIdOf` gives the template's path even when the API serves a URL.

Content stored before this shape kept the five as fields beside the block's own (`templateId`, `templateInstanceId`, `slotId`, `fixed`, `readOnly`). `plone-content migrate-templates <content-dir>` moves them into `@template`. Markdown pages (blockmd) still spell them as those attributes; reading a page stores them as `@template`.

The slot is what `expandTemplates` / `expandTemplatesSync` and the merge rules below match blocks by — not `placeholder`.

### Json

```json
{
  "blocks": {
    "header": { "@type": "slate",
               "@template": { "slot": "header", "fixed": true, "readOnly": true } },
    "content": { "@type": "slate", "@template": { "slot": "default" } },
    "footer": { "@type": "slate",
               "@template": { "slot": "footer", "fixed": true, "readOnly": true } }
  }
}
```

<block is="callout" variation="important">

**Every block in a template must have a `slot`** — not just slot blocks, but **`fixed` and `fixed+readOnly` blocks too, and every block *nested* inside a container.** Locking a template (a new one from Make template included) refuses a template block that names no slot: the refusal opens the block, with the problem on its Slot ID. A page can't be saved with a template unlocked, so the page save, which writes the templates that changed, doesn't check slots again. The content check reports one too. The recursive merge keeps a nested block only when it has a `slot` (or a template `@id`): `if (slotOf(nested) || templateIdOf(nested))`. A block without one is **silently dropped** — the container survives but renders empty, with no error. This is the most common reason a template "half renders". The editor keeps this true for blocks an author places: an added, pasted or moved block, and everything nested in it, takes its slot from where it lands — one rule, described in [Template membership](../architecture.md#template-membership-edit-side-slot-assignment).

**A slot is in one place.** Slot ids are the author's names for where content goes when a page switches templates; nothing names them for you, except the default id a new block gets while you edit a template. A slot's blocks sit together, side by side in one run, and different slots in a region are separated by a fixed block. The same slot in two regions of one template is refused: the merge would put the slot's content in whichever region it meets first. A block and the blocks inside it can be that one place:

- **Inside an open block**, everything has its slot and nothing is fixed. An open block is example content the page replaces, taken whole: a different slot inside it would be a second slot hidden in the first, and a fixed block would be replaced with it.
- **Inside a fixed block**, a fixed block shares its slot: it is all the template's default content. An open block inside a fixed one is where a page puts its content, a different place, so it has a slot of its own. A region of a template with nothing in it has lost its slot; store an empty slot there instead. Emptying a slot in the editor keeps it: the placeholder left behind names the slot.

</block>

## A template is the id it was referenced by

A template's identity comes from where it was loaded from, never from data stored inside it. A definition **need not name itself**: its blocks' `@template` can hold just `slot`, `fixed` and `readOnly`, with no `@id`, because where the document lives already says what it is. Pages that use a template still name it in their blocks' `@template` (`@id`).

When a page's template is loaded under an id (a path, a URL or a `resolveuid`), Inka gives the template's own blocks that id (`adoptTemplate`). So a template keeps working when it is moved, renamed, or served under a different prefix, and a definition that does name itself is relabelled with the id the page used, whatever its label says. Blocks that name a *different* template are nested templates and keep their own id.

A template either names itself or it doesn't. In one that does, an unlabelled nested block is still malformed and is dropped. In one that doesn't, every block with a `slot` belongs to it.

Opened for editing, a document whose top-level blocks hold slots but name no template is a definition: it comes up as itself, with the unlock toggle, like one that names itself. Saving it from the editor stores its path on those blocks, which stays valid if it moves.

A frontend that forces a page layout (`allowedLayouts`) must not force it on a definition: the editor shows a definition as itself, never inside a layout. Ask `isUnlabelledDefinition(doc)` from the helpers, the same test the editor and the content validator use, and leave `allowedLayouts` out of the page's expansion when it says yes.

A document read this way must actually be a template. If no page's blocks name it, and the site offers it as no layout or template (`allowedLayouts` / `allowedTemplates`), the content validator reports it when it is given the site's schemas (without them it cannot see a layout forced across a region, which no page names): its blocks carry slots of no template, usually a `slot` copied from elsewhere.

## Editing a template (central control)

The point of a template is that its locked parts are authored **once** and update **everywhere**. Templates are stored as their own normal content documents; a page only *references* one — its blocks' `@template` names it (`@id`). On render the merge injects the template's `fixed` / `fixed+readOnly` blocks and fills the slots with the page's own content.

To change a template for every page that uses it:

1. On a page using the template, toggle **template edit mode** (the `editTemplate`

control on the block).

1. Edit the `fixed` / `fixed+readOnly` blocks — in template edit mode these become

editable; normally they're locked.

1. Save. The edits are written **back into the template document**, so every page that

uses that template shows the change on its next render.

What propagates and what doesn't:

- **\`fixed+readOnly\` blocks edited in template edit mode** → propagate to all

pages using the template (template-controlled).

- **Slot content** (blocks editors add into a slot) is **per-page** — it lives on the page

and is never written back to the template.

- An editable `fixed` block's content is the page's: editing it changes **that page only**,

in either mode. The template's version stays the default for other pages (see How the Merge Works).

**Reusing a template multiple times:** a page may apply the same template more than once (e.g. two of the same layout or snippet). Each use is a distinct *instance*; the merge gives every instance its own block ids, so they never collide.

## Which mechanism for which use case?

The two configurations below look similar but solve different problems. Pick by **who controls the structure** and **whether it repeats**:

<block is="slateTable" table.fixed table.celled>

| You want… | Use | How it's applied |
| --- | --- | --- |
| A reusable snippet the editor **inserts** where they choose — e.g. a contact CTA reused across many pages | **\`allowedTemplates\`** | Offered in the BlockChooser's "Templates" group and inserted **as a block** (the block's `@template` names it). |
| A layout **forced across an entire field/region** — a branded header/footer, or a mandated page structure | **\`allowedLayouts\`** | Applied across the whole blocks field; the field's content is merged into the layout's slots. The editor can't restructure it. |
| To let the editor **choose** between a few layouts | **\`allowedLayouts\`** (several, optionally `null`) | Offered in the Layout dropdown; `null` = "no layout". |

</block>

A **branded header/footer is the canonical \`allowedLayouts\` case**, *not* `allowedTemplates`: don't make the footer a template block the editor inserts — force a layout across the footer field. Within that layout, each block declares how locked it is:

- **\`fixed: true, readOnly: true\`** — can't be edited or moved (logo, branded chrome).
- **\`fixed: true\`** — content-editable but not movable (a required section).
- **slot** (`fixed` unset, with a `slot`) — a region where editors add their own blocks; the `"default"` slot receives leftover content.

For a fully-fixed branded footer, leave the blocks **field empty** (`{items: []}`) and let the layout content item supply everything — then editing the layout updates every page.

### Block structure inside a template (read this before debugging an empty merge)

**Nested containers are fully supported** (e.g. a branded footer built as a `columns` block). The merge recurses into any field whose `.items` array lists the block's nested block IDs — a `blocks_layout`-widget field of **any name** (a `columns` block's `columns` field counts). Two rules for nested content:

- Pair every nested `blocks` map with such a sibling layout field (or the merge throws "no sibling field whose `.items` array lists those block IDs").
- Give **every** block a `slot` — the container, each column, and each block inside each column. A unique id per block (e.g. the block's own uid) works.

So a branded footer is, end to end: a `columns` block (`slot`, `fixed`, `readOnly`) → each `column` (`slot`, `fixed`, `readOnly`) → each leaf block (`slot`, `fixed`, `readOnly`), each in its `@template`.

### object_list containers (sliders, tables)

A container lays out its children one of two ways, and the merge treats **both the same** — as an ordered region of child blocks:

- **\`blocks_layout\`** (columns, grid): children live in the block's shared `blocks` map,

ordered by a `blocks_layout` region (as above).

- **\`object_list\`** (a slider's slides, a table's rows): children are an **inline array**

of block objects, each identified by the **id field** its schema names (`idField`; none is assumed).

Everything else is identical: every object_list item still needs a `slot` in its `@template` (plus `@id` / `fixed` / `readOnly` as appropriate), and a slot item fills from the page's content just like a `blocks_layout` slot.

The merge identifies object_list items by their **id field**, and it varies per field — a form's `subblocks` key on `field_id`, a slider's `slides` on `@id`, a table's `rows` on `key`. The merge doesn't read block schemas. Your block's code knows its own field, so it passes `idField` when it hands the list to the merge, `@id` included. Without it the merge throws: it never guesses a list's key.

Inside one call the merge reads other lists only by their blocks, never by their ids. It takes content by slot, and a list item's id is in the item itself, read by that list's own call.

### Javascript

```javascript
// In the form block's code: its fields are keyed on field_id.
const fields = expandTemplatesSync(block.subblocks, {
    templateState, templates, idField: 'field_id',
});
// Each field carries its id in field_id, and in @uid.
```

## allowedTemplates vs allowedLayouts

Configure templates in `page.schema.properties` on the blocks field:

### Javascript

```javascript
initBridge({
    page: {
        schema: {
            properties: {
                blocks_layout: {
                    allowedTemplates: ['/templates/form-snippet'],
                    allowedLayouts: ['/templates/article-layout'],
                },
            },
        },
    },
});
```

- **\`allowedTemplates\`** — Templates shown in the BlockChooser's "Templates" group, inserted as blocks.
- **\`allowedLayouts\`** — Templates shown in the Layout dropdown. They replace/merge the entire container content. A value of `null` allows for a no-template option. If none of those templates are already set as the layout then during editing, the first is applied automatically.

## Applying Merge Rules

Use `expandTemplates` (async) or `expandTemplatesSync` (sync with pre-fetched templates) to merge template content during rendering.

- **Edit Mode**: These functions auto-detect edit mode via `isEditMode()` and pass blocks through unchanged (just adding `@uid`). The admin handles template merging and adds `nodeId` attributes for inline editing. Leave `editMode` unset unless you know better than the detection: `false` on the admin's blocks applies their template to them again, and a container comes back holding its template's top-level block, with no error. Don't merge the stored page in edit mode at all ([wait for `onEditChange`](./advanced.md#lazy-load-the-bridge)).
- **SSR**: On SSR (no window), `isEditMode()` returns false so templates are expanded — this is correct since edit mode only exists in the browser iframe.

**Sync vs Async**:

- **\`expandTemplatesSync\`** — Use when templates are pre-fetched at page load. Better for Vue computed properties since it's synchronous.
- **\`expandTemplates\`** — Use when you need to lazy-load templates on demand. Handles on-demand loading of forced layouts not in page data.

<block is="callout" variation="important">

**A forced layout (`allowedLayouts`) under `expandTemplatesSync` must be pre-loaded.** It isn't referenced from page data, so `loadTemplates` won't auto-scan it. The async `expandTemplates` fetches it on demand, but the **sync** `expandTemplatesSync` (recommended for SSR / Vue computed) needs it already in `templates` — pass its id explicitly: `loadTemplates(data, loadTemplate, cache, ['/templates/footer-layout'])`. Otherwise you'll hit `Template "…" not found in pre-loaded templates`. To have it arrive with the page instead, see "Fetching forced layouts with the page" below.

</block>

## Expand every container

**Pass the children of every container through the merge** — every `blocks_layout` region and every object_list field, in every container block you render, at every depth — with the same `templateState` the page-level call used.

An editor can place a template anywhere a block can go: inside a grid, a column, an accordion panel, a slider. The merge has no block schema, so it cannot find your containers by itself. **Each call expands one list.** That is as true of a template's own containers as of plain ones: a fixed block's children wait, as the template has them, until that block hands them to the merge. A container that renders its children directly is a place where templates don't work.

The merge throws when it can tell it isn't being used this way:

- A list called without its `idField`, even one keyed by `@id`: pass it.
- A list whose items have no value in their `idField`.
- An `idFieldMap` option: there isn't one. Each call names its own list's `idField`.

The merge can't see a call that never happens. So at the end of a render, ask: **\`assertAllExpanded(templateState)\`** throws, naming any template region no container passed through the merge in that `templateState`. Call it in your tests, and in dev if your frontend has a clear end of render. Don't call it in production: a block that deliberately doesn't draw a region would break the page.

A region inside a `widget: 'object'` is a region of the block like any other: your block's code passes its children to the merge in the same way.

The page-level call is no exception: each of the page's own blocks fields (`items`, a `footer` region, …) goes through the merge too.

The Inka editor follows the same contract for the page it edits. It has no block code to do this for it, so it walks every container itself, taking each list's id field from the schema with `buildIdFieldMap` (see [Merging templates](../architecture.md#merging-templates-every-container-is-expanded-by-whoever-renders)).

## Pre-loading with loadTemplates

**\`loadTemplates(data, loadTemplate)\`** scans page data for template references (each `@template`'s `@id`) and loads them all in parallel. It follows nested references (templates referencing other templates) and has a 5s per-template timeout. It only loads templates actually in the page data — `allowedLayouts` options are loaded on demand when a forced layout is applied.

### Javascript

```javascript
import { loadTemplates, expandTemplatesSync, expandTemplates }
    from '@hydra-js/helpers';

const loadTemplate = async (id) =>
    fetch(`${apiBase}${id}`).then(r => r.json());

// Create the shared state ONCE per page render. Every expand call (top-level AND
// every nested container / object_list re-entry) must reuse this SAME object.
// Never reset or recreate it mid-render.
const templateState = {};

// Sync approach: pre-fetch templates, use in computed properties
const { templates } = await loadTemplates(pageData, loadTemplate);
const items = expandTemplatesSync(layout, {
    blocks, templateState, templates,
});

// Async approach: load templates on demand — reuse the SAME templateState
const items = await expandTemplates(layout, {
    blocks,
    templateState,
    loadTemplate: async (id) => fetch(id).then(r => r.json()),
});

// Render items - each has @uid for the block ID
for (const item of items) {
    renderBlock(item['@uid'], item);
}
```

Options:

- **\`blocks\`**: Map of blockId -> block data
- **\`templateState\`**: Create a fresh `{}` **once per page render** and share it across **every** `expandTemplatesSync`/`expandTemplates` call — top-level and every nested container / object_list re-entry. It records the template instances minted this render so a re-entry is recognized as already-expanded content and passed through. **Never reset or recreate it mid-render** (e.g. don't `templateState = {}` again before rendering, and don't pass a fresh `{}` per call): wiping it drops the minted instances, so re-entries re-apply the template instead of passing through — infinite recursion / blank page. Recognition is **data-derived** (by the blocks' `instance`), so it is safe to hand blocks back as a Vue reactive value, a clone, or a `postMessage` copy — no `toRaw` needed. (In Vue/React, provide it once at the page root via provide/inject or context; see `examples/nuxt-blog-starter` and `examples/hydra-nextjs`.)
- **\`templates\`**: (sync only) Pre-fetched map of template path -> template data
- **\`loadTemplate(id)\`**: (async only) Function to fetch template content
- **\`allowedLayouts\`**: Force a layout when container has no template applied

### When a template can't be loaded

`loadTemplates` returns the templates it couldn't load in `errors`, each with its `templateId` and `error`. What a public page then shows is your frontend's choice. Expanding a page that uses one throws `Template "…" not found in pre-loaded templates`.

While a page is being edited, there is nothing for your frontend to do: the editor opens the page with the template's blocks as the page last saved them, and tells the author which template is missing. If your frontend also loads templates itself while editing, for a header or a footer, don't let a missing one stop the page from being drawn: the author needs the page to fix it.

## Fetching forced layouts with the page

A Plone site can have its forced layouts come with the page, through [collective.restapi.searchexpansion](https://github.com/collective/collective.restapi.searchexpansion). It runs one `@search` in the page request and returns the results under `@components.search`. Forced layouts are what it's for: the frontend knows them before it asks for the page. `templateSearchParams(ids)` builds the search, and `loadTemplates` takes the templates from the results, matched by path.

### Javascript

```javascript
import { loadTemplates, templateSearchParams } from '@volto-hydra/helpers';

const forcedLayouts = ['/templates/footer-layout'];
const params = new URLSearchParams([['expand', 'search'], ...templateSearchParams(forcedLayouts)]);
const pageData = await (await fetch(`${apiBase}/++api++${path}?${params}`)).json();

const { templates } = await loadTemplates(pageData, loadTemplate, {}, forcedLayouts);
```

- **Still name them as the fourth argument:** without the expansion installed, Plone ignores `expand=search` and `loadTemplates` fetches them as before.
- **One search per request:** the expansion runs a single search, so it carries the forced layouts and nothing else. The templates a page references in its own data are found once the page has arrived, and fetched then.

## Making templates

**Make Template** turns the selected block into a new template. What it can make, and how each is saved, is your frontend's choice: Inka has no folder or content type of its own for templates, and gives none of these values a meaning. List the kinds in your settings, sent with the rest of your config (per page, like `allowedLayouts`, so a value can depend on the page, such as its language folder):

### Javascript

```javascript
initBridge({
  // ...
  voltoConfig: {
    settings: {
      templateKinds: [
        { title: 'Layout',  create: { '@type': 'Layout',  folder: '/templates' } },
        { title: 'Snippet', create: { '@type': 'Snippet', folder: '/templates' } },
      ],
    },
  },
});
```

The block menu has a **Make** item for each kind, named by its `title` ("Make Snippet"). `create` is what a new template of that kind gets:

- `@type`: the content type it is created as;
- `folder`: the folder it starts in. The editor can save it in any folder that takes that type (the **Save Location** picker checks the folder's `@types` when one is picked);
- any other field of that type, set when it is created.

A kind without a title, a type or a folder is refused, naming it. A frontend that sends no kinds has no Make Template.

**Telling kinds apart again** is up to you, by whatever the kind sets: a content type per kind, a folder, a field. To offer the templates a site has made, search for them that way and pass what you find in `allowedLayouts` / `allowedTemplates`.

**Checking content against templates found by search.** The content validator reads your schemas from a file, so it can't run your search. In the schemas you give it, name such templates by content type instead of by path:

### Json

```json
"items": { "widget": "blocks_layout", "allowedLayouts": ["/templates/standard", { "portal_type": ["Layout"] }] }
```

The validator replaces each `{ "portal_type": [...] }` with the paths of the content of those types it is checking, where the entry stood, so it sees what the editor is offered. Send the editor only paths: the ones your search found.

## Keeping templates out of search

Templates are content, so a visitor could find one on its own. Which content type a template is, and where new ones are saved, is each site's choice, made in the frontend's `templateKinds` (see [Making templates](#making-templates)). Inka doesn't add a type for them. Templates aren't tied to a folder: the editor can save one anywhere.

A site that wants templates kept out of search gives them a type of their own, then:

- **Leaves the type out of site search.** Add it to the site's "types not searched", so any search made with the site's search settings (`use_site_search_settings`) skips templates. Build your sitemap from such a search and templates stay out of it too.
- **Marks them noindex in its front end.** A template page can still be opened by its URL. Send `<meta name="robots" content="noindex">` for content of that type.

## How the Merge Works

A merge puts a template's blocks into a **target** document. Opening a page merges the template into the page. **Change on all pages** merges the page's instance into the stored template. Both directions follow the same rules, and every rule applies in every region: the page's own blocks fields, and every region inside a block (`blocks_layout` or object_list), at any depth.

1. **Collect the target's blocks of this instance**, by `slot`.
   - A block of this template without an `instance` counts as this instance's.
   - Fixed blocks are kept for their ids and, when editable, their fields. That includes a page's editable fixed block (`fixed`, not `readOnly`) in one of the template's fixed slots. So a page that has never been through a forced layout can still carry its own version of the layout's fixed heading, its `@template` naming the template, the slot and `fixed`.
   - Everything else is slot content. Each block is taken whole, with its children.
   - When a layout is forced across a blocks field, the field's blocks without a `slot` are content with no slot.
2. **Place the template's blocks, in order.**
   - A **fixed, readOnly** block is the template's.
   - A **fixed** block that is editable is the template's, with the target's fields over it.
   - A fixed block's regions are filled by these same rules.
   - A **slot** is replaced by the target's content for that slot, in order. A slot name that appears more than once in one region is filled where it first appears (in two regions, a template is refused: see above). A template inside that content, such as a snippet, is merged in place by these same rules, with its own instance and ids.
   - A slot the target has nothing for is the template's blocks for that slot, each one, in order (a hero's three suggested topics), without anything they hold. An empty slot is placed only by the admin's merge (`mergeTemplatesIntoPage`, which passes `keepEmptySlots`): a frontend's merge leaves it out, so a visitor never gets one.
3. **Place the leftovers.** Content with no slot, or whose slot the template doesn't have, goes to the start of the first of these that exists:

   - the `"default"` slot;
   - the slot after the template's last fixed block;
   - the slot before its first fixed block.

   If none exists, it is dropped. Content takes the slot it lands in. Any other target block in a fixed block's slot is a stale copy of that block, and is replaced. Switching layouts, content in a named slot the new layout doesn't have is hidden instead (see **Switching layout** below).
4. **Keep the ids.**
   - Every block the target already has keeps its id.
   - Fixed blocks match the target's by slot. Where two share a slot name, they match in order.
   - A block new to the target gets a uid derived from its instance and the template block's id: a UUID, unique to the instance, and the same each time it is merged. So a page that hasn't stored a template block yet gives it the same uid on every load, and the server and the client's hydration agree on it.

Applied in each direction, the rules give:

<block is="slateTable" table.fixed table.celled>

| Block | Opening a page | Change on all pages |
| --- | --- | --- |
| fixed, readOnly block | the template's | the page's edit goes to the template |
| fixed, editable block | the page keeps its own | the template keeps its own |
| slot | the page's content | the template's slot block |
| ids | the page keeps its own | the template keeps its own |

</block>

What a page puts in a slot, or writes in an editable fixed block, is never written to the template. To change an editable block's text for every page, edit the template itself.

**Removing a slot asks first.** Pages using the template may have content in it, which the merge then has nowhere to put. Nothing records which pages use which slots, so when **Change on all pages** would save a template without a slot it had (an open slot, or a fixed block a page edits), the editor names the slots and asks. Keeping on editing saves nothing and leaves the template unlocked.

**Switching layout** treats the old layout's blocks as the target's. Its slot content is kept and lands by slot as above. An editable fixed block takes over the new layout's editable fixed block in the same slot, with its id and fields. The old layout's other fixed blocks are dropped, including any the page edited.

Content in a named slot the new layout doesn't have (a sidebar, a hero's intro) is **hidden**, as a converted block keeps the fields its new type has no place for. The page keeps it while it is edited, with its `slot`, in its `blocks` but in no region, so no frontend draws it. A later switch to a layout with that slot shows it again, and since that slot has content, the template's block is not placed in it. Saving drops whatever is still hidden, and the editor says how many blocks a switch hid. Only content with no slot, or in `"default"`, moves to the new layout's default slot. Removing a layout (`null`) hides nothing. **Removing a layout** (`null`) keeps the content and strips every template mark from it.

### Diagram: opening a page

```bash
Before:  [User Block A] [User Block B]
Layout:  [Fixed Header] [default] [Fixed Footer] [post_footer]
After:   [Fixed Header] [User Block A] [User Block B] [Fixed Footer] [post_footer]
```

### Diagram: Change on all pages, after the header was edited

```bash
Page:      [Fixed Header*] [User Block A] [User Block B] [Fixed Footer] [post_footer]
Template:  [Fixed Header]  [default]                     [Fixed Footer] [post_footer]
Saved:     [Fixed Header*] [default]                     [Fixed Footer] [post_footer]
```

## Forcing Layouts

A **forced layout** (`allowedLayouts`) is applied **automatically across a whole blocks field** — unlike a **snippet** (`allowedTemplates`), which the *editor* inserts as a block where they choose (see the decision table above). Forcing is **your frontend's** call: you pass `allowedLayouts`, so you decide **which** layout to force and **when**.

**A page doesn't store a forced layout it holds nothing of.** The admin merges the layout in when a page opens, so the editor sees it, but a region forced to one layout is saved empty while all it holds is that layout's `fixed` + `readOnly` blocks: your frontend applies the layout to the empty region from the template, as it does for a page that never held it. A copy a page stored before is dropped the next time it's saved. A region holding anything the page owns (a block of its own, a slot it filled, a `fixed` block it may edit) is saved as it is.

Pass a static layout to always force one (e.g. a footer):

### Javascript

```javascript
// Sync (with pre-fetched templates)
const items = expandTemplatesSync(layout, {
    blocks, templateState, templates,
    allowedLayouts: ['/templates/footer-layout'],
});

// Async — reuse the SAME shared templateState, never a fresh {}
const items = await expandTemplates(layout, {
    blocks, templateState, loadTemplate,
    allowedLayouts: ['/templates/footer-layout'],
});
```

### Choosing the layout with your own rules

`allowedLayouts` is just a value you compute, so apply whatever rule you like — content type, metadata, route, A/B bucket — then pass the result. Pass `undefined` (or omit it) to force nothing; pass **several** to let the editor pick from the Layout dropdown (include `null` for a "no layout" option).

### Javascript

```javascript
// Decide the forced layout from your own rules; force nothing when none match.
const forced =
    pageData['@type'] === 'News Item' ? '/templates/news-layout' :
    pageData.section === 'marketing' ? '/templates/campaign-layout' :
    null;

// Async loads the chosen layout on demand (the sync path needs it pre-loaded — see
// "Pre-loading with loadTemplates" above).
const items = await expandTemplates(layout, {
    blocks, templateState, loadTemplate,
    allowedLayouts: forced ? [forced] : undefined,
});
```

Note: during editing the admin side will load the templates so in order to apply the same rules of forcing a layout you will need to set `allowedLayouts` in `page.schema.properties` to ensure the page loads with the right template.
