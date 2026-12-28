import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DrupalAdapter } from '@volto-hydra/hydra-adapters-drupal';
import { createPublicReader } from '@volto-hydra/hydra-adapters-drupal/public';
import type { Target } from './index';
import { seedFixture, VOCABULARIES } from '../fixtures/seed-documents';
import { PORTS } from '../../tests-playwright/ports';
// Ports come from tests-playwright/ports.ts, like every other server this repo
// starts: one HYDRA_PORT_BASE names the whole block. A literal here is shared
// with every other hydra checkout on the machine.
// Drupal's path index is `menu_parent` — its hierarchy lives in menu links.
// Drupal's own query vocabulary, as this adapter advertises it.
const seed = seedFixture(VOCABULARIES.drupal);

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

const PORT = PORTS.contractDrupal;
const BASE = `http://127.0.0.1:${PORT}`;

let proc: ChildProcess | null = null;

const adapter = new DrupalAdapter({
  cmsBaseUrl: BASE,
  credentials: { username: 'admin', password: 'admin' },
});

async function waitForHealth(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/health`);
      if (res.ok) return;
      last = new Error(`status ${res.status}`);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
      last = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`mock Drupal never came up on ${BASE}: ${String(last)}`);
}

async function assertPortFree(): Promise<void> {
  try {
    await fetch(`${BASE}/health`);
    throw new Error(
      `Port ${PORT} is already serving. Reusing a Drupal we did not seed ` +
        `would test unknown content.`,
    );
  } catch (err) {
    if (err instanceof TypeError) return;
    throw err;
  }
}

const publicReader = createPublicReader({ cmsBaseUrl: BASE });

/** The site as seeded, with an editorial workflow on its pages or without. */
async function reset(workflow = false): Promise<void> {
  const res = await fetch(`${BASE}/_reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workflow }),
  });
  if (!res.ok) throw new Error(`/_reset answered ${res.status}`);
  await res.text();
}

const target: Target = {
  name: 'drupal',
  capabilities: [
    'content',
    // JSON:API filter groups match on title OR stored block content without
    // search_api, so this is real search over the document, not a title trick.
    'search-fulltext',
    'search-filter',
    'vocabulary',
    'schema',
    'asset',
    'state',
  ],
  // Assets are media entities, not bare files: a file has no name, no state and
  // no listing, so it is not something an editor can browse or relocate.
  types: { folder: 'page', page: 'page', image: 'image' },
  vocabularies: { categories: 'categories' },
  termField: 'field_topic',
  vocabularySize: seed.vocabularies.categories.generate,
  imageScale: 'large',
  queryIndexes: {
    type: 'node_type',
    path: 'menu_parent',
    title: 'title',
    state: 'status',
    modified: 'changed',
  },
  queryOps: {
    typeIsAnyOf: 'selection.any',
    titleContains: 'string.contains',
    under: 'menu_parent.is',
  },
  adapter,

  async start() {
    await assertPortFree();
    proc = spawn('node', ['tests-adapters/fixtures/mock-drupal-api.mjs'], {
      cwd: REPO_ROOT,
      env: { ...process.env, PORT: String(PORT) },
      stdio: 'pipe',
    });
    proc.stderr?.on('data', (d) => process.stderr.write(`[drupal] ${d}`));
    await waitForHealth();
    await adapter.init({ cmsBaseUrl: BASE, emit: () => {} });
  },

  async stop() {
    proc?.kill('SIGTERM');
    proc = null;
  },

  /** An expired session fails reads as well as writes. */
  async expireSession(onEvent) {
    await adapter.init({
      cmsBaseUrl: BASE,
      emit: (event, payload) => onEvent(event, payload),
    });
    adapter.credentials = { username: 'expired', password: 'expired' };
  },

  async fetchAsSession(url: string) {
    return fetch(url, {
      headers: { Authorization: `Basic ${btoa('admin:admin')}` },
    });
  },

  // Delegated to the SHIPPED public reader — see the note in the Plone target.
  async publicMenuEntries() {
    // Drupal's menu_link_content, filtered by `enabled` — its nodes are flat, so
    // the menu links ARE its hierarchy.
    const items = await publicReader.navigation();
    return items
      ? items.map((i: any) => ({ label: i.title, path: i.path }))
      : null;
  },

  async publicBlocks(path: string) {
    return publicReader.blocks(path);
  },

  async publicNavigation() {
    return publicReader.navigation();
  },


  async seed() {
    adapter.credentials = { username: 'admin', password: 'admin' };
    await reset();
    await adapter.init({ cmsBaseUrl: BASE, emit: () => {} });
  },
};

export const restoreWorkflowSite = () => reset(true);

/** The adapter as one of that site's people, whose password is their name. */
export async function signedInAs(username: string): Promise<DrupalAdapter> {
  const person = new DrupalAdapter({
    cmsBaseUrl: BASE,
    credentials: { username, password: username },
  });
  await person.init({ cmsBaseUrl: BASE, emit: () => {} });
  return person;
}

export { publicReader };

export default target;
