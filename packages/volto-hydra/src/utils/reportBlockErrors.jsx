/**
 * Report blocks that refuse a save: one toast naming every block at fault, each
 * a link that opens it, and a jump to the first.
 *
 * The page save and a template's lock both use it, so a refusal looks and works
 * the same wherever it comes from.
 *
 * The link matters more than the wording: the block at fault is often one the
 * author cannot find — inside a template container, or scrolled out of view —
 * so "where is it" is the actual question to answer. Naming every block saves
 * discovering a second one only on the next try.
 *
 * The wording is general, for any block and field: the field's own message
 * says what is wrong, and one line says what to do about it. An author who
 * added a block by accident and left it empty was told only "URL: Required
 * input is missing." under "Open the Link block", and couldn't tell that
 * deleting the block would do. A template rule's refusal gets no such line:
 * deleting the block is not its fix.
 */
import React from 'react';
import { toast } from 'react-toastify';
import Toast from '@plone/volto/components/manage/Toast/Toast';

import { getBlockById } from './blockPath';

/** What to do about a block's own field that refuses the save, for any block and field. */
export const FIX_BLOCK_HINT =
  "Fill it in or correct it, or delete the block if you don't need it.";

/**
 * A block's errors in words: `<field title>: <message>` for each of its own
 * fields, and a template rule's own message.
 *
 * @param {Object} errors - { field: [messages] } or { _layout: { title, message } }
 * @param {Object} [titles] - { field: title }
 * @returns {string[]}
 */
export function blockErrorReasons(errors, titles = {}) {
  return Object.entries(errors).flatMap(([field, err]) => {
    if (Array.isArray(err)) {
      return [`${titles[field] || field}: ${err.join(', ')}`];
    }
    return [err?.message || err?.title].filter(Boolean);
  });
}

/** Whether a block's errors are its own fields' (which filling in or deleting fixes). */
export function hasFieldErrors(errors) {
  return Object.values(errors).some(Array.isArray);
}

/**
 * @param {Object} options
 * @param {Object} options.blocksErrors - blockId → { field: [messages] } for a
 *   block's own fields, or { _layout: { title, message } } for a template rule
 * @param {Object} options.formData - the data the block ids are found in
 * @param {Object} options.blockPathMap - its path map
 * @param {Object} options.blocksConfig - config.blocks.blocksConfig, for names
 * @param {Object} [options.fieldTitles] - blockId → { field: title }, since a
 *   region in error is not drawn as a widget
 * @param {Function} options.goToBlock - selects a block and shows its settings
 * @param {string} [options.title]
 */
export function reportBlockErrors({
  blocksErrors,
  formData,
  blockPathMap,
  blocksConfig,
  fieldTitles = {},
  goToBlock,
  title = "Can't save yet",
}) {
  const offenders = Object.keys(blocksErrors).map((blockId) => {
    const blockType = getBlockById(formData, blockPathMap, blockId)?.['@type'];
    return {
      blockId,
      name: blocksConfig?.[blockType]?.title || blockType,
      reasons: blockErrorReasons(blocksErrors[blockId], fieldTitles[blockId]),
      ownFields: hasFieldErrors(blocksErrors[blockId]),
    };
  });

  toast.error(
    <Toast
      error
      title={title}
      content={
        <div className="block-save-errors">
          {offenders.map(({ blockId, name, reasons }) => (
            <div key={blockId} className="block-save-error">
              <button
                type="button"
                className="block-save-error-link"
                onClick={() => {
                  goToBlock(blockId);
                  toast.dismiss();
                }}
              >
                {name ? `Go to the ${name} block` : 'Go to the block'}
              </button>
              {reasons.length > 0 && (
                <div className="block-save-error-why">{reasons.join('; ')}</div>
              )}
            </div>
          ))}
          {offenders.some(({ ownFields }) => ownFields) && (
            <div className="block-save-error-fix">{FIX_BLOCK_HINT}</div>
          )}
        </div>
      }
    />,
  );

  // Still jump to the first one, so the fix stays one click away even if the
  // toast is dismissed before it is read.
  goToBlock(offenders[0].blockId);
}
