# Button-bar settings on the block toolbar: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a selected block's button-bar settings (fields whose widget is `align`, `buttons` or `size`) also appear on its toolbar, whole, when they fit.

**Architecture:** one pure module reads the bars from the block's schema as the sidebar draws it and decides which fit in the pixels the toolbar has left; the toolbar draws them after its block actions and writes a click through View's `onChangeBlock`, the sidebar's own write path.

**Tech Stack:** React (Volto 18 admin), vitest (unit), Playwright admin-mock (integration).

**Spec:** `docs/superpowers/specs/2026-12-21-toolbar-button-bars-design.md`

## Global Constraints

- Automatic: no schema flag. Widgets that count: exactly `align`, `buttons`, `size` (not `image_size`).
- The schema is the one the sidebar draws: field-rule-hidden fields (removed, or `mode: 'hidden'`) never go up.
- A bar goes up whole or not at all; a bar that does not fit is not put in the ⋯ menu.
- Order: format controls, block actions, then bars in sidebar field order, then Show/Hide empty fields.
- None for a read-only/locked block, the page (`PAGE_BLOCK_UID`), or a multi-selection.
- A click writes the field exactly as the sidebar's widget would (the action's `style ?? name`); showing a bar never writes a default.
- Inka is generic: no DDS or client names in code, tests, comments, news.
- Budget correction to the spec: the toolbar's budget is the room from the toolbar's left edge to the canvas's right edge (existing `constrainedMaxWidth`), not the block's width. Bars use that same budget; the spec's "never past the block's width" reads as "never past the canvas".

## Review Focus

- A bar whose current value is absent: the default is shown pressed (by name, or by value), and Align's built-in default `center` when the field has none; nothing is written. → Task 1 tests `pressed falls back to default` / `align defaults to center`.
- `buttons` actions given as objects with a `style` (Volto ButtonsWidget): pressed by deep equality, click writes the `style`. → Task 1 test `object actions`.
- A field hidden by a rule after another field changes (picture's `size` rule on `align: full`; DDS's align-only-when-small): the toolbar re-reads the schema on each render, so the bar disappears with the sidebar's. → Task 3 test `a bar hidden by a field rule leaves the toolbar`.
- Text labels wider than an icon ("Full"): buttons are a fixed 32px with 12px text so the slot count holds. → Task 3 test `never part of a bar, never past the canvas` at three widths.
- An object-list item (table row/cell) selected: its schema is `itemSchema`, the same source the sidebar uses. → Task 1 test via `sidebarBlockSchema` on an `isObjectListItem` entry.

---

### Task 1: Pure module — read bars and fit them

