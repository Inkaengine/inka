import type { TestInfo, TestType } from '@playwright/test';

/**
 * Playwright's `--shard=i/n` gives each shard a contiguous run of the tests in
 * the order they were defined, counted, not timed. The block sanity defined
 * its sections one after another, so a section of slow checks (a whole page
 * loaded in the editor, every block on it checked) landed in one shard: 21
 * minutes there, 4 in each of the others, and the job waits on the slowest.
 *
 * So the sanity's tests are recorded first and defined last, each section
 * spread evenly along the whole run. Any contiguous slice then holds its share
 * of every section, whatever the shard count, and no test needs to be labelled
 * slow. A test keeps its describe title, so its full name, `-g` filters and
 * reports are unchanged.
 */

/** Where each test goes: its section and its place within that section. */
export type Placement = { section: number; index: number };

/**
 * Every test of every section, each section spread evenly over the run: the
 * i-th of a section's n tests sits at (i + 0.5) / n of the way along. A
 * section's own order is kept.
 */
export function spreadOrder(sizes: number[]): Placement[] {
  const placed = sizes.flatMap((n, section) =>
    Array.from({ length: n }, (_, index) => ({ section, index, at: (index + 0.5) / n })),
  );
  placed.sort((a, b) => a.at - b.at || a.section - b.section);
  return placed.map(({ section, index }) => ({ section, index }));
}

/**
 * A run of tests under one describe: `describe` opens it (its title and its
 * hooks) around the tests it is given.
 */
export type Section = {
  describe: (tests: () => void) => void;
  tests: Array<() => void>;
};

/** A test's body, as Playwright calls it: its fixtures, then its TestInfo. */
export type TestBody<T extends object, W extends object> = (
  args: T & W,
  testInfo: TestInfo,
) => Promise<void> | void;

/** The sections to define, in the spread order, once all are recorded. */
export class SpreadTests {
  private readonly sections: Section[] = [];

  /**
   * A new section. `describe` must call Playwright's `test.describe` with the
   * section's title and hooks, then run the tests it is given. Returns what to
   * call where `test(title, body)` would be: it records the test for later.
   */
  section<T extends object, W extends object>(
    test: TestType<T, W>,
    describe: Section['describe'],
  ): (title: string, body: TestBody<T, W>) => void {
    const section: Section = { describe, tests: [] };
    this.sections.push(section);
    return (title, body) => {
      section.tests.push(() => test(title, body));
    };
  }

  /**
   * Define every recorded test. Consecutive tests of one section share a
   * describe; a section reopens its describe (title and hooks) wherever
   * another section's tests came between.
   */
  define(): void {
    const order = spreadOrder(this.sections.map((s) => s.tests.length));
    for (let from = 0; from < order.length; ) {
      const { section } = order[from];
      let to = from;
      while (to < order.length && order[to].section === section) to++;
      const run = order.slice(from, to);
      const { describe, tests } = this.sections[section];
      describe(() => {
        for (const { index } of run) tests[index]();
      });
      from = to;
    }
  }
}
