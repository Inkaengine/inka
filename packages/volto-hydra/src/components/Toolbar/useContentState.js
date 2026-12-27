import { useCallback, useEffect, useMemo, useState } from 'react';
import { commonForms, commonState, dataFor, isThere } from './manyPages';
import { getBridgeRpc, whenAdapterReady, getAdapterInfo } from '../../bridge/client';

/** Ask the adapter the same thing about each page: it only answers about one. */
const askOfEach = (intent, paths) =>
  Promise.all(paths.map((path) => getBridgeRpc().request(intent, { path })));

/**
 * The state of a page, or of several, and the forms its transitions ask for.
 *
 * Two intents, fetched at different times on purpose. `state.get` is cheap and
 * runs whenever the document changes; `state.getForms` is only fetched when the
 * menu opens, because the expensive part of it — who currently has access — is
 * a second request the CMS does not make for free.
 *
 * These go straight down the bridge rather than through the Plone-REST
 * emulation. `state.getForms` has no Plone endpoint to emulate: the adapter
 * composes it out of @workflow and @sharing, and a CMS on the http passthrough
 * would send an invented URL to a real Plone and get a 404.
 */
export function useContentState(paths) {
  // Per page, in the order of `paths`. What is drawn is what they have in common.
  const [states, setStates] = useState(null);
  const [allForms, setAllForms] = useState(null);
  const [error, setError] = useState(null);
  // The same pages are the same question, whichever array holds them.
  // The front page's path is empty in Volto, and / to an adapter.
  const asked = paths.map((path) => path || '/').join('\n');

  const hasState = () => Boolean(getAdapterInfo()?.capabilities?.includes('state'));

  useEffect(() => {
    let live = true;
    (async () => {
      await whenAdapterReady();
      if (!live || !hasState()) return;
      try {
        const next = await askOfEach('state.get', asked.split('\n'));
        if (live) setStates(next);
      } catch (err) {
        // Surfaced in the panel rather than swallowed: a toolbar that silently
        // shows no state looks identical to a document with no workflow.
        if (live) setError(err);
      }
    })();
    return () => {
      live = false;
      setAllForms(null);
    };
  }, [asked]);

  const loadForms = useCallback(async () => {
    // Readiness FIRST, capability second. Reversed, this asked whether the
    // adapter does `state` before the adapter had said anything at all, so it
    // was always false on mount and the access entry never loaded — while
    // state.get, which awaits first, worked. The menu then showed transitions
    // and silently nothing else.
    await whenAdapterReady();
    if (!hasState()) return;
    try {
      setAllForms(await askOfEach('state.getForms', asked.split('\n')));
    } catch (err) {
      setError(err);
    }
  }, [asked]);

  const pas = useMemo(() => states && commonState(states), [states]);
  const forms = useMemo(() => allForms && commonForms(allForms), [allForms]);

  const transition = useCallback(
    async (id, changed) => {
      const path = asked;
      const result = await getBridgeRpc().request('state.transition', {
        path,
        id,
        data: changed,
      });
      // Re-read rather than assume: the adapter may land somewhere other than
      // the transition's nominal target, and one of three cannot even name one.
      // Skipped when we are being sent elsewhere — the state of the document we
      // are leaving is about to stop being what is on screen.
      if (!result?.redirect) {
        setStates(await askOfEach('state.get', [path]));
      }
      setAllForms(null);
      return result;
    },
    [asked],
  );

  /**
   * Make the change to each page in turn, going on past one that refuses.
   * Answers `[{ path, message }]` for those.
   */
  const transitionEach = useCallback(
    async (id, changed) => {
      const failed = [];
      const chosen = pas.transitions.find((each) => each.id === id);
      for (const [index, path] of asked.split('\n').entries()) {
        if (chosen && isThere(states[index], chosen)) continue;
        try {
          await getBridgeRpc().request('state.transition', {
            path,
            id,
            data: dataFor(allForms[index][id], forms[id].data, changed),
          });
        } catch (err) {
          failed.push({ path, message: err.message ?? String(err) });
        }
      }
      return failed;
    },
    [asked, pas, states, forms, allForms],
  );

  return { pas, forms, error, loadForms, transition, transitionEach };
}
