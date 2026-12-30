---
"@type": Document
UID: docs-what-editors-will-experience-templates-and-layouts-001
allow_discussion: false
contributors: []
creators:
  - admin
description: "A template is a piece of pre-built page structure that someone
  (often a developer or site admin) has saved separately. When you apply a
  template to a page, the page gets the template's structure overlaid: some
  blocks are fixed and can't be edited, some can be edited but not moved, and
  some are open slots where you fill in your own blocks."
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: templates-and-layouts
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects: []
title: Templates and layouts
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="picture" description="${p?/textarea}" url="${img/link}" alt="${img?/alt}" title="${img?/title}" align="center" size="l" />
blocks-tagged: |
  <block is="callout">
    <region name="items" widget="blocks_layout">
      <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
    </region>
  </block>
---

# Templates and layouts

A **template** is a piece of pre-built page structure that someone (often a developer or site admin) has saved separately. When you apply a template to a page, the page gets the template's structure overlaid: some blocks are fixed and can't be edited, some can be edited but not moved, and some are open slots where you fill in your own blocks.

Templates let editors reuse a layout consistently across many pages without copy-pasting structure each time. Two flavours:

- **Block-level templates** — a snippet you insert as a block (e.g. a "feature row" snippet you drop into the middle of a page). Configured per field as `allowedTemplates`; appears in the BlockChooser's Templates group.
- **Page-level layouts** — a full layout the whole page (or a region) is rendered through (e.g. an "article layout" with a fixed header / sidebar / footer). Configured as `allowedLayouts`; appears in the Layout dropdown.

The two share the same merge rules; the difference is just where they're applied.

<block is="callout">

Whether your site has any templates or layouts at all is a design-system choice. A site can perfectly well skip them and let editors build pages freely; another might lock most pages into a small set of fixed layouts. The mechanics on this page apply when they're configured.

</block>

## What you'll see in the editor

When a template is applied to a page, blocks fall into three categories:

### 🔒 Locked (fixed + read-only)

Shown with a **lock icon** — a 🔒 in the block toolbar (in place of the drag handle) and on the template's sidebar bar. You can't:

- Edit the text/media inside it.
- Move it.
- Delete it.

Selecting a locked block still shows its content in the sidebar — as **read-only values**, not editable fields — so you can see what's there without being able to change it.

Typical use: branded headers, footers, legal disclaimers — content the template author wants identical across every page.

### Fixed (editable, not movable)

Shown without a lock but without a drag handle. You can:

- Edit text, media, links inside it.
- Change its block-level settings.

You cannot:

- Move it to a different position.
- Delete it.

Typical use: a "callout" block in the middle of a layout — every page has one, but the content varies.

### Slot (your content)

Regular blocks where you can do anything — add, edit, move, delete. The template marks regions as slots (with a `slotId`) and your existing content is placed into the matching slots when the template merges.

<block is="picture">

![A snippet template applied to a page. The "Snippet Header" block is selected, rendered muted as a locked block. Its sidebar shows its content read-only — a "Text" field with the value "Snippet Header - From Template" — under the template it belongs to.](../images/template-locked.png)

</block>

## Inserting between fixed blocks

You **can't** insert a new block between two adjacent fixed/readonly template blocks — the "+" button is hidden in those positions and DnD is rejected. This is intentional: the template author put those fixed blocks side-by-side on purpose, and the editor inserting between them would break the layout's intent.

If you need to add content there, you may need to switch to a different layout (one whose structure has a slot in that position) or talk to whoever maintains the templates.

<block is="callout">

This is how it works when you're **filling** a template — the normal case. When you're **editing the template itself** (unlocked, see below), it's the opposite: dragging a block **keeps** its slot, because you set slots deliberately there. To move a block to a different slot while editing the template, change its **slot name** in the sidebar rather than relying on where you drop it.

</block>

## Moving content in and out of slots

A block belongs to whichever **slot it currently sits in** — and you change that just by moving it. A block always takes on the slot it *lands* in; it never keeps the slot it came from.

- **Drag a block into a slot** — drop it inside a slot region (next to other slot content, or into an empty slot placeholder) and it becomes part of that slot. If you later switch layouts, it travels with that slot.
- **Drag a block out of the template** — drop it in the ordinary page area *around* the template (above it, below it, between it and other page content) and it **leaves the template**: it turns back into a normal block with no slot, freely editable and movable like any other page content.
- **Move a block between slots** — drop it into a different slot and it simply joins the new one.

A template is anchored by its fixed blocks at the top and/or bottom, with its slots in between. Wherever an end has **no** fixed block, that edge is open — you can drag content in there (it joins the edge slot) or drag your content out past it (it leaves the template). Where a fixed block sits at the very edge, there's nothing to drop past, so blocks stay inside.

