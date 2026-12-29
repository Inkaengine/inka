// Writes real data into test/generated/real-data.ts, each value followed by
// `satisfies <its type>`, so `tsc` checks the types against what Inka really
// has and really returns:
//
// - the block config Inka's own tests run on (tests-playwright/fixtures/shared-block-schemas.js),
//   functions taken out as initBridge's postMessage takes them out;
// - every page of Inka's test content, as the mock API serves it to a frontend,
//   and the rich text in its text blocks;
// - /@querystring, as the mock API serves it;
// - what the helpers return for that content: loadTemplates, expandTemplatesSync,
//   getChildBlockEntries, expandListingBlocks with ploneFetchItems, the fetcher
//   itself, staticBlocks, calculatePaging and buildQuerystringSearchBody.
//
// A type that doesn't fit the data fails `tsc`, at the value from the source
// the comment above it names.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '../..');
const root = path.resolve(pkg, '../..');
const fixtures = path.join(root, 'tests-playwright/fixtures');
const contentDir = path.join(fixtures, 'content');
const outDir = path.join(pkg, 'test/generated');

// The mock API reads its content from these when it is imported: Inka's own
// mounts (mock-api.env), as absolute paths.
process.env.CONTENT_MOUNTS = [
  `/docs:${path.join(root, 'docs')}`,
  `/_test_data:${contentDir}`,
  `/:${path.join(fixtures, 'site-root')}`,
].join(',');
process.env.CONTENT_SCHEMAS = path.join(fixtures, 'shared-block-schemas.js');

// The mock logs every request, and warns about its own content as it starts
// (its own content check reports that); this run's output is the summary.
const log = console.log;
const warn = console.warn;
console.log = console.warn = () => {};

const { app, ready } = await import('@inka/mock-api');
const { mintToken } = await import('@inka/mock-api/tokens');
const helpers = await import('@volto-hydra/helpers');
const { sharedBlocksConfig } = await import(path.join(fixtures, 'shared-block-schemas.js'));

await ready;
console.warn = warn;
const server = app.listen(0);
await new Promise((resolve) => server.once('listening', resolve));
const api = `http://localhost:${server.address().port}`;
// Signed in, as the frontend is inside the editor: private test pages too.
const token = mintToken('admin');

