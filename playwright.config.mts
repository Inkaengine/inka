import { defineConfig, devices } from '@playwright/test';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACT_SCOPE, DISCOVERY_DIR } from './tests-playwright/frontends';
import { PORTS, URLS } from './tests-playwright/ports';

// An ES module has no `require`; the mock API's server is found through one.
const require = createRequire(import.meta.url);
// Nor a `__dirname`. Two webServer entries name a path relative to this file —
// the seeded mock's server script, and Strapi's app directory — and in a .mts
// config the bare global is a load-time ReferenceError that takes down every
// project, not just theirs.
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Check which extra servers we need based on --project arg
// EVERY --project on the command line, not just the first. Playwright accepts
// the flag repeatedly, and reading one value meant a run naming several targets
// started only the first one's backing servers — the others then failed with
// "Failed to fetch" against a CMS that was never booted, which reads like an
// adapter bug rather than a missing server.
const projectArgs: string[] = [];
process.argv.forEach((arg, i) => {
  if (arg.startsWith('--project=')) projectArgs.push(arg.slice('--project='.length));
  else if (arg === '--project' && process.argv[i + 1]) projectArgs.push(process.argv[i + 1]);
});
const projectArg = projectArgs.length ? projectArgs.join(',') : undefined;
const needsNuxt = !projectArg || projectArg.includes('nuxt');
const needsReact = !projectArg || projectArg.includes('react');
const needsSvelte = !projectArg || projectArg.includes('svelte');
const needsVue = !projectArg || projectArg.includes('vue');
// Astro example frontend — opt-in only because it carries an SSR runtime
// (Node adapter) the other doc examples don't, and the unconditional
// startup tax for every `pnpm test:e2e` run would be unnecessary for the
// majority of test invocations that don't touch Astro.
const needsAstro = projectArg?.includes('astro');
// Example frontends — opt-in only (not started unless explicitly requested)
const needsNextjs = projectArg?.includes('nextjs');
const needsF7 = projectArg?.includes('f7');
// Quick Start starter apps — opt-in only, same rationale as the example frontends.
const needsVanilla = projectArg?.includes('vanilla');
const needsSvelteQs = projectArg?.includes('svelte-qs');
const needsAstroQs = projectArg?.includes('astro-qs');
// The journey runs the same spec against each CMS; only the requested one is
// started, because booting all three costs minutes for no benefit.
const needsDrupal = projectArg?.includes('journey-drupal');
const needsWordPress = projectArg?.includes('journey-wordpress');
const needsStrapi = projectArg?.includes('journey-strapi');
const needsJourney = projectArgs.some((p) => p.startsWith('journey'));
// The bridge-mock project runs the admin with the backend inversion on. It is
// an env var rather than a test fixture because the Api helper is constructed
// by Volto's start-client before any test code runs.
//
// NOTE: the Volto webServer entries below use reuseExistingServer, so a server
// already running WITHOUT this flag will be reused as-is. Run bridge-mock
// against a freshly started server, or the transparency proof is vacuous.
// Everything runs through an adapter now. The admin's direct-fetch path is the
// legacy one, so leaving most projects on it meant the suite mostly exercised
// what we are moving away from.
//
// Overridable so the cost of the bridge can be MEASURED rather than argued
// about: RAZZLE_USE_BRIDGE_BACKEND=false runs the same specs on the legacy
// direct-fetch path for comparison. Validated rather than defaulted, like
// RAZZLE_BRIDGE_EXPANDERS below — a typo must fail, not quietly pick a side.
const bridgeOverride = process.env.RAZZLE_USE_BRIDGE_BACKEND;
if (bridgeOverride && !['true', 'false'].includes(bridgeOverride)) {
  throw new Error(
    `RAZZLE_USE_BRIDGE_BACKEND must be 'true' or 'false', got '${bridgeOverride}'`,
  );
}
const useBridgeBackend = bridgeOverride ?? 'true';

// Expansion is on everywhere except an EMULATING adapter, where it measurably
// costs more than it saves: Drupal's journey went 190 -> 214 requests, and
// ungated from 1.5 minutes to 6.9 and failed. See bridge/expanders.js.
// Overridable from the environment so a run can A/B expansion without editing
// this file — which is how the cost of expansion gets measured rather than
// assumed. Validated rather than defaulted: a typo must fail, not silently
// pick a side.
// Against Plone the adapter advertises http-passthrough, so the admin's own HTTP
// calls are relayed verbatim and the intent router never runs — which makes a
// bridge-vs-direct measurement a measurement of one extra hop. Setting this to
// 'false' forces the intent path, the one every other CMS takes.
const passthroughOverride = process.env.RAZZLE_BRIDGE_PASSTHROUGH;
if (passthroughOverride && !['true', 'false'].includes(passthroughOverride)) {
  throw new Error(
    `RAZZLE_BRIDGE_PASSTHROUGH must be 'true' or 'false', got '${passthroughOverride}'`,
  );
}
const bridgePassthrough = passthroughOverride ?? 'true';

