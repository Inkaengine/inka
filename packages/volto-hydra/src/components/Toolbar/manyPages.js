/**
 * What the state dialog says of several pages at once.
 *
 * An adapter only ever answers about one page. The admin asks it about each,
 * and these put the answers together: the choices every page has, and the
 * fields every page takes. `dataFor` takes them apart again, for the one call
 * per page that makes the change.
 */
import isEqual from 'lodash/isEqual';
import { UPDATE_ID } from './menuEntries';

/** Whether a page is already where a transition would put it. */
export const isThere = (pas, transition) =>
  transition.targetState !== undefined &&
  transition.targetState === pas.state.name;

const offers = (pas, { id, label }) =>
  pas.transitions.some((t) => t.id === id && t.label === label);

/** @param {object[]} all - PermissionsAndState, one per page */
export function commonState(all) {
  if (all.length === 1) return all[0];
  const [first] = all;
  // A page with no workflow has nothing to change with the others.
  if (all.some((pas) => !pas.state)) return { state: null, transitions: [] };
  const transitions = new Map(
    all.flatMap((pas) => pas.transitions).map((t) => [t.id, t]),
  );
  return {
    state: all.every((pas) => pas.state.name === first.state.name)
      ? first.state
      : { name: undefined, label: 'Different states' },
    transitions: [...transitions.values()].filter(
      (t) =>
        // One that takes the editor elsewhere can take them to only one place.
        !t.relocates &&
        all.every((pas) => offers(pas, t) || isThere(pas, t)),
    ),
  };
}

/** What each page has where they agree, and in a list what they all have. */
function commonValue(values) {
  const [first, ...rest] = values;
  if (Array.isArray(first)) {
    return first.filter((each) => rest.every((list) => list.includes(each)));
  }
  return rest.every((value) => isEqual(value, first)) ? first : undefined;
}

function commonForm(forms) {
  const [first] = forms;
  const isCommon = (name) =>
    !first.schema.properties[name].onePage &&
    forms.every((form) => name in form.schema.properties);
  const names = Object.keys(first.schema.properties).filter(isCommon);
  return {
    schema: {
      ...first.schema,
      fieldsets: first.schema.fieldsets.map((fieldset) => ({
        ...fieldset,
        fields: fieldset.fields.filter(isCommon),
      })),
      properties: Object.fromEntries(
        names.map((name) => [name, first.schema.properties[name]]),
      ),
    },
    data: Object.fromEntries(
      names
        .map((name) => [name, commonValue(forms.map(({ data }) => data[name]))])
        .filter(([, value]) => value !== undefined),
    ),
  };
}

/** @param {object[]} all - TransitionForms, one per page */
export function commonForms(all) {
  if (all.length === 1) return all[0];
  const ids = new Set(all.flatMap((forms) => Object.keys(forms)));
  const common = {};
  for (const id of ids) {
    // A page already where a transition leads has no form for it.
    const forms = all.filter((each) => each[id]).map((each) => each[id]);
    common[id] = commonForm(forms);
  }
  const update = common[UPDATE_ID];
  if (
    update &&
    (!all.every((forms) => forms[UPDATE_ID]) ||
      !Object.keys(update.schema.properties).length)
  ) {
    delete common[UPDATE_ID];
  }
  return common;
}

/**
 * What to send for one page: what was changed, except that in a list only what
 * was added and what was taken away, so that each page keeps what else it has.
 *
 * @param {object} form - this page's own
 * @param {object} shown - the common data the editor was shown
 * @param {object} changed - what they changed of it
 */
export function dataFor(form, shown, changed) {
  return Object.fromEntries(
    Object.entries(changed).map(([name, value]) => {
      const own = form.data[name];
      if (!Array.isArray(own) || !Array.isArray(value)) return [name, value];
      const removed = (shown[name] ?? []).filter((each) => !value.includes(each));
      return [
        name,
        [...new Set([...own.filter((each) => !removed.includes(each)), ...value])],
      ];
    }),
  );
}
