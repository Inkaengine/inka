/**
 * Report blocks that refuse a save: a short alert that the save didn't
 * happen and how many blocks need fixing, and a jump to the first.
 *
 * The page save and a template's lock both use it, so a refusal looks and works
 * the same wherever it comes from.
 *
 * The alert lists nothing, however many blocks are at fault: why each block
 * refused is said beside its toolbar (SyncedSlateToolbar), where the author is
 * looking and where it is fixed, with "1 of 3" and Next to step through them.
 * A list of every block and field in a corner grows long and is read before
 * the author is anywhere near the block.
 *
 * The wording is general, for any block and field: the field's own message
 * says what is wrong, and one line says what to do about it. An author who
 * added a block by accident and left it empty was told only "URL: Required
 * input is missing." and couldn't tell that deleting the block would do. A
 * template rule's refusal gets no such line: deleting the block is not its fix.
 */
import React from 'react';
import { toast } from 'react-toastify';
import Toast from '@plone/volto/components/manage/Toast/Toast';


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
 * @param {Function} options.goToBlock - selects a block and shows its settings
 * @param {string} [options.title]
 */
export function reportBlockErrors({
  blocksErrors,
  goToBlock,
  title = "Can't save yet",
}) {
  const blockIds = Object.keys(blocksErrors);
  const count = blockIds.length;
  toast.error(
    <Toast
      error
      title={title}
      content={
        <div className="block-save-errors">
          {count === 1 ? '1 block needs fixing.' : `${count} blocks need fixing.`}
        </div>
      }
    />,
  );

  // Go to the first, so its message is beside its toolbar even if the alert
  // is dismissed before it is read.
  goToBlock(blockIds[0]);
}
