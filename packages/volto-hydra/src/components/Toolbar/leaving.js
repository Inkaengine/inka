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

/**
 * The request a save makes, in Volto's content reducer: `update` for a page
 * being edited, `create` for one being added.
 */
export const saveRequest = (store, isEditForm) =>
  store.getState().content?.[isEditForm ? 'update' : 'create'];

/** Whether a save of this form has gone through since `mark`. */
export const savedSince = (store, isEditForm, mark) => {
  const request = saveRequest(store, isEditForm);
  return Boolean(
    request && request !== mark && request.loaded && !request.error,
  );
};

let stopWaiting = null;

/**
 * Run `then` once the save about to be sent has gone through; drop it if the
 * server refuses it. Outlives the editor, which a save closes.
 */
const followSave = ({ store, isEditForm, then }) => {
  stopWaiting?.();
  const mark = saveRequest(store, isEditForm);
  const unsubscribe = store.subscribe(() => {
    const request = saveRequest(store, isEditForm);
    if (request === mark || request?.loading) return;
    stopWaiting();
    if (request?.loaded && !request.error) setTimeout(then, 0);
  });
  stopWaiting = () => {
    unsubscribe();
    stopWaiting = null;
  };
};

// What the save being asked for right now is followed by (saveNow).
let asked = null;

/**
 * Save, as Ctrl+S does: at once, leaving the page's state as it is.
 *
 * `followUp` (`{ store, isEditForm, then }`) runs `then` once that save has
 * gone through, and only that one: the form takes it with the save it starts
 * (takeFollowUp), so a save the form or the server refuses takes it along,
 * and the author's next save starts with none.
 */
export const saveNow = (followUp = null) => {
  asked = followUp;
  try {
    // Dispatched synchronously: the form has taken `asked` when this returns.
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 's',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  } finally {
    asked = null;
  }
};

/**
 * What the save now starting is followed by, for the form's submit: a function
 * to call right before the request is sent, when nothing can refuse the save
 * any more but the server.
 */
export const takeFollowUp = () => {
  const followUp = asked;
  asked = null;
  return () => {
    if (followUp) followSave(followUp);
  };
};
