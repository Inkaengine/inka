/**
 * The hierarchical sidebar must not jump.
 *
 * Selecting a block replaces the sidebar's hierarchy: the page's row, a sticky
 * row per parent, the selected block's row and its settings. Each must be
 * drawn where it ends up, in the first frame it is drawn in, and stay there:
 * not first where the old scroll position left it and then scrolled to (a
 * frame or two later, or two seconds later for a container, whose settings
 * have no form or text box to wait for), not stacked on the page's row for a
 * frame before the sticky offsets catch up, and not pushed down by settings
 * that come in after it. And once the author scrolls, the sidebar is theirs.
 *
 * These record the sidebar after each frame is drawn, across the selection and
 * the time it takes to settle.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { AdminUIHelper } from '../helpers/AdminUIHelper';

interface Frame {
  t: number;
  scrollTop: number;
  current: { title: string; y: number } | null;
  headers: { title: string; y: number; h: number }[];
}

/**
 * The old scroll gave up waiting for a form after 2s and scrolled then, so a
 * selection is watched for longer than that.
 */
const SETTLE_WINDOW_MS = 2600;

/** Start recording the sidebar, once per drawn frame (after it is drawn). */
async function startRecording(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scroller = document.querySelector('.sidebar-content-wrapper') as HTMLElement;
    const w = window as any;
    w.__sidebarFrames = [];
    w.__sidebarRecording = true;
    const t0 = performance.now();
    const channel = new MessageChannel();
    // A message posted from a frame callback is handled after that frame is drawn.
    channel.port1.onmessage = () => {
      const top = scroller.getBoundingClientRect().top;
      const titleOf = (h: Element) =>
        (h.querySelector('.nav-title, .section-title')?.textContent || '').replace('▾', '').trim();
      const headers = [
        ...scroller.querySelectorAll('.sidebar-section-header.sticky-header'),
      ].map((h) => {
        const r = h.getBoundingClientRect();
        return { title: titleOf(h), y: Math.round(r.top - top), h: Math.round(r.height) };
      });
      const current = scroller.querySelector('.sidebar-section-header[data-is-current="true"]');
      w.__sidebarFrames.push({
        t: Math.round(performance.now() - t0),
        scrollTop: Math.round(scroller.scrollTop),
        current: current
          ? { title: titleOf(current), y: Math.round(current.getBoundingClientRect().top - top) }
          : null,
        headers,
      });
      if (w.__sidebarRecording) requestAnimationFrame(() => channel.port2.postMessage(0));
    };
    requestAnimationFrame(() => channel.port2.postMessage(0));
  });
}

/** Keep recording for `ms` more, then stop and return the frames. */
async function stopRecording(page: Page, ms: number): Promise<Frame[]> {
  return page.evaluate(
    (wait) =>
      new Promise<Frame[]>((resolve) =>
        setTimeout(() => {
          (window as any).__sidebarRecording = false;
          resolve((window as any).__sidebarFrames);
        }, wait),
      ),
    ms,
  );
}

/** The frames, one line each, leaving out a frame drawn the same as the one before. */
const describe = (frames: Frame[]) =>
  frames
    .map((f) => ({
      t: f.t,
      line:
        `scrollTop=${f.scrollTop} ` +
        f.headers.map((h) => `${h.title}@${h.y}`).join(' '),
    }))
    .filter((f, i, all) => i === 0 || f.line !== all[i - 1].line)
    .map((f) => `${f.t}ms ${f.line}`)
    .join('\n');

/**
 * From the first frame with `title` as the selected block's row, that row is
 * drawn at one height; and in no frame are the sticky rows drawn over each
 * other.
 */
function expectDrawnInPlace(frames: Frame[], title: string) {
  const from = frames.findIndex((f) => f.current?.title === title);
  expect(from, `the sidebar never showed ${title} selected:\n${describe(frames)}`).toBeGreaterThanOrEqual(0);
  const ys = frames.slice(from).map((f) => f.current!.y);
  expect(
    Math.max(...ys) - Math.min(...ys),
    `${title}'s row moved after it was drawn:\n${describe(frames.slice(from))}`,
  ).toBeLessThanOrEqual(1);
  for (const f of frames) {
    f.headers.forEach((h, i) => {
      if (i === 0) return;
      const above = f.headers[i - 1];
      expect(
        h.y,
        `at ${f.t}ms ${h.title}'s row was drawn over ${above.title}'s:\n${describe([f])}`,
      ).toBeGreaterThanOrEqual(above.y + above.h - 1);
    });
  }
}

