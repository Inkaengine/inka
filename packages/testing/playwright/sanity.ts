/**
 * The sanity suites: tests generated from what block discovery found.
 *
 * Discovery (`discoverForFrontends` in ./global-setup) writes every block case
 * it finds into a directory; each suite here reads it back and generates one
 * test per case. A suite registers its tests when called, so a consumer's spec
 * file is one call:
 *
 *   // tests/block-sanity.spec.ts
 *   import { defineBlockSanityTests } from '@inka/testing/playwright/sanity';
 *   defineBlockSanityTests({ discoveryDir, frontends, projects: ['nuxt'] });
 *
 * Playwright collects spec files from a project's testDir, so the suites are
 * functions a consumer's own spec calls rather than spec files of their own.
 * That one call is all of sanity: block sanity, template slots, emptied
 * regions, listings in containers and page integrity all come with it.
 *
 * Env vars, read at run time:
 *   DISCOVER_BLOCKS_API  - Plone API URL the pages are loaded from
 *   MOCK_PARENT_URL      - URL of mock-parent.html (defaults to the test frontend's)
 *   FRONTEND_URL         - the frontend under test, over the project's own
 *   SANITY_AXE           - run the axe accessibility pass in block-sanity
 *   CONTAINMENT_EXEMPT_SLOTS
 *                        - comma-separated template slot ids where a block may
 *                          sit outside its container's allowedBlocks on purpose
 *                          (e.g. a docs site's component showcase slot). See
 *                          readContainmentRules in discover-blocks.js.
 *   DEAD_LINK_EXEMPT     - space-separated URL path globs for links a visitor
 *                          can't open on purpose, which page integrity doesn't
 *                          follow. See DEAD_LINK_EXEMPT in PageIntegrityHelper.
 *
 * Works against any Plone API — mock or remote.
 */
import { test as playwrightTest, errors as playwrightErrors, type FrameLocator, type Page } from '@playwright/test';
import { test as base, expect } from './fixtures';
import { AdminUIHelper, previewFrame } from './AdminUIHelper';
import { verifyBlockRendering, revealBlock, checkEveryBlockOnPage, blocksToCheck, blockUidsShownAsText, regionFacts } from './BlockVerificationHelper';
import { hiddenRegionOf } from '../hidden-regions';
import { SpreadTests } from '../spread-tests';
import { verifyPageIntegrity } from './PageIntegrityHelper';
import { drainFieldCoverage } from '../field-coverage';
import { measureTextStyles, recordTextStyles, slateStyles, drainStyleCoverage } from '../text-style-coverage';
import { drainImageSizeCoverage } from '../imageSizes.mjs';
import { slateInformation, probeCopy, recordInformationUse, drainInformationCoverage } from '../slate-information.js';
import { LINKABLE_SELECTOR } from '@volto-hydra/hydra-js/linkableAnchors.js';
import { axeCheckPage, formatViolations } from './axe-sanity';
import { requireEnvironment } from './preconditions';
import { harnessUrls } from '../ports';
import { inContract, readDiscovery, type ContractScope } from '../discovery';
import { validateTemplatePlaceholders } from '@volto-hydra/helpers/formDataValidation.js';
import { instanceOf } from '@volto-hydra/helpers/templateMembership.js';

export interface SanityOptions extends ContractScope {
  /** Where global setup wrote discovery (the `discoveryDir` it was given). */
  discoveryDir: string;
  /** The frontend each Playwright project drives, by project name. */
  frontends: Record<string, string>;
  /**
   * The projects the contract is enforced on. Others skip, even on CI: a
   * frontend that ships partial block coverage on purpose is a decision, not a
   * broken environment.
   */
  projects: Iterable<string>;
  /**
   * Discovery sources whose cases run on every project, not only the one they
   * were found through. Default: '(env)', the frontend FRONTEND_URL names.
   */
  sharedSources?: Iterable<string>;
  /** The API pages are loaded from. Default: DISCOVER_BLOCKS_API, then the harness mock API. */
  apiUrl?: string;
  /** mock-parent.html. Default: MOCK_PARENT_URL, then the harness test frontend's. */
  mockParentUrl?: string;
  /** Pages (by path prefix) block-sanity's axe pass skips. */
  axeSkipPages?: string[];
  /**
   * Links the site's pages carry on purpose that a visitor can't open: a
   * published page in a private folder links its breadcrumb to the folder,
   * which answers 401. URL path globs; a glob names that path only, `/**` takes
   * in what is under it. Default: DEAD_LINK_EXEMPT (for a one-off run).
   */
  exemptLinks?: string[];
}

/** Where a sanity test loads things from. Read inside a test, so ports resolve at run time. */
function addresses(options: Pick<SanityOptions, 'frontends' | 'apiUrl' | 'mockParentUrl'>) {
  return {
    frontend: (project: string): string | undefined =>
      process.env.FRONTEND_URL || options.frontends[project],
    api: (): string =>
      options.apiUrl || process.env.DISCOVER_BLOCKS_API || harnessUrls().mockApi,
    mockParent: (): string =>
      options.mockParentUrl || process.env.MOCK_PARENT_URL || `${harnessUrls().testFrontend}/mock-parent.html`,
  };
}

const describeProjects = (projects: Set<string>) => [...projects].join('/');

interface DiscoveredBlock {
  blockType: string;
  variation?: string;
  /** A block type's sample (`sample 1`, `sample 2`, …: sample-picks.js), or what else the case adds (`in:…`, `holds:…`, `style:…`). */
  kind?: string;
  blockId: string;
  pagePath: string;
  blockData: Record<string, unknown>;
  isListing: boolean;
  // Set by discovery for content/schema problems that become a failing test
  // rather than blocking the whole suite in globalSetup.
  unregistered?: boolean;
  occurrenceCount?: number;
  shapeIssue?: boolean;
  slateIssue?: boolean;
  field?: string;
  issues?: string[];
  noExample?: boolean;
  // Set by discovery for a locked block found on its own template document.
  // The instance to unlock is read from the bridge at runtime — see below.
  needsUnlock?: boolean;
  allowedBlocksViolation?: boolean;
  parentType?: string;
  allowed?: string[];
  frontend?: string;
  integrityIssue?: boolean;
  unexercisedOption?: boolean;
  /** A style the toolbar offers that no content demonstrates (reporter-only). */
  unexercisedStyle?: boolean;
  undeclaredField?: boolean;
  /** Here only to show this text style, which no block case carries. */
  forStyle?: string;
}

/**
 * Measure how each text style in a block's slate fields renders, and record it
 * for the coverage reporter (TEXT-STYLE COVERAGE, #295). A style the author can
 * apply has to render, and has to render DIFFERENTLY from body text — otherwise
 * picking it does nothing visible and nothing says why. Measured by APPEARANCE,
 * never by markup: the frontend picks its own tags (it may render `strong` as a
 * styled span), so we locate the style's text, take a signature of how it
 * actually looks, and compare against body text on the same page. The coverage
 * reporter does the judging, over every worker.
 */
async function measureBlockStyles(iframe: FrameLocator, block: DiscoveredBlock): Promise<void> {
  for (const [field, value] of Object.entries(block.blockData || {})) {
    if (!Array.isArray(value)) continue;
    const wanted = [...slateStyles(value)].map(([style, text]) => ({ style, text }));
    if (wanted.length === 0) continue;
    // The FIELD name, not just the block's: a field the design system draws
    // elsewhere is revealed by the handle that names it
    // (`data-block-selector="uid#field"`).
    const measured = await measureTextStyles(
      iframe.locator(`[data-block-uid="${block.blockId}"]`).first(),
      wanted,
      block.blockId,
      field,
    );
    recordTextStyles(block.blockType, block.pagePath, value, measured.out, measured.baseline);
  }
}

