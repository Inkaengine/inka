import { useEffect } from 'react';

/**
 * Mineral (Paper 2.2, 2.4): the Add and More menus open beside their own
 * button on the rail, not at the top of the window. Volto renders the menu
 * (#toolbar .toolbar-content) before the rail's buttons, inside a different
 * fixed box, so CSS anchor positioning cannot reach the button. This
 * watches the rail as MobileSubmenuClose does and writes the opening button's
 * top, kept inside the window, to --mineral-menu-top on #toolbar; the theme
 * (shell.css) places those two menus with it on a desktop.
 */
// The buttons whose menu is placed beside them. Volto marks no button as
// open and gives both menus the same class, so the last one pressed wins.
const TRIGGERS = '#toolbar-add, #toolbar-more';
const GAP = 14;

const RailMenuPlace = () => {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    let frame = null;
    let lastPressed = null;

    const place = () => {
      frame = null;
      const toolbar = document.getElementById('toolbar');
      if (!toolbar) return;
      const menu = toolbar.querySelector('.toolbar-content.show');
      const button = lastPressed;
      if (!button || !menu) {
        toolbar.style.removeProperty('--mineral-menu-top');
        return;
      }
      const top = button.getBoundingClientRect().top;
      // The menu box itself can measure 0: the panel inside it is what has
      // the height, so the taller of the two is the menu's height.
      const height = Math.max(
        menu.offsetHeight,
        menu.scrollHeight,
        menu.firstElementChild?.offsetHeight || 0,
      );
      const room = window.innerHeight - GAP - height;
      toolbar.style.setProperty(
        '--mineral-menu-top',
        `${Math.round(Math.max(GAP, Math.min(top, room)))}px`,
      );
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(place);
    };

    const observer = new MutationObserver(schedule);
    const watch = () => {
      const toolbar = document.getElementById('toolbar');
      if (!toolbar) return false;
      observer.observe(toolbar, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
      });
      schedule();
      return true;
    };
    let bodyObserver = null;
    if (!watch()) {
      bodyObserver = new MutationObserver(() => {
        if (watch()) bodyObserver.disconnect();
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    }
    // Any other press (Contents, personal tools, the viewport) opens a
    // menu that keeps its own place.
    const pressed = (event) => {
      if (!event.target.closest?.('#toolbar-body')) return;
      lastPressed = event.target.closest(TRIGGERS);
      schedule();
    };
    document.addEventListener('click', pressed, true);
    window.addEventListener('resize', schedule);

    return () => {
      observer.disconnect();
      if (bodyObserver) bodyObserver.disconnect();
      document.removeEventListener('click', pressed, true);
      window.removeEventListener('resize', schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, []);

  return null;
};

export default RailMenuPlace;