async function get(apiPath) {
  const response = await fetch(`${api}${apiPath.startsWith('/') ? '' : '/'}${apiPath}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new Error(`GET ${apiPath}: ${response.status}`);
  return response.json();
}

const sections = [];
const types = new Set();
let count = 0;
/** A value, checked against `type`. `source` says where it came from. */
function emit(type, value, source) {
  for (const [name] of type.matchAll(/\b[A-Z]\w+/g)) if (name !== 'Array') types.add(name);
  const name = `value${++count}`;
  sections.push(`// ${source}\nexport const ${name} = ${JSON.stringify(value, null, 2)} satisfies ${type};\n`);
}

/**
 * Shapes in the mock's test content that no Plone serves, taken out before
 * the check, each with its reason. Each one used is counted in the summary,
 * so the list can't quietly hide a real difference: fix the content, then
 * drop the entry.
 */
const FIXTURE_QUIRKS = [
  {
    why: '`preview_image: true/false` is the fixtures\' shorthand for "has a preview image"; Plone serves the image field or null',
    fix(page) {
      if (typeof page.preview_image !== 'boolean') return false;
      delete page.preview_image;
      return true;
    },
  },
];
const quirksUsed = new Map();
function withoutQuirks(page) {
  for (const quirk of FIXTURE_QUIRKS) {
    if (quirk.fix(page)) quirksUsed.set(quirk.why, (quirksUsed.get(quirk.why) ?? 0) + 1);
  }
  return page;
}

/** As initBridge sends a config: functions don't survive postMessage. */
const asSent = (config) => JSON.parse(JSON.stringify(config, (_key, value) => (typeof value === 'function' ? undefined : value)));

/** Every block in a value, at any depth. */
function blocksIn(value, found = []) {
  if (Array.isArray(value)) value.forEach((v) => blocksIn(v, found));
  else if (value && typeof value === 'object') {
    if (typeof value['@type'] === 'string' && !('@id' in value && 'UID' in value)) found.push(value);
    Object.values(value).forEach((v) => blocksIn(v, found));
  }
  return found;
}

try {
  // The config.
  emit('BlocksConfig', asSent(sharedBlocksConfig), 'tests-playwright/fixtures/shared-block-schemas.js (sharedBlocksConfig)');

  // The pages, as served.
  const pagePaths = [];
  const walk = (dir, apiPath) => {
    if (fs.existsSync(path.join(dir, 'data.json'))) pagePaths.push(apiPath);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${apiPath}/${entry.name}`);
    }
  };
  walk(contentDir, '/_test_data');
  const pages = {};
  for (const pagePath of pagePaths) {
    const page = withoutQuirks(await get(pagePath));
    pages[pagePath] = page;
    emit('PageData', page, `GET ${pagePath}`);
    const slate = blocksIn(page.blocks ?? {}).filter((b) => b['@type'] === 'slate' && Array.isArray(b.value));
    if (slate.length) emit('SlateValue[]', slate.map((b) => b.value), `GET ${pagePath}: its text blocks' values`);
  }

  emit('QuerystringMetadata', await get('/@querystring'), 'GET /@querystring');

  // Templates, merged as a frontend merges them.
  const loadTemplate = async (id) => withoutQuirks(await get(id));
  for (const [pagePath, page] of Object.entries(pages)) {
    if (!blocksIn(page.blocks ?? {}).some((b) => b['@template'])) continue;
    // A template that doesn't exist, for an error to check: loadTemplates says so on the console.
    const { error, warn } = console;
    console.error = console.warn = () => {};
    const loaded = await helpers
      .loadTemplates(page, loadTemplate, {}, ['/_test_data/templates/no-such-template'])
      .finally(() => Object.assign(console, { error, warn }));
    emit('LoadTemplatesResult', loaded, `loadTemplates(GET ${pagePath}), and a template that doesn't exist`);
    const templateState = {};
    const expanded = helpers.expandTemplatesSync(page.blocks_layout?.items ?? [], {
      blocks: page.blocks ?? {},
      templateState,
      templates: loaded.templates,
    });
    emit('ExpandedBlock[]', expanded, `expandTemplatesSync(GET ${pagePath})`);
    for (const block of expanded) {
      const entries = helpers.getChildBlockEntries(block, { region: 'items' });
      if (!entries.length) continue;
      emit('Array<{ id: string; block: BlockData }>', entries, `getChildBlockEntries(${block['@uid']} of ${pagePath})`);
    }
  }

  // Listings, through the real fetcher against the served catalog.
  const listingPath = '/_test_data/test-page';
  const listingPage = pages[listingPath];
  const fetchItems = helpers.ploneFetchItems({ apiUrl: api, contextPath: listingPath, contextContent: listingPage });
  for (const id of listingPage.blocks_layout.items) {
    const block = listingPage.blocks[id];
    if (block['@type'] !== 'listing') continue;
    emit('FetchResult', await fetchItems(block, { start: 0, size: 5 }), `ploneFetchItems()(${id} of ${listingPath})`);
    const body = helpers.buildQuerystringSearchBody(block.querystring ?? {}, { b_start: 0, b_size: 5 }, { SearchableText: 'page' });
    if (body) emit('QuerystringSearchBody', body, `buildQuerystringSearchBody(${id} of ${listingPath})`);
  }
  emit(
    'ExpandedItems',
    await helpers.expandListingBlocks(listingPage.blocks_layout.items, {
      blocks: listingPage.blocks,
      fetchItems: { listing: fetchItems },
      paging: { start: 0, size: 6 },
      itemTypeField: 'variation',
    }),
    `expandListingBlocks(GET ${listingPath})`,
  );
  emit(
    'ExpandedItems',
    helpers.staticBlocks(listingPage.blocks_layout.items, { blocks: listingPage.blocks, paging: { start: 2, size: 3 } }),
    `staticBlocks(GET ${listingPath})`,
  );
  emit('PagingInfo', helpers.calculatePaging(25, 10, 1), 'calculatePaging(25, 10, 1)');
  emit('PagingInfo', helpers.calculatePaging(0, 10, 0), 'calculatePaging(0, 10, 0)');
} finally {
  server.close();
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'real-data.ts'),
  `// Generated by test/drift/generate.mjs from Inka's test content and helpers. Don't edit.\n` +
    `import type { ${[...types].sort().join(', ')} } from '@inka/types';\n\n` +
    sections.join('\n'),
);
log(`Wrote ${count} real values to check against the types: test/generated/real-data.ts`);
for (const [why, times] of quirksUsed) log(`  Left out of ${times} value(s): ${why}`);
// The mock API watches its content, which would keep this process alive.
process.exit(0);
