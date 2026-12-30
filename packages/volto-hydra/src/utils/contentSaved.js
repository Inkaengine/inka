/**
 * Whether the server accepts the content save just sent.
 *
 * Volto's Edit and Add dispatch the save and return nothing, so the answer is
 * read where Volto records it: the content reducer's request state. That is
 * read from the store and not from a component's props, because a save that
 * succeeds leaves the page, and the form may be gone before it sees new props.
 *
 * Call it straight after the save is dispatched: by then the request is
 * loading. If none is, the form was not saving content (a comment), Volto
 * records no answer here, and sending it is all there is to know.
 *
 * @param {Object} store The redux store
 * @param {'update'|'create'} request The content request: an edit's, or an add's
 * @returns {Promise<boolean>}
 */
export function contentSaved(store, request) {
  const answer = () => store.getState().content[request];
  if (!answer().loading) return Promise.resolve(true);
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(() => {
      const { loading, loaded } = answer();
      if (loading) return;
      unsubscribe();
      resolve(loaded);
    });
  });
}