/**
 * Whether the frontend uses each piece of slate information in a block (a flag
 * on text, a link's data: slate-information.js), recorded for the coverage
 * reporter. Every piece is drawn twice in ONE update: a copy of the block
 * without it goes right after the block, and the two are compared as a reader
 * and a browser get them — how the piece's words LOOK (the text-style
 * signature), and what the page exposes (its accessibility tree: text, roles, a
 * link's address; what it can be linked to, its elements' ids), and what the
 * editor gets (the anchors the bridge harvests for the link picker, their
 * labels included). Markup is not compared: a class nothing styles is no difference
 * anyone gets. Both the same means the frontend never used it.
 * Waiting is on the copies appearing, so a piece that changes nothing needs no
 * wait for "nothing".
 * A copy the frontend refuses to draw at all (it throws on content it can't
 * draw, taking the page with it) would hide every other copy, so when even the
 * unchanged copy is missing, the copies are drawn one at a time instead.
 *
 * It adds blocks to the page, so it runs after a test's other checks.
 */
async function measureBlockInformation(
  page: Page,
  iframe: FrameLocator,
  helper: AdminUIHelper,
  block: DiscoveredBlock,
): Promise<void> {
  const { formData, pathMap } = await page.evaluate(() => {
    const mp = (window as any).mockParent;
    return { formData: mp.getFormData(), pathMap: mp.buildBlockPathMap() };
  });
  const entry = pathMap[block.blockId];
  if (!entry?.path) return; // drawn from a template, not stored on this page
  const stored = entry.path.reduce((o: any, k: string | number) => o?.[k], formData);
  type Piece = { kind: string; field: string; text: string; nodePath: number[]; keyPath: string[] };
  const pieces: Piece[] = [];
  for (const [field, value] of Object.entries(stored || {})) {
    for (const [kind, where] of slateInformation(value)) {
      pieces.push({ kind, field, text: where.text, nodePath: where.nodePath, keyPath: where.keyPath });
    }
  }
  if (!pieces.length) return;

  // Copies of the block, each without one piece, plus one with nothing removed:
  // what the frontend does with an inserted copy at all. It is drawn in the same
  // pass as the others, so once it is there, a copy that isn't was not drawn
  // because of what it lacks. Every attempt names its unchanged copy afresh, so
  // the one found is always this attempt's, never one an earlier update drew.
  let attempt = 0;
  const draw = async (some: Piece[]) => {
    let next = formData;
    const copies: Array<Piece & { copyId: string }> = [];
    for (const piece of some) {
      const made = probeCopy(next, pathMap, block.blockId, piece, `probe${attempt}-${copies.length}`);
      next = made.formData;
      copies.push({ ...piece, copyId: made.copyId });
    }
    const control = probeCopy(next, pathMap, block.blockId, null, `probe${attempt}-control`);
    attempt += 1;
    await page.evaluate((fd) => (window as any).mockParent.setFormData(fd), control.formData);
    const controlDrawn = await iframe
      .locator(`[data-block-uid="${control.copyId}"]`)
      .first()
      .waitFor({ state: 'attached', timeout: 15000 })
      .then(
        () => true,
        (e) => {
          if (e instanceof playwrightErrors.TimeoutError) return false;
          throw e;
        },
      );
    return { copies, controlDrawn };
  };

  const original = iframe.locator(`[data-block-uid="${block.blockId}"]`).first();
  const judge = async ({ kind, copyId, field, text }: Piece & { copyId: string }) => {
    const copy = iframe.locator(`[data-block-uid="${copyId}"]`).first();
    // Not drawn without it, while the unchanged copy is: the biggest difference
    // there is (a link with no address the frontend won't draw).
    if ((await copy.count()) === 0) {
      recordInformationUse(kind, block, true);
      return;
    }
    const look = async (at: typeof copy, uid: string) =>
      (await measureTextStyles(at, [{ style: kind, text }], uid, field)).out[kind]?.sig ?? null;
    const looksDifferent = (await look(original, block.blockId)) !== (await look(copy, copyId));
    // A frontend may build ids from the block's uid, so the copy's own suffix is not a difference.
    const exposed = async (at: typeof copy, suffix: string) => [
      await at.ariaSnapshot(),
      ...(await at.evaluate((e, linkable) => [
        ...[e, ...e.querySelectorAll('[id]')].map((el) => el.id).filter(Boolean),
        ...[e, ...e.querySelectorAll(linkable)].filter((el) => el.matches(linkable))
          .flatMap((el) => [...el.attributes].filter((x) => x.name.startsWith('data-linkable-')).map((x) => `${x.name}=${x.value}`)),
      ], LINKABLE_SELECTOR)),
    ].join('\n').split(suffix).join('');
    const suffix = copyId.slice(block.blockId.length);
    const exposesDifferent = (await exposed(original, suffix)) !== (await exposed(copy, suffix));
    recordInformationUse(kind, block, looksDifferent || exposesDifferent);
  };

  // This runs after a test's own checks, on the test's budget: the wait for its
  // copies is added to it, so a test that used its time already still gets them.
  const info = playwrightTest.info();
  info.setTimeout(info.timeout + 20_000);

  // All copies in one update: the usual case, one render for every piece.
  const all = await draw(pieces);
  if (all.controlDrawn) {
    for (const copy of all.copies) await judge(copy);
    return;
  }

  // The unchanged copy wasn't drawn either. Either a copy broke the whole page
  // (a frontend may refuse content it can't draw, like a link with no address),
  // or the frontend doesn't draw a copy there at all. One copy at a time tells
  // which; a copy that breaks the page is reloaded away.
  // That's a reload and a draw per piece this test didn't plan for, so its own
  // budget grows by as much; the suite's limit stays.
  info.setTimeout(info.timeout + (pieces.length + 1) * 45_000);
  const reopen = async () => {
    await page.reload();
    await helper.waitForIframeReady();
    await helper.waitForBridgeConnected();
    await revealBlock(iframe, block.blockId);
  };
  await reopen();
  const alone = await draw([]);
  expect(
    alone.controlDrawn,
    `a copy of ${block.blockType} [${block.blockId}] was never drawn beside it, so whether its slate information is used can't be judged there`,
  ).toBe(true);
  for (const piece of pieces) {
    const one = await draw([piece]);
    if (one.controlDrawn) {
      await judge(one.copies[0]);
      continue;
    }
    // Without it, the frontend can't draw the page: it reads it, and needs it.
    recordInformationUse(piece.kind, block, true);
    await reopen();
  }
}

/**
 * Auto-discovered block sanity tests: one test per block @type (and variation)
 * discovery found, each loading the page that holds it through mock-parent's
 * ?api_path= and running verifyBlockRendering. Content and schema problems
 * discovery found fail as tests of their own rather than blocking the suite.
 * Also checks each page's template slot structure, on the rendered page.
 */
