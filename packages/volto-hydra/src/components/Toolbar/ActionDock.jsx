/**
 * The edit tools of the rail (Paper 3.8, "One toolbar"): while a page is
 * edited the rail holds, top to bottom, Save, Cancel, Undo, Redo and the
 * page's workflow state, and nothing floats over the bottom of the page.
 *
 * It holds nothing new. Save and Cancel are Volto's own (Edit.jsx passes them
 * to the Toolbar as `inner`, in .toolbar-actions); shell.css stacks them in
 * the rail. This component stands in for Volto's UndoToolbar, doing exactly
 * what it does (the same undo manager, the same buttons, classes and labels,
 * the same hotkeys), and plugs beside them the page's workflow state and how
 * many changes are not saved yet: the number on Save's corner is the number
 * of things changed since the page was loaded (describeChanges.js).
 *
 * It also keeps the page's way out (LeaveGuard, Paper 3.7: leaving with
 * changes asks first) and Save's choice of what happens after (SavePanel,
 * Paper 3.9), both of which show the same list of changes.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useSelector } from 'react-redux';
import { Plug } from '@plone/volto/components/manage/Pluggable';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import { Button } from 'semantic-ui-react';
import useUndoManager from '@plone/volto/helpers/UndoManager/useUndoManager';
import config from '@plone/volto/registry';
import { describeChanges, textOf } from './describeChanges';
import LeaveGuard from './LeaveGuard';
import SavePanel from './SavePanel';

import undoSVG from '@plone/volto/icons/undo.svg';
import redoSVG from '@plone/volto/icons/redo.svg';

const messages = defineMessages({
  undo: { id: 'Undo', defaultMessage: 'Undo' },
  redo: { id: 'Redo', defaultMessage: 'Redo' },
  unsavedCount: {
    id: '{count, plural, one {# unsaved change} other {# unsaved changes}}',
    defaultMessage:
      '{count, plural, one {# unsaved change} other {# unsaved changes}}',
  },
  noChanges: { id: 'No changes yet', defaultMessage: 'No changes yet' },
  newPage: { id: 'New page', defaultMessage: 'New page' },
});

/** "pending_review" → "Pending review": the state's id, said in words. */
export const stateLabel = (reviewState) =>
  reviewState
    ? reviewState.charAt(0).toUpperCase() +
      reviewState.slice(1).replace(/[_-]+/g, ' ')
    : '';

/** "hero_image" → "Hero image". */
const humanize = (name) =>
  name
    ? name.charAt(0).toUpperCase() + name.slice(1).replace(/[_-]+/g, ' ')
    : '';

/**
 * Whether `next` only sets what `prev` had not set yet: every value of
 * `prev` is still there, unchanged, and anything else is new.
 */
const onlyFills = (prev, next) => {
  if (prev === undefined || prev === null) return true;
  if (
    typeof prev === 'object' &&
    typeof next === 'object' &&
    next !== null &&
    !Array.isArray(prev) &&
    !Array.isArray(next)
  ) {
    return Object.keys(prev).every(
      (key) => key in next && onlyFills(prev[key], next[key]),
    );
  }
  return JSON.stringify(prev) === JSON.stringify(next);
};

