# Button-bar settings on the block toolbar

## Why

A block's settings drawn as a row of buttons (an image's Alignment, its
Size, a grid's Columns count) are choices an author makes often, and today
they are only in the sidebar. Many of these blocks have no text formatting,
so their toolbar above the block is nearly empty. Putting those buttons on
the toolbar, when they fit, makes the choice one click on the block.

## What the author sees

Selecting an image block: its toolbar shows the three alignment buttons, and
the five Size buttons too if there is room for them between the toolbar's
start and the canvas's edge. The selected
choice is pressed. Clicking another sets the field, exactly as the sidebar's
buttons do; the sidebar shows the same value, and undo and save treat it the
same. On a block too narrow for a bar, that setting stays in the sidebar only.

## Rules

- **Automatic** (decided): every setting whose widget is a button bar goes up
  when it fits. No flag in the frontend's schema. The button bars are
  Volto's `align`, `buttons` and `size` widgets; a field whose `widget` is one
  of those, in the block's schema as the sidebar draws it (after the
  schema enhancer and field rules, so a hidden field stays hidden).
- **Whole or not at all:** a bar goes up only if all its buttons fit. Never a
  part of one.
- **Order:** after the text formatting and the block's own actions, in the
  order the sidebar lists the fields. A bar that does not fit stays in the
  sidebar only (not in the ⋯ menu: a row of choices does not read as a menu
  item). Show/Hide empty fields stays last, as now.
- **Budget:** one slot (32px) per button, from the toolbar's existing slot
  count, measured to the canvas's edge, as the format buttons are (decided:
  not the block's width), so the toolbar never grows past the canvas.
- **Each button** shows what the sidebar's shows: the action's icon, or its
  short label (Size's "XL"), with its title as the tooltip and accessible name.
  A separator sets the bar apart from the other buttons.
- **Not shown** for a block that can't be edited (a locked template block,
  a read-only one), nor with several blocks selected.
- The setting stays in the sidebar too.

## Approaches

- **In Inka's admin toolbar** (picked): the admin has each block's schema,
  and the toolbar already budgets its width; a click goes through the same
  block change as the sidebar. Every site on Inka gets it with no setup.
- A per-block toolbar action declared by the site (as a table's "add row"):
  opt-in, which the automatic choice rules out, and repeated per block.
- Buttons drawn in the page preview: a second toolbar beside the admin's,
  which could disagree with it.

## Left to the builder

Where the bar's buttons are read from the schema (shared with the sidebar's
schema, not a second derivation); how a value is normalised (a `buttons`
action can be an object with a `style`, as in Volto's ButtonsWidget); the
tests: an image block shows its alignment and size bars, a click sets the
field and the sidebar follows, a toolbar near the canvas's edge leaves a bar off whole, a locked
block shows none.
