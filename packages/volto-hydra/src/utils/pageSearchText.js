import config from '@plone/volto/registry';
import {
  searchTextOptions,
  withSearchableText,
} from '@volto-hydra/helpers/searchableText.js';

/**
 * The page with each block's `searchableText` as this editor writes it on
 * save, in the frontend's format (`searchableTextFormat`). A translated
 * block's fingerprint is taken from this text (sourceFingerprint), so the
 * copy, the status markers and the save all compare the same thing, whether
 * or not the page was ever saved here.
 *
 * @param {Object} page - a page, with `blocks` and `blocks_layout`
 * @param {Object} intl - { formatMessage }
 * @returns {Object} a new page; a page with no blocks as it is
 */
export function withPageSearchText(page, intl) {
  if (!page?.blocks) return page;
  return withSearchableText(
    page,
    searchTextOptions(config.blocks.blocksConfig, intl, page, {
      format: config.settings.searchableTextFormat,
    }),
  );
}
