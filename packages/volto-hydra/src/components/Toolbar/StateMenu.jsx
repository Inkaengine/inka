import React, { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';
import { useHistory } from 'react-router-dom';
import InlineForm from '@plone/volto/components/manage/Form/InlineForm';
import { getContent } from '@plone/volto/actions';
import { useContentState } from './useContentState';
import { drawable, menuEntriesFrom, UPDATE_ID } from './menuEntries';
import './StateMenu.css';

/**
 * Status and access, in one list.
 *
 * Rendered into Volto's own state slot in the More menu — a compact control
 * inside an <li>, not a panel — so it inherits being available in view mode as
 * well as edit, and publishing does not require opening the editor.
 *
 * Two states. The list of things that change what this document is or who can
 * reach it, and then the one you chose: a plain confirm where the CMS asks for
 * nothing, the adapter's own schema where it does. What the schema contains is
 * not the admin's business — WordPress asks for a date and a password, Drupal
 * for a revision log, Plone for effective and expiration dates and, on the
 * access entry, a field per role.
 *
 * Nothing fires on the click that opened this. That is the whole difference
 * from the component it replaces.
 *
 * With `save`, what is being edited is saved in the same step. Publishing on its
 * own would publish what is stored, not what is on the screen.
 */
const StateMenu = ({ pathname, closeMenu, save }) => {
  const dispatch = useDispatch();
  const history = useHistory();
  const { pas, forms, error, loadForms, transition } =
    useContentState(pathname);

  // The entry's ID, as its form may still be on its way when it is chosen.
  const [chosenId, setChosenId] = useState(null);
  // What the editor has changed, over what the adapter's form came with.
  const [changes, setChanges] = useState({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  useEffect(() => {
    loadForms();
  }, [loadForms]);

  // Matches what Volto does for content with no workflow: no control, rather
  // than a disabled one. An adapter that does not advertise `state` lands here
  // too, and so does one whose session has expired — the error below says so.
  if (!pas?.state && !error) return null;

  if (error) {
    return (
      <div className="state-menu">
        <span className="state-label">State</span>
        <p className="state-error">{error.message ?? String(error)}</p>
      </div>
    );
  }

  const entries = menuEntriesFrom(pas, forms, { saving: Boolean(save) });

  const choose = (entry) => {
    setFailure(null);
    setChosenId(entry.id);
    setChanges({});
  };
  const chosen = entries.find((entry) => entry.id === chosenId) ?? null;
  const formData = { ...chosen?.data, ...changes };
  const form = chosen?.asks
    ? drawable({ schema: chosen.schema, data: formData }, pathname)
    : null;

  const commit = async () => {
    setBusy(true);
    setFailure(null);

    try {
      if (save) {
        const next = await save({ id: chosen.id, data: formData });
        closeMenu?.();
        // The form refused, and is showing the author what to fix.
        if (next) history.push(next);
        return;
      }
      const result = await transition(chosen.id, formData);
      setChosenId(null);
      // Volto closed this menu after acting, and so must we — it survives a
      // route change, so leaving it open means the next thing the user opens
      // is a menu describing the document they just left.
      closeMenu?.();
      if (result?.redirect) {
        // Checking out a copy puts the draft at a different path. Staying here
        // would show the published version while the draft sat elsewhere
        // unedited — so the session follows.
        history.push(result.redirect);
        return;
      }
      // The document itself may have moved with the transition — a new
      // effective date, a slug — so the view re-reads rather than keep
      // rendering what it had.
      dispatch(getContent(pathname));
    } catch (err) {
      // Stays open, showing why. Closing on failure would look exactly like
      // succeeding.
      setFailure(err.message ?? String(err));
    } finally {
      setBusy(false);
    }
  };

  if (chosen) {
    return (
      <div className="state-menu state-menu-chosen">
        <button className="state-back" onClick={() => setChosenId(null)}>
          ← {pas.state.label}
        </button>

        {chosen.kind === UPDATE_ID ? (
          <p className="state-consequence">
            {`Stays ${pas.state.label}. Everything below applies to it as it is
              — who can reach it, and how it appears.`}
          </p>
        ) : (
          forms &&
          !chosen.asks && (
            <p className="state-consequence">
              {`“${chosen.label}” takes effect immediately. This CMS asks for nothing else.`}
            </p>
          )
        )}

        {form && (
          <InlineForm
            schema={form.schema}
            formData={form.data}
            onChangeField={(id, value) =>
              setChanges((data) => ({ ...data, ...form.changed(id, value) }))
            }
            title={chosen.label}
          />
        )}

        {save && (
          <p className="state-saves">
            {chosen.copies
              ? 'Your changes go in the copy. This page stays as it is.'
              : 'Your changes are saved with it.'}
          </p>
        )}

        {chosen.relocates && (
          // Said before committing, not discovered after: this ends with the
          // editor looking at a different document.
          <p className="state-relocates">
            This will take you to the copy you will be working on.
          </p>
        )}

        {failure && <p className="state-error">{failure}</p>}

        <button
          className="state-commit"
          onClick={commit}
          disabled={busy || !forms}
        >
          {busy ? 'Working…' : save ? `Save: ${chosen.label}` : chosen.label}
        </button>
      </div>
    );
  }

  return (
    <div className="state-menu">
      <span className="state-label">State</span>
      <span className={`state-current state-${pas.state.name}`}>
        {pas.state.label}
      </span>
      <ul className="state-menu-list">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              className={`state-menu-entry state-menu-${entry.kind}`}
              data-entry-id={entry.id}
              onClick={() => choose(entry)}
            >
              {entry.label}
            </button>
          </li>
        ))}
        {entries.length === 0 && (
          // Not an error: a document can legitimately have nowhere to go and
          // no per-document grants to hand out.
          <li className="state-menu-empty">Nothing to change from here.</li>
        )}
      </ul>
    </div>
  );
};

export default StateMenu;
