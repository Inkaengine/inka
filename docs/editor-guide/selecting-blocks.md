---
"@type": Document
UID: docs-what-editors-will-experience-selecting-blocks-001
allow_discussion: false
contributors: []
creators:
  - admin
description: "The editor has two modes when a block is selected: text mode
  (you're editing inside the block) and block mode (the whole block is selected
  as a unit)."
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: selecting-blocks
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects: []
title: Selecting blocks
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="picture" description="${p?/textarea}" url="${img/link}" alt="${img?/alt}" title="${img?/title}" align="center" size="l" />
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

# Selecting blocks

The editor has two modes when a block is selected: **text mode** (you're editing inside the block) and **block mode** (the whole block is selected as a unit).

## Text mode

Click on a block in the preview. If the frontend marks any of its fields as inline-editable, the cursor goes into that field and you can start typing.

- A subtle border appears around the block.
- The field you're editing gets a faint underline.
- The block toolbar appears above the block (formatting, convert-to, delete, etc.).
- The sidebar switches to that block's settings.

![Slate paragraph in text mode — cursor in the field, sidebar showing block's settings.](../images/block-selected.png)

## Block mode

Press `Escape` to leave text editing. The block stays selected, but you're no longer inside any specific field.

- A full border appears around the block (visually stronger than the text-mode hint).
- Keyboard shortcuts now operate on the whole block:
- **Arrow Up / Down** — move selection to the previous / next sibling block (container-aware: jumps into and out of containers).
- **Enter** — add a new block after this one.
- **Delete / Backspace** — remove the selected block.

Press `Escape` again to **deselect** (or go up to the parent container if this block is inside one). Each `Escape` walks one step up the hierarchy.

<block is="picture">

![Same paragraph in block mode — full blue border, no cursor.](../images/block-mode.png)

</block>

## Settings on the toolbar

A setting drawn in the sidebar as a row of buttons (an image's alignment or size, a grid's number of columns) is on the block toolbar too, after the formatting buttons and the block's own actions, in the order the sidebar lists them. The pressed button is the current choice; clicking another sets it, exactly as the sidebar's buttons do.

- A row goes on the toolbar only if all its buttons fit. One that doesn't fit stays in the sidebar only.
- A setting the sidebar hides (by a rule on another field) isn't on the toolbar either.
- A locked template block, and a selection of several blocks, show none.

## Multi-selection

You can select multiple blocks at once and operate on the group.

<block is="slateTable" table.fixed table.celled>

| Action | Result |
| --- | --- |
| **Shift+Click** (in block mode) | Select range from currently-selected block to the clicked one |
| **Ctrl+Click / Cmd+Click** (any mode) | Toggle the clicked block in/out of the selection |
| **Shift+Arrow Up/Down** (block mode) | Extend or shrink the selection by one block |
| **Long press** (touch) | Enter selection mode: a checkbox on every block; tick or untick blocks to change the selection |
| Plain click | Clears multi-selection, selects only the clicked block |

</block>

While multiple blocks are selected:

- A combined bounding box is drawn around them.
- `Delete` / `Backspace` removes all of them.
- The block toolbar dropdown offers actions that apply to all (e.g. "Wrap in...", see [Containers](./containers.md)).
- The sidebar shows the count and lists each selected block by type.

![Two adjacent paragraphs multi-selected — combined bounding box, sidebar shows "2 selected", toolbar shows count badge.](../images/multi-select.png)

<block is="callout" variation="tip">

Shift+Click in **text mode** doesn't multi-select — that's reserved for normal text-range selection in your browser. Press `Escape` first to enter block mode, then Shift+Click. Ctrl/Cmd+Click works in either mode.

</block>

## Selecting from the sidebar

The sidebar is the other way to navigate selection — useful when the block you want is offscreen, buried inside a paged container (e.g. a specific slide of a slider), or you just prefer keyboard / pointer nav over hunting in the preview.

### The parent chain (going up)

When a block is selected, the sidebar shows the **chain of parent containers** from the root down to the block — one collapsible section per level. Each level has a `‹` arrow on the left.

The sidebar reads outward from the block you select. Its settings are brought to the top of the sidebar; each parent's settings are open just above them, and above those the page's, every fieldset and Layouts open. Scroll up to reach the parent, then its parent, then the page, with nothing to click open on the way. A parent's chevron (on the right of its header) closes its settings; the next block you select opens them again.

### Text

```text
[Page settings, Layouts]       ← scroll up to reach them
‹ Columns       ⌃  ← click ‹ to deselect (go to page level); ⌃ closes its settings
   [Columns settings]
   ‹ Column     ⌃  ← click ‹ to select Columns
      [Column settings]
      ‹ Text       ← current block, highlighted, at the top of the sidebar
         [Text body, …]
```

Click any `‹` arrow to **navigate up** to that level. This does the same thing as pressing `Escape` repeatedly, but visibly — you can see what each parent is named, jump several levels in one click, and edit the parent's own settings (alignment, padding, …) without leaving the current selection.

<block is="picture">

![Sidebar showing parent chain for a slate inside a column inside columns. Three sections each with a \`‹\` arrow: Columns ("My Columns Section"), Column ("Left Column"), Text (current, body field shown).](../images/parent-chain.png)

</block>

This works for any depth — nested columns, slider with templated children, accordion inside a section inside the page. The chain reflects the real DOM hierarchy.

### The children list (going down)

When a container block is selected, the sidebar shows that container's **children** as a list, one row per child:

### Text

```text
Slides                    [+]
⋮⋮  Slide 1                >
⋮⋮  Slide 2                >
⋮⋮  Slide 3                >
```

- **\`⋮⋮\` drag handle** — drag to reorder children within the container.
- **\`>\` drill-in arrow** — selects that child, scrolls the preview to it, switches the sidebar to its settings.
- **\`\[+]\` add button** — opens the BlockChooser to add a new child to that field.

If the container has multiple blocks fields (e.g. a header field and a body field), each appears as a separate section with its own children list and add button.

<block is="picture">

![Sidebar with a search container selected, showing two children-list sections — Facets (with three facet rows) and Results Listing (with one Listing row). Each row has a \`⋮⋮\` drag handle and a \`>\` drill-in arrow; each section has a \`+\` add button.](../images/children-list.png)

</block>

### Picking from the outline (for paged containers)

Some containers paginate their children — a slider only renders the active slide; an accordion only the expanded panel. Use the children list to pick a slide / panel that's not currently visible — the preview scrolls and pages to it automatically.

## Selecting page-level fields

The page itself has metadata fields (title, description, preview image). Some are inline-editable in the preview (e.g. clicking the rendered `<h1>` to edit the page title); all are editable from the sidebar when no block is selected. There, only the first fieldset (the page's main fields) is open; click another's title, Layouts included, to open it.
