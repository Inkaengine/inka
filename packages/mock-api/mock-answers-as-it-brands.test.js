/**
 * The mock refuses a request addressed to a host it will not brand its own
 * URLs with, instead of answering it.
 *
 * Every absolute URL this server emits is `http://localhost:<port>` —
 * API_ORIGIN says so, and 50 call sites build from it. Addressed as
 * `127.0.0.1` it still answers, and every `@id` in the answer then names a
 * DIFFERENT ORIGIN to the browser that asked. Nothing fails; things merely
 * stop working, far away and much later.
 *
 * That is not hypothetical. The seeded-Plone journey declared its port as
 * `{ offset: 18, host: '127.0.0.1' }` — copied from the neighbouring entries
 * for Drupal, WordPress and Strapi, which are real servers that have their own
 * reasons to be addressed by address. Volto flattens `@id` against its API
 * path to decide whether a response carries expanded components; a
 * cross-origin `@id` does not flatten, so `@components.actions` was dropped,
 * `objectActions` stayed empty, and the editor rendered "Forbidden" for a
 * document anyone could read. The journey reported a block count stuck at
 * zero, sixty seconds later. Three specs died of it and eighteen more never
 * ran inside the job's budget.
 *
 * A host check is the cheap half of the fix: a wrong address now fails on the
 * first request, saying what it should have been. The expensive half would be
 * making the mock brand what it was ASKED by, as Plone does through its
 * virtual host monster — a change at all fifty sites, for a faithfulness this
 * suite does not otherwise need.
 *
 * The PORT is not compared, only the host. These tests listen on an ephemeral
 * port while API_ORIGIN still names the configured one, so a port comparison
 * would refuse every request in this directory. The host is what a browser
 * treats as the origin, and the host is what was wrong.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';

let server;
let port;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      port = server.address().port;
      resolve();
    });
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const json = { Accept: 'application/json' };

describe('the host the mock is addressed by', () => {
  it('answers when it is the one the mock brands', async () => {
    const res = await fetch(`http://localhost:${port}/@site`, { headers: json });
    assert.equal(res.status, 200);
  });

  it('is refused, by name, when it is not', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/@site`, { headers: json });
    assert.equal(res.status, 421);
    const body = await res.json();
    // Both hosts, so the reader can see which to change — the message is the
    // whole point of refusing rather than serving a wrong @id.
    assert.match(body.message, /127\.0\.0\.1/);
    assert.match(body.message, /localhost/);
  });

  it('refuses content, not just the endpoints', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`, { headers: json });
    assert.equal(res.status, 421);
  });
});
