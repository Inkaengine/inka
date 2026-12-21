/**
 * What the leave guard (LeaveGuard.jsx) and the save panel (SavePanel.jsx)
 * share with the rest of the editor.
 */

// When it was allowed: an allowance is for the way out happening now, and
// one nobody spent soon after is gone.
let allowedAt = 0;

/**
 * The next way out of the editor has been asked about already: let it go
 * without asking again. The page's frame asks itself (the browser's own
 * "leave site?") before it follows a link, and the editor then follows it.
 */
export const allowNextLeave = () => {
  allowedAt = Date.now();
};

/** Whether the way out now happening was allowed; the allowance is spent. */
export const takeLeaveAllowance = () => {
  const was = Date.now() - allowedAt < 2000;
  allowedAt = 0;
  return was;
};

/** Whether a save of this edit has gone through since `mark`. */
export const savedSince = (store, mark) => {
  const update = store.getState().content?.update;
  return Boolean(update && update !== mark && update.loaded && !update.error);
};

/**
 * Run `then` once the save now starting has gone through; drop it if the
 * save is refused. Outlives the editor, which a save closes.
 */
export const afterSave = (store, then) => {
  const mark = store.getState().content?.update;
  let started = false;
  const unsubscribe = store.subscribe(() => {
    const update = store.getState().content?.update;
    if (update === mark) return;
    if (update?.loading) {
      started = true;
      return;
    }
    if (!started && !update?.loaded && !update?.error) return;
    unsubscribe();
    if (update?.loaded && !update?.error) setTimeout(then, 0);
  });
  // A save that never starts (a field the form refuses) leaves nothing armed.
  setTimeout(() => {
    if (!started && store.getState().content?.update === mark) unsubscribe();
  }, 10000);
  return unsubscribe;
};

/** Save, as Ctrl+S does: at once, leaving the page's state as it is. */
export const saveNow = () => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
};
