/**
 * The mock's @submit-form applies a question's show-when rule as formsupport
 * does: by the trigger's `field_id`.
 *
 * formsupport's skip logic matches `val.id == field.show_when_when`, but each
 * submitted field's `id` is the `field_id` it was submitted under
 * (format_fields), never a stored `id`. The mock looked the trigger up by a
 * stored `id`, and refused the submission when no question had one; so a form
 * stored without that copy of each field_id failed here and worked on Plone.
 * A trigger that wasn't submitted leaves the field shown, and so validated.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');
const BLOCK = 'form-block-0001';

/** A published page with a form: `details` is asked only when `contact` is "Yes", and is at most 5 characters. */
function distribution() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-submit-rules-'));
  for (const name of ['discussions.json', 'portlets.json', 'principals.json', 'redirects.json']) {
    fs.writeFileSync(path.join(dist, name), '{}');
  }
  const content = path.join(dist, 'content');
  const item = (dir, data) => {
    fs.mkdirSync(path.join(content, dir), { recursive: true });
    fs.writeFileSync(path.join(content, dir, 'data.json'), JSON.stringify(data));
  };
  item('plone_site_root', { '@id': '/Plone', '@type': 'Plone Site', UID: 'rules-root-0001', id: 'Plone', title: 'Site' });
  item('page', {
    '@id': '/page', '@type': 'Document', UID: 'rules-page-0001',
    id: 'page', title: 'Page', review_state: 'published',
    blocks: {
      [BLOCK]: {
        '@type': 'form', store: true,
        subblocks: [
          { field_id: 'contact', field_type: 'yes_no', label: 'Contact you?' },
          {
            field_id: 'details', field_type: 'text', label: 'Details',
            show_when_when: 'contact', show_when_is: 'value_is', show_when_to: 'Yes',
            validations: ['maxCharacters'], validationSettings: { 'maxCharacters-characters': 5 },
          },
        ],
      },
    },
    blocks_layout: { items: [BLOCK] },
  });
  return content;
}

/** POST each of `submissions` (their `data`) to the page's @submit-form; their statuses. */
function statuses(submissions) {
  const content = distribution();
  const run = spawnSync(
    process.execPath,
    ['-e', `const m = require(${JSON.stringify(MODULE)});
      m.ready.then(async () => {
        const srv = m.app.listen(0);
        await require('events').once(srv, 'listening');
        const port = srv.address().port;
        const out = [];
        for (const data of ${JSON.stringify(submissions)}) {
          const res = await fetch('http://localhost:' + port + '/++api++/page/@submit-form', {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ block_id: ${JSON.stringify(BLOCK)}, data }),
          });
          out.push(res.status);
        }
        console.log('RESULT ' + JSON.stringify(out));
        process.exit(0);
      });`],
    {
      env: { ...process.env, CONTENT_MOUNTS: `/:${content}`, PORT: '0' },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 0, run.stderr.slice(-2000));
  const line = run.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, run.stdout.slice(-2000));
  return JSON.parse(line.slice(7));
}

const answer = (field_id, value) => ({ field_id, label: field_id, value });
const TOO_LONG = 'far too long';

describe('mock API: @submit-form applies show-when rules by field_id', () => {
  it('validates a question its rule shows, and skips one it hides', () => {
    assert.deepEqual(
      statuses([
        [answer('contact', 'Yes'), answer('details', TOO_LONG)],
        [answer('contact', 'No'), answer('details', TOO_LONG)],
      ]),
      [400, 204],
    );
  });

  it('validates a question whose trigger was not submitted', () => {
    assert.deepEqual(statuses([[answer('details', TOO_LONG)]]), [400]);
  });
});
