// Every docs page re-emits byte for byte (docs-reemit.js) when the frontend writes
// search text as HTML (`searchableTextFormat: 'html'`): the mock fills each block's
// HTML as it reads the markdown, and the export leaves out what it would fill
// again. HTML that carried what isn't words (a link's address) changed with the
// way the content was read, and came back on nearly every page. The docs and
// schemas are mock-api.env's; SEARCHABLE_TEXT_FORMAT is set before the mock loads
// (node --test runs each file in its own process).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { docsPagesNotReproduced } from './docs-reemit.js';

process.env.SEARCHABLE_TEXT_FORMAT = 'html';
const { app, ready } = await import('./mock-plone-api.js');

let server;
let baseUrl;
before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
});
after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

describe('/@export markdown re-emits docs/ unchanged, with search text as HTML', () => {
  it('the docs are served with HTML search text', async () => {
    const res = await fetch(`${baseUrl}/docs/examples/callout`, { headers: { Accept: 'application/json' } });
    assert.equal(res.status, 200);
    assert.match(JSON.stringify((await res.json()).blocks), /data-field=/);
  });

  it('every docs page comes back byte-identical to its source', async () => {
    const changed = await docsPagesNotReproduced(baseUrl);
    assert.deepEqual(changed, [], `pages the emitter did not reproduce:\n  ${changed.join('\n  ')}`);
  });
});