export function defineBlockSanityTests(options: SanityOptions): void {
  const spread = new SpreadTests();
  const projects = new Set(options.projects);
  const sharedSources = new Set(options.sharedSources ?? ['(env)']);
  const where = addresses(options);
  const onlyOn = describeProjects(projects);

  // A shape-issue discovery entry has no blockType — inContract keeps it (its
  // test FAILS with the issue text; dropping it here would hide a real content
  // problem).
  const discoveredBlocks: DiscoveredBlock[] = (readDiscovery<DiscoveredBlock>(options.discoveryDir, 'blocks') ?? [])
    .filter((b) => inContract(b.blockType, options));
  const seenShapeTitles = new Map();
  const renderPages = new Map<string, {
    pagePath: string;
    src: string;
    belongsHere: (project: string) => boolean;
    frontend?: string;
    blocks: Array<{ block: DiscoveredBlock; label: string }>;
  }>();

  // The render test that also checks every OTHER block on its page: the first
  // render sample on each page, per frontend. One per page, so a page's blocks
  // are checked once however many samples it holds, and always by the same test.
  const isRenderSample = (b: DiscoveredBlock) =>
    !b.unregistered && !b.noExample && !b.allowedBlocksViolation && !b.integrityIssue &&
    !b.shapeIssue && !b.slateIssue && !b.unexercisedOption && !b.unexercisedStyle && !b.undeclaredField;
  const checksItsPage = new Set<DiscoveredBlock>();
  {
    const pages = new Set<string>();
    for (const b of discoveredBlocks) {
      const key = `${b.frontend ?? ''} ${b.pagePath}`;
      if (!isRenderSample(b) || pages.has(key)) continue;
      pages.add(key);
      checksItsPage.add(b);
    }
  }

  // Registered inside each of this suite's describes, never at file level: the
  // other sanity suites share the spec file, and a file-level hook would gate
  // their tests on this suite's discovery (and theirs on this).
  const scopeAndDiscovery = async ({}, testInfo: import('@playwright/test').TestInfo) => {
    // Scope BEFORE environment: a project this spec doesn't cover is a decision,
    // and no CI change would make it run — so it skips even on CI. Discovery
    // missing is the opposite, hence requireEnvironment below.
    if (!projects.has(testInfo.project.name)) {
      testInfo.skip(true, `block-sanity only runs on ${onlyOn} (skipping ${testInfo.project.name})`);
    }
    requireEnvironment(
      testInfo,
      discoveredBlocks.length > 0,
      'no .discovered-blocks.json — discovery needs DISCOVER_BLOCKS_API=<mock api url> in this job',
    );
  };

  const test = base.extend<{ helper: AdminUIHelper }>({
    helper: async ({ page }, use) => {
      await use(new AdminUIHelper(page));
    },
  });

  const blockSanity = (tests: () => void) =>
    test.describe('Block sanity (auto-discovered)', () => {
      test.beforeEach(scopeAndDiscovery);
      // COVERAGE IS AGGREGATED IN THE REPORTER, NOT HERE. Field-editability and
      // text-style coverage are both "at least one example anywhere proves it" —
      // findings that only exist over the WHOLE corpus. block-sanity runs fully
      // parallel, so no single worker sees the whole corpus: a former end-of-file
      // aggregate test read only its own worker's records and flaked (a teaser with
      // an empty href recorded `href` "missing" in one worker while a real teaser
      // recorded it "seen" in another). So each test DRAINS what it measured and
      // attaches it; the coverage reporter (main process, sees every worker's
      // attachments) folds them together and runs the aggregates once in onEnd,
      // failing the run there. The unexercisedOptions half is recomputed by the
      // reporter from .discovered-blocks.json — it is identical in every worker, so
      // there is nothing to attach.
      test.afterEach(async ({}, testInfo) => {
        const fields = drainFieldCoverage();
        const styles = drainStyleCoverage();
        const imageSizes = drainImageSizeCoverage();
        const information = drainInformationCoverage();
        // A skipped test measured nothing, so it attaches nothing. The spec is
        // collected by every project that shares its directory, and in one
        // outside `projects` every case skips: had they attached their empty
        // measurement, the reporter would take a run of those projects alone for
        // a block-sanity run that saw no styles, and fail it.
        if (testInfo.status === 'skipped') return;
        await testInfo.attach('coverage', {
          body: JSON.stringify({ fields, styles, imageSizes, information }),
          contentType: 'application/json',
        });
      });
      tests();
    });
  const blockTest = spread.section(test, blockSanity);
  const pageTest = spread.section(test, blockSanity);
  {
    for (const block of discoveredBlocks) {
      // Run each discovered case only on the frontend it came from. Discovery is
      // per-frontend because they do not register the same blocks — one found via
      // one frontend must not be asserted against another that never claimed it.
      // Playwright collects a spec once for all projects, so the cases are all
      // generated and the foreign ones skip at run time.
      const belongsHere = (name: string) =>
        !block.frontend || block.frontend === name
        || sharedSources.has(block.frontend);
      // Discovery runs once per frontend, so the SAME block surfaces once per
      // frontend that registered it. Playwright rejects a file with two identical
      // titles — it aborts the whole run before a single test executes — so every
      // generated title carries its source frontend. It is also the honest label:
      // these are separate measurements, not one shared result.
      const src = block.frontend ? ` @${block.frontend}` : '';

      // A block @type used in content but not registered in the frontend's
      // blocksConfig fails as its own test (it renders as "Not implemented
      // Block") rather than blocking the whole suite.
      if (block.unregistered) {
        blockTest(`${block.blockType} block @type is registered in the frontend${src}`, ({}, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          throw new Error(
            `Block @type "${block.blockType}" is used in content (${block.occurrenceCount} ` +
              `occurrence(s), e.g. ${block.pagePath}) but is not registered in the frontend's ` +
              `blocksConfig, so it renders as "Not implemented Block". Register its schema ` +
              `(customBlocks) or migrate the content to an existing type.`,
          );
        });
        continue;
      }
      // A frontend-registered type with no content example — fails as its own
      // test (nothing to render) rather than blocking the suite.
      if (block.noExample) {
        blockTest(`${block.blockType} block has an editable content example to render${src}`, ({}, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          throw new Error(
            `Block @type "${block.blockType}" is registered in the frontend but no EDITABLE content ` +
              `example exists to run its render test. Add a fixture (a page with a populated ` +
              `instance), or mark the type restricted if it only belongs inside a parent container.\n\n` +
              `Locked instances don't count: a /templates/* definition, or a block flagged ` +
              `readOnly/fixed, cannot be edited by an author, so the editing checks would be ` +
              `asserting the opposite of what that block is for.`,
          );
        });
        continue;
      }
      // A block placed in a container that doesn't allow its @type — it can't be
      // reordered within its container (the chevron / drag walks it OUT to the
      // nearest ancestor that accepts the type). Fails as its own test rather
      // than blocking the suite.
      if (block.allowedBlocksViolation) {
        // pagePath for the same reason the shape test carries it: one blockId can
        // repeat across pages, and two such entries would collide into a duplicate
        // title, which aborts the whole file before any test runs.
        blockTest(`${block.blockType} block [${block.blockId}] on ${block.pagePath} is allowed in its container${src}`, ({}, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          throw new Error(
            `Block "${block.blockType}" [${block.blockId}] on ${block.pagePath} is placed in a ` +
              `${block.parentType} container that doesn't allow its @type ` +
              `(allowed: [${(block.allowed || []).join(', ')}]). Such a block can't be reordered ` +
              `within its container — the mobile chevron / drag walks it OUT to the nearest ` +
              `ancestor that accepts the type, so it "escapes". Widen the container's allowedBlocks ` +
              `(if the placement is intended) or move/convert the block.`,
          );
        });
        continue;
      }
      // Graph integrity on what the API served (the plone-content-validator run
      // over fetched pages): broken resolveuid/link refs, blocks_layout entries
      // pointing at missing blocks, duplicate UIDs. One failing test per page.
      if (block.integrityIssue) {
        blockTest(`content integrity on ${block.pagePath}${src}`, ({}, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          throw new Error(
            `Content-graph integrity failures on ${block.pagePath}:\n` +
              (block.issues || []).map((issue: string) => `  - ${issue}`).join('\n'),
          );
        });
        continue;
      }
      // Content/schema shape mismatch (e.g. a field declared slate but holding a
      // string) — fails as its own test rather than blocking the suite.
      if (block.shapeIssue || block.slateIssue) {
        const kind = block.shapeIssue ? 'data shape' : 'slate structure';
        // Include pagePath + field: a blockId can repeat across pages, and a block
        // can have per-field shape/slate issues — without them, two entries would
        // collide into a "duplicate test title" error and abort the whole run.
        const where = `${block.pagePath || '?'}${block.field ? `.${block.field}` : ''}`;
        // A block can carry SEVERAL distinct issues of the same kind on the same
        // page+field — suffix repeats so titles stay unique instead of aborting.
        const baseTitle = `${block.blockType} block [${block.blockId}] on ${where} has valid ${kind}`;
        const seen = (seenShapeTitles.get(baseTitle) || 0) + 1;
        seenShapeTitles.set(baseTitle, seen);
        const title = seen > 1 ? `${baseTitle} (#${seen})` : baseTitle;
        blockTest(`${title}${src}`, () => {
          throw new Error(
            `Block "${block.blockType}" [${block.blockId}] on ${block.pagePath}` +
              (block.field ? ` field "${block.field}"` : '') +
              ` has ${kind} that does not match its schema:\n` +
              (block.issues || []).map((m) => `  - ${m}`).join('\n'),
          );
        });
        continue;
      }
      // A schema OPTION no example sets. Not a renderable block, so it never
      // reaches the render checks — skip it here. The coverage reporter reads these
      // straight from .discovered-blocks.json (they are identical in every worker)
      // and reports them alongside the never-editable fields.
      if (block.unexercisedOption || block.unexercisedStyle) {
        continue;
      }
      // A field present in stored data but not declared in the block schema — one
      // test per (blockType, field) so each missing field is reported once. It
      // can't be edited in the sidebar until the schema declares it.
      if (block.undeclaredField) {
        blockTest(`${block.blockType} block declares field "${block.field}" in its schema${src}`, () => {
          throw new Error(
            `Block "${block.blockType}" stores field "${block.field}" (e.g. on ` +
              `${block.pagePath}) but its schema does not declare it — the field can't be ` +
              `edited in the sidebar. Add it to the block schema, or remove the stray data.`,
          );
        });
        continue;
      }
      // A block here only to show a text style no block case carries. Its type is
      // checked by its own case, so this one only measures the style.
      if (block.forStyle) {
        blockTest(`text style "${block.forStyle}" renders (${block.blockType} on ${block.pagePath})${src}`, async ({ page, helper }, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          const frontendUrl = where.frontend(testInfo.project.name);
          const frontend = frontendUrl ? `&frontend=${encodeURIComponent(frontendUrl)}` : '';
          await page.goto(
            `${where.mockParent()}?api_path=${encodeURIComponent(`${where.api()}${block.pagePath}`)}${frontend}`,
          );
          await helper.waitForIframeReady();
          await helper.waitForBridgeConnected();
          const iframe = helper.getIframe();
          // The example can sit where the page doesn't show it at first: a later
          // page of a paged grid, a slide out of view.
          await revealBlock(iframe, block.blockId);
          await expect(
            iframe.locator(`[data-block-uid="${block.blockId}"]`).first(),
            `${block.blockType} [${block.blockId}], the example of "${block.forStyle}", did not render on ${block.pagePath}`,
          ).toBeAttached({ timeout: 15000 });
          await measureBlockStyles(iframe, block);
          await measureBlockInformation(page, iframe, helper, block);
        });
        continue;
      }
      const labelVariation = block.variation && block.variation !== 'default'
        ? ` (${block.variation})`
        : '';
      const labelKind = block.kind ? ` [${block.kind}]` : '';
      const label = `${block.blockType}${labelVariation}${labelKind}`;
      // While editing, a listing always draws at least one element with its uid,
      // even when its query matches nothing: otherwise the author has nothing to
      // click to select it and fix the query. What it draws is the frontend's
      // choice, and so is what a visitor sees (nothing, typically). Every listing
      // example, with its query swapped for one that matches no content.
      if (block.isListing) {
        blockTest(`${label} with no results still shows something to click while editing${src}`, async ({ page, helper }, testInfo) => {
          test.skip(!belongsHere(testInfo.project.name), `discovered via ${block.frontend}`);
          const frontendUrl = where.frontend(testInfo.project.name);
          const frontend = frontendUrl ? `&frontend=${encodeURIComponent(frontendUrl)}` : '';
          const apiOrigin = where.api();
          const mockParentUrl = where.mockParent();
          await page.goto(`${mockParentUrl}?api_path=${encodeURIComponent(`${apiOrigin}${block.pagePath}`)}${frontend}`);
          await helper.waitForIframeReady();
          await helper.waitForBridgeConnected();
          // Only a listing driven by a query (its schema declares `querystring`);
          // one fed another way (a page's related items) can't be emptied by a query.
          const queryDriven = await page.evaluate((id) => {
            const mp = (window as any).mockParent;
            const map = mp.buildBlockPathMap();
            const type = map[id]?.blockType;
            return !!mp.getBlocksConfig()?.[type]?.blockSchema?.properties?.querystring;
          }, block.blockId);
          test.skip(!queryDriven, `${block.blockId}'s results don't come from a query`);
          const iframe = helper.getIframe();
          const drawn = iframe.locator(`[data-block-uid="${block.blockId}"]`);
          await expect(drawn.first(), `${label} [${block.blockId}] did not render`).toBeAttached({ timeout: 15000 });

          const noMatch = 'zzqx-no-content-matches-this';
          const stored = (block.blockData?.querystring ?? {}) as Record<string, unknown>;
          await page.evaluate(([id, querystring]) => (window as any).mockParent.updateBlock(id, { querystring }), [
            block.blockId,
            {
              ...stored,
              query: [{ i: 'SearchableText', o: 'plone.app.querystring.operation.string.contains', v: noMatch }],
            },
          ] as const);

          // Judge the render that used the emptied query, once it has finished:
          // the bridge records the data the frontend last rendered with.
          await expect
            .poll(
              () =>
                iframe.locator('body').evaluate(
                  (_, [id, v]) => {
                    const bridge = (window as any).__hydraBridge;
                    const query = bridge?.getRenderedBlockData?.(id)?.querystring?.query;
                    return !bridge?._renderInProgress && Array.isArray(query) && query.some((c: any) => c?.v === v);
                  },
                  [block.blockId, noMatch] as const,
                ),
              { message: `${label} [${block.blockId}] was never rendered with its emptied query`, timeout: 15000 },
            )
            .toBe(true);

          await expect(
            drawn.first(),
            `${label} [${block.blockId}] with no results drew nothing while editing — the author has nothing to click to select it`,
          ).toBeAttached({ timeout: 10000 });
          await revealBlock(iframe, block.blockId);
          // Visible: a box with a size, once drawn. Its results arrive after it
          // is attached, so it is waited for, not measured once.
          await expect(
            drawn.first(),
            `${label} [${block.blockId}] with no results has no size to click while editing`,
          ).toBeVisible({ timeout: 10000 });
        });
      }

      // Rendered per PAGE, not per block: see the render tests after this loop.
      const pageKey = `${block.frontend ?? ''} ${block.pagePath}`;
      if (!renderPages.has(pageKey)) renderPages.set(pageKey, { pagePath: block.pagePath, src, belongsHere, frontend: block.frontend, blocks: [] });
      renderPages.get(pageKey)!.blocks.push({ block, label });
    }

    // ONE TEST PER PAGE, each of its blocks a step. A page holding twenty blocks
    // was loaded twenty times -- the mock parent, the frontend's page, the
    // bridge's handshake, a fresh browser context -- and that load was most of
    // what a small block's check cost. Now a page loads once and its blocks are
    // checked in turn, each as its own step named for the block, so a failure
    // still says which block; one block's failure does not stop the others, and
    // the test fails at the end listing every block that failed.
    //
    // A block's check can leave the page changed for the next: unlocking a
    // template instance (TEMPLATE_EDIT_MODE) changes what is editable, and a
    // failed check leaves the page in whatever state it failed in. After either
    // the page is loaded again before the next block. Reveals, selection and
    // edit-text clicks are what an author does moving between blocks, and each
    // block's own check reveals what it needs, so they don't force a reload.
    for (const { pagePath, src, belongsHere, frontend, blocks } of renderPages.values()) {
      pageTest(`blocks on ${pagePath} render and have edit annotations${src}`, async ({ page, helper }, testInfo) => {
        test.skip(!belongsHere(testInfo.project.name), `discovered via ${frontend}`);
        // The consumer's timeout is set for one block; a page's test checks each.
        test.setTimeout(testInfo.timeout * blocks.length);
        const loadPage = async () => {
          const frontendUrl = where.frontend(testInfo.project.name);
          const frontend = frontendUrl ? `&frontend=${encodeURIComponent(frontendUrl)}` : '';

          // Use api_path to load the full page content from the API
          // The mock-parent fetches the page JSON and sends it via the bridge protocol
          const apiOrigin = where.api();
          const mockParentUrl = where.mockParent();
          const apiPath = `${apiOrigin}${pagePath}`;
          await page.goto(
            `${mockParentUrl}?api_path=${encodeURIComponent(apiPath)}${frontend}`,
          );
          await helper.waitForIframeReady();
          // waitForIframeReady only confirms the DOM mounted; verifyBlockRendering
          // reads __hydraBridge.blockPathMap, which is only populated once the
          // bridge has received INITIAL_DATA. Without this wait the render check
          // races bridge init and flakily throws "blockPathMap not available".
          await helper.waitForBridgeConnected();
        };
        const checkBlock = async (block: DiscoveredBlock, label: string) => {
          // A block in a region its container's rules hide is in the data but
          // correctly not drawn (a hero's intro while it takes the page's
          // description): nothing to check. Said, not silently passed.
          const hidden = hiddenRegionOf(block.blockId, await regionFacts(page));
          if (hidden) {
            test.info().annotations.push({
              type: 'hidden-by-rules',
              description:
                `${block.blockType} [${block.blockId}] on ${block.pagePath} is in ${hidden.container}'s ` +
                `"${hidden.region}" region, which its rules hide`,
            });
            return;
          }

          // Site chrome (a footer, a global announcement) is authored on its
          // template's own document, where its blocks are locked until the template
          // is unlocked — the gesture that says "this changes everywhere", and the
          // one an author makes before editing it anywhere. Unlocking is a single
          // message; the admin's toggle sends the same one.
          //
          // The instance id comes from the BRIDGE, not from discovery. It identifies
          // one application of a template and the merge mints it
          // (`const instanceId = uuidGenerator()`), so stored content cannot say what
          // it will be; deriving it offline worked only for the deterministic cases
          // and failed as "stayed locked" for the rest. Reading it here also makes
          // "locked with nothing able to unlock it" a legible failure instead of a
          // silent mismatch.
          if (block.needsUnlock) {
            // The PREVIEW frame, not "the first frame that is not the main one":
            // with an adapter the page carries the proxy frame as well, and that
            // one has no bridge on it.
            const frame = await previewFrame(page);

            // A block whose CONTENTS are generated is not authored inline, and
            // unlocking its template instance must not make them editable: the
            // expanded items of a listing reuse the block's own uid, so anything
            // that unlocks the block unlocks the generated items with it. hydra
            // therefore force-locks such blocks (expandListingBlocks registers
            // every type that has a fetcher), and that lock outranks template edit
            // mode by design.
            //
            // The frontend PUBLISHES that fact by registering the block readonly on
            // the bridge — the same opt-in shape as data-block-selector for reveal.
            // Reading it keeps this check free of "listing means X" knowledge: any
            // block a frontend declares generated is authored through the sidebar,
            // so "still locked" is the correct outcome, not a failure.
            const generatedContents = await frame.evaluate((uid) => {
              const registry = (window as any).__hydraBridge?._readonlyBlocks;
              return registry ? [...registry].includes(uid) : false;
            }, block.blockId);
            if (generatedContents) {
              test.info().annotations.push({
                type: 'generated-contents',
                description:
                  `${block.blockType} [${block.blockId}] is registered readonly by the frontend — ` +
                  `its items share the block uid, so it is authored in the sidebar, not inline.`,
              });
            }
            // Ask the bridge, don't walk the data. getBlockData resolves a uid
            // through blockPathMap, which already covers nested blocks AND
            // object_list items (a slide, an accordion panel) — the cases a
            // hand-rolled walk over `blocks` dicts silently misses, reporting a
            // template-bound item as having no templateInstanceId when it has one.
            const instanceId = instanceOf(
              await frame.evaluate(
                (uid) => (window as any).__hydraBridge?.getBlockData(uid) ?? null,
                block.blockId,
              ),
            ) ?? null;

            expect(
              instanceId,
              `${block.blockType} block "${block.blockId}" is readOnly with no templateInstanceId — ` +
                `nothing can unlock it, so it is uneditable everywhere`,
            ).toBeTruthy();

            await page.evaluate((id) => {
              (document.getElementById('previewIframe') as HTMLIFrameElement)
                .contentWindow!.postMessage(
                  { type: 'TEMPLATE_EDIT_MODE', instanceIds: [id] },
                  '*',
                );
            }, instanceId);

            await expect
              .poll(
                () =>
                  generatedContents ||
                  frame.evaluate(
                    (uid) => !(window as any).__hydraBridge?.isBlockReadonly(uid),
                    block.blockId,
                  ),
                { message: `${block.blockType} stayed locked after unlocking instance ${instanceId}` },
              )
              .toBe(true);
          }

          const iframe = helper.getIframe();

          // This test's cost is COUNTED IN BLOCKS, and a consumer's timeout is
          // set for one ("a block renders in ~1-2s or it's broken" -- true of
          // the blocks it was written for, and those tests take 2-3s). A
          // container on a dense page is a different animal: timed, a table's
          // test spent ~2s rendering and ~25s checking, and tipped over a 20s
          // budget whenever the machine was slower.
          //
          // So the budget is taken from what this test will actually check,
          // BEFORE it checks any of it -- a grant made later is made after the
          // time has been spent, which is how the first version of this failed.
          // The alternative, every consumer setting a timeout loose enough for
          // its densest page, gives up fast failure for every other block.
          const toCheck = await blocksToCheck(iframe, block.blockId);
          const checksPage = checksItsPage.has(block);
          const page_ = checksPage ? toCheck.page : 0;
          if (toCheck.own + page_ > 0) {
            // The two halves cost DIFFERENTLY, so they are budgeted
            // differently. Timed on a docs page of table variants:
            //
            //   its own 81 descendants   ~19s   (every field, and an edit-text
            //                                    click per field)
            //   the page's other 291     ~6s    (a few reads each)
            //
            // Those were measured on a loaded machine, so read the RATIO, not
            // the seconds: its own descendants cost roughly ten times what the
            // rest of the page costs, which is what these two rates are for.
            // The rates are ~2x the measurements because the same test wanted
            // between 59s and 76s across runs on that machine while a quiet
            // sample of its phases totalled ~28s -- a budget fitted to the
            // quiet sample is a budget that flakes. A grant is not a target:
            // the test takes what it takes, and this only says when to stop
            // waiting.
            //
            // Ordinary blocks are unaffected -- a block with no descendants
            // gets no grant and keeps the consumer's fast failure -- and the
            // cap bounds the worst case.
            const grant = Math.min(toCheck.own * 500 + page_ * 100, 150_000);
            test.setTimeout(testInfo.timeout + grant);
            test.info().annotations.push({
              type: 'blocks-checked',
              description:
                `${toCheck.own} of its own + ${page_} on ${block.pagePath}; budget +${grant}ms`,
            });
          }

          await verifyBlockRendering(page, iframe, block.blockId, block.blockData, {
            isListing: block.isListing,
            // Sub-block iteration uses the bridge's blockPathMap (canonical,
            // schema-resolved) rather than a shape heuristic on blockData.
            checkSubBlocks: true,
            // Click the block's first editable field and require that it actually
            // becomes editable. Annotation presence alone is not the contract an
            // author experiences: a component whose own JS reveals or rebuilds its
            // DOM can carry every annotation and still be impossible to type into.
            checkEditTextClicks: true,
          });

          // No block on the page drew its raw data instead of itself: a uid, an
          // internal key, never reaches a reader's eye (blockUidsShownAsText).
          expect(
            await blockUidsShownAsText(iframe),
            `blocks on ${block.pagePath} drew as their raw data (their uid shows as text)`,
          ).toEqual([]);

          // The page is drawn: check every other block on it too (see
          // checkEveryBlockOnPage). Before the text-style and a11y passes, which
          // judge the sample alone.
          if (checksItsPage.has(block)) {
            const others = await checkEveryBlockOnPage(iframe, block.blockId, (type) => !inContract(type, options));
            expect(others, `other blocks on ${block.pagePath} fail the per-block checks`).toEqual([]);
          }

          await measureBlockStyles(iframe, block);

          // What each piece of the block's slate information changes on the page:
          // it leaves the page holding copies of the block (or reloaded), so the
          // next block starts from a fresh load (below).
          await measureBlockInformation(page, iframe, helper, block);

          // Accessibility pass (axe-core) over the WHOLE rendered fixture page —
          // not scoped to this one block — so document-outline rules (heading-order)
          // are judged in context. serious/critical WCAG A/AA violations (incl.
          // heading-order) BLOCK; advisory (moderate/minor, best-practice-only, or
          // page-SHELL rules a minimal fixture can't be judged on) is logged only.
          // OPT-IN: off by default (test fixtures are rarely a11y-clean, and their
          // cosmetics aren't what block-sanity guards). Run the a11y pass with
          // SANITY_AXE=1.
          //
          // `axeSkipPages` is for pages that deliberately render MULTIPLE instances
          // of a layout-chrome component (header/masthead/main-nav), such as
          // structural-parity examples on a documentation site. That
          // duplication trips axe's duplicate-id / one-landmark rules — but the
          // chrome's a11y is already proven by the SINGLE live instance on every
          // other page (the layout renders it everywhere), so axe is skipped on the
          // example page rather than exempting a pile of rules there.
          const AXE_SKIP_PAGES = options.axeSkipPages ?? [];
          const axeSkipped = AXE_SKIP_PAGES.some((p) =>
            (block.pagePath || '').startsWith(p),
          );
          if (process.env.SANITY_AXE && !axeSkipped) {
            const { blocking, advisory } = await axeCheckPage(iframe);
            if (advisory.length > 0) {
              console.log(
                `[axe] ${label}: ${advisory.length} advisory finding(s)\n${formatViolations(advisory)}`,
              );
            }
            expect(
              blocking,
              `${label} has ${blocking.length} serious/critical a11y violation(s):\n${formatViolations(blocking)}`,
            ).toEqual([]);
          }
        };
        const failed: string[] = [];
        let fresh = false;
        for (const { block, label } of blocks) {
          if (!fresh) {
            await loadPage();
            fresh = true;
          }
          try {
            await test.step(`${label} [${block.blockId}] renders and has edit annotations`, () => checkBlock(block, label));
            // The information measurement leaves copies of the block on the page.
            fresh = false;
          } catch (e) {
            failed.push(`${label} [${block.blockId}]: ${(e as Error).message}`);
            fresh = false;
          }
        }
        expect(failed, `blocks on ${pagePath} failed their render checks:\n\n${failed.join('\n\n')}`).toEqual([]);
      });
    }

  }

  /**
   * Template slot structure, checked on the RENDERED page.
   *
   * The rule — two different slot groups may not meet without a fixed block
   * between them — applies to the EXPANDED tree, not to what is stored. A page
   * stores its slot content flat and expansion places each block into the
   * template region its slotId names, so `related` and `example` look adjacent on
   * disk while landing in different tabs, and a template's own fixed chrome is not
   * in the stored page at all. Reading the stored layout and applying the rule to
   * it gives a wrong answer — twice over, in both directions: it invents
   * violations that expansion resolves, and it misses the one real collision
   * behind them.
   *
   * So this asks the page after the merge has happened. The bridge holds the
   * expanded formData, and hydra's own validateTemplatePlaceholders is a pure
   * function over it — the same one Form.jsx calls at save time. Neither the
   * merge nor the rule is reimplemented here, which is the point: a second copy
   * of either is a second thing to be wrong.
   *
   * Why this belongs here rather than in the CLI content validator: the CLI never
   * renders, so it cannot see an expanded tree without growing its own expander.
   *
   * The cost is bounded. A region needs two DISTINCT slot ids to violate the rule,
   * so a template with no open slots (site-footer, site-announcement — all fixed
   * chrome) or a single one (every content-layout-*) can never trip it. Only pages
   * carrying a multi-slot template have anything to check.
   */
  const templateSlotTest = spread.section(test, (tests) =>
    test.describe('Template slots', () => {
      test.beforeEach(scopeAndDiscovery);
      tests();
    }),
  );
  {
    const pagesWithTemplates = [
      ...new Set(discoveredBlocks.map((b) => b.pagePath).filter(Boolean)),
    ].sort();

    for (const pagePath of pagesWithTemplates) {
      templateSlotTest(`${pagePath} obeys the template slot rules`, async ({ page, helper }, testInfo) => {
        const frontendUrl = where.frontend(testInfo.project.name);
        const frontend = frontendUrl ? `&frontend=${encodeURIComponent(frontendUrl)}` : '';
        const apiOrigin = where.api();
        const mockParentUrl = where.mockParent();
        await page.goto(
          `${mockParentUrl}?api_path=${encodeURIComponent(`${apiOrigin}${pagePath}`)}${frontend}`,
        );
        await helper.waitForIframeReady();
        await helper.waitForBridgeConnected();

        // The expanded tree, exactly as the editor would validate it.
        // page.frames(), not getIframe(): the latter is a FrameLocator, which
        // finds elements but cannot evaluate — the bridge is a window global, not
        // a DOM node.
        const frame = await previewFrame(page);
        const formData = await frame.evaluate(
          () => (window as any).__hydraBridge?.formData ?? null,
        );
        expect(formData, `${pagePath}: the bridge published no formData`).toBeTruthy();

        // A page with no template instance has nothing to check — pass quietly
        // rather than skip, so the count of pages checked stays honest.
        const { valid, blocksErrors } = validateTemplatePlaceholders(formData);
        const detail = Object.entries(blocksErrors)
          .map(([blockId, err]: [string, any]) => {
            const layout = err?._layout ?? {};
            return `  ${blockId}: ${layout.title ?? 'error'} — ${layout.message ?? ''}`;
          })
          .join('\n');
        expect(
          valid,
          `${pagePath} cannot be saved in the editor: its template slots collide.\n${detail}\n\n` +
            'Two different slot groups meeting with no fixed block between them is an\n' +
            'insertion gap nothing can resolve — both neighbours offer a slot and\n' +
            'position cannot say which one a new block joins. Separate them with a\n' +
            "fixed block, or put one inside a fixed container of its own.",
        ).toBe(true);
      });
    }
  }

  // The rest of sanity, from the same discovery: every emptied region draws
  // what the editor seeds, every container that allows a listing has one in an
  // example, and every discovered page is whole. One call gives a frontend all
  // of it — a suite a consumer had to register separately was a suite most of
  // them never ran (PretaGov and the DDS docs site ran none of the three).
  defineEmptyRegionTests(options, spread);
  defineListingContainerTests(options, spread);
  definePageIntegrityTests(options, spread);
  // Defined last, each section spread along the run, so a shard's slice holds
  // its share of the slow page checks (see spread-tests).
  spread.define();
}

