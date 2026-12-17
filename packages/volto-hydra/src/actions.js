import { changeLanguage } from '@plone/volto/actions/language/language';
import { EDITORS_OWN } from './middleware/adminLanguage';
import {
  SET_FRONTEND_PREVIEW_URL,
  SET_VIEWPORT_PRESET,
  SET_VIEWPORT_WIDTHS,
} from './constants';

export function setFrontendPreviewUrl(url) {
  return {
    type: SET_FRONTEND_PREVIEW_URL,
    url: url,
  };
}

export function setViewportPreset(preset) {
  return {
    type: SET_VIEWPORT_PRESET,
    preset,
  };
}

export function setViewportWidths(widths) {
  return {
    type: SET_VIEWPORT_WIDTHS,
    widths,
  };
}

/**
 * The editor chose the admin's language themselves.
 *
 * Same action Volto's changeLanguage builds — cookie and all — carrying the
 * one mark that gets an intl update past middleware/adminLanguage.js. Content
 * arriving in another language does not get to make this choice.
 */
export function setAdminLanguage(language, locale) {
  return { ...changeLanguage(language, locale), [EDITORS_OWN]: true };
}
