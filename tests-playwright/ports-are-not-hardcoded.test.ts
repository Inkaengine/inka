/**
 * No code names a port, and nothing supplies a default for one.
 *
 * `ports.ts` already removed the defaults from itself: every port must be given
 * as HYDRA_<NAME>_PORT and a missing one is a hard failure. That rule held
 * where it was read and nowhere else — a comment binds whoever opens the file,
 * and the suites, configs and fixture servers that never import `ports.ts`
 * carried on with `8888`. They were corrected by hand more than once, and came
 * back, because nothing FAILED when one existed.
 *
 * That is the shape worth understanding: a default is invisible on the machine
 * where it happens to be right. `envPort('HYDRA_MOCK_API_PORT', 8888)` reads
 * the environment AND works without it, so every run passes and the only
 * person who finds out is whoever overrides the port — which is the one path
 * no test exercises. Hence both rules below. A literal is caught, and so is a
 * fallback, which is the version that hides.
 *
 * Comments and strings are told apart properly (see `code()`), because most
 * mentions of a port in this repo are prose — a docstring showing a usage
 * example, a note about Plone's VHM paths — and a guard that cried about those
 * would be turned off within a week.
 *
 * Fixture CONTENT is out of scope, as `ports.ts` says: the `@id`s and image
 * urls saved inside tests-playwright/fixtures/content/**\/data.json are a
 * storage convention, not an address anything binds. They are data files, so
 * they are not scanned at all.
 *
 * To add an exception, put it in ALLOWED with the reason. The point is not to
 * forbid a port appearing in a string: it is that doing so has to be a sentence
 * someone wrote down, rather than a plausible-looking default the next reader
 * copies.
 *
 * This replaces tests-playwright/fixtures/test-ports-not-hardcoded.test.cjs,
 * whose coverage is folded in: the workflow YAML, package.json test scripts,
 * the example frontends' own configs and `--port 3009` style flags — which is
 * how astro once served a port the harness was not waiting on.
 *
 * That guard could only flag numbers that appeared in the workflow's env block,
 * so it was blind to any literal outside the current block. A suite that set
 * its own ports — 8899, 1337, 8793, 8791 — was invisible to it by
 * construction, because no check knew those numbers existed. This one does not
 * care what the number is.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '..');

/**
 * Ours to hold to this rule.
 *
 * package.json and the framework file types come from the guard this replaces
 * (tests-playwright/fixtures/test-ports-not-hardcoded.test.cjs), which caught a
 * real class of bug there: a frontend's own `dev:test` script listening on a
 * literal while the harness waited on its configured port — astro served 3009
 * and nothing was there to answer.
 */
const SCANNED =
  /\.(ts|tsx|js|jsx|cjs|mjs|vue|svelte|astro|ya?ml)$|(^|\/)package\.json$/;

const SKIPPED = [
  // The Volto fork. Upstream's code, upstream's ports.
  'core/',
  // Inherited with the Volto project template in 2024 and never ours; nothing
  // in package.json or the workflows runs it.
  'cypress/',
  'cypress.config.js',
];

/**
 * Real, but not an address. Each says why, so a reader can check it.
 */
const ALLOWED: Record<string, string> = {
  // The origin baked into saved fixture content, which the mock serves and
  // rewrites. A storage convention — the same one ports.ts puts out of scope
  // for the data files — and this is where it is declared once in code.
  'packages/mock-api/mock-plone-api.js':
    'FIXTURE_ORIGIN: the origin stored IN fixture content, not a port anything binds',
  'tests-playwright/api/fixture-origin.spec.ts':
    'asserts that stored origin never reaches a response; the literal is the thing under test',
  'tests-playwright/fixtures/test-frontend/renderer.js':
    'strips the stored fixture origin from urls it renders',

  // Unit tests whose SUBJECT is a URL. The literals are inputs and expected
  // outputs, not servers: no port is bound and none is read from the
  // environment, so pinning them is what makes the assertion readable.
  'packages/volto-hydra/src/components/ConnectAgent/agentRedirect.test.js':
    "which agent addresses the connect page sends a sign-in to: a local agent's loopback listener urls in, allowed or refused out",
  'packages/volto-hydra/src/utils/iframeUrl.test.js':
    'URL composition cases: frontend urls in, proxy/canvas urls out',
  'packages/volto-hydra/src/utils/linkItem.test.js':
    'link normalisation cases',
  'packages/helpers/mergeTemplates.unlabelled-definition.test.js':
    'template merge cases that carry absolute urls',
  'packages/volto-hydra/src/components/Widgets/VocabularySelectWidget.test.js':
    'vocabulary term urls as the widget receives them',
  'tests-playwright/fixtures/nuxt-starter-config.test.cjs':
    'pins the env it passes IN, to assert what nuxt.config derives from it',
  'packages/testing/ports.test.ts':
    'sets the base and asserts the addresses derived from it: HOST included, since localhost and 127.0.0.1 are the same server and not the same origin',

  // The one place a port number is meant to be written: where CI says where
  // this run's block starts. Everything else derives from it.
  '.github/workflows/test.yaml':
    'HYDRA_PORT_BASE: the single declaration every other port comes from',

  // Not ours to choose. The health check must agree with the port RAZZLE is
  // serving on, and when PORT is unset that is razzle's own default — so
  // reading it with razzle's default is the accurate thing, and requiring
  // HYDRA_PORT_BASE here would break plain `pnpm start`, which is not a test
  // run. Hardcoding 3001 instead was the bug: /health answered 503 forever on
  // any non-default-port run, timing out Playwright's readiness gate.
  // This file. Its cases ARE port literals — `const PORT = 8899`, `|| 8888` —
  // and a guard cannot be its own counter-example without them.
  'tests-playwright/ports-are-not-hardcoded.test.ts':
    'the cases this guard is built from, including the ones it must reject',

  'packages/volto-hydra/razzle.extend.js':
    "mirrors razzle's own default for PORT, which this health check has to match",
};

