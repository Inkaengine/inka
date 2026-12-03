import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

/**
 * `use_site_search_settings=1` searches as the site's search settings say, as
 * Plone does: a type the site lists in `plone.types_not_searched` is left out.
 *
 * Volto's search and a frontend's sitemap both ask with it. A site that keeps
 * its layout templates out of search (a Template type, listed there by its
 * GenericSetup profile's registry.xml) never shows one in either; the mock
 * listed them, so a sitemap built on it carried every template's address.
 *
 * The mock reads the setting where it reads the site's types: the profile
 * folder CONTENT_PROFILE names, here its registry.xml. Read when the module
 * loads, so each case runs the mock in a fresh process.
 */

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');

/** A mount with one page and one template, each at the site root. */
function mount() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-search-settings-'));
  for (const [id, type] of [['page', 'Document'], ['layout', 'Template']]) {
    fs.mkdirSync(path.join(dir, id));
    fs.writeFileSync(
      path.join(dir, id, 'data.json'),
      JSON.stringify({ '@id': `/${id}`, '@type': type, UID: `search-settings-${id}`, id, title: id, review_state: 'published' }),
    );
  }
  return dir;
}

/** A profile that adds Template, and keeps it out of search when told to. */
function profile({ notSearched }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-search-profile-'));
  fs.writeFileSync(
    path.join(dir, 'types.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<object name="portal_types">
  <object meta_type="Dexterity FTI" name="Template" />
</object>
`,
  );
  if (notSearched) {
    fs.writeFileSync(
      path.join(dir, 'registry.xml'),
      `<?xml version="1.0" encoding="utf-8"?>
<registry>
  <record name="plone.types_not_searched">
    <value purge="False">
      <element>Template</element>
    </value>
  </record>
</registry>
`,
    );
  }
  return dir;
}

/** The paths an anonymous @search answers with, the mock run with `env`. */
function searched(query, env) {
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `
      const { app, ready } = await import(${JSON.stringify(MODULE)});
      await ready;
      const server = app.listen(0);
      await new Promise((r) => server.once('listening', r));
      const base = 'http://localhost:' + server.address().port;
      const res = await fetch(base + '/@search?' + ${JSON.stringify(query)}, { headers: { Accept: 'application/json' } });
      const body = await res.json();
      console.log(JSON.stringify(body.items.map((i) => new URL(i['@id']).pathname).sort()));
      server.close();
      process.exit(0);`],
    {
      env: { ...process.env, CONTENT_MOUNTS: `/:${mount()}`, PORT: '0', ...env },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  return JSON.parse(run.stdout.trim().split('\n').pop());
}

describe('@search with use_site_search_settings', () => {
  it('leaves out a type the site lists in plone.types_not_searched', () => {
    const paths = searched('use_site_search_settings=1', {
      CONTENT_PROFILE: profile({ notSearched: true }),
    });
    assert.ok(paths.includes('/page'), `the page is found: ${paths}`);
    assert.ok(!paths.includes('/layout'), `the template is not: ${paths}`);
  });

  it('finds every type when the site lists none', () => {
    const paths = searched('use_site_search_settings=1', {
      CONTENT_PROFILE: profile({ notSearched: false }),
    });
    assert.ok(paths.includes('/layout'), `the template is found: ${paths}`);
  });

  it('applies no site settings to a search that does not ask for them', () => {
    // Plone applies types_not_searched only with use_site_search_settings: a
    // plain @search (the admin's object browser, a listing) still finds it.
    const paths = searched('portal_type=Template', {
      CONTENT_PROFILE: profile({ notSearched: true }),
    });
    assert.ok(paths.includes('/layout'), `the template is found: ${paths}`);
  });
});