const expandersOverride = process.env.RAZZLE_BRIDGE_EXPANDERS;
if (expandersOverride && !['true', 'false'].includes(expandersOverride)) {
  throw new Error(
    `RAZZLE_BRIDGE_EXPANDERS must be 'true' or 'false', got '${expandersOverride}'`,
  );
}
const bridgeExpanders = expandersOverride ?? (needsDrupal ? 'false' : 'true');

/**
 * Playwright Test configuration for Volto Hydra tests.
 *
 * Tests the admin UI editing functionality with a mocked Plone backend.
 */
export default defineConfig({
  testDir: './tests-playwright',

  /* Global setup - verifies servers are healthy before running tests */
  globalSetup: './tests-playwright/global-setup.ts',

  /* Maximum time one test can run for */
  timeout: 45 * 1000, // 45s - bridge tests complete in 2-5s, integration tests need more for page nav + re-renders

  /**
   * Stop before the CI job is killed, and stop early when the run is a rout.
   *
   * test-nuxt-admin had ~450 failing tests for at least three days and every run
   * reported "cancelled", because the job's 45-minute budget ran out while
   * Playwright was still retrying — so the summary, the failure list and the
   * slow-test report were never printed. A job that dies at its GitHub timeout
   * tells you nothing at all; the one thing you must not do with a long suite is
   * let the runner be the thing that stops it.
   *
   * globalTimeout is under the job budget so Playwright is always the one to
   * stop, with its own output. maxFailures ends a cascade in minutes instead of
   * spending the budget retrying 450 tests three times each — 25 is enough to
   * see the pattern. reportSlowTests names the slowest FILES on every run, which
   * is the signal that something is getting gradually worse rather than broken.
   */
  globalTimeout: process.env.CI ? 35 * 60 * 1000 : undefined,
  /**
   * Ten, not twenty-five, because of what retries cost.
   *
   * Every failure is attempted three times (retries: 2 below), so a cap of N
   * failures is up to 3N runs before the suite gives up — 30 runs at ~11s each
   * rather than 75. And ten failures in one project is already systemic: the 450
   * that hid behind the job timeout were one root cause, and the tenth told you
   * as much as the four hundredth.
   */
  maxFailures: process.env.CI ? 10 : undefined,
  reportSlowTests: { max: 10, threshold: 20 * 1000 },

  /* Run tests in files in parallel */
  fullyParallel: true,

  /* Fail the build on CI if you accidentally left test.only in the source code */
  forbidOnly: !!process.env.CI,

  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,

  /* One worker when WordPress is involved.
   *
   * WordPress here is PHP-WASM: a single-threaded server answering about one
   * request a second. The suite is fullyParallel, so a whole journey directory
   * puts nine specs on it at once and they starve each other — every spec in
   * the WordPress suite failed on timeouts while each one passed on its own.
   * Nothing was wrong with them; there was simply one server and nine callers.
   *
   * And one worker for the journey suites generally, whatever the CMS.
   *
   * These specs share ONE backend and walk a real editorial tree — creating,
   * moving, checking out and transitioning documents in it. Run in parallel
   * they are not independent tests of the same world, they are concurrent
   * writers to it: a listing assertion in one spec fails because another spec
   * moved something mid-request, which reads as a flake and is not one. That
   * stayed hidden only while no spec mutated shared content; the working-copy
   * round trip is the first that does.
   *
   * The non-journey suites hold no shared state and keep the default. */
  workers: needsWordPress || needsJourney ? 1 : undefined,

  /* Reporter to use */
  reporter: [
    // Print each test as it runs. Runs that pass --reporter (every CI test job
    // does) override this list; the ones that don't — the doc-asset capture in
    // the inka-site deploy, the demo capture — printed nothing but "Command
    // failed", so a broken screenshot could not be told from any other.
    ...(process.env.CI ? [['github'] as const] : []),
    ['list'],
    ['html', { open: 'never' }],
    // Aggregates block-sanity field/text-style coverage across all parallel
    // workers and fails the run in onEnd if any block type has a field or style
    // with no working example anywhere. See @inka/testing/playwright/coverage-reporter.
    ['@inka/testing/playwright/coverage-reporter', { ...CONTRACT_SCOPE, discoveryDir: DISCOVERY_DIR }],
  ],

  /* Shared settings for all the projects below */
  use: {
    /* Base URL to use in actions like `await page.goto('/')` */
    baseURL: URLS.voltoSsr,

    /* Trace recording - disabled by default to save space. Enable with TRACE=1 */
    trace: process.env.TRACE ? 'on-first-retry' : 'off',

    /* Screenshot on failure */
    screenshot: 'only-on-failure',

    /* Video recording - disabled by default to save CPU. Enable with VIDEO=1 */
    video: process.env.VIDEO ? 'retain-on-failure' : 'off',
  },

  /* Configure projects for different test categories and frontends.
   *
   * Test directories:
   *   unit/        — Pure unit tests, run once (no frontend needed)
   *   api/         — HTTP-contract tests against the mock API, run once
   *                  (frontend-agnostic, no browser storageState)
   *   bridge/      — Mock-parent tests using hydra.js bridge protocol,
   *                  run on ALL frontends (mock, nuxt, react, svelte, vue)
   *   integration/ — Full Volto admin UI tests, run on mock + nuxt only
   */
  projects: [
    // --- Unit tests ---
    {
      name: 'unit',
      testDir: 'tests-playwright/unit',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
    },
    {
      name: 'unit-firefox',
      testDir: 'tests-playwright/unit',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1280, height: 720 },
      },
    },

    // --- API-contract tests — frontend-agnostic, run once ---
    // Pure HTTP-contract tests against the mock API (port 8888, always started).
    // No browser frontend and deliberately NO storageState — these assert a
    // backend/serializer contract (which blocks fields persist), so they must
    // not be multiplied across frontend projects or inherit a frontend's cookies.
    {
      name: 'api-contract',
      testDir: 'tests-playwright/api',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
      },
    },

    // --- Bridge tests — run on all frontends ---
    // Mock frontend (default, port 8888)
    {
      name: 'mock',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
    },
    // Nuxt frontend (port 3003)
    {
      name: 'nuxt',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-nuxt.json',
      },
    },
    {
      name: 'nuxt-firefox',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1280, height: 720 },
        storageState: 'tests-playwright/.generated/storage-nuxt.json',
      },
    },
    // React Vite frontend (port 3004)
    {
      name: 'react',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-react.json',
      },
    },
    // Svelte Vite frontend (port 3005)
    {
      name: 'svelte',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-svelte.json',
      },
    },
    // Vue Vite frontend (port 3006)
    {
      name: 'vue',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-vue.json',
      },
    },
    // Astro SSR frontend (port 3009)
    {
      name: 'astro',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-svelte.json',
      },
    },
    // Quick Start starters — each runs the exact docs/quickstart/<fw> snippet
    // (opt-in). Only quickstart-*.spec.ts runs on these dedicated blank apps.
    {
      name: 'vanilla',
      testDir: 'tests-playwright/bridge',
      testMatch: /quickstart-.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-svelte.json',
      },
    },
    {
      name: 'svelte-qs',
      testDir: 'tests-playwright/bridge',
      testMatch: /quickstart-.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-svelte.json',
      },
    },
    {
      name: 'astro-qs',
      testDir: 'tests-playwright/bridge',
      testMatch: /quickstart-.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-svelte.json',
      },
    },

    // Example frontends for bridge tests — always defined so workers can find them.
    // webServer entries below are conditional (only started when --project includes nextjs/f7).
    // Tests are skipped at runtime in doc-examples.spec.ts beforeEach when not explicitly requested.
    {
      name: 'nextjs',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
    },
    {
      name: 'nextjs-firefox',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: 'f7',
      testDir: 'tests-playwright/bridge',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
    },

    // --- Admin integration tests — fully implemented frontends only ---
    // Mock frontend
    // Measurement, not verification: asserts nothing, run by hand, never in CI.
    // Its own project so no CI job's --project list can pick it up by accident,
    // and so it can be pointed at either backend:
    //   RAZZLE_USE_BRIDGE_BACKEND=false pnpm exec playwright test --project=measure
    {
      name: 'measure',
      testDir: 'tests-playwright/measure',
      retries: 0,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
      },
    },
    {
      name: 'admin-mock',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
      testIgnore: [
        /nuxt-.*\.spec\.ts/, // Skip nuxt-specific tests
      ],
    },
    // Nuxt frontend
    {
      name: 'admin-nuxt',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-nuxt.json',
      },
      testIgnore: [
        /mock-.*\.spec\.ts/, // the mock frontend's own setup (mock-frontend.spec.ts)
        /nuxt-.*\.spec\.ts/, // Skip nuxt-specific tests (they set their own cookie)
        /multifield.*\.spec\.ts/, // Skip multifield tests (hero block not in Nuxt)
      ],
    },
    // The end-to-end journey, one spec run against each CMS. The adapter is
    // selected by the FRONTEND via ?adapter=, so the admin is identical in
    // all three — which is the claim under test.
    {
      name: 'journey-plone',
      testDir: 'tests-playwright/journey',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-journey-plone.json',
      },
    },
    {
      // Plone against the CANONICAL seed, so focused specs get the same
      // fixtures as WordPress and Drupal. journey-plone (above) keeps running
      // against the repo's docs content.
      name: 'journey-plone-seeded',
      testDir: 'tests-playwright/journey',
      testIgnore: /auth\.setup\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-journey-plone-seeded.json',
      },
    },
    {
      name: 'journey-drupal',
      testDir: 'tests-playwright/journey',
      // Drupal's mock seeds the canonical set (/news, /about); the Plone mock
      // serves its own test tree under /_test_data. Different fixtures, same
      // journey.
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-journey-drupal.json',
      },
    },
    {
      // Strapi needs no sign-in project: its content API has no login, so the
      // credential is an API token handed to the proxy frame, which is what
      // makes this project's storage state different from the others. See
      // STORAGE_FRONTENDS in tests-playwright/global-setup.ts.
      name: 'journey-strapi',
      testDir: 'tests-playwright/journey',
      testIgnore: /auth\.setup\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-journey-strapi.json',
      },
    },
    {
      // Signs in once and saves the session; every WordPress spec depends on
      // it. Without this each spec paid ~50s for the login round trip.
      name: 'journey-wordpress-setup',
      testDir: 'tests-playwright/journey',
      testMatch: /auth\.setup\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        storageState: 'tests-playwright/.generated/storage-journey-wordpress.json',
      },
    },
    {
      name: 'journey-wordpress',
      testDir: 'tests-playwright/journey',
      testIgnore: /auth\.setup\.ts/,
      dependencies: ['journey-wordpress-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        // The saved session, including the proxy origin's stored credential.
        storageState: 'tests-playwright/.generated/storage-authed-wordpress.json',
      },
    },

    // Same specs as admin-mock, but with the backend inversion switched on:
    // every CMS call travels admin -> bridge -> iframe adapter instead of
    // being fetched directly. A pass count identical to admin-mock is the
    // evidence that the bridge is a faithful shim; any divergence is a real
    // defect in the inversion, not a test to adjust.
    {
      name: 'bridge-mock',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
      testIgnore: [
        /nuxt-.*\.spec\.ts/,
      ],
    },
    // Nuxt-specific tests (nuxt-*.spec.ts) - set their own iframe_url cookie
    {
      name: 'nuxt-specific',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
      },
      testMatch: /nuxt-.*\.spec\.ts/,
    },

    // --- Example frontends — opt-in only (run with --project=admin-nextjs or --project=admin-f7) ---
    {
      name: 'admin-nextjs',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-nextjs.json',
      },
      testIgnore: [
        /mock-.*\.spec\.ts/, // the mock frontend's own setup (mock-frontend.spec.ts)
        /nuxt-.*\.spec\.ts/,
      ],
    },
    {
      name: 'admin-f7',
      testDir: 'tests-playwright/integration',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-f7.json',
      },
      testIgnore: [
        /mock-.*\.spec\.ts/, // the mock frontend's own setup (mock-frontend.spec.ts)
        /nuxt-.*\.spec\.ts/,
      ],
    },
    // Documentation screenshots — manual / on-demand only.
    // Run with: pnpm exec playwright test --project=screenshots-nuxt
    // Captures images of the editor UI for the editor guide. Larger viewport
    // (1440x900) than the default 1280x720 so screenshots have a bit more
    // breathing room without scrollbars on common content.
    //
    // Uses the Nuxt example frontend (storage-nuxt.json cookie points the
    // iframe at :3003) — the Nuxt blog renderer is more visually polished
    // than the bare-HTML test frontend, so screenshots look better in the
    // docs. The "nuxt" substring in the project name also makes the
    // needsNuxt check above auto-start the Nuxt dev server.
    {
      name: 'screenshots-nuxt',
      testDir: 'tests-playwright/screenshots',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-nuxt.json',
      },
    },
    // Homepage hero demo video — manual / on-demand.
    // Run with: pnpm demo:capture (then pnpm demo:encode)
    // Records a single deterministic edit session and writes the .webm to
    // tests-playwright/demo-video/.recordings/. The encode step muxes that
    // into docs/_static/hydra-demo.mp4 which docs/index.md embeds.
    {
      name: 'demo-video',
      testDir: 'tests-playwright/demo-video',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 720 },
        permissions: ['clipboard-read', 'clipboard-write'],
        storageState: 'tests-playwright/.generated/storage-nuxt.json',
        video: {
          mode: 'on',
          size: { width: 1280, height: 720 },
        },
      },
      outputDir: 'tests-playwright/demo-video/.recordings',
    },
  ],

  /* Start mock API server and Volto dev server before running tests */
  /* In CI, servers are started in advance by the workflow - Playwright just reuses them */
  /* Set NO_WEBSERVER=true in CI to disable all auto-start (each CI job manages its own servers) */
  webServer: process.env.NO_WEBSERVER ? [] : [
    {
      // Mock Plone API — REST endpoints, content from disk
      // Test frontend is served by the separate Vite webServer entry below
      name: 'Mock API',
      command: `node --watch ${require.resolve('@inka/mock-api/server')}`,
      url: `${URLS.mockApi}/health`,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: process.cwd(),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
      env: {
        PORT: String(PORTS.mockApi),
        // Inka's own content, and the schemas of the test frontend it is written for.
        CONTENT_MOUNTS: '/docs:docs,/_test_data:tests-playwright/fixtures/content,/:tests-playwright/fixtures/site-root',
        CONTENT_SCHEMAS: 'tests-playwright/fixtures/shared-block-schemas.js',
      },
    },
    {
      // Test frontend — Vite dev server, auto-bundles hydra.src.js with tabbable
      // Health check on hydra.js (not HTML) to ensure Vite has compiled it
      name: 'Test Frontend',
      command: 'npx vite --config tests-playwright/fixtures/test-frontend/vite.config.js',
      url: `${URLS.testFrontend}/hydra.js`,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: process.cwd(),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    },
    // The BUILT admin (`pnpm build:test`), here and in CI: a webpack dev
    // server holds its whole module graph, 1.5–2 GB, and grows for as long as
    // it runs. ADMIN_DEV=1 runs the dev server instead, for changing the
    // admin's own code. The build must be of this checkout: the stamp check
    // refuses an old one (packages/testing/admin-build-stamp.js).
    process.env.ADMIN_DEV !== '1'
      ? {
          // Production server (built) - starts immediately, no webpack compilation
          name: 'Volto Admin UI (Production)',
          command: `node packages/testing/admin-build-stamp.js --check && PORT=${PORTS.voltoSsr} RAZZLE_API_PATH=${URLS.mockApi} RAZZLE_DEFAULT_IFRAME_URL=${URLS.testFrontend} RAZZLE_TEMPLATES_PATH=/templates RAZZLE_TEMPLATE_TYPE=Template pnpm start:prod`,
          url: URLS.voltoSsr, // Health check on SSR server directly
          timeout: 30 * 1000, // 30 seconds should be plenty for starting prebuilt server
          reuseExistingServer: true, // CI starts server in advance
          cwd: process.cwd(),
          stdout: 'pipe' as const,
          stderr: 'pipe' as const,
          env: {
            NODE_ENV: 'production',
            PORT: String(PORTS.voltoSsr),
            RAZZLE_API_PATH: URLS.mockApi,
            // All frontends available for switching
            RAZZLE_DEFAULT_IFRAME_URL: [
              URLS.testFrontend, URLS.nuxt, URLS.reactDoc, URLS.svelteDoc,
              URLS.vueDoc, URLS.nextjs, URLS.f7, URLS.astroDoc,
            ].join(','),
            // Where "Make template" saves a new template, and as what type.
            RAZZLE_TEMPLATES_PATH: '/templates',
            RAZZLE_TEMPLATE_TYPE: 'Template',
            VOLTOCONFIG: process.cwd() + '/volto.config.js',
            RAZZLE_USE_BRIDGE_BACKEND: useBridgeBackend,
            RAZZLE_BRIDGE_EXPANDERS: bridgeExpanders,
            RAZZLE_BRIDGE_PASSTHROUGH: bridgePassthrough,
            // A test admin left running stops itself after four idle hours
            // (volto-hydra's express-middleware/idleExit.js).
            INKA_ADMIN_IDLE_EXIT_MINUTES: '240',
          },
        }
      : {
          // Dev server with HMR (ADMIN_DEV=1): for changing the admin's own code
          // Volto creates TWO servers:
          // - voltoSsr: Razzle SSR server (set by PORT env var) - serves content, tests navigate here
          // - voltoWebpack: webpack-dev-server (auto-incremented from PORT) - compiles assets, health check here
          // Tests navigate to voltoSsr (SSR server for content)
          // Health check on voltoWebpack (webpack-dev-server) waits for compilation to complete
          name: 'Volto Admin UI (Dev)',
          command: `PORT=${PORTS.voltoSsr} RAZZLE_API_PATH=${URLS.mockApi} RAZZLE_DEFAULT_IFRAME_URL=${URLS.testFrontend} RAZZLE_TEMPLATES_PATH=/templates RAZZLE_TEMPLATE_TYPE=Template VOLTOCONFIG=$(pwd)/volto.config.js razzle start`,
          url: `${URLS.voltoWebpack}/health`, // Health check on webpack-dev-server (returns 200 when ready)
          timeout: 300 * 1000, // 5 minutes for initial webpack compilation
          reuseExistingServer: true, // Always reuse - local dev starts manually
          cwd: process.cwd(),
          stdout: 'pipe' as const,
          stderr: 'pipe' as const,
          env: {
            PORT: String(PORTS.voltoSsr),
            RAZZLE_API_PATH: URLS.mockApi,
            // All frontends available for switching
            RAZZLE_DEFAULT_IFRAME_URL: [
              URLS.testFrontend, URLS.nuxt, URLS.reactDoc, URLS.svelteDoc,
              URLS.vueDoc, URLS.nextjs, URLS.f7, URLS.astroDoc,
            ].join(','),
            // Where "Make template" saves a new template, and as what type.
            RAZZLE_TEMPLATES_PATH: '/templates',
            RAZZLE_TEMPLATE_TYPE: 'Template',
            VOLTOCONFIG: process.cwd() + '/volto.config.js',
            RAZZLE_USE_BRIDGE_BACKEND: useBridgeBackend,
            RAZZLE_BRIDGE_EXPANDERS: bridgeExpanders,
            RAZZLE_BRIDGE_PASSTHROUGH: bridgePassthrough,
            // Stops itself, and razzle with it, after four idle hours.
            INKA_ADMIN_IDLE_EXIT_MINUTES: '240',
            // Prevent parcel from trying to access TTY (fixes segfault in background process)
            CI: process.env.CI || 'true',
          },
        },
    // Mock Drupal JSON:API — only for journey-drupal.
    ...(needsDrupal ? [{
      name: 'Mock Drupal',
      command: `node tests-adapters/fixtures/mock-drupal-api.cjs`,
      url: `http://127.0.0.1:${PORTS.mockDrupal}/health`,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: process.cwd(),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
      env: { PORT: String(PORTS.mockDrupal) },
    }] : []),
    // A second Plone mock serving the canonical seed. Same binary as the docs
    // mock, different CONTENT_MOUNTS — nothing is created at runtime.
    ...(projectArg?.includes('journey-plone-seeded')
      ? [{
          name: 'Seeded Plone API',
          command: `PORT=${PORTS.plonSeeded} CONTENT_MOUNTS='/:tests-adapters/fixtures/content' node ${path.join(__dirname, 'tests-playwright/fixtures/mock-api-server.cjs')}`,
          url: `${URLS.plonSeeded}/health`,
          timeout: 30 * 1000,
          reuseExistingServer: true,
          cwd: process.cwd(),
        }]
      : []),
    // Real Strapi, for journey-strapi. Started only when asked for: it is a
    // whole Node app, and a cold database seeds a 10k-term vocabulary first.
    ...(needsStrapi ? [{
      name: 'Strapi',
      // `develop`, with the admin panel left unbuilt — the journey talks to
      // the REST API. The contract suite's global-setup explains why.
      // A FRESH database every run, which is what makes a local run mean
      // something. Strapi's data persists, unlike the mocks and unlike
      // Playground, so a database left seeded by an earlier run makes the next
      // one pass on content it did not create: back-navigation does not seed
      // (only WordPress needed it), it runs first alphabetically, and in CI it
      // met an empty Strapi and failed with "Not found: /news" while passing
      // here every time.
      command: `rm -f .tmp/journey.db && node node_modules/@strapi/strapi/bin/strapi.js develop --no-watch-admin --no-build-admin`,
      // An API route, not `/`: `/` is the admin panel, which is NOT built
      // here, so it answers 404 forever while Strapi is perfectly healthy —
      // the same trap as WordPress's self-302 below, in a different costume.
      url: `${URLS.strapi}/api/pages`,
      timeout: 300 * 1000,
      reuseExistingServer: true,
      cwd: path.join(__dirname, 'tests-adapters/fixtures/strapi-app/app'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
      env: {
        // Its own port, database and token file, so the contract suite's
        // Strapi can run beside it. They share the app DIRECTORY — it is 700MB
        // of node_modules, copied for nobody — so without these two the pair
        // would share one SQLite file and each boot would revoke the other's
        // API token.
        PORT: String(PORTS.strapi),
        HOST: '127.0.0.1',
        DATABASE_FILENAME: '.tmp/journey.db',
        HYDRA_TOKEN_FILE: '.hydra-journey-token',
      },
    }] : []),
    // WordPress Playground — real WordPress on PHP-WASM; slow to boot, so it
    // is only started when the WordPress journey is actually requested.
    ...(needsWordPress ? [{
      name: 'WordPress Playground',
      // The JOURNEY blueprint, and no --login.
      //
      // --login makes WordPress answer a cookie-less client with a 302 to the
      // same URL so it can retry carrying an auto-login cookie, which anything
      // without a cookie jar follows forever. The journey blueprint resolves
      // the user server-side instead, because the adapter's cross-site calls
      // from the iframe cannot carry WordPress cookies at all.
      // RETRIED, because the CLI fetches WordPress and the PHP build from
      // playground.wordpress.net on every boot and that fetch is intermittently
      // unreliable: it dies with a bare `Error: fetch failed` before WordPress
      // exists, on a machine whose network is otherwise fine. Playwright then
      // reports only "Process from config.webServer was not able to start",
      // and the whole project fails for a download. The contract suite's own
      // boot does the same thing in tests-adapters/global-setup.ts.
      //
      // A healthy server never exits, so the loop only comes round again when
      // the boot actually failed.
      // Backing OFF between attempts, not retrying straight away: the failures
      // come in bursts (two out of three boots, minutes apart, from a machine
      // whose network is otherwise fine and which can `curl` the same host),
      // which is what a rate limit looks like after a day of booting this.
      command: `sh -c 'sleep_for=5; for attempt in 1 2 3 4; do pnpm dlx @wp-playground/cli@3.1.51 server --port ${PORTS.wordpress} --blueprint tests-adapters/fixtures/wp-blueprint-journey.json && exit 0; echo "[wp] boot failed (attempt $attempt); waiting $sleep_for" >&2; sleep $sleep_for; sleep_for=$((sleep_for * 3)); done; exit 1'`,
      // PINNED, not @latest: dlx fetches into the pnpm store, so @latest
      // quietly adds another copy of WordPress-on-WASM every time upstream
      // publishes. The design doc names this version; keeping them equal also
      // means the suite is not silently retested against a new WordPress.
      //
      // A CORE STATIC ASSET, not `/`.
      //
      // WordPress answers `/` with a 302 to itself here, and Playwright's
      // readiness check follows redirects waiting for a 2xx — so it looped
      // until the 300s timeout and the WordPress journey never ran at all,
      // which is why it had never once been seen to pass. The contract suite
      // never hit this because its own check uses redirect:'manual' and
      // accepts anything under 500.
      //
      // wp-embed.min.js is served by WordPress itself, so a 200 means the
      // install is up and not merely that the port is open.
      url: `http://127.0.0.1:${PORTS.wordpress}/wp-includes/js/wp-embed.min.js`,
      timeout: 300 * 1000,
      reuseExistingServer: true,
      cwd: process.cwd(),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Nuxt frontend for testing Nuxt-specific scenarios (only started when running nuxt tests)
    ...(needsNuxt ? [{
      name: 'Nuxt Frontend (Test)',
      command: 'pnpm run dev:test',
      url: URLS.nuxt,
      timeout: 120 * 1000, // 2 minutes for Nuxt compilation
      reuseExistingServer: true, // CI starts server in advance, local dev starts manually
      cwd: path.join(process.cwd(), 'examples/nuxt-blog-starter'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // React Vite frontend for doc example tests
    ...(needsReact ? [{
      name: 'React Frontend (Test)',
      command: `npx vite --port ${PORTS.reactDoc} --strictPort`,
      url: URLS.reactDoc,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/examples/test-react'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Svelte Vite frontend for doc example tests
    ...(needsSvelte ? [{
      name: 'Svelte Frontend (Test)',
      command: `npx vite --port ${PORTS.svelteDoc} --strictPort`,
      url: URLS.svelteDoc,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/examples/test-svelte'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Vue Vite frontend for doc example tests
    ...(needsVue ? [{
      name: 'Vue Frontend (Test)',
      command: `npx vite --port ${PORTS.vueDoc} --strictPort`,
      url: URLS.vueDoc,
      timeout: 30 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/examples/test-vue'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Astro SSR frontend for doc example tests (opt-in via --project=astro)
    // dev:test pins the port via --port/--host so playwright's reuse logic
    // gets a stable URL; the Node adapter is configured in astro.config.mjs.
    // 120s timeout because the first run installs astro + @astrojs/node.
    ...(needsAstro ? [{
      name: 'Astro Frontend (Test)',
      command: `npx astro dev --port ${PORTS.astroDoc}`,
      url: URLS.astroDoc,
      timeout: 120 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/examples/test-astro'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Quick Start vanilla starter — a vite server rooted at docs/quickstart/vanilla,
    // aliasing the bridge specifier to source. SPA fallback serves index.html for
    // the editor iframe's content path (/_test_data/test-page).
    ...(needsVanilla ? [{
      name: 'Quick Start Vanilla',
      command: `npx vite --port ${PORTS.vanillaDoc} --strictPort --config ${path.join(process.cwd(), 'docs/quickstart/vanilla/vite.config.mjs')}`,
      url: URLS.vanillaDoc,
      timeout: 60 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/quickstart/vanilla'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Quick Start Svelte 5 starter — a vite server rooted at docs/quickstart/svelte.
    ...(needsSvelteQs ? [{
      name: 'Quick Start Svelte',
      command: `npx vite --port ${PORTS.svelteQs} --strictPort`,
      url: URLS.svelteQs,
      timeout: 60 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/quickstart/svelte'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Quick Start Astro starter — server-render (node adapter); astro dev serves
    // the catch-all page + the /api/render endpoint. 120s for the first run.
    ...(needsAstroQs ? [{
      name: 'Quick Start Astro',
      command: `npx astro dev --port ${PORTS.astroQs}`,
      url: URLS.astroQs,
      timeout: 120 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'docs/quickstart/astro'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
    }] : []),
    // Example frontends — opt-in only
    ...(needsNextjs ? [{
      name: 'Next.js Frontend (Test)',
      // Wait for the mock API before starting. Playwright brings every
      // webServer up at once, and the mock API only listens after it has
      // scanned all content (~40s) — so Next would boot first, its very first
      // SSR fetch would be refused, and the whole run failed with "#previewIframe
      // never appeared" on every test. It reads like the app is broken; it is a
      // start-order race. CI doesn't hit this path (NO_WEBSERVER=true; the
      // workflow starts and waits for servers itself).
      command: `until curl -sf ${URLS.mockApi}/health > /dev/null 2>&1; do sleep 1; done; pnpm run dev:test`,
      url: URLS.nextjs,
      timeout: 120 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'examples/hydra-nextjs'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
      env: {
        NEXT_PUBLIC_BACKEND_BASE_URL: URLS.mockApi,
      },
    }] : []),
    ...(needsF7 ? [{
      name: 'Framework7 Frontend (Test)',
      // No hydra.js copy: the app imports `@hydra-js/hydra.js`, which both vite
      // configs alias to packages/hydra-js/hydra.src.js — vite compiles the
      // SOURCE per request, so the example always runs the current bridge. The
      // copy wrote a gitignored file nothing reads, and reading it as the served
      // bridge sent me chasing a "stale build" that never existed.
      command: `npx vite --port ${PORTS.f7} --strictPort --config vite.config.test.mjs`,
      url: URLS.f7,
      timeout: 120 * 1000,
      reuseExistingServer: true,
      cwd: path.join(process.cwd(), 'examples/hydra-vue-f7'),
      stdout: 'pipe' as const,
      stderr: 'pipe' as const,
      env: {
        ...process.env,
        VITE_API_BASE_URL: URLS.mockApi,
      },
    }] : []),
  ],
});
