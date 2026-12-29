/**
 * The state menu's entries: one list of things that change what this document
 * is and who can reach it.
 *
 * Named to not collide with StateMenu.jsx. It was `stateMenu.js`, which differs
 * from the component only by case — fine on Linux, and on macOS webpack
 * resolved `./StateMenu` to THIS file, because .js is tried before .jsx. The
 * component then had no default export and the build broke in a way that named
 * neither file as the problem.
 *
 * Plone keeps workflow, sharing and working copies in three separate screens.
 * They answer one question — who can do what, when — so they are one list of
 * choices here, each saying what it will do before it does it.
 *
 * Pure, so the rules below are testable without mounting a toolbar.
 */

/**
 * Staying where you are, and changing anything else that matters here.
 *
 * Reserved id in the contract. It was called `access` and offered only
 * permissions, which was too narrow: it is the entry for the state the
 * document is ALREADY in, so it carries whatever matters in that state — who
 * can reach it, what it is called, whether it is listed, when it expires. An
 * already-published document has no publish transition, so without this there
 * is nowhere to change any of that.
 */
export const UPDATE_ID = 'update';

/** The one field the adapter's fields per role are drawn as. */
const PRINCIPALS = 'principals';

/**
 * Whether the adapter named one of its own vocabularies for a field. Plone's
 * are `{ '@id' }`, which Volto has widgets for.
 */
const isOverTerms = ({ vocabulary }) =>
  typeof vocabulary === 'string' && vocabulary !== PRINCIPALS;

/**
 * The adapter's form as Volto's form draws it, and back.
 *
 * The contract has a field per role, each over the `principals` vocabulary: who
 * holds it. An editor thinks the other way round — this person, those roles —
 * and would otherwise search for the same name once per role. So those fields
 * are drawn as one (PrincipalsWidget), and written as the adapter had them. A
 * field over any other vocabulary of the adapter's is searched (TermsWidget).
 *
 * @param {object} form - `{ schema, data }`, as the adapter gave it
 * @param {string} path - the page it is about
 */
export function drawable({ schema: asked, data }, path) {
  const schema = Object.values(asked.properties).some(isOverTerms)
    ? {
        ...asked,
        properties: Object.fromEntries(
          Object.entries(asked.properties).map(([id, field]) => [
            id,
            isOverTerms(field) ? { ...field, widget: 'terms' } : field,
          ]),
        ),
      }
    : asked;
  const roles = Object.entries(schema.properties)
    .filter(([, field]) => field.vocabulary === PRINCIPALS)
    .map(([id, { title, choices }]) => ({ id, title, choices }));
  if (!roles.length)
    return { schema, data, changed: (id, value) => ({ [id]: value }) };

  const isRole = (name) => roles.some((role) => role.id === name);
  const pick = (from, wanted) =>
    Object.fromEntries(Object.entries(from).filter(([name]) => wanted(name)));
  const notRole = (name) => !isRole(name);
  let drawn = false;
  return {
    schema: {
      ...schema,
      properties: {
        [PRINCIPALS]: {
          title: 'Who has access here',
          widget: PRINCIPALS,
          roles: roles.map(({ id, title }) => ({ id, title })),
          choices: roles[0].choices,
          path,
        },
        ...pick(schema.properties, notRole),
      },
      // Where the first role's field was.
      fieldsets: schema.fieldsets.map((fieldset) => ({
        ...fieldset,
        fields: fieldset.fields.flatMap((name) => {
          if (notRole(name)) return [name];
          if (drawn) return [];
          drawn = true;
          return [PRINCIPALS];
        }),
      })),
    },
    data: { ...pick(data, notRole), [PRINCIPALS]: pick(data, isRole) },
    changed: (id, value) => (id === PRINCIPALS ? value : { [id]: value }),
  };
}

/**
 * @param {object} pas - PermissionsAndState from `state.get`
 * @param {object} forms - TransitionForms from `state.getForms`
 * @param {object} [options]
 * @param {boolean} [options.saving] - the entries save the edits as well
 * @param {boolean} [options.many] - they are about several pages
 */
export function menuEntriesFrom(
  pas,
  forms,
  { saving = false, many = false } = {},
) {
  const current = pas?.state?.name;

  const moves = (pas?.transitions ?? [])
    // A transition to where we already are cannot have an effect, so offering
    // it invites a click that does nothing. Kept when the adapter cannot say
    // where it leads — Plone's @workflow names no destination, and dropping
    // those would empty its menu entirely.
    .filter((t) => t.targetState === undefined || t.targetState !== current)
    .filter((t) => !(saving && t.edits === 'discarded'))
    .map((t) => ({
      ...entry(t.id, t.label, 'transition', forms),
      description: t.description,
      // Whether committing ends with the editor somewhere else. The dialog
      // says so first.
      relocates: Boolean(t.relocates),
      // Whether saved edits go in the copy it makes.
      copies: t.edits === 'copied',
    }));

  // A save can always leave the state alone. Otherwise there has to be
  // something else to change.
  if (!saving && !asks(forms?.[UPDATE_ID])) return moves;
  return [
    {
      ...entry(UPDATE_ID, keepLabel(pas.state, many), 'update', forms),
      description: pas.state.description,
      // Nothing for the adapter to do but save.
      onlySaves: !forms?.[UPDATE_ID],
    },
    ...moves,
  ];
}

function keepLabel({ name, label }, many) {
  if (!many) return `Keep it ${label}`;
  return name === undefined ? 'Keep them as they are' : `Keep them ${label}`;
}

const asks = (form) => Object.keys(form?.schema?.properties ?? {}).length > 0;

function entry(id, label, kind, forms) {
  const form = forms?.[id];
  return {
    id,
    label,
    kind,
    schema: form?.schema ?? null,
    data: form?.data ?? {},
    // Nothing to ask means the dialog is a sentence and a confirm rather than
    // an empty form. An adapter that offered no form at all lands here too.
    asks: asks(form),
  };
}