**Files:**
- Create: `packages/volto-hydra/src/utils/toolbarButtonBars.js`
- Create: `packages/volto-hydra/src/utils/toolbarButtonBars.test.js`
- Create: `packages/volto-hydra/src/utils/sidebarBlockSchema.js` (moved from `ParentBlocksWidget.jsx`'s `getFilteredBlockSchema`)
- Modify: `packages/volto-hydra/src/components/Sidebar/ParentBlocksWidget.jsx` (import it instead of the local function; behaviour unchanged)

**Interfaces:**
- Produces:
  - `sidebarBlockSchema(blockPathMap, blockId) -> schema | null` — same logic as today's `getFilteredBlockSchema` (itemSchema for object-list items, else `getResolvedSchema`, then `filterBlocksFields`); keeps the `console.error` on a missing schema.
  - `BUTTON_BAR_WIDGETS = ['align', 'buttons', 'size']`
  - `buttonBarsOf(schema, blockData, intl) -> Bar[]` where `Bar = { field, title, buttons: [{ name, value, label, icon|null, text|null, pressed }] }`, in fieldset order (properties order when the schema has no fieldsets). Skips `mode: 'hidden'` fields. Actions: the field's `actions`, else the widget's Volto default (`align`: `['left','center','right','full']`; `size`: s/m/l; `buttons`: none → no bar); `size` applies `filterActions`. Info map: Volto's `defaultActionsInfo({intl})` from `AlignWidget`/`Size` merged under the field's `actionsInfoMap`; `[iconOrText, label]`, string → `text`, else `icon`; missing → name for both. `value = action.style ?? action.name`. `pressed` = `isEqual(blockData[field], value)`; if no action matches, the default (`field.default`, else `'center'` for align) matched by name then by value.
  - `fitButtonBars(bars, leftoverPx, { buttonWidth = 32, separatorWidth = 8 }) -> { shown: Bar[], leftoverPx }` — in order, a bar costs `n*buttonWidth + separatorWidth`; it is shown if it fits the remaining px, otherwise skipped and the next is tried.

- [ ] **Step 1: Write the failing tests** in `toolbarButtonBars.test.js` (vitest; `intl` from `createIntl({ locale: 'en', messages: {} })`):
  - `reads align, buttons and size bars in fieldset order` — fieldsets `[a: ['size','title'], b: ['align','cols']]`, widgets size/—/align/buttons → fields `['size','align','cols']`.
  - `ignores image_size and other widgets`.
  - `skips a field the rules hide` — `mode: 'hidden'` → absent.
  - `align without actions uses left, center, right, full with Volto icons` — 4 buttons, `icon` set, `label` 'Left'….
  - `size labels come from actionsInfoMap text` — `{full:['Full','Full width']}` → `text: 'Full'`, `label: 'Full width'`.
  - `object actions` — `actions: [{name:'a', style:{'--x':'1'}}]`, block value `{'--x':'1'}` → pressed; button `value` deep-equals the style.
  - `pressed falls back to default` — no value, `default: 'l'` → `l` pressed, and blockData not mutated.
  - `align defaults to center`.
  - `buttons with no actions gives no bar`.
  - `fitButtonBars shows a later bar when an earlier one does not fit` — bars of 5 and 3, 140px → only the 3 (3*32+8=104).
  - `fitButtonBars never splits a bar` — 5-button bar, 160px → none.
  - `sidebarBlockSchema uses itemSchema for an object-list item` and `drops container (blocks) fields`.

- [ ] **Step 2: Run** `pnpm exec vitest run packages/volto-hydra/src/utils/toolbarButtonBars.test.js > /private/tmp/claude-501/s/556279293482/scratchpad/bars-unit.log 2>&1; tail -20 /private/tmp/claude-501/s/556279293482/scratchpad/bars-unit.log` — expect FAIL (module not found).

- [ ] **Step 3: Implement** both modules as specified; move `getFilteredBlockSchema` (and its `filterBlocksFields` import) out of ParentBlocksWidget into `sidebarBlockSchema.js`, and call `sidebarBlockSchema(blockPathMap, blockId)` there.

- [ ] **Step 4: Run** the same command — expect all pass. Also run `pnpm exec vitest run packages/volto-hydra/src > /private/tmp/claude-501/s/556279293482/scratchpad/unit-all.log 2>&1` — expect no new failures.

- [ ] **Step 5: Commit** `git commit -- <files>` "Read a block's button-bar settings and fit them in the toolbar's room".

### Task 2: Toolbar draws the bars; a click writes the field

**Files:**
- Modify: `packages/volto-hydra/src/components/Toolbar/SyncedSlateToolbar.jsx`
- Modify: `packages/volto-hydra/src/components/Iframe/View.jsx` (pass `onChangeBlock={onChangeBlock}` to `SyncedSlateToolbar` at ~7066)
- Test: `tests-playwright/integration/toolbar-button-bars.spec.ts`

**Interfaces:**
- Consumes: `sidebarBlockSchema`, `buttonBarsOf`, `fitButtonBars` (Task 1); View's `onChangeBlock(blockId, newBlockData)`.
- Produces (DOM, for tests and docs): each bar is `<div role="group" class="toolbar-button-bar" data-field="<field>" aria-label="<title>">` with a 1px left separator; each button `<button type="button" aria-label="<label>" title="<label>" aria-pressed>`, fixed 32px wide, 12px text.

- [ ] **Step 1: Write the failing test** `a picture's alignment is on its toolbar, and a click sets it in the sidebar too`: login, `navigateToEdit('/test-page')`, `clickBlockInIframe('block-2-uuid')`; expect `.quanta-toolbar .toolbar-button-bar[data-field="align"] button` count 4 with labels Left, Center, Right, Full and Center `aria-pressed="true"`; click Left; expect Left pressed on the toolbar and the sidebar's `#sidebar-properties .field-wrapper-align` Left radio checked; the picture in the iframe gets the left alignment (the fixture frontend's rendered class/attribute for align — read the picture renderer to pick it).

- [ ] **Step 2: Run** `pnpm build:test && HYDRA_PORT_BASE=9410 node scripts/with-ports.mjs pnpm exec playwright test --project=admin-mock tests-playwright/integration/toolbar-button-bars.spec.ts --retries=0 --reporter=line > /private/tmp/claude-501/s/556279293482/scratchpad/bars-e2e.log 2>&1` — expect FAIL (no `.toolbar-button-bar`).

