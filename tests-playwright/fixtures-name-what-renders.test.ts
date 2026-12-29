/**
 * A seeded fixture may only name block types the test frontend renders, and a
 * seeded listing must carry what the renderer needs to render it.
 *
 * Both rules exist because of the same failure, twice over. The shared
 * fixtures under tests-adapters/fixtures are pushed into four different CMSes
 * and then read back by one frontend, and NOTHING on the way through
 * complains about a block the frontend has never heard of: the adapter stores
 * it, the CMS keeps it, and the renderer's `default:` arm emits
 * `[not implemented]`. The journey then fails minutes later, in a browser,
 * saying something like "/with-image renders no image block" — which names
 * the symptom and not one word of the cause.
 *
 * What actually happened: Inka's image block was renamed `image` -> `picture`
 * (e708f350) and the renderer was updated, while these fixtures were not.
 * Four journey legs went red on a detail a data comparison catches in
 * milliseconds. The same shape caught the listing: `expandListingBlocks` now
 * requires the mapping the editor stores when a listing's item type is picked,
 * and a fixture written before that rule stores a `variation` and no
 * `fieldMapping`, so the frontend refuses it ("has no fieldMapping") and the
 * public-site specs fail on an empty page.
 *
 * So this guard is deliberately about the fixtures' AGREEMENT with the
 * renderer rather than about either one's correctness. It reads the renderer's
 * `case '<type>':` arms from source, not a list kept here, because a list kept
 * here is the third copy of the same fact and would go stale exactly the way
 * the fixtures did.
 *
 * SCOPE: tests-adapters/fixtures only, and on purpose. Those fixtures exist to
 * be pushed through an adapter and read back by this one frontend, so "the
 * renderer has an arm for it" is the whole requirement. The admin suite's own
 * fixtures under tests-playwright/fixtures/content are NOT checked here, and
 * pointing this at them would be wrong rather than merely stricter: the
 * renderer reaches some types without a `case` arm (`quickAnswer` is handled
 * across a dozen lines of it), and several of those fixtures exist to exercise
 * the admin's schema handling for types this frontend never renders at all
 * (`eventMetadata`, `dateField`, `leadimage`). Scanning `case` arms is a sound
 * test of agreement for the adapter fixtures; it is not a general test of what
 * the frontend can draw.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(
  ROOT,
  'tests-playwright/fixtures/test-frontend/renderer.js',
);
const FIXTURES = path.join(ROOT, 'tests-adapters/fixtures');

/** Every block the renderer has an arm for, read from its own source. */
function renderableTypes(): Set<string> {
  const src = fs.readFileSync(RENDERER, 'utf8');
  return new Set([...src.matchAll(/case '([^']+)':/g)].map((m) => m[1]));
}

/** The shared seed, plus the per-path content fixtures the Plone target loads. */
function fixtureFiles(): string[] {
  const files = [path.join(FIXTURES, 'seed.json')];
  const content = path.join(FIXTURES, 'content');
  for (const entry of fs.readdirSync(content)) {
    const data = path.join(content, entry, 'data.json');
    if (fs.existsSync(data)) files.push(data);
  }
  return files.filter((f) => fs.existsSync(f));
}

/**
 * Every block in a fixture, wherever it is nested, as [file, uid, block].
 * Blocks live under a `blocks` dict keyed by uid at any depth — a page's own,
 * and a container's children — so this walks rather than looks in one place.
 */
function blocksIn(file: string): [string, string, Record<string, unknown>][] {
  const found: [string, string, Record<string, unknown>][] = [];
  const name = path.relative(ROOT, file);
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'blocks' && value && typeof value === 'object') {
        for (const [uid, block] of Object.entries(
          value as Record<string, unknown>,
        )) {
          if (block && typeof block === 'object' && '@type' in block) {
            found.push([name, uid, block as Record<string, unknown>]);
          }
        }
      }
      walk(value);
    }
  };
  walk(JSON.parse(fs.readFileSync(file, 'utf8')));
  return found;
}

const BLOCKS = fixtureFiles().flatMap(blocksIn);

describe('the shared fixtures name what the test frontend renders', () => {
  // A fixture that seeds nothing would make every assertion below vacuous.
  it('finds blocks to check', () => {
    expect(BLOCKS.length).toBeGreaterThan(0);
  });

  it('names no block type the renderer has no arm for', () => {
    const renderable = renderableTypes();
    // Guard the guard: if the regex ever stops matching, every type below
    // would be reported missing and the real message would be lost.
    expect(renderable.has('slate')).toBe(true);

    const unknown = BLOCKS.filter(
      ([, , block]) => !renderable.has(block['@type'] as string),
    ).map(([file, uid, block]) => `${file}: ${uid} is a '${block['@type']}'`);
    expect(unknown).toEqual([]);
  });

  /**
   * A listing stores its item type and the mapping that goes with it. The
   * frontend has no schema to invent one from at render time, so a listing
   * carrying neither renders nothing at all.
   */
  it('stores an item type and a mapping on every seeded listing', () => {
    const listings = BLOCKS.filter(([, , b]) => b['@type'] === 'listing');
    expect(listings.length).toBeGreaterThan(0);

    const incomplete = listings
      .filter(([, , b]) => {
        const mapping = b.fieldMapping as Record<string, unknown> | undefined;
        return !b.variation || !mapping || Object.keys(mapping).length === 0;
      })
      .map(([file, uid]) => `${file}: ${uid}`);
    expect(incomplete).toEqual([]);
  });
});
