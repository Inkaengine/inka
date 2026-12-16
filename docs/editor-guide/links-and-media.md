---
"@type": Document
UID: docs-what-editors-will-experience-links-and-media-001
allow_discussion: false
contributors: []
creators:
  - admin
description: "The link picker, image picker, and upload dialog are part of
  Inka's chrome — they look the same on every site. What varies by design system
  is which links and images are click-to-edit in the preview: a site might wire
  up every link inline, or only a few \"primary\" links, with everything else
  editable from the sidebar. Same applies to images."
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: links-and-media
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects: []
title: Links and media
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

# Links and media

The link picker, image picker, and upload dialog are part of Inka's chrome — they look the same on every site. What varies by design system is **which** links and images are click-to-edit in the preview: a site might wire up every link inline, or only a few "primary" links, with everything else editable from the sidebar. Same applies to images.

## Editing a link

When the frontend has wired up a link field as inline-editable, clicking the link in the preview doesn't navigate — it opens the **link picker** instead. From the picker you can:

- **Pick a CMS page** by browsing the content tree.
- **Type/paste an external URL.**
- **Open the URL in a new tab** (toggle the "Open in new tab" option).
- **Clear the link.**

![Link picker on a slate link — URL field with /another-page, browse / clear / open-new-tab / submit icons.](../images/link-picker.png)

<block is="callout" variation="tip">

The frontend can also mark certain links as **always navigable during edit mode** (paging buttons, facet controls, "next slide" arrows). Those still navigate when you click them, even in edit mode — the picker only opens for editorial links, not UI controls.

</block>

The block toolbar's link icon does the same thing and is available on slate text fields too — select some text, click the link icon, and the link picker opens for that text range.

## Linking to a spot inside a page

Sometimes you don't want to link to the top of a page — you want to land the reader on a particular section. Browse to the page and **open it** in the picker: if it has no pages inside it, you'll go straight to its **Fragments** — the page's headings. Pick one and the link becomes `/that-page#that-heading`, so the browser scrolls straight to it.

The two buttons at the top right switch between **Sub items** (pages inside this one) and **Fragments**, so you can always get back to either.

<block is="picture">

![Object browser opened on Deep Link Page with the top-right switch set to Fragments, listing the page's headings — Intro and Details — as link targets.](../images/link-fragments.png)

</block>

Which spots are offered is up to the site's design system — most sites make every heading linkable. Two things worth knowing:

- **The page you're editing is live.** Add a heading and it's immediately available as a

target, before you save.

- **Other pages use their last saved version.** If a heading was added to another page but

not saved yet, it won't appear until that page is saved.


## Linking to a file's download

Picking a PDF, or any other item with a file, links to its page. To link straight to the file instead, so the reader's browser downloads it, open the item: click the **arrow** at the end of its row in the picker. Its **Downloads** are listed, one for each file it holds, with the file's name, type and size. Pick one and the link becomes `/that-item/@@download/file` (the last part names the item's file field).

<block is="picture">

![Object browser opened on Talk with transcript with the top-right switch set to Downloads, listing its Attachment and Transcript files as link targets.](../images/link-downloads.png)

</block>

An item with more than one file, such as a talk with its slides and a transcript, lists each of them. A field with no file in it isn't listed, and a page's preview image is never offered as a download.

When you open the picker on a link that already goes to a download, it opens on that item's Downloads with the file selected.

## Uploading media

When the frontend marks an image (or other media element) as inline-editable, you can:

### Empty media element

You'll see an empty placeholder with a prompt to **upload, browse, or drag in** an image. Three ways:

- Click the placeholder → the media picker opens. Pick from existing CMS images or upload a new one.
- Drag an image file from your desktop and drop it directly onto the placeholder.
- Drag an image from another tab / source if your browser supports it.

![Empty image block selected — placeholder with image icon, "Browse the site, drop an image..." input, sidebar showing "NO IMAGE SELECTED".](../images/media-empty-placeholder.png)

### Replacing an existing media element

Hover the image — controls appear. You can:

- **Replace** — opens the media picker to pick or upload a different image.
- **Remove** — clears the field, returns to the empty placeholder state.
- **Drag and drop a new image** directly onto the existing one to replace it.

The same actions are available from the sidebar field if you'd rather not click into the preview.

## What gets stored

When you pick or upload an image, what gets stored on the block isn't a URL string — it's a small object containing the image's CMS path, the field name, and the available scales. The frontend resolves a specific scale at render time (so the same image data renders at thumbnail size in a listing and full size in a hero). You don't have to think about scales as an editor; they're a developer concern.

## What's not (yet) inline-editable

A few media types currently still require sidebar editing:

- **File uploads** (PDFs, downloads) — pickable from the sidebar but no drag-onto-preview support yet.
- **Embedded video URLs** — sidebar field; click-to-edit on the player isn't wired up.

If your frontend doesn't expose a particular media field as inline-editable, you can always edit it from the sidebar — that's available for every field.
