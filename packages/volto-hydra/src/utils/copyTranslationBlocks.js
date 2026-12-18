import {
  cloneBlocksForTranslation,
  sourceFingerprint,
} from '@volto-hydra/helpers';
import { buildIdFieldMap } from './blockPath';
import { withPageSearchText } from './pageSearchText';

/**
 * The original's blocks, copied for a translator to work on: the page's
 * blocks field and its layout, every block in a region under a new id. An
 * object list's items keep theirs: other fields name them by id (a form's
 * rules, the keys its answers are filed under).
 *
 * Through the container API, so a container's CHILDREN in a region are copied
 * under new ids too. Volto's own loop renames only what blocks_layout lists, which
 * leaves every nested block sharing its id with the block it was copied from;
 * and a uid that names a block on two pages breaks selection, inline editing
 * and the bridge, all of which address blocks by uid. Each copy keeps
 * `@canonical`, the id it came from, and a fingerprint of what it was made
 * FROM (its search text's, sourceFingerprint), and that a person translates
 * it (`by: "manual"`), so the editor can later say which blocks the original
 * has moved on from. A block with no search text records nothing: it has no
 * words to translate.
 *
 * Needs the frontend's block definitions, so it runs in the editor once the
 * frontend has sent them, never on the Add form (Add.jsx).
 *
 * @returns {{ blocks: object, items: string[] }}
 */
export function copyTranslationBlocks(original, blocksConfig, intl, uuid) {
  // Fingerprinted by its search text as this editor writes it.
  const withText = withPageSearchText(original, intl);
  const copied = cloneBlocksForTranslation(
    withText.blocks || {},
    withText.blocks_layout?.items || [],
    uuid,
    buildIdFieldMap(blocksConfig, intl),
    (sourceBlock) => sourceFingerprint(sourceBlock),
  );
  // Volto's copy also stamps each block's own `block` key with its uid.
  for (const [uid, block] of Object.entries(copied.blocks)) {
    block.block = uid;
  }
  return { blocks: copied.blocks, items: copied.layout };
}
