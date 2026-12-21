/**
 * A block's button-bar settings on its toolbar. A field whose widget draws a
 * row of buttons in the sidebar (Volto's align, buttons and size widgets) goes
 * on the toolbar too when the whole row fits: never part of one.
 *
 * Each button shows and writes what the sidebar's does (Volto's ButtonsWidget):
 * an action is a name or { name, style }, its value `style ?? name`, its look
 * `[iconOrText, label]` from the widget's own defaults under the field's
 * `actionsInfoMap`. Showing a bar writes nothing: the default is only shown
 * pressed.
 */
import { isEqual } from 'lodash';
import { defaultActionsInfo as alignActionsInfo } from '@plone/volto/components/manage/Widgets/AlignWidget';
import { defaultActionsInfo as sizeActionsInfo } from '@plone/volto/components/manage/Widgets/Size';

export const BUTTON_BAR_WIDGETS = ['align', 'buttons', 'size'];

// The actions and default each widget uses when the field names none (as
// AlignWidget and SizeWidget do).
const WIDGET_DEFAULTS = {
  align: { actions: ['left', 'center', 'right', 'full'], default: 'center', info: alignActionsInfo },
  size: { actions: ['s', 'm', 'l'], info: sizeActionsInfo },
  buttons: { actions: [] },
};

const fieldsInOrder = (schema) =>
  schema.fieldsets
    ? schema.fieldsets.flatMap((fs) => fs.fields || [])
    : Object.keys(schema.properties || {});

const actionsOf = (def, widget) => {
  const actions = def.actions || WIDGET_DEFAULTS[widget].actions;
  if (widget !== 'size' || !def.filterActions?.length) return actions;
  return actions.filter((a) => def.filterActions.includes(typeof a === 'string' ? a : a.name));
};

/**
 * The bars a schema has, in the order the sidebar lists its fields:
 * `[{ field, title, buttons: [{ name, value, label, icon, text, pressed }] }]`.
 */
export function buttonBarsOf(schema, blockData, intl) {
  if (!schema) return [];
  const bars = [];
  for (const field of fieldsInOrder(schema)) {
    const def = schema.properties?.[field];
    if (!def || def.mode === 'hidden' || !BUTTON_BAR_WIDGETS.includes(def.widget)) continue;
    const widgetDefaults = WIDGET_DEFAULTS[def.widget];
    const actions = actionsOf(def, def.widget).map((a) =>
      typeof a === 'string' ? { name: a, value: a } : { name: a.name, value: a.style ?? a.name },
    );
    if (actions.length === 0) continue;

    const info = { ...(widgetDefaults.info ? widgetDefaults.info({ intl }) : {}), ...(def.actionsInfoMap || {}) };
    const current = blockData?.[field];
    let pressedName = actions.find((a) => isEqual(current, a.value))?.name;
    if (pressedName === undefined) {
      const dflt = def.default ?? widgetDefaults.default;
      if (dflt !== undefined) {
        pressedName =
          (typeof dflt === 'string' && actions.find((a) => a.name === dflt)?.name) ||
          actions.find((a) => isEqual(dflt, a.value))?.name;
      }
    }

    bars.push({
      field,
      title: def.title || field,
      buttons: actions.map(({ name, value }) => {
        const [iconOrText, label] = info[name] ?? [name, name];
        const isText = typeof iconOrText === 'string';
        return {
          name,
          value,
          label: label || name,
          icon: isText ? null : iconOrText,
          text: isText ? iconOrText : null,
          pressed: name === pressedName,
        };
      }),
    });
  }
  return bars;
}

// Room each side of a text label inside its button.
export const TEXT_PADDING = 12;

/**
 * A button's width: the standard one, or for a text label too long for it,
 * the text's own width (`textWidth(text)` measures it) and its padding. The
 * toolbar draws each button at this width, so the room counted is the room
 * taken.
 */
export function buttonWidthOf(button, { buttonWidth = 32, textWidth } = {}) {
  if (!button.text) return buttonWidth;
  if (!textWidth) throw new Error('buttonWidthOf: a text button needs textWidth to measure it');
  return Math.max(buttonWidth, Math.ceil(textWidth(button.text)) + TEXT_PADDING);
}

/**
 * The bars that fit in `leftoverPx`, in order: a bar costs its buttons'
 * widths and its separator. One that does not fit is skipped whole, and the
 * next is tried.
 */
export function fitButtonBars(bars, leftoverPx, { buttonWidth = 32, separatorWidth = 8, textWidth } = {}) {
  const shown = [];
  let left = leftoverPx;
  for (const bar of bars) {
    const cost =
      bar.buttons.reduce((sum, button) => sum + buttonWidthOf(button, { buttonWidth, textWidth }), 0) +
      separatorWidth;
    if (cost <= left) {
      shown.push(bar);
      left -= cost;
    }
  }
  return { shown, leftoverPx: left };
}
