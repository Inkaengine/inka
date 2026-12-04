import config from '@plone/volto/registry';
import { getBlockTypeSchema } from '@volto-hydra/helpers/buildBlockPathMap.js';
import {
  searchTextOptions,
  withSearchableText,
} from '@volto-hydra/helpers/searchableText.js';

/**
 * The page with each block's `searchableText` as this editor writes it on
 * save, in the frontend's format (`searchableTextFormat`). A translated
 * block's fingerprint is taken from this text (sourceFingerprint), so the
 * copy, the status markers and the save all compare the same thing, whether
 * or not the page was ever saved here. A block type with no schema has no
 * text.
 *
 * @param {Object} page - a page, with `blocks` and `blocks_layout`
 * @param {Object} intl - { formatMessage }
 * @returns {Object} a new page; a page with no blocks as it is
 */
export function withPageSearchText(page, intl) {
  if (!page?.blocks) return page;
  const options = searchTextOptions(config.blocks.blocksConfig, intl, page, {
    format: config.settings.searchableTextFormat,
  });
  return withSearchableText(page, {
    ...options,
    // A type the registry doesn't hold right now (Translate runs as the
    // frontend's definitions arrive) takes the schema last registered for it,
    // as the fingerprint always has (getBlockTypeSchema keeps it). A type
    // with no schema at all has no words that can be told from its other
    // fields: no text here, so no fingerprint, which the translation markers
    // report as unknown. The save refuses such a block; a page translated or
    // compared is only read.
    schemaFor: (block, id) =>
      options.schemaFor(block, id) ??
      getBlockTypeSchema(block['@type'], intl, config.blocks.blocksConfig) ??
      {},
  });
}