interface EmptyRegionCase {
  parentType: string;
  field: string;
  pagePath: string;
  blockId: string;
}

/**
 * Auto-discovered "empty container region" sanity tests.
 *
 * Every region of every container block type (blocks_layout, and object_list
 * items that hold blocks), paired with a real container example, plus the
 * page's own regions.
 *
 * For each, load that container's page in the mock parent and empty the region
 * the way an editor's delete does — the admin's own deleteBlockFromContainer +
 * ensureEmptyBlockIfEmpty (mockParent.emptyRegion). When the region names no
 * default and allows more than one type, the admin seeds the special
 * `@type:"empty"` placeholder: the editor's only way to add the first block.
 * Otherwise it seeds the region's default (or its single allowed type).
 *
 * Whatever is seeded must be drawn, with a size to click. This catches a
 * container renderer that rejects the child (e.g. a contextNavigation that only
 * expects navItem/listing) or draws it with no size. A seeded block is on no
 * stored page, so block-sanity never sees it; this is the only test that does.
 *
 * An empty placeholder must also be drawn AS empty — "Render them as empty
 * space" (docs/frontend-guide/container-blocks.md, Empty Blocks). It may be
 * styled (a ghost outline), but nothing in it an author could take for
 * content: no text, no editable field, no form control. The frontend's own add
 * button (data-block-add="button") is exempt, drawn as it likes. A renderer that
 * falls through to some ordinary block's drawing (a form drawing the
 * placeholder as a text question) fails here.
 *
 * The admin's seeding decides which regions seed what, so no copy of that rule
 * lives here.
 */
