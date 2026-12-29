/**
 * Mineral (Paper 3.7, "Leaving with changes"): leaving the editor with
 * changes not saved asks first.
 *
 * Any way out the editor itself takes asks: Cancel, the rail and its menus,
 * the browser's Back. The dialog lists what is not saved, since when, and
 * answers three ways: leave anyway (the changes stay in this browser as the
 * draft the editor offers back next time, Paper 3.6), keep editing, or save
 * and then go where the author was going.
 *
 * Closing or reloading the tab is the browser's own question (View.jsx), and
 * so is a link followed in the page's frame (hydra.js): a page cannot draw
 * its own dialog there. The editor then follows the frame without asking
 * again (allowNextLeave).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { useStore } from 'react-redux';
import { useHistory } from 'react-router-dom';
import { Button, Modal } from 'semantic-ui-react';
import {
  saveNow,
  saveRequest,
  savedSince,
  takeLeaveAllowance,
  allowNextLeave,
} from './leaving';

const messages = defineMessages({
  title: { id: 'Leave without saving?', defaultMessage: 'Leave without saving?' },
  body: {
    id: '{count, plural, one {This page has one change that is not saved yet.} other {This page has # changes that are not saved yet.}} If you leave now, they stay in this browser as a draft, but nobody else will see them.',
    defaultMessage:
      '{count, plural, one {This page has one change that is not saved yet.} other {This page has # changes that are not saved yet.}} If you leave now, they stay in this browser as a draft, but nobody else will see them.',
  },
  leave: { id: 'Leave anyway', defaultMessage: 'Leave anyway' },
  keep: { id: 'Keep editing', defaultMessage: 'Keep editing' },
  saveAndLeave: { id: 'Save and leave', defaultMessage: 'Save and leave' },
  changes: { id: 'Changes not saved', defaultMessage: 'Changes not saved' },
  edited: { id: '{name} edited', defaultMessage: '{name} edited' },
  added: { id: '{name} added', defaultMessage: '{name} added' },
  removed: { id: '{name} removed', defaultMessage: '{name} removed' },
  moved: { id: '{name} moved', defaultMessage: '{name} moved' },
  movedUp: { id: '{name} moved up', defaultMessage: '{name} moved up' },
  movedDown: { id: '{name} moved down', defaultMessage: '{name} moved down' },
  field: { id: '{name} changed', defaultMessage: '{name} changed' },
  justNow: { id: 'just now', defaultMessage: 'just now' },
  minutesAgo: { id: '{n} min ago', defaultMessage: '{n} min ago' },
  hoursAgo: { id: '{n} h ago', defaultMessage: '{n} h ago' },
});

/** One change, in words: "Stats strip moved up". */
export const changeLabel = (intl, change) => {
  const message =
    change.kind === 'moved' && change.direction
      ? change.direction === 'up'
        ? messages.movedUp
        : messages.movedDown
      : messages[change.kind] || messages.edited;
  return intl.formatMessage(message, { name: change.name });
};

/** "2 min ago", from when the change was made. */
export const changeAge = (intl, at, now = Date.now()) => {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return intl.formatMessage(messages.justNow);
  if (minutes < 60) return intl.formatMessage(messages.minutesAgo, { n: minutes });
  return intl.formatMessage(messages.hoursAgo, { n: Math.floor(minutes / 60) });
};

/** The list of changes, as the leave dialog and the save panel show it. */
export const ChangeList = ({ changes, max = 6 }) => {
  const intl = useIntl();
  const now = Date.now();
  const shown = changes.slice(0, max);
  const more = changes.length - shown.length;
  return (
    <ul
      className="mineral-change-list"
      aria-label={intl.formatMessage(messages.changes)}
    >
      {shown.map((change) => (
        <li key={change.key} className="mineral-change">
          <span className="mineral-change-dot" aria-hidden="true" />
          <span className="mineral-change-label">
            {changeLabel(intl, change)}
          </span>
          <span className="mineral-change-age">
            {changeAge(intl, change.at, now)}
          </span>
        </li>
      ))}
      {more > 0 && (
        <li className="mineral-change mineral-change-more">
          <span className="mineral-change-dot" aria-hidden="true" />
          <span className="mineral-change-label">+ {more}</span>
        </li>
      )}
    </ul>
  );
};