- [ ] **Step 3: Implement** in SyncedSlateToolbar:
  - `const intl = useIntl()` with the other hooks (before any early return).
  - After `revealOnToolbar`'s inputs are known: `const leftoverPx = availableForButtons - (slotsUsedBySlate + visibleBlockActions.length) * BUTTON_WIDTH`; when `selectedBlock !== PAGE_BLOCK_UID && !blockIsReadonly && !isMultiSelected`, `fitButtonBars(buttonBarsOf(sidebarBlockSchema(blockPathMap, selectedBlock), block, intl), leftoverPx)`, else nothing shown.
  - `revealOnToolbar` then needs `leftoverPx` after bars ≥ `BUTTON_WIDTH` (replacing its slot test).
  - Render the bars between the block-action buttons and the reveal toggle, `pointerEvents: 'auto'`, pressed style `#e8e8e8` like the link button.
  - Click: `await flushEdits(); onChangeBlock(selectedBlock, { ...getBlock(selectedBlock), [field]: value })`.

- [ ] **Step 4: Run** the Step 2 command — expect PASS. Then the existing toolbar specs: `… playwright test --project=admin-mock tests-playwright/integration/quanta-toolbar.spec.ts tests-playwright/integration/mock-toolbar-without-link.spec.ts …` — expect no failures.

- [ ] **Step 5: Commit** "A block's button-bar settings are on its toolbar when they fit".

### Task 3: Fit, hiding and gates, end to end

**Files:**
- Modify: `tests-playwright/integration/toolbar-button-bars.spec.ts`
- Create: `tests-playwright/fixtures/content/templates/locked-picture-snippet/data.json` — modelled on `templates/snippet-template` (UID `locked-picture-snippet-uid`, instance `locked-picture-def-instance`): `locked-picture` (`picture` with a data-URL image, `align: "center"`, `@template` slot `locked-picture`, `fixed: true`, `readOnly: true`) and `editable-picture` (`picture`, slot `editable-picture`, `fixed: false`).
- Create: `tests-playwright/fixtures/content/locked-picture-page/data.json` — modelled on `inserted-template-test-page`: one instance `locked-picture-instance` of the snippet holding both pictures, plus a text block before it.
- Modify (if any test counts the templates or snippets offered): that test's expected count, with a line in the commit saying why.
- Modify (only if a test fails for a real reason): `SyncedSlateToolbar.jsx`

The fixture comes first: a locked template block with a button-bar setting exists nowhere in the fixtures today (locked ones are text, slider, grid, columns and dates). Before adding it, `grep -rn "templates/\|snippet" tests-playwright/integration` for tests that count templates in a picker, and run those after adding it.

**Interfaces:**
- Consumes: Task 2's DOM.

- [ ] **Step 1: Write the tests:**
  - `never part of a bar, never past the canvas` — for viewport widths 1280, 1000, 900: select `block-2-uuid`; the align bar has 0 or 4 buttons; the `.quanta-toolbar` right edge ≤ `#previewIframe` right edge + 1; at 1280 it has 4.
  - `a bar hidden by a field rule leaves the toolbar` — select the picture, clear its image in the sidebar; the picture's rule hides `align` without a url, so the sidebar's align field and the toolbar's align bar are both gone.
  - `none on a locked template block, back once the template is unlocked` — uses the new fixture below. Select the locked picture: `.toolbar-button-bar` count 0 (and the sidebar shows it read-only). Select the editable picture of the same instance: the align bar is there. Unlock the template (`.quanta-toolbar .template-lock-toggle`), select the formerly locked picture: its align bar is there.
  - `none with several blocks selected` — select `block-2-uuid`, escape, Meta/Control+click `block-5-linked-image`, `waitForMultiSelectOutlines(2)`; `.toolbar-button-bar` count 0.
  - `the eye stays last` — on a block with a revealable field and a bar (pick from fixtures: a picture with an `optionalOnCanvas` field, else skip this bullet and say so in the commit), the reveal toggle's x is greater than the last bar button's.

- [ ] **Step 2: Run** the spec — expect PASS; fix the toolbar only for a real failure, re-run, save the log.

- [ ] **Step 3: Commit** "Tests: button bars fit whole, follow field rules, and stay off multi-selections".

### Task 4: Docs and news

**Files:**
- Modify: `docs/editor-guide/selecting-blocks.md` (the toolbar section: what goes up, whole-or-nothing, order, not on locked or several blocks)
- Create: `packages/volto-hydra/news/+toolbar-button-bars.feature`

- [ ] **Step 1:** Write both in plain words, no client names.
- [ ] **Step 2: Commit** "Docs: button-bar settings on the toolbar".

Then push the branch and open a draft PR (Inka trailers), and let CI run the full suite.