/**
 * What an author could take for content inside an empty placeholder: visible
 * text, editable fields and form controls. Style is fine (a ghost outline, a
 * faint fill). The frontend's own add button — an element marked
 * data-block-add="button" — is the frontend's to draw as it likes, so nothing
 * inside it is judged. Runs in the page.
 */
function contentOfEmptyPlaceholder(root: Element): string[] {
  const found: string[] = [];
  const outsideOwnButton = (n: Node) =>
    !(n instanceof Element ? n : n.parentElement)?.closest('[data-block-add="button"]');
  for (const c of root.querySelectorAll('input:not([type="hidden"]), textarea, select, button')) {
    if (outsideOwnButton(c)) found.push(`a <${c.tagName.toLowerCase()}> control`);
  }
  for (const f of root.querySelectorAll('[data-edit-text], [data-edit-media], [data-edit-link]')) {
    if (!outsideOwnButton(f)) continue;
    const attr = ['data-edit-text', 'data-edit-media', 'data-edit-link'].find((a) => f.hasAttribute(a))!;
    found.push(`an editable field (${attr}="${f.getAttribute(attr)}")`);
  }
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const text = (t.textContent ?? '').replace(/[\u200B\uFEFF]/g, '').trim();
    if (text && outsideOwnButton(t)) found.push(`the text "${text.slice(0, 40)}"`);
  }
  return found;
}

