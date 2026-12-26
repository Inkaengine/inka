import React, { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Plug } from '@plone/volto/components/manage/Pluggable';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import { getBaseUrl } from '@plone/volto/helpers/Url/Url';
import stateSVG from '@plone/volto/icons/state.svg';
import { editingForm } from './editingForm';
import StateMenu from './StateMenu';
import { useContentState } from './useContentState';

/**
 * The state of the page being edited, beside Save: Save keeps the state, and
 * this saves and changes it. Named for the state the page is in.
 */
const StateButton = ({ path, onClickHandler }) => {
  const { pas } = useContentState(path);
  const [place, setPlace] = useState(null);

  // Volto gives a plug no way in between its Save and Cancel. The view's toolbar
  // has neither, and is drawn with this in it for a moment on the way there.
  useLayoutEffect(() => {
    const save = document.getElementById('toolbar-save');
    if (!save) return undefined;
    const beside = document.createElement('div');
    beside.className = 'toolbar-state';
    save.after(beside);
    setPlace(beside);
    return () => beside.remove();
  }, []);

  if (!place || !pas?.state) return null;
  const label = `State: ${pas.state.label}`;
  return createPortal(
    <button
      id="toolbar-state"
      type="button"
      aria-label={label}
      onClick={(e) => onClickHandler(e, 'state')}
    >
      <Icon name={stateSVG} size="30px" title={label} />
    </button>,
    place,
  );
};

/** What the button opens. */
export const StatePanel = ({ pathname, closeMenu }) => (
  <div className="menu-more pastanaga-menu state-panel">
    <div className="pastanaga-menu-list">
      <ul>
        <li className="state-select">
          <StateMenu
            pathname={getBaseUrl(pathname)}
            closeMenu={closeMenu}
            save={(transition) =>
              editingForm.current.saveWithTransition(transition)
            }
          />
        </li>
      </ul>
    </div>
  </div>
);

const StatePlug = () => {
  const { pathname } = useLocation();
  if (typeof window === 'undefined' || !pathname.endsWith('/edit')) return null;
  const path = getBaseUrl(pathname);
  return (
    <Plug pluggable="main.toolbar.bottom" id="state" dependencies={[path]}>
      {(params) => <StateButton key={path} path={path} {...params} />}
    </Plug>
  );
};

export default StatePlug;
