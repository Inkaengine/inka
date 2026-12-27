import React, { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';
import { useHistory } from 'react-router-dom';
import InlineForm from '@plone/volto/components/manage/Form/InlineForm';
import { getContent } from '@plone/volto/actions';
import { useContentState } from './useContentState';
import { drawable, menuEntriesFrom, UPDATE_ID } from './menuEntries';
import './StateMenu.css';

/** A choice's name, in the middle of the button's sentence. */
const inSentence = (label) => label.charAt(0).toLowerCase() + label.slice(1);

/**
 * Status and access, in one dialog.
 *
 * Rendered into Volto's own state slot in the More menu, so it inherits being
 * available in view mode as well as edit, and publishing does not require
 * opening the editor. With `save`, beside Save while editing, what is being
 * edited is saved in the same step: publishing on its own would publish what is
 * stored, not what is on the screen.
 *
 * Every choice stays in sight, each saying what it does, and under them what
 * the CMS asks for the one chosen. What that is, is not the admin's business —
 * WordPress asks for a date and a password, Drupal for a revision log, Plone
 * for dates and who has access.
 *
 * With `pages`, it is about all of them: the choices and the fields they share,
 * and what is chosen is done to each. That is Contents' dialog.
 *
 * Nothing fires on choosing. That is the whole difference from the component it
 * replaces.
 */
const StateMenu = ({ pathname, closeMenu, save, pages, onDone }) => {
  const many = Boolean(pages);
  const paths = many ? pages.map(({ path }) => path) : [pathname];
  const dispatch = useDispatch();
  const history = useHistory();
  const { pas, forms, error, loadForms, transition, transitionEach } =
    useContentState(paths);

  // The entry's ID, as its form may still be on its way when it is chosen.
  // Saving keeps the state unless told otherwise, and so does Contents, where
  // tags, dates and sharing are as likely to be what the editor came for. In the
  // More menu they would push the rest of it out of sight.
  const [chosenId, setChosenId] = useState(save || many ? UPDATE_ID : null);
  // What the editor has changed in each choice's form. Only that is sent: the
  // rest is as it was when the form came, and the page may have been edited since.
  const [changes, setChanges] = useState({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  // Of several pages, those that refused, and why.
  const [failed, setFailed] = useState([]);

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

  if (failed.length) {
    const titles = new Map(pages.map(({ path, title }) => [path, title]));
    return (
      <div className="state-menu">
        <p>{`Changed ${pages.length - failed.length} of ${pages.length}. These were not:`}</p>
        <ul>
          {failed.map(({ path, message }) => (
            <li key={path}>
              <strong>{titles.get(path)}</strong> {message}
            </li>
          ))}
        </ul>
        <button
          className="state-commit"
          onClick={() => onDone(failed.map(({ path }) => path))}
        >
          Close
        </button>
      </div>
    );
  }

  const entries = menuEntriesFrom(pas, forms, { saving: Boolean(save), many });
  const chosen = entries.find((entry) => entry.id === chosenId) ?? null;
  const changed = changes[chosenId] ?? {};
  const form = chosen?.asks
    ? drawable(
        { schema: chosen.schema, data: { ...chosen.data, ...changed } },
        paths[0],
      )
    : null;

  const commit = async () => {
    setBusy(true);
    setFailure(null);

    try {
      if (save) {
        const next = await save(
          chosen.onlySaves ? null : { id: chosen.id, data: changed },
        );
        closeMenu?.();
        // The form refused, and is showing the author what to fix.
        if (next) history.push(next);
        return;
      }
      if (many) {
        const refused = await transitionEach(chosen.id, changed);
        if (refused.length) setFailed(refused);
        else onDone([]);
        return;
      }
      const result = await transition(chosen.id, changed);
      setChosenId(null);
      setChanges({});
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

  const does = chosen && inSentence(chosen.label);
  const keeps = many && chosenId === UPDATE_ID;
  const button = save
    ? `Save and ${does}`
    : keeps
      ? 'Save changes'
      : chosen?.label;
  const nothingToDo = keeps && !Object.keys(changed).length;

  return (
    <div className="state-menu">
      {save ? (
        <h2 className="state-title">Save this page and…</h2>
      ) : (
        <>
          <span className="state-label">
            {many ? `State and settings of ${pages.length} pages` : 'State'}
          </span>
          <span className={`state-current state-${pas.state.name}`}>
            {pas.state.label}
          </span>
        </>
      )}
      <div
        className="state-menu-list"
        role="radiogroup"
        aria-label={save ? 'Save this page and' : 'State'}
      >
        {entries.map((entry) => (
          <label
            key={entry.id}
            className={`state-menu-entry state-menu-${entry.kind}`}
            data-entry-id={entry.id}
          >
            <input
              type="radio"
              name="state-menu"
              checked={entry.id === chosenId}
              onChange={() => {
                setFailure(null);
                setChosenId(entry.id);
              }}
            />
            <span className="state-entry-label">{entry.label}</span>
            {entry.description && (
              <span className="state-entry-does">{entry.description}</span>
            )}
          </label>
        ))}
      </div>
      {entries.length === 0 && (
        // Not an error: a document can legitimately have nowhere to go and
        // no per-document grants to hand out.
        <p className="state-menu-empty">Nothing to change from here.</p>
      )}

      {form && (
        <InlineForm
          key={chosen.id}
          schema={form.schema}
          formData={form.data}
          onChangeField={(id, value) =>
            setChanges((all) => ({
              ...all,
              [chosen.id]: { ...all[chosen.id], ...form.changed(id, value) },
            }))
          }
        />
      )}

      {chosen?.relocates && (
        // Said before committing, not discovered after: this ends with the
        // editor looking at a different document.
        <p className="state-relocates">
          {save && chosen.copies
            ? 'Your changes go in the copy, and this will take you to it.'
            : 'This will take you to the other copy.'}
        </p>
      )}

      {failure && <p className="state-error">{failure}</p>}

      {chosen && (
        <button
          className="state-commit"
          onClick={commit}
          disabled={busy || !forms || nothingToDo}
        >
          {busy ? 'Working…' : button}
        </button>
      )}
    </div>
  );
};

export default StateMenu;