function defineEmptyRegionTests(options: SanityOptions, spread: SpreadTests): void {
  const projects = new Set(options.projects);
  const where = addresses(options);
  const onlyOn = describeProjects(projects);
  const cases = (readDiscovery<EmptyRegionCase>(options.discoveryDir, 'emptyRegions') ?? [])
    .filter((c) => inContract(c.parentType, options));

  const test = base.extend<{ helper: AdminUIHelper }>({
    helper: async ({ page }, use) => {
      await use(new AdminUIHelper(page));
    },
  });

  const emptyRegionTest = spread.section(test, (tests) =>
    test.describe('Empty container region renders (auto-discovered)', () => {
      // Inside the describe: block sanity shares the spec file (see there).
      test.beforeEach(async ({}, testInfo) => {
        // Scope first, environment second — see block-sanity for why the order matters.
        if (!projects.has(testInfo.project.name)) {
          testInfo.skip(true, `empty-region sanity only runs on ${onlyOn} (skipping ${testInfo.project.name})`);
        }
        requireEnvironment(
          testInfo,
          cases.length > 0,
          'no .discovered-empty-regions.json — discovery needs DISCOVER_BLOCKS_API=<mock api url> in this job',
        );
      });
      tests();
    }),
  );
  {
    for (const c of cases) {
      const what = c.field === '*' ? `every ${c.parentType} region` : `${c.parentType}.${c.field}`;
      emptyRegionTest(`${what} draws what it is given when its region is emptied`, async ({ page, helper }, testInfo) => {
        const frontendUrl = where.frontend(testInfo.project.name);
        const frontend = frontendUrl ? `&frontend=${encodeURIComponent(frontendUrl)}` : '';
        const apiOrigin = where.api();
        const mockParentUrl = where.mockParent();
        await page.goto(`${mockParentUrl}?api_path=${encodeURIComponent(`${apiOrigin}${c.pagePath}`)}${frontend}`);
        await helper.waitForIframeReady();
        await helper.waitForBridgeConnected();
        const iframe = helper.getIframe();
        // The page itself is no block element; a container is.
        if (c.blockId !== '_page') {
          await expect(iframe.locator(`[data-block-uid="${c.blockId}"]`).first(), `container ${c.blockId} did not render on ${c.pagePath}`)
            .toBeAttached({ timeout: 10000 });
        }

        const regions: string[] = c.field === '*'
          ? (await page.evaluate((id) => (window as any).mockParent.listRegions(id), c.blockId)).map((r: { region: string }) => r.region)
          : [c.field];
        expect(regions.length, `${c.parentType} [${c.blockId}] lists no regions`).toBeGreaterThan(0);

        let checked = 0;
        // The regions the admin offers here: its rules can hide one (a layout's
        // left rail while it has no sidebar), and what that is given is drawn
        // by nobody.
        const offered: string[] = (await page.evaluate((id) => (window as any).mockParent.listRegions(id), c.blockId))
          .map((r: { region: string }) => r.region);
        for (const region of regions) {
          const where = `${c.parentType} [${c.blockId}] region "${region}" on ${c.pagePath}`;
          if (!offered.includes(region)) {
            testInfo.annotations.push({ type: 'region-skipped', description: `${where}: its rules hide it here` });
            continue;
          }
          // Empty it with the admin's own code — delete each child, then seed.
          const result: { skipped?: string; seeded?: { uid: string; type: string | null }[] } = await page.evaluate(
            ([id, r]) => (window as any).mockParent.emptyRegion(id, r), [c.blockId, region] as const,
          );
          if (result.skipped) {
            testInfo.annotations.push({ type: 'region-skipped', description: `${where}: ${result.skipped}` });
            continue;
          }
          const seeded = result.seeded ?? [];
          expect.soft(seeded.length, `${where}: emptying it left nothing to click`).toBeGreaterThan(0);
          checked++;
          for (const { uid, type } of seeded) {
            const what = type === 'empty' ? 'empty placeholder' : `${type} block`;
            const el = iframe.locator(`[data-block-uid="${uid}"]`).first();
            // Show it first: it may sit in a collapsed panel or an inactive slide,
            // or in a region a frontend draws only once asked (a search's answer).
            await revealBlock(iframe, uid);
            await expect.soft(el, `${where}: the frontend did not draw the seeded ${what} (${uid})`)
              .toBeAttached({ timeout: 10000 });
            if ((await iframe.locator(`[data-block-uid="${uid}"]`).count()) === 0) continue;
            // Visible: a box with a size, once drawn. A seeded listing's results
            // arrive after it is attached, so it is waited for, not measured once.
            await expect.soft(el, `${where}: the seeded ${what} (${uid}) has no size to click`)
              .toBeVisible({ timeout: 10000 });
            if (type !== 'empty') continue;
            const content = await el.evaluate(contentOfEmptyPlaceholder);
            expect.soft(
              content,
              `${where}: the empty placeholder (${uid}) is drawn as if it were content. ` +
                `Render @type "empty" as empty space — Inka draws the '+' that picks its type ` +
                `(docs/frontend-guide/container-blocks.md, Empty Blocks). Style it if you like, but ` +
                `with no text; to draw your own '+', put it in an element marked ` +
                `data-block-add="button". Found: ${content.join('; ')}`,
            ).toEqual([]);
          }
        }
        test.skip(checked === 0, `no region of ${c.parentType} [${c.blockId}] seeds anything when emptied`);
      });
    }
  }
}

