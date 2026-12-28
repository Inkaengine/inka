/**
 * The contract, against a REAL Drupal.
 *
 * The `drupal` target runs against our own mock, and the adapter and that mock
 * were written by the same hands. They agreed on a JSON:API filter by address
 * and on a `node` relationship on menu links, and a real Drupal has neither: on
 * one, the adapter could not open a page. Same argument as plone-real.ts, and
 * the same split. The mock stays for the browser journey; this is the proof.
 *
 * `pnpm drupal:fixture` builds the site: a stock Drupal on SQLite, with the
 * companion module the adapter ships. PHP serves it; there is no Docker.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DrupalAdapter } from '@volto-hydra/hydra-adapters-drupal';
import { createPublicReader } from '@volto-hydra/hydra-adapters-drupal/public';
import type { Target } from './index';
import mock from './drupal';
import { PORTS } from '../../tests-playwright/ports';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);
const APP = path.resolve(
  REPO_ROOT,
  process.env.DRUPAL_APP ?? 'tests-adapters/fixtures/drupal-app/app',
);
const FILES = path.join(APP, 'sites/default/files');

// The mock target's port: the matrix runs one target per job.
const PORT = PORTS.contractDrupal;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = { username: 'admin', password: 'admin' };

let proc: ChildProcess | null = null;

const adapter = new DrupalAdapter({ cmsBaseUrl: BASE, credentials: ADMIN });
const publicReader = createPublicReader({ cmsBaseUrl: BASE });

async function answers(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/jsonapi`);
    // Read: Node trips over an answer left unread when PHP closes on it.
    await res.text();
    return res.ok;
  } catch (err) {
    if (err instanceof TypeError) return false;
    throw err;
  }
}

/**
 * The seeded database put back, whole.
 *
 * Renamed into place, so a request sees one database or the other and never a
 * half-copied one. PHP opens it afresh for each request.
 */
function restoreDatabase(from = 'warm.sqlite'): void {
  const next = path.join(FILES, 'next.sqlite');
  fs.copyFileSync(path.join(FILES, from), next);
  const live = path.join(FILES, '.sqlite');
  // A journal left by a request that was cut short belongs to the database it
  // was cut short in, and SQLite would apply it to this one.
  for (const kept of ['-journal', '-wal', '-shm']) fs.rmSync(live + kept, { force: true });
  fs.renameSync(next, live);
}

/**
 * The seeded database with Drupal's caches filled in.
 *
 * They live in the database, so putting back one with none costs every test the
 * seconds Drupal takes to work out its routes and field definitions again.
 */
async function warm(): Promise<void> {
  const signedIn = { headers: { Authorization: `Basic ${btoa('admin:admin')}` } };
  for (const at of [
    '/jsonapi/node/page',
    '/jsonapi/media/image',
    '/jsonapi/taxonomy_term/categories',
    '/hydra/type/page/fields',
    '/hydra/menu/main',
    '/hydra/node?path=/about',
  ]) {
    const res = await fetch(`${BASE}${at}`, signedIn);
    const text = await res.text();
    if (!res.ok) throw new Error(`${at} answered ${res.status}: ${text}`);
  }
  fs.copyFileSync(path.join(FILES, '.sqlite'), path.join(FILES, 'warm.sqlite'));
}

const target: Target = {
  // What the adapter offers does not depend on which Drupal is behind it.
  ...mock,
  name: 'drupal-real',
  adapter,
  vocabularySize: 200,

  async start() {
    if (!fs.existsSync(path.join(FILES, 'seeded.sqlite'))) {
      throw new Error(`No Drupal at ${APP}. Build it: pnpm drupal:fixture`);
    }
    if (await answers()) {
      throw new Error(
        `Port ${PORT} is already serving a Drupal this run did not start.`,
      );
    }
    restoreDatabase('seeded.sqlite');
    proc = spawn(
      'php',
      ['-d', 'opcache.enable_cli=1', '-S', `127.0.0.1:${PORT}`, '.ht.router.php'],
      { cwd: APP, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    proc.stderr?.on('data', (data) => {
      // PHP's server logs every connection to stderr too.
      if (/PHP |Error|Exception/.test(String(data))) {
        process.stderr.write(`[drupal] ${data}`);
      }
    });
    const deadline = Date.now() + 30_000;
    while (!(await answers())) {
      if (Date.now() > deadline) throw new Error(`Drupal never came up on ${BASE}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    await warm();
    await adapter.init({ cmsBaseUrl: BASE, emit: () => {} });
  },

  async stop() {
    proc?.kill('SIGTERM');
    proc = null;
  },

  async seed() {
    restoreDatabase();
    adapter.credentials = ADMIN;
    await adapter.init({ cmsBaseUrl: BASE, emit: () => {} });
  },

  async expireSession(onEvent) {
    await adapter.init({ cmsBaseUrl: BASE, emit: onEvent });
    adapter.credentials = { username: 'expired', password: 'expired' };
  },

  async fetchAsSession(url: string) {
    return fetch(url, {
      headers: { Authorization: `Basic ${btoa('admin:admin')}` },
    });
  },

  async publicMenuEntries() {
    const items = await publicReader.navigation();
    return items
      ? items.map((i: any) => ({ label: i.title, path: i.path }))
      : null;
  },

  async publicBlocks(at: string) {
    return publicReader.blocks(at);
  },

  async publicNavigation() {
    return publicReader.navigation();
  },
};

/**
 * The same site with Drupal's editorial workflow on its pages, for the one spec
 * that is about that: fixtures/drupal-app/workflow.php.
 */
export function restoreWorkflowSite(): void {
  restoreDatabase('workflow.sqlite');
}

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
