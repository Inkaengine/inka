---
"@type": Document
UID: docs-editor-guide-translations-001
allow_discussion: false
contributors: []
creators:
  - admin
description: On a site in more than one language, every page can have a
  translation in each language. Inka shows you which translations a page has,
  lets you read a page beside its other language while you edit, and tells you
  which parts of a translation still need work.
effective: 2025-01-01T00:00:00
exclude_from_nav: false
expires: null
id: translations
language: "##DEFAULT##"
layout: document_view
preview_caption: null
preview_image: null
review_state: published
rights: ""
subjects: []
title: Translations
blocks-matched: |
  <block is="slate" value="${p,h*,ul,ol,blockquote,strong,em,a/slate}" />
  <block is="title" _="${h1}" />
  <block is="picture" description="${p?/textarea}" url="${img/link}" alt="${img?/alt}" title="${img?/title}" align="center" size="l" />
---

# Translations

On a site in more than one language, every page can have a translation in each language. Inka shows you which translations a page has, lets you read a page beside its other language while you edit, and tells you which parts of a translation still need work.

Each language is a tree of its own: the site has a folder per language (for example `/en` and `/de`), and a page's translations live in the matching place in each. A language shows its own menu, never the whole site in two languages.

## Seeing a page's translations

Open **Manage translations** from the toolbar's **More** menu. It lists every language the site has, and for each one either the translation of this page or a way to make one.

<block is="picture">

![Manage translations for an English page with no German translation yet. The table lists each language; the Deutsch row offers a link to translate the page, and a Link button to pick an existing page.](../images/translations-manage.png)

</block>

## Making a translation

There are two ways a page gets a translation:

- **Translate it.** In **Manage translations**, use the translate link next to a language that has none yet. Inka creates the translation in that language's tree, linked to the original, and opens it in the editor with a copy of the original's blocks to translate from. The copy is saved when you save the page. Folders and images can be translated too; a translated image gets a file of its own.
- **Link an existing page.** When both pages were written separately, use **Link** next to the language and pick the page. The two become translations of each other, both ways. **Unlink** separates them again.

## Fields shared between languages

Some fields are the same in every language — the page's tags, for example. These belong to the page in the site's default language: that is where you edit them. On a translation they are shown as inherited, with the value from the default-language page, rather than asking for them a second time.

## Reading a page beside its other language

While editing a page that has a translation, the editor offers a button for each of the page's other languages. Choose one and it opens beside the page you are editing, drawn by the same frontend, so you can translate while reading the original.

<block is="picture">

![A new German translation being edited, with its English original open beside it. A teaser is selected in the German page, and the same teaser is shown in the English pane.](../images/translations-side-by-side.png)

</block>

The other language is for reading only:

- Selecting it shows its fields in the sidebar, read only.
- The sidebar belongs to whichever page you last clicked or typed in, including when you move between them with Tab. Scrolling, or the other page following your selection, never takes it.
- Selecting a block in the page you are editing shows the same block in the other language, so you do not have to find it yourself.
- A block can be inspected in the other language but not changed there.
- If a block has no counterpart in the other language, Inka says so. That happens when the two pages were linked rather than translated (so no block was copied from another), for a block added after the translation was made, and when the original block has since been deleted.

## What still needs translating

A translation keeps a record of where each copied block came from, so Inka can tell you what needs doing — without you reading the whole page again:

- **Untranslated** — a block still exactly as it was copied from the original.
- **Out of date** — the original has changed since this block was translated.

When you select a block inside a container, the container's row in the sidebar carries a coloured dot if blocks inside it still need work — blue for untranslated, purple for out of date. Hover over the dot to see how many, for example "2 blocks inside are not translated yet". You do not need the other language open to see these markers; they are there as soon as you open the page.

<block is="picture">

![The sidebar row for a grid container on a new translation, with a blue dot beside its name: blocks inside it are not translated yet.](../images/translations-markers.png)

</block>

An out-of-date marker clears when you do the work: update the block to match the original and save. The record of that is kept in the page's content, so the marker stays cleared for everyone.

## Machine translation

A site can have some languages translated by a machine. A machine translation keeps itself up to date: when the original changes, the blocks that changed are translated again.

When you change a block's words in a machine translation, the block becomes yours, and the machine never writes over it again. To give a block back to the machine, select it, open its **•••** menu and choose **Hand back to machine translation**, then save. The machine translates it afresh from the original. Until it does, the block is shown as not checked.