interface ListingContainerIssue {
  kind:
    | 'no-example'
    | 'pinned-type-not-allowed'
    | 'item-type-without-default-mapping';
  parentType: string;
  field: string;
  listingType: string;
  itemType?: string;
}

/** What each kind means, and what to do about it. */
function explain(c: ListingContainerIssue): string {
  const where = `\`${c.parentType}.${c.field}\``;
  if (c.kind === 'no-example') {
    return (
      `${where} allows \`${c.listingType}\`, but no content example puts one there — ` +
      `so that pairing is never rendered by any test.\n\n` +
      `Add an example with a \`${c.listingType}\` inside ${where}; the block-sanity ` +
      `render checks pick it up from there.`
    );
  }
  if (c.kind === 'pinned-type-not-allowed') {
    return (
      `\`${c.listingType}\` pins the item type \`${c.itemType}\`, which ${where} does ` +
      `not allow.\n\n` +
      `The container imposes its OWN type at render, while the listing's stored field ` +
      `mapping was computed for the pinned one — so results are built against the wrong ` +
      `schema and render blank, with the right count and type. Derive the type from the ` +
      `container instead of pinning it (BlockTypeSelectWidget: "Set to '..' to use ` +
      `enclosing parent's allowedSiblingTypes").`
    );
  }
  return (
    `${where} offers \`${c.itemType}\` as a listing item type, but \`${c.itemType}\` ` +
    `declares no \`fieldMappings['@default']\`.\n\n` +
    `A listing can never populate it: there is no recipe from a query result's ` +
    `\`@id\`/\`title\`/\`description\`/\`image\` onto its fields. Give it a @default ` +
    `mapping, or take it out of allowedBlocks.`
  );
}