const ActionDock = ({ state, onUndoRedo, maxUndoLevels, schema, flushEdits }) => {
  const intl = useIntl();
  const undoLevels = maxUndoLevels ?? config.settings.maxUndoLevels;

  const { doUndo, doRedo, canUndo, canRedo } = useUndoManager(
    state,
    onUndoRedo,
    { maxUndoLevels: undoLevels },
  );
  const formData = state?.formData;

  // What is not saved is what differs from the page as it was when nothing
  // was: one change per thing the author changed (a field, a block added,
  // removed, edited or moved), however many keystrokes it took. The number on
  // Save's corner, the save panel's title and the leave dialog's list are all
  // this one list.
  //
  // A page that opens fills in its blocks' defaults (an image's size and
  // alignment, say) by itself. Those are not the editor's changes: until the
  // editor first clicks or types here, a change that only fills in what was
  // not set yet moves the starting point instead of counting. (Edits in the
  // page's frame change what is there, so they count from the first.)
  const baseline = useRef();
  const seen = useRef();
  const touched = useRef(false);
  useEffect(() => {
    const touch = () => {
      touched.current = true;
    };
    document.addEventListener('pointerdown', touch, true);
    document.addEventListener('keydown', touch, true);
    return () => {
      document.removeEventListener('pointerdown', touch, true);
      document.removeEventListener('keydown', touch, true);
    };
  }, []);

  const names = useMemo(
    () => ({
      fieldTitle: (name) =>
        schema?.properties?.[name]?.title || humanize(name),
      blockTitle: (block) => {
        const type = block?.['@type'];
        const title =
          config.blocks?.blocksConfig?.[type]?.title || humanize(type || '');
        const words = type === 'slate' ? textOf(block, 32) : '';
        return words ? `${title} “${words}”` : title;
      },
    }),
    [schema],
  );

  // Since when each change has been there: kept by the thing it names, and
  // set again whenever that thing changes again.
  const since = useRef(new Map());
  const [changes, setChanges] = useState([]);
  useEffect(() => {
    if (formData === undefined) return undefined;
    const before = seen.current;
    seen.current = formData;
    if (baseline.current === undefined) {
      baseline.current = formData;
      return undefined;
    }
    if (!touched.current && before !== undefined && onlyFills(before, formData)) {
      baseline.current = formData;
    }
    // Typing changes the page at every key: the list follows when it pauses.
    const timer = setTimeout(() => {
      const now = Date.now();
      const list = describeChanges(baseline.current, formData, names);
      const kept = new Map();
      list.forEach((change) => {
        const known = since.current.get(change.key);
        kept.set(
          change.key,
          known && known.signature === change.signature
            ? known
            : { signature: change.signature, at: now },
        );
      });
      since.current = kept;
      setChanges(
        list.map((change) => ({ ...change, at: kept.get(change.key).at })),
      );
    }, 150);
    return () => clearTimeout(timer);
  }, [formData, names]);
  const unsaved = changes.length;

  // The list as it is this moment, for a question asked now (leaving,
  // saving) that cannot wait for the pause.
  const changesNow = useCallback(() => {
    if (baseline.current === undefined || seen.current === undefined) return [];
    const now = Date.now();
    return describeChanges(baseline.current, seen.current, names).map(
      (change) => {
        const known = since.current.get(change.key);
        return {
          ...change,
          at: known && known.signature === change.signature ? known.at : now,
        };
      },
    );
  }, [names]);
  const reviewState = useSelector((s) => s.content?.data?.review_state);
  const label = stateLabel(reviewState) || intl.formatMessage(messages.newPage);

  return (
    <>
      <LeaveGuard changesNow={changesNow} flush={flushEdits} />
      <SavePanel
        changesNow={changesNow}
        flush={flushEdits}
        title={formData?.title}
      />
      <Plug
        pluggable="main.toolbar.top"
        id="mineral-dock-status"
        dependencies={[reviewState, unsaved, label]}
      >
        <div
          className="mineral-dock-status"
          role="status"
          aria-live="polite"
          title={label}
        >
          <span
            className="mineral-dock-dot"
            data-state={reviewState || 'none'}
            aria-hidden="true"
          />
          <span className="mineral-dock-state">{label}</span>
          <span className="mineral-dock-changes">
            {unsaved
              ? intl.formatMessage(messages.unsavedCount, { count: unsaved })
              : intl.formatMessage(messages.noChanges)}
          </span>
          {unsaved > 0 && (
            <span className="mineral-dock-count" aria-hidden="true">
              {unsaved > 99 ? '99+' : unsaved}
            </span>
          )}
        </div>
      </Plug>
      <Plug
        pluggable="main.toolbar.top"
        id="undo-btn"
        dependencies={[canUndo, canRedo]}
      >
        <Button
          type="button"
          className="undo"
          onClick={() => doUndo()}
          aria-label={intl.formatMessage(messages.undo)}
          disabled={!canUndo}
        >
          <Icon
            name={undoSVG}
            className="circled"
            size="30px"
            title={intl.formatMessage(messages.undo)}
          />
        </Button>
      </Plug>
      <Plug
        pluggable="main.toolbar.top"
        id="redo-btn"
        dependencies={[canUndo, canRedo]}
      >
        <Button
          type="button"
          className="redo"
          onClick={() => doRedo()}
          aria-label={intl.formatMessage(messages.redo)}
          disabled={!canRedo}
        >
          <Icon
            name={redoSVG}
            className="circled"
            size="30px"
            title={intl.formatMessage(messages.redo)}
          />
        </Button>
      </Plug>
    </>
  );
};

export default ActionDock;
