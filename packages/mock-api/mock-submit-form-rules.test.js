/**
 * The mock's @submit-form applies a question's rules as the backend (the
 * formsupport fork) does: one list, `rules`, read with the shared evaluator
 * (@volto-hydra/helpers questionRules.js), each rule naming the earlier
 * question it reads by `field_id`.
 *
 * A question its show rules hide is not checked; a locked question takes no
 * answer (a browser sends nothing for a disabled control); a read-only one
 * keeps its stored value. A question with no rules list keeps its one
 * show-when rule (`show_when_*`, as volto-form-block stores it), read as before.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

const MODULE = path.join(import.meta.dirname, 'mock-plone-api.js');
const BLOCK = 'form-block-0001';

const SHORT = { validations: ['maxCharacters'], validationSettings: { 'maxCharacters-characters': 5 } };
const SHOW_DETAILS = [{ '@id': 'r1', action: 'show', question: 'contact', condition: 'value_is', value: 'Yes' }];

/** A published page whose form asks `questions`. */
function distribution(questions) {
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
        subblocks: questions,
      },
    },
    blocks_layout: { items: [BLOCK] },
  });
  return content;
}

/** POST each of `submissions` (their `data`) to a form asking `questions`; their statuses. */
function statuses(questions, submissions) {
  const content = distribution(questions);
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

describe("mock API: @submit-form applies a question's rules", () => {
  const contact = { field_id: 'contact', field_type: 'yes_no', label: 'Contact you?' };
  const details = { field_id: 'details', field_type: 'text', label: 'Details', ...SHORT, rules: SHOW_DETAILS };

  it('checks a question its rules show, and skips one they hide', () => {
    assert.deepEqual(
      statuses([contact, details], [
        [answer('contact', 'Yes'), answer('details', TOO_LONG)],
        [answer('contact', 'No'), answer('details', TOO_LONG)],
      ]),
      [400, 204],
    );
  });

  it('a trigger that was not answered does not show the question', () => {
    assert.deepEqual(statuses([contact, details], [[answer('details', TOO_LONG)]]), [204]);
  });

  it('a locked question takes no answer', () => {
    const ref = { field_id: 'ref', field_type: 'text', label: 'Ref', rules: [{ '@id': 'l', action: 'lock', condition: 'always' }] };
    assert.deepEqual(statuses([ref], [[answer('ref', 'typed in')]]), [400]);
  });

  it('a read-only question keeps its stored value', () => {
    const ref = {
      field_id: 'ref', field_type: 'text', label: 'Ref', value: 'ABC-1',
      rules: [{ '@id': 'r', action: 'readonly', condition: 'always' }],
    };
    assert.deepEqual(statuses([ref], [[answer('ref', 'ABC-1')], [answer('ref', 'XYZ-9')]]), [204, 400]);
  });

  it("a question with no rules list keeps its show-when rule, read as before", () => {
    // volto-form-block stores a question's one rule as show_when_*; other
    // sites' forms use it. The trigger question is matched by field_id, and
    // one that wasn't submitted leaves the question shown.
    const old = { field_id: 'details', field_type: 'text', label: 'Details', ...SHORT, show_when_when: 'contact', show_when_is: 'value_is', show_when_to: 'Yes' };
    assert.deepEqual(
      statuses([contact, old], [
        [answer('contact', 'Yes'), answer('details', TOO_LONG)],
        [answer('contact', 'No'), answer('details', TOO_LONG)],
        [answer('details', TOO_LONG)],
      ]),
      [400, 204, 400],
    );
  });

  it('a question with both a rules list and show_when fields is an error', () => {
    const both = { ...details, show_when_when: 'contact', show_when_to: 'No' };
    assert.deepEqual(statuses([contact, both], [[answer('contact', 'Yes'), answer('details', 'x')]]), [500]);
  });
});