/**
 * A listing and the container holding it have to agree — three ways.
 *
 * Reads `.discovered-listing-container-issues.json` (written by globalSetup).
 * A listing has no presentation of its own: the container decides what its query
 * results become, through the item type chosen on the listing and that type's
 * `fieldMappings['@default']` recipe. So three things must line up, and none is
 * checked by an example of the container, or of the listing, alone:
 *
 *   no-example                       the container allows a listing and nothing
 *                                    puts one there, so it is never rendered
 *   pinned-type-not-allowed          the listing pins an item type the container
 *                                    forbids
 *   item-type-without-default-mapping  the container offers a type no listing
 *                                    can populate
 *
 * A listing has no presentation of its own — the container decides what its
 * query results become, through the container's item type and the listing's
 * field mapping. So "grid holding a listing" and "footer holding a listing" are
 * genuinely different renderings, and an example of a grid, or of a listing,
 * exercises neither. Only the COMBINATION renders.
 *
 * This is not a tidiness rule. A listing took its item type from its own schema
 * default instead of the container holding it, so a grid rendered cards against
 * a mapping built for links (`Title → Text`, and a card has no `text`). Every
 * result came out blank: the right number of items, of the right type, in the
 * right place, carrying nothing. It shipped on a live front page and stayed
 * green everywhere, because no example put a listing inside a grid for anything
 * to render.
 *
 * A "listing" is recognised by CONFIG rather than by name — a block whose
 * `inheritSchemaFrom` recipe declares a `mappingField` turns query results into
 * items of another type. That is what makes the pairing worth rendering, and it
 * is true of any frontend, not just the one this was found on.
 *
 * The fix for a failure is an example, not a suppression: add content putting
 * that listing in that container, and the existing block-sanity render checks
 * will then exercise it.
 */
function defineListingContainerTests(
  options: Pick<SanityOptions, 'discoveryDir' | 'projects' | 'excludeBlockTypes' | 'excludeTypePrefixes'>,
  spread: SpreadTests,
): void {
  const projects = new Set(options.projects);
  const onlyOn = describeProjects(projects);
  const found = readDiscovery<ListingContainerIssue>(options.discoveryDir, 'listingContainerIssues');
  const cases = (found ?? []).filter((c) => inContract(c.parentType, options));
  const test = playwrightTest;

  const listingTest = spread.section(test, (tests) =>
    test.describe('Listing container sanity', () => {
      tests();
    }),
  );
  {
    listingTest('discovery ran', ({}, testInfo) => {
      testInfo.skip(
        !projects.has(testInfo.project.name),
        `listing-container sanity only runs on ${onlyOn} (skipping ${testInfo.project.name})`,
      );
      requireEnvironment(
        testInfo,
        found !== null,
        'no .discovered-listing-container-issues.json — discovery needs DISCOVER_BLOCKS_API=<mock api url> in this job',
      );
      // No cases is the PASSING state: every container that allows a listing has
      // an example with one in it.
      expect(Array.isArray(cases)).toBe(true);
    });

    for (const c of cases) {
      const what =
        c.kind === 'no-example'
          ? `has an example containing ${c.listingType}`
          : c.kind === 'pinned-type-not-allowed'
            ? `does not pin ${c.itemType}, which this container forbids`
            : `offers ${c.itemType}, which has a @default mapping`;
      listingTest(`${c.parentType}.${c.field} ${what}`, ({}, testInfo) => {
        testInfo.skip(
          !projects.has(testInfo.project.name),
          `listing-container sanity only runs on ${onlyOn} (skipping ${testInfo.project.name})`,
        );
        throw new Error(explain(c));
      });
    }
  }
}

/**
 * Auto-discovered page integrity tests.
 *
 * Walks the unique set of pages discovery found and runs verifyPageIntegrity
 * against each — catches broken images and off-site backend-origin links in any
 * block on the page (not just the best-of-type instance block-sanity
 * exercises).
 *
 * Uses the direct frontend URL (the project's frontend) rather than the
 * mock-parent iframe, because verifyPageIntegrity uses `page.evaluate` /
 * `document.querySelectorAll`.
 */
function definePageIntegrityTests(
  options: Pick<SanityOptions, 'discoveryDir' | 'frontends' | 'apiUrl' | 'mockParentUrl' | 'exemptLinks'>,
  spread: SpreadTests,
): void {
  const where = addresses(options);
  const test = playwrightTest;
  // Some findings are about a TYPE, not a page — a registered block with no
  // content example has nothing to point at, so it carries no pagePath. Without
  // this filter they became a test literally named "undefined" that navigated to
  // `<frontend>undefined`, failing for a reason unrelated to any page.
  const uniquePages = Array.from(new Set(
    (readDiscovery<{ pagePath?: string }>(options.discoveryDir, 'blocks') ?? [])
      .map((b) => b.pagePath)
      .filter((p): p is string => !!p),
  ));

  const integrityTest = spread.section(test, (tests) =>
    test.describe('Page integrity (auto-discovered)', () => {
      test.beforeEach(async ({}, testInfo) => {
        requireEnvironment(
          testInfo,
          uniquePages.length > 0,
          'no .discovered-blocks.json — discovery needs DISCOVER_BLOCKS_API=<mock api url> in this job',
        );
      });
      tests();
    }),
  );
  {

    for (const pagePath of uniquePages) {
      integrityTest(`${pagePath}`, async ({ page }, testInfo) => {
        const frontendUrl = where.frontend(testInfo.project.name);
        // SCOPE, not environment: this check crawls a standalone frontend site,
        // and projects absent from the URL map have none to crawl — `mock` is
        // driven through mock-parent, and the `-firefox` variants re-run another
        // project's site in a second browser. Nothing is broken, so it skips even
        // on CI (unlike the discovery guard above).
        testInfo.skip(!frontendUrl, `no standalone frontend site for project ${testInfo.project.name}`);

        await page.goto(`${frontendUrl}${pagePath}`, { timeout: 20000 });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        await verifyPageIntegrity(page, { apiUrl: where.api(), exemptLinks: options.exemptLinks });
      });
    }
  }
}
