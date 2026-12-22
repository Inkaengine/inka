/**
 * Mineral (Paper 3.9, "Save, then what happens"): Save asks what happens to
 * the page after it is saved.
 *
 * The choices are the page's own: keep the state it has, or any transition
 * its workflow offers this author now (the CMS's @workflow: a writer sees
 * "Submit for publication", an editor "Publish" too). A transition that
 * publishes can carry a publishing date, which the CMS takes as the page's
 * effective date. Choosing does nothing until Save: the page is saved first,
 * as Save always saved it, and the transition is made after, on the saved
 * page.
 *
 * Ctrl+S still saves at once and leaves the state as it is, and a page with
 * no workflow, or none this author may move, saves at once too.
 */
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { defineMessages, useIntl } from 'react-intl';
import { useDispatch, useStore } from 'react-redux';
import { useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import Toast from '@plone/volto/components/manage/Toast/Toast';
import { getContent, getWorkflow } from '@plone/volto/actions';
import { TRANSITION_WORKFLOW } from '@plone/volto/constants/ActionTypes';
import { flattenToAppURL, getBaseUrl } from '@plone/volto/helpers/Url/Url';
import { saveNow } from './leaving';

const messages = defineMessages({
  save: { id: 'Save', defaultMessage: 'Save' },
  saveCount: {
    id: '{count, plural, one {Save one change} other {Save # changes}}',
    defaultMessage:
      '{count, plural, one {Save one change} other {Save # changes}}',
  },
  afterSaving: { id: 'After saving', defaultMessage: 'After saving' },
  keep: { id: 'Keep it {state}', defaultMessage: 'Keep it {state}' },
  keepHint: {
    id: 'Saved, and nothing else changes',
    defaultMessage: 'Saved, and nothing else changes',
  },
  date: { id: 'Publishing date', defaultMessage: 'Publishing date' },
  now: { id: 'Now', defaultMessage: 'Now' },
  pick: { id: 'Pick a date', defaultMessage: 'Pick a date' },
  shortcut: {
    id: '{keys} saves at once and leaves the state as it is.',
    defaultMessage: '{keys} saves at once and leaves the state as it is.',
  },
  cancel: { id: 'Cancel', defaultMessage: 'Cancel' },
  saveAnd: { id: 'Save and {action}', defaultMessage: 'Save and {action}' },
  failed: {
    id: 'Saved, but “{transition}” did not go through',
    defaultMessage: 'Saved, but “{transition}” did not go through',
  },
});

const KEEP = '';

/** A transition that publishes: "publish", "publish_internally", not "unpublish". */
const publishes = (id) => /(^|_)publish(_|$)/.test(id) && !/^un/.test(id);

const transitionId = (transition) =>
  (transition['@id'] || '').split('/').pop();

/** "2026-12-09T14:30", for a datetime-local field, in the author's time. */
const localInput = (date) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const SAVE = '#toolbar-save';

const SavePanel = ({ changesNow, flush, title }) => {
  const intl = useIntl();
  const dispatch = useDispatch();
  const store = useStore();
  const { pathname } = useLocation();
  const editing = /\/edit\/?$/.test(pathname);
  const path = getBaseUrl(pathname);

  const [workflow, setWorkflow] = useState(null);
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(KEEP);
  const [when, setWhen] = useState(null);
  const [place, setPlace] = useState(null);
  const [count, setCount] = useState(0);
  const latest = useRef(changesNow);
  latest.current = changesNow;
  const flushEdits = useRef(flush);
  flushEdits.current = flush;
  const panel = useRef();

  // The page's own workflow, read when its editor opens: what state it is in
  // and what this author may do with it.
  useEffect(() => {
    if (!editing) return;
    let gone = false;
    Promise.resolve(dispatch(getWorkflow(path)))
      .then((result) => {
        if (!gone) setWorkflow(result);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [editing, path, dispatch]);

  const transitions = workflow?.transitions || [];
  const asks = editing && transitions.length > 0;

  // Save opens the panel, by the button only: Ctrl+S is not a click.
  useEffect(() => {
    if (!asks) return undefined;
    const onClick = (event) => {
      const button = event.target?.closest?.(SAVE);
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = button.getBoundingClientRect();
      setPlace({ anchor: rect, top: rect.top, left: rect.right + 12 });
      setChoice(KEEP);
      setWhen(null);
      setCount(latest.current().length);
      setOpen((was) => !was);
      // What was just typed on the page counts too, once it reaches the form.
      Promise.resolve(flushEdits.current?.())
        .catch(() => {})
        .then(() =>
          setTimeout(() => setCount(latest.current().length), 50),
        );
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [asks]);

  // Closed by Escape, and by a click anywhere else.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onDown = (event) => {
      if (panel.current?.contains(event.target)) return;
      if (event.target?.closest?.(SAVE)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);

  // The panel stays on screen. Beside Save when there is room (the rail on
  // the left); else on Save's other side (the tablet's rail on the right);
  // else above it (the phone's rail along the bottom). Measured once drawn.
  useLayoutEffect(() => {
    const el = panel.current;
    const anchor = place?.anchor;
    if (!open || !el || !anchor) return;
    const gap = 12;
    const edge = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let { left, top } = { left: anchor.right + gap, top: anchor.top };
    if (left + w > vw - edge) {
      left = anchor.left - gap - w;
      if (left < edge) {
        left = anchor.left + anchor.width / 2 - w / 2;
        top = anchor.top - gap - h;
      }
    }
    left = Math.max(edge, Math.min(left, vw - w - edge));
    top = Math.max(edge, Math.min(top, vh - h - edge));
    if (left !== place.left || top !== place.top) {
      setPlace({ anchor, left, top });
    }
  }, [open, place]);

  // Opening puts the focus on the choice already made, for the keyboard.
  useEffect(() => {
    if (open) panel.current?.querySelector('[aria-checked="true"]')?.focus();
  }, [open]);

  const chosen = transitions.find((t) => transitionId(t) === choice);

  const commit = useCallback(() => {
    setOpen(false);
    if (!chosen) {
      saveNow();
      return;
    }
    const id = transitionId(chosen);
    const data =
      publishes(id) && when ? { effective: new Date(when).toISOString() } : {};
    const then = () => {
      Promise.resolve(
        dispatch({
          type: TRANSITION_WORKFLOW,
          request: {
            op: 'post',
            path: flattenToAppURL(chosen['@id']),
            data,
          },
        }),
      )
        .then(() => {
          dispatch(getContent(path));
          dispatch(getWorkflow(path));
        })
        .catch(() => {
          toast.error(
            <Toast
              error
              title={intl.formatMessage(messages.failed, {
                transition: chosen.title,
              })}
            />,
          );
        });
    };
    // The panel asks on a page being edited only (`asks`).
    saveNow({ store, isEditForm: true, then });
  }, [chosen, when, store, dispatch, path, intl]);

  if (!asks || !open || !place) return null;

  const stateTitle = workflow?.state?.title || '';
  const mac =
    typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  const options = [
    {
      id: KEEP,
      label: intl.formatMessage(messages.keep, {
        state: stateTitle.toLowerCase(),
      }),
      hint: intl.formatMessage(messages.keepHint),
    },
    ...transitions.map((t) => ({
      id: transitionId(t),
      label: t.title,
      transition: t,
    })),
  ];

  // Arrow keys move the choice, as in any group of radio buttons.
  const onKeyDown = (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const at = options.findIndex((o) => o.id === choice);
    const next =
      options[
        (at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) %
          options.length
      ];
    setChoice(next.id);
    setTimeout(() =>
      panel.current?.querySelector('[aria-checked="true"]')?.focus(),
    );
  };

  return createPortal(
    <div
      ref={panel}
      className="mineral-save-panel"
      role="dialog"
      aria-label={intl.formatMessage(messages.save)}
      style={{ top: place.top, left: place.left }}
    >
      <div className="mineral-save-head">
        <div className="mineral-save-title">
          {count
            ? intl.formatMessage(messages.saveCount, { count })
            : intl.formatMessage(messages.save)}
        </div>
        <div className="mineral-save-page">
          <span
            className="mineral-save-dot"
            data-state={workflow?.state?.id || 'none'}
            aria-hidden="true"
          />
          <span>{[stateTitle, title].filter(Boolean).join(' · ')}</span>
        </div>
      </div>
      <div className="mineral-save-choices">
        <div className="mineral-save-eyebrow" id="mineral-save-after">
          {intl.formatMessage(messages.afterSaving)}
        </div>
        <div
          role="radiogroup"
          aria-labelledby="mineral-save-after"
          onKeyDown={onKeyDown}
        >
          {options.map((option) => {
            const on = option.id === choice;
            const dated = on && option.transition && publishes(option.id);
            return (
              <div
                key={option.id || 'keep'}
                className={`mineral-save-choice${on ? ' is-chosen' : ''}`}
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  tabIndex={on ? 0 : -1}
                  className="mineral-save-option"
                  onClick={() => setChoice(option.id)}
                >
                  <span className="mineral-save-radio" aria-hidden="true" />
                  <span className="mineral-save-words">
                    <span className="mineral-save-label">{option.label}</span>
                    {option.hint && (
                      <span className="mineral-save-hint">{option.hint}</span>
                    )}
                  </span>
                </button>
                {dated && (
                  <div className="mineral-save-date">
                    <div className="mineral-save-date-label">
                      {intl.formatMessage(messages.date)}
                    </div>
                    <div className="mineral-save-chips">
                      <button
                        type="button"
                        aria-pressed={!when}
                        className={`mineral-chip${!when ? ' is-on' : ''}`}
                        onClick={() => setWhen(null)}
                      >
                        {intl.formatMessage(messages.now)}
                      </button>
                      {when === null ? (
                        <button
                          type="button"
                          aria-pressed={false}
                          className="mineral-chip"
                          onClick={() => setWhen(localInput(new Date()))}
                        >
                          {intl.formatMessage(messages.pick)}
                        </button>
                      ) : (
                        <input
                          type="datetime-local"
                          className="mineral-chip mineral-chip-date is-on"
                          aria-label={intl.formatMessage(messages.date)}
                          value={when}
                          onChange={(event) =>
                            setWhen(event.target.value || null)
                          }
                        />
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="mineral-save-shortcut">
          {intl.formatMessage(messages.shortcut, {
            keys: <kbd key="keys">{mac ? '⌘ S' : 'Ctrl S'}</kbd>,
          })}
        </div>
      </div>
      <div className="mineral-save-foot">
        <button
          type="button"
          className="mineral-save-cancel"
          onClick={() => setOpen(false)}
        >
          {intl.formatMessage(messages.cancel)}
        </button>
        <button
          type="button"
          className="mineral-save-commit"
          onClick={commit}
        >
          {chosen
            ? intl.formatMessage(messages.saveAnd, {
                action: chosen.title.toLowerCase(),
              })
            : intl.formatMessage(messages.save)}
        </button>
      </div>
    </div>,
    document.body,
  );
};

export default SavePanel;