/** Select a block from the sidebar's trail by its row's title. */
async function selectFromTrail(page: Page, title: string) {
  await page
    .locator('.sidebar-section-header:not([data-is-current="true"]) .nav-title', {
      hasText: new RegExp(`^${title}$`),
    })
    .click();
}

test.describe('Sidebar scroll stability', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('a container selected from the trail is drawn in place, not moved later', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/container-test-page');
    // Page > Columns > Column > Text
    await helper.clickBlockInIframe('text-2a');
    await helper.waitForSidebarCurrentBlock('Text');
    await expect(page.locator('#sidebar-properties [role="textbox"]').first()).toBeInViewport();

    await startRecording(page);
    await selectFromTrail(page, 'Columns');
    await helper.waitForSidebarCurrentBlock('Columns');
    expectDrawnInPlace(await stopRecording(page, SETTLE_WINDOW_MS), 'Columns');
  });

  test('a nested block selected on the canvas is drawn in place, its parents above it', async ({
    page,
  }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/container-test-page');
    await helper.clickBlockInIframe('text-2a');
    await helper.waitForSidebarCurrentBlock('Text');
    await selectFromTrail(page, 'Columns');
    await helper.waitForSidebarCurrentBlock('Columns');

    // Three levels down, from a container whose settings are short: the
    // hierarchy gets two parents' rows and settings, and its own.
    await startRecording(page);
    await helper.clickBlockInIframe('text-2a');
    await helper.waitForSidebarCurrentBlock('Text');
    const frames = await stopRecording(page, SETTLE_WINDOW_MS);
    expectDrawnInPlace(frames, 'Text');
    // Under its parents, which stack in order above it.
    const last = frames[frames.length - 1];
    expect(last.headers.map((h) => h.title)).toEqual(['Page', 'Columns', 'Column', 'Text']);
  });

  test('a table cell and its row are drawn in place', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/table-test-page');
    await helper.clickBlockInIframe('cell-2-1');
    await helper.waitForSidebarCurrentBlock('Cell');

    await startRecording(page);
    await helper.clickBlockInIframe('cell-3-2');
    await expect(
      page.locator('.sidebar-section-header:not([data-is-current="true"]) .nav-title', { hasText: /^Row$/ }),
    ).toBeVisible();
    expectDrawnInPlace(await stopRecording(page, SETTLE_WINDOW_MS), 'Cell');

    await startRecording(page);
    await selectFromTrail(page, 'Row');
    await helper.waitForSidebarCurrentBlock('Row');
    expectDrawnInPlace(await stopRecording(page, SETTLE_WINDOW_MS), 'Row');
  });

  test('scrolling while a new selection settles is not undone', async ({ page }) => {
    const helper = new AdminUIHelper(page);
    await helper.login();
    await helper.navigateToEdit('/container-test-page');
    await helper.clickBlockInIframe('text-2a');
    await helper.waitForSidebarCurrentBlock('Text');

    await selectFromTrail(page, 'Columns');
    await helper.waitForSidebarCurrentBlock('Columns');
    // The author scrolls up at once, to the page's settings.
    const scroller = page.locator('.sidebar-content-wrapper');
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    // Where the wheel left it, once it stops moving.
    let scrolledTo = -1;
    await expect
      .poll(async () => {
        const now = await scroller.evaluate((el) => Math.round(el.scrollTop));
        const settled = now === scrolledTo;
        scrolledTo = now;
        return settled;
      })
      .toBe(true);

    await startRecording(page);
    const frames = await stopRecording(page, SETTLE_WINDOW_MS);
    const moved = frames.filter((f) => Math.abs(f.scrollTop - scrolledTo) > 1);
    expect(
      moved,
      `the sidebar was scrolled away from where the author left it (${scrolledTo}):\n${describe(moved)}`,
    ).toEqual([]);
  });
});
