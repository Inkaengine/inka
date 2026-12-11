import {
  cloneBlocksForTranslation,
  sourceFingerprint,
} from '@volto-hydra/helpers';
import {
  buildBlockPathMap,
  buildIdFieldMap,
  getBlockByPath,
  getResolvedSchema,
  updateBlockById,
} from './blockPath';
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
 * A list of words that are values as well as words (a form's plain options,
 * each the answer it submits: `multilingual_options.labels` in its schema) is
 * set up as machine translation leaves it: the words kept as they are, its
 * labels made from them as `{ label, value }`, and its `switch` on. The
 * translator rewrites the labels, and the form still submits the source's
 * answers. As machine translation (collective.blockpagetranslator's
 * `labelled`): only words the form shows (the resolved schema has them), the
 * labels made afresh, and a list whose switch is already on left as it is,
 * its labels translated like any other words.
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
  const page = withSeededLabels(
    { blocks: copied.blocks, blocks_layout: { items: copied.layout } },
    blocksConfig,
    intl,
    uuid,
  );
  return { blocks: page.blocks, items: copied.layout };
}

// Every block, nested ones too, with its lists of words labelled.
function withSeededLabels(page, blocksConfig, intl, uuid) {
  const pathMap = buildBlockPathMap(page, blocksConfig, intl);
  let seeded = page;
  for (const [id, info] of Object.entries(pathMap)) {
    if (id.startsWith('_') || !info?.path?.length) continue;
    // As stored: getBlockById gives a list item typed by its own key (a form
    // question's `field_type`) an `@type` too, which isn't the page's.
    const block = getBlockByPath(seeded, info.path);
    const labelled = seedLabels(block, getResolvedSchema(info, pathMap), uuid);
    if (labelled !== block) seeded = updateBlockById(seeded, pathMap, id, labelled);
  }
  return seeded;
}

function seedLabels(block, schema, uuid) {
  let seeded = block;
  for (const [field, def] of Object.entries(schema?.properties ?? {})) {
    const { labels, switch: on } = def?.multilingual_options ?? {};
    if (!labels) continue;
    const words = block?.[field];
    if (!Array.isArray(words) || !words.length || (on && block[on])) continue;
    const idField = schema.properties[labels]?.idField ?? '@id';
    seeded = {
      ...seeded,
      [labels]: words.map((word) => ({ [idField]: uuid(), label: word, value: word })),
      ...(on && { [on]: true }),
    };
  }
  return seeded;
}