const CANCEL = '#toolbar button.cancel';

const LeaveGuard = ({ changesNow, flush, isEditForm }) => {
  const intl = useIntl();
  const history = useHistory();
  const store = useStore();
  // Where the author was going (a place, or Volto's Cancel), and what was not
  // saved when they set off.
  const [pending, setPending] = useState(null);
  const passing = useRef(false);
  const latest = useRef(changesNow);
  latest.current = changesNow;
  const flushEdits = useRef(flush);
  flushEdits.current = flush;

  // Volto's own Cancel, past this guard.
  const cancelNow = useCallback(() => {
    const button = document.querySelector(CANCEL);
    allowNextLeave();
    passing.current = true;
    button?.click();
    passing.current = false;
  }, []);
  // The save as it was when this form opened, to tell one made since.
  const saveMark = useRef(saveRequest(store, isEditForm));

  // Leaving by the editor's own ways: asked, when anything is unsaved then.
  useEffect(() => {
    const unblock = history.block((location, action) => {
      if (takeLeaveAllowance()) return undefined;
      // Saving closes the editor (adding goes on to the new page's own):
      // that way out needs no question.
      if (savedSince(store, isEditForm, saveMark.current)) return undefined;
      const changes = latest.current();
      if (!changes.length) return undefined;
      setPending({ location, action, changes });
      return false;
    });
    return unblock;
  }, [history, store, isEditForm]);

  // Cancel clears the form before it leaves, so it is asked before it runs:
  // after what was just typed on the page has reached the form, as Save does.
  useEffect(() => {
    const onClick = (event) => {
      if (passing.current) return;
      if (!event.target?.closest?.(CANCEL)) return;
      event.preventDefault();
      event.stopPropagation();
      (async () => {
        try {
          // A frame that does not answer does not keep the author here.
          await Promise.race([
            flushEdits.current?.(),
            new Promise((resolve) => setTimeout(resolve, 1500)),
          ]);
        } catch (e) {
          // Nothing to flush, or the frame is gone: ask about what is known.
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
        const changes = latest.current();
        if (changes.length) setPending({ cancel: true, changes });
        else cancelNow();
      })();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [cancelNow]);

  const go = useCallback(
    (where) => {
      if (where.cancel) {
        cancelNow();
        return;
      }
      allowNextLeave();
      if (where.action === 'REPLACE') history.replace(where.location);
      else if (where.action === 'POP') history.go(-1);
      else history.push(where.location);
    },
    [history, cancelNow],
  );

  const leave = () => {
    const where = pending;
    setPending(null);
    go(where);
  };

  const saveAndLeave = () => {
    const where = pending;
    setPending(null);
    // Saving leaves for the page's view; going elsewhere follows it.
    saveNow(
      !where.cancel && where.action !== 'POP'
        ? { store, isEditForm, then: () => history.push(where.location) }
        : null,
    );
  };

  if (!pending) return null;
  return (
    <Modal
      open
      size="small"
      className="mineral-leave-dialog"
      onClose={() => setPending(null)}
    >
      <Modal.Header>{intl.formatMessage(messages.title)}</Modal.Header>
      <Modal.Content>
        <p className="mineral-leave-body">
          {intl.formatMessage(messages.body, {
            count: pending.changes.length,
          })}
        </p>
        <ChangeList changes={pending.changes} />
      </Modal.Content>
      <Modal.Actions>
        <Button basic className="mineral-leave-anyway" onClick={leave}>
          {intl.formatMessage(messages.leave)}
        </Button>
        <span className="mineral-leave-gap" />
        <Button
          basic
          className="mineral-leave-keep"
          onClick={() => setPending(null)}
        >
          {intl.formatMessage(messages.keep)}
        </Button>
        <Button primary className="mineral-leave-save" onClick={saveAndLeave}>
          {intl.formatMessage(messages.saveAndLeave)}
        </Button>
      </Modal.Actions>
    </Modal>
  );
};

export default LeaveGuard;
