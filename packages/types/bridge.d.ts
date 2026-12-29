/**
 * The bridge (`@volto-hydra/hydra-js`): `initBridge`'s options and the
 * `Bridge` it returns. Most frontends only pass `onEditChange`.
 */
import type { InkaConfig } from './config';
import type { PageData } from './content';

/**
 * `initBridge`'s options: the frontend's config, plus what stays with the
 * bridge (callbacks aren't sent to the editor).
 */
export interface BridgeOptions<Page = PageData> extends InkaConfig {
  /** The admin's origin. Usually left out: the bridge reads it from `window.name`. */
  adminOrigin?: string;
  /**
   * Called with the page whenever the editor changes anything. Render every
   * one: the bridge has already dropped echoes, and only it can tell one.
   */
  onEditChange?: (formData: Page) => void;
  /**
   * For server-rendered frontends: the bridge POSTs `{ unit, formData }` here
   * and swaps the returned HTML in. Wins over `onEditChange`.
   */
  renderEndpoint?: string;
  /** With `renderEndpoint`: the element replaced when the whole page changes (default `#content`). */
  renderContainer?: string;
  /** Turns a frontend path into the CMS path, for frontends that keep state (paging) in the URL. */
  pathToApiPath?: (path: string) => string;
  debug?: boolean;
}

/** The bridge instance. Its methods are mostly the bridge's own business. */
export interface Bridge<Page = PageData> {
  /** The page as the editor last sent it. */
  readonly formData: Page | null;
  /** The admin's origin, or null outside the admin. */
  readonly adminOrigin: string | null;
  /** True once the editor has sent the page. */
  readonly initialized: boolean;
  /** Replace the `onEditChange` callback. */
  onEditChange(callback: (formData: Page) => void): void;
  pathToApiPath: (path: string) => string;
}

/**
 * How the admin names its iframe: `hydra-edit:<origin>` while editing,
 * `hydra-view:<origin>` in view mode (an agent's preview included). Start the bridge in both.
 */
export type AdminWindowName = `hydra-edit:${string}` | `hydra-view:${string}`;