/**
 * The file with comments and string bodies blanked out, so a match is code.
 *
 * Hand-written rather than regexed because `//` appears inside every URL in
 * the repo: `http://localhost` is not the start of a comment. Strings are
 * blanked rather than dropped so that line numbers and offsets still line up
 * with the original — but a port inside a string IS an address we care about,
 * so string contents are kept, and only comments go.
 */
/**
 * A workflow or any other YAML: `#` to end of line is a comment, and `//` is
 * not — `http://localhost:8888` must survive, which is exactly what the
 * JavaScript tokenizer below would eat.
 *
 * Quotes are honoured so a `#` inside a quoted string stays. Crude next to a
 * YAML parser, and enough: the question is only whether a port literal on this
 * line is real.
 */
export function yamlCode(source: string): string {
  return source
    .split('\n')
    .map((line) => {
      let quote: string | null = null;
      for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (quote) {
          if (c === quote) quote = null;
          continue;
        }
        if (c === '"' || c === "'") {
          quote = c;
          continue;
        }
        if (c === '#') return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

/** JSON has no comments, so there is nothing to strip. */
export function codeOf(file: string, source: string): string {
  if (/\.ya?ml$/.test(file)) return yamlCode(source);
  if (/(^|\/)package\.json$/.test(file)) return source;
  return code(source);
}

export function code(source: string): string {
  let out = '';
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    // A string: copy it through, honouring escapes, so its contents are still
    // scanned (an address lives in a string) and its `//` is not a comment.
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      out += c;
      i += 1;
      while (i < n) {
        if (source[i] === '\\') {
          out += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += source[i];
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        // Keep newlines so reported line numbers stay true.
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** An address: a host with a port on it. */
const ADDRESS = /(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{4,5})/g;

/**
 * Told to listen somewhere on the command line, which is how a frontend's own
 * start script disagreed with the harness that was waiting for it.
 */
const LISTEN_FLAG = /(?:--port[ =]|--inspect-port[ =]|\s-p\s+)(\d{4,5})\b/g;

/**
 * The three ways a port gets a value in code, each matched on the NAME being
 * given one rather than on "the line mentions a port" — which flagged
 * `isProportionate({ actualWidth: 2400 })`, because `isProportionate` contains
 * the letters of `port`. A guard with false positives gets deleted.
 */
const DEFAULTS: Array<[RegExp, string]> = [
  // process.env.HYDRA_MOCK_API_PORT || 8888
  [
    /process\.env(?:\.|\[')([A-Za-z_]*PORT[A-Za-z_]*)(?:'\])?\s*(?:\|\||\?\?)\s*['"`]?(\d{2,5})/,
    'an environment read with a fallback',
  ],
  // envPort('HYDRA_MOCK_API_PORT', 8888)
  [
    /[A-Za-z_]*[Pp]ort\s*\(\s*['"][^'"]+['"]\s*,\s*['"`]?(\d{2,5})/,
    'a port helper called with a default',
  ],
  // const PORT = 8899   /   port: 3000
  // The name must START where a name can: `support`, `transport`, `report`
  // all contain `port` and none of them is one.
  [
    /(?:^|[^A-Za-z0-9_])(?:(?:[A-Z][A-Z0-9_]*_)?PORT[A-Z0-9_]*|[Pp]ort)\s*[:=]\s*(\d{4,5})\b/,
    'a port written straight into a constant',
  ],
];

function offenders(): string[] {
  const files = execFileSync('git', ['ls-files'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter((f) => f && SCANNED.test(f))
    .filter((f) => !SKIPPED.some((s) => f.startsWith(s)))
    .filter((f) => !(f in ALLOWED));

  const found: string[] = [];
  for (const file of files) {
    const source = readFileSync(path.join(REPO, file), 'utf8');
    const scanned = codeOf(file, source);
    const lines = scanned.split('\n');
    lines.forEach((line, index) => {
      const where = `${file}:${index + 1}`;
      // An example's own `dev`/`start` script runs it for a developer against a
      // real admin, not a test server, so only its test scripts are held to
      // this. Carried over from the guard this replaces.
      const script = /^\s*"([^"]+)":/.exec(line);
      if (file.endsWith('package.json') && (!script || !/test/.test(script[1]))) {
        return;
      }
      for (const match of line.matchAll(ADDRESS)) {
        found.push(`${where} binds or fetches a hardcoded port: ${match[0]}`);
      }
      for (const match of line.matchAll(LISTEN_FLAG)) {
        found.push(
          `${where} tells a server to listen on ${match[1]}: ` +
            `the harness waits on the configured port, so a literal here ` +
            `serves where nothing is listening`,
        );
      }
      for (const [pattern, what] of DEFAULTS) {
        const hit = pattern.exec(line);
        if (hit) {
          const value = hit[hit.length - 1];
          found.push(
            `${where} gives a port a value in code (${value}) — ${what}: ` +
              `a port with a default is a port nobody has to set`,
          );
          break;
        }
      }
    });
  }
  return found;
}

/**
 * A spec takes its addresses from the fixtures base, never from ports.ts.
 *
 * The base hands a test its urls (`async ({ page, urls })`) and re-exports
 * them for module scope, so there is nothing a spec needs the ports module
 * for. Keeping that door shut is what stops the next suite deciding its own
 * ports — which is how a `const PORT = 8899` survives: a number no other check
 * knows to look for, in a file nothing else thinks to scan.
 */
function specsImportingPorts(): string[] {
  const files = execFileSync('git', ['ls-files', '*.spec.ts'], {
    cwd: REPO,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  return files.filter((file) =>
    /from '(?:\.\.\/)+ports'/.test(readFileSync(path.join(REPO, file), 'utf8')),
  );
}

/**
 * These two read every tracked file in the repo, so their cost grows with it:
 * about a second alone, and well past vitest's 5s default when the whole suite
 * is running in parallel around them. Timed out rather than made faster
 * because a guard that skips files to be quick is a guard with holes.
 */
const SCAN_TIMEOUT = 60_000;

describe('a test is handed its urls', () => {
  it('no spec imports the ports module', () => {
    expect(
      specsImportingPorts(),
      "take `urls` from the test's arguments — `async ({ page, urls })` — or " +
        'import URLS/PORTS from the fixtures base for module scope. A spec ' +
        'should not have to know that ports are configurable at all.',
    ).toEqual([]);
  }, SCAN_TIMEOUT);
});

/**
 * The names of the ports there ARE, read from the two files that declare them:
 * the harness's offsets (@inka/testing/ports) and this suite's own block
 * (tests-playwright/ports.ts). Textually, like the rest of this guard, so that
 * naming the keys needs no HYDRA_PORT_BASE.
 */
function declaredPortNames(): Set<string> {
  const declaring = [
    'packages/testing/ports.ts',
    'tests-playwright/ports.ts',
  ];
  const names = new Set<string>();
  for (const file of declaring) {
    const source = code(readFileSync(path.join(REPO, file), 'utf8'));
    // `voltoSsr: 3,` and `strapi: { offset: 17, host: '127.0.0.1' },`
    for (const m of source.matchAll(/^\s{2}([A-Za-z][A-Za-z0-9]*):\s*(?:\d+|\{)/gm)) {
      names.add(m[1]);
    }
  }
  return names;
}

/** Every `PORTS.x` / `URLS.x` in the repo whose `x` is not a port. */
function unknownPortNames(): string[] {
  const known = declaredPortNames();
  const files = execFileSync('git', ['ls-files'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\n')
    .filter((f) => f && /\.(m|c)?(ts|js)x?$/.test(f))
    .filter((f) => !SKIPPED.some((skip) => f.startsWith(skip)))
    // The block's own test calls definePorts with blocks of its own
    // (`plain`, `byAddress`), so its names are declared in the test rather
    // than in either block file. It is the one file where that is true.
    .filter((f) => f !== 'packages/testing/ports.test.ts');

  const found: string[] = [];
  for (const file of files) {
    const source = code(readFileSync(path.join(REPO, file), 'utf8'));
    for (const m of source.matchAll(/\b(?:PORTS|URLS)\.([A-Za-z0-9_]+)/g)) {
      if (!known.has(m[1])) found.push(`${file}: ${m[0]}`);
    }
  }
  return [...new Set(found)];
}

/**
 * A port name that does not exist is `undefined`, not an error.
 *
 * `playwright.config.mts` asked for `PORTS.plonSeeded` where the block calls it
 * `ploneSeeded`, and TypeScript never saw it: playwright transpiles its config
 * without typechecking. So the seeded mock was started with `PORT=undefined`
 * and its health check was the string "undefined/health", which Playwright
 * reports as `TypeError: Invalid URL` with no file, no line and no mention of
 * a port — one letter costing every journey leg before a single test ran.
 *
 * Same shape as the rules above: the mistake is invisible where the key is
 * never read, and the reader who finds out is the one who can least tell why.
 */
describe('a port is asked for by a name that exists', () => {
  it('every PORTS./URLS. name is one the block declares', () => {
    expect(
      unknownPortNames(),
      'these read as undefined at run time — check the spelling against ' +
        'tests-playwright/ports.ts and packages/testing/ports.ts',
    ).toEqual([]);
  }, SCAN_TIMEOUT);
});

/**
 * The repo files a webServer command names, and whether they are there.
 *
 * Same silence as a mistyped port name, one layer out: the seeded Plone mock
 * was still started from `tests-playwright/fixtures/mock-api-server.cjs` and
 * the Drupal mock from `mock-drupal-api.cjs`, long after the first moved to
 * packages/mock-api and the second became `.mjs`. Nothing reads these paths
 * until Playwright spawns the command, and then the only word for it is
 * "Process from config.webServer was not able to start. Exit code: 1".
 *
 * Generated files are exempt: a storageState is written by a setup project at
 * run time and is correctly absent in a clean checkout.
 */
function missingServerFiles(): string[] {
  const source = readFileSync(path.join(REPO, 'playwright.config.mts'), 'utf8');
  const named = new Set<string>();
  for (const m of source.matchAll(
    /\b(?:tests-adapters|tests-playwright|packages|scripts|examples|docs)\/[A-Za-z0-9._/-]+\.(?:cjs|mjs|js|ts|json)\b/g,
  )) {
    if (!m[0].includes('.generated/')) named.add(m[0]);
  }
  return [...named].filter((file) => !existsSync(path.join(REPO, file)));
}

describe('a server is started from a file that is there', () => {
  it('every repo path the playwright config names exists', () => {
    expect(
      missingServerFiles(),
      'playwright spawns these without checking; a stale path reads as ' +
        '"Process from config.webServer was not able to start"',
    ).toEqual([]);
  });
});

describe('no code names a port, and nothing defaults one', () => {
  it('every port comes from the environment, with no fallback', () => {
    expect(
      offenders(),
      'Read the port from ports.ts (or, in a test, take the url from the ' +
        'fixtures base) so a missing one FAILS instead of quietly using the ' +
        "number that happens to work on this machine. If the literal isn't an " +
        'address — a usage example, a stored fixture origin, a URL under test ' +
        '— add the file to ALLOWED in this test with the reason.',
    ).toEqual([]);
  }, SCAN_TIMEOUT);

  /** The tokenizer is the part that decides whether this guard is bearable. */
  it('reads code, not prose', () => {
    expect(code('// see http://localhost:8888\nconst a = 1;').trim()).toBe(
      'const a = 1;',
    );
    expect(code('/* http://localhost:8888 */ const b = 2;').trim()).toBe(
      'const b = 2;',
    );
    // A url in a string is an address, and its // is not a comment.
    expect(code("const u = 'http://localhost:8888';")).toContain('8888');
    // Line numbers survive a block comment, or the report points nowhere.
    expect(code('/*\n\n*/\nconst c = 3;').split('\n').length).toBe(4);
  });

  /**
   * The rules match the NAME being given a value. Checked here because the
   * first version matched any line containing the letters `port`, which
   * flagged `isProportionate({ actualWidth: 2400 })` — and a guard that
   * reports things that are not ports is a guard someone switches off.
   */
  it('knows a port from a word that merely contains one', () => {
    const hits = (line: string) =>
      DEFAULTS.some(([pattern]) => pattern.test(line));

    expect(hits("const PORT = 8899;")).toBe(true);
    expect(hits("const STRAPI_PORT = 1337;")).toBe(true);
    expect(hits("port: 3000,")).toBe(true);
    expect(hits("process.env.HYDRA_MOCK_API_PORT || 8888")).toBe(true);
    expect(hits("envPort('HYDRA_MOCK_API_PORT', 8888)")).toBe(true);

    expect(hits('isProportionate({ actualWidth: 2400, boxWidth: 179 })')).toBe(
      false,
    );
    expect(hits('const supportLevel = 2400;')).toBe(false);
    expect(hits('const transport = 8888;')).toBe(false);
    expect(hits('timeout: 30000,')).toBe(false);
  });
});
