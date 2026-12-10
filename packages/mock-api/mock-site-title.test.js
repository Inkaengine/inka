import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * @site's `plone.site_title`, the Site control panel's title, is whatever
 * MOCK_SITE_TITLE says, and "Plone Site" without it.
 *
 * A frontend that names the site from @site (its header, its page titles)
 * renders the site it is tested as only when the mock can be given that
 * site's name. Not the root's title: Plone keeps the two apart.
 */

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** A mount whose root is titled differently from any site title below. */
function mount() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-site-title-'));
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ '@id': '/', '@type': 'Plone Site', UID: 'site-title-root', id: 'plone', title: 'The root' }),
  );
  return dir;
}

/** @site's plone.site_title, the mock run with `env`. */
function siteTitle(env) {
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `
      const { app, ready } = await import(${JSON.stringify(MODULE)});
      await ready;
      const server = app.listen(0);
      await new Promise((r) => server.once('listening', r));
      const base = 'http://localhost:' + server.address().port;
      const res = await fetch(base + '/@site', { headers: { Accept: 'application/json' } });
      console.log(JSON.stringify((await res.json())['plone.site_title']));
      server.close();
      process.exit(0);`],
    {
      env: { ...process.env, CONTENT_MOUNTS: `/:${mount()}`, PORT: '0', MOCK_SITE_TITLE: '', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  return JSON.parse(run.stdout.trim().split('\n').pop());
}

describe("@site's plone.site_title", () => {
  it('is MOCK_SITE_TITLE', () => {
    assert.equal(
      siteTitle({ MOCK_SITE_TITLE: 'demo: Department of Demonstrations' }),
      'demo: Department of Demonstrations',
    );
  });

  it('is "Plone Site" without it, not the root\'s title', () => {
    assert.equal(siteTitle({}), 'Plone Site');
  });
});
