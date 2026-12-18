import { describe, expect, it } from 'vitest';

import { spreadOrder } from './spread-tests';

/**
 * Playwright's `--shard=i/n` gives each shard a contiguous run of the tests, in
 * the order they were defined, counted not timed. The sanity defined its
 * sections one after another, so a whole section of slow page checks landed in
 * the first shard: 21 minutes there, 4 in each of the others. Spread, every
 * section is shared out along the whole run, so any contiguous slice holds its
 * share of each.
 */
describe('spreadOrder', () => {
  const sizes = [13, 89, 36, 89, 2];
  const order = spreadOrder(sizes);

  it('places every test once', () => {
    expect(order).toHaveLength(sizes.reduce((a, b) => a + b, 0));
    const seen = new Set(order.map(({ section, index }) => `${section}:${index}`));
    expect(seen.size).toBe(order.length);
  });

  it("keeps each section's own order", () => {
    sizes.forEach((_, section) => {
      const indexes = order.filter((o) => o.section === section).map((o) => o.index);
      expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
    });
  });

  it.each([2, 4, 7])('gives each of %i shards its share of every section', (shards) => {
    const size = Math.ceil(order.length / shards);
    for (let shard = 0; shard < shards; shard++) {
      const slice = order.slice(shard * size, (shard + 1) * size);
      sizes.forEach((n, section) => {
        const share = (n * slice.length) / order.length;
        const got = slice.filter((o) => o.section === section).length;
        expect(Math.abs(got - share), `section ${section} in shard ${shard + 1}/${shards}`).toBeLessThanOrEqual(1.5);
      });
    }
  });

  it('defines nothing for an empty section', () => {
    expect(spreadOrder([0, 3, 0])).toEqual([
      { section: 1, index: 0 },
      { section: 1, index: 1 },
      { section: 1, index: 2 },
    ]);
  });
});