Locked and fixed template blocks are the exception: they can't be moved at all (unless you're editing the template itself), so they never change slots.

## Switching the layout

When `allowedLayouts` is configured for a page (or a region), you choose it in the page's settings, in the **Layouts** section (one row per region), which is there whatever you have selected. A locked layout's own section of the sidebar, where a 🔒 on one of its blocks takes you, offers the same choice. Pick a different layout and:

1. The new layout's structure replaces the old one.
2. Your existing content is **redistributed** into the new layout's slots based on `slotId`:

- Content tagged with a slot name is placed into the matching slot in the new layout.
- Content in a slot the new layout doesn't have, such as a sidebar, is hidden, and a message says how many blocks were hidden. Switch back to a layout with that slot and it comes back. Saving the page removes it, so switch back before saving if you want to keep it.
- Content with no slot tag falls into the `"default"` slot if the new layout has one; otherwise into the bottom or top slot, or is dropped.
- Fixed blocks with the same `slotId` get their editable content carried over (text, media); their structural settings come from the new layout.

The point of `slotId` is that two layouts can share the same set of region names — switch between them and your content lands in the right places automatically.

<block is="callout" variation="warning">

Editing a template changes its **definition** — the change will appear on **every page that uses it**. Unlocking asks you to confirm first.

</block>

## Making a template

Select a block, open its `⋯` menu and choose **Make Template**. The block becomes the start of a new template, unlocked so you can add to it. Give it a **Name**, and choose its **Save Location** if it shouldn't go in your site's usual templates folder: a template can be saved in any folder the site lets you add templates to. If you pick one that doesn't take them, it says so and keeps the location you had. Lock it when you're done; it is created when you save the page.

A template is saved as its own kind of page, a **Template**. Site search leaves templates out, and so do search engines: they are templates, not pages for visitors to find on their own.

## Editing content inside a template

A template's own locked blocks stay locked — you can edit *this page's* content, but not the template. Only a locked block shows a 🔒; its open slots and the fixed blocks you can edit don't, because there is nothing to unlock to use them.

To change the template itself, **unlock** it. Click the 🔒 in a locked block's toolbar, or choose **Edit template** from a template block's `⋯` menu: this doesn't unlock anything yet. It opens the template's section of the sidebar ("Template: *name*"), which says which template this is, that changes to it apply to **every page using it**, and has the **Unlock template** button. Unlocking asks you to confirm once more. The 🔒 on the sidebar bar becomes 🔓, and the template's blocks — plus its Name / Save Location — become editable.

Unlocking one template unlocks only *that* template. The rest of the page stays editable as normal, and you can **unlock several templates at once** and edit them together.

**Locking is where you decide what happens to your template edits**, and where they are checked: a problem, such as two slots with the same name, stops the lock and takes you to the block at fault. When you lock a template you choose:

- **Change on all pages** — keep your edits to the template's locked blocks; when you save the page, the template is saved with them and every page using it picks them up. What you write in its editable blocks and its slots stays this page's.
- **Reset changes** — discard the edits and revert the template to its saved version. Only the template reverts; any page content you edited while it was unlocked stays.
- **Cancel** — keep editing (stay unlocked).

Templates are saved when you **save the page**, and only the ones you changed. A page can't be saved with a template still unlocked: you're prompted to lock it first. While you have a template unlocked, and until you save the page, nobody else can unlock it.

<block is="picture">

![A template's section in the sidebar, locked (🔒): it says the template is locked and that changes apply to every page using it, and has the Unlock template button.](../images/template-edit-locked.png)

</block>

## When a template is missing

If a template has been deleted, or can't be loaded, the page still opens. A message names the template, and the page shows the template's blocks as it last saved them. Its locked blocks stay locked. In the template's section of the sidebar you can:

- **switch the layout**, if the template is a layout and the region has others;
- **keep the blocks without the template**: they all become ordinary blocks of this page, which you can edit, move and delete.

Or leave it as it is: the page keeps its link to the template when you save, and follows it again if the template comes back.

## Template instances in the sidebar

When a template is applied, the template's blocks are grouped under a single virtual entry in the sidebar block list — you'll see "Template: Article Layout" rather than each fixed/readonly block as a separate row. Expand it to see the structure inside.

## Inserting a template as a block

When `allowedTemplates` is configured on a field, the BlockChooser's Templates group shows the list. Pick one and the template's content is inserted at the current position as a block (just like adding any other block). Editor-side this is the simpler case — once inserted, the template's blocks behave the same as if a layout had placed them (lock icons, fixed-but-editable, slots).
