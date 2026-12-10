// Every operation @querystring advertises, applied.
//
// @querystring is the admin's query builder: each index it lists with each
// operation becomes a criterion an editor can set in the sidebar. An operation
// advertised and not implemented is a facet the editor fills in and nothing
// honours — and since #836 made the advertisement Plone's real one, the mock
// was offering 66 operations it refused.
//
// So this walks the advertisement and applies every single entry. The value
// comes from the operation's own family, which is where Plone keeps that
// information: `date.between` takes two dates, `date.lessThanRelativeDate`
// takes a NUMBER OF DAYS, `int.is` takes an integer, `selection.any` takes
// terms from the index, and the operations drawn with no widget at all
// (today, afterToday, currentUser, the booleans) take no value.
//
// It is a guard, not a behaviour test: each operation's semantics are pinned
// where that operation is tested. What this catches is the gap — something
// offered to an editor that cannot be carried out.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { app } from './mock-api-server.js';
import { ready } from './mock-plone-api.js';
import { mintToken } from './mock-tokens.js';

let server;
let baseUrl;
let advertised;
const token = mintToken('admin');

before(async () => {
  await ready;
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });
  const res = await fetch(`${baseUrl}/@querystring`, { headers: { Accept: 'application/json' } });
  advertised = (await res.json()).indexes;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

/**
 * A value this operation could really be given, taken from its family — the
 * same reading of the operation id that plone.app.querystring's own registry
 * encodes in which queryparser each one points at.
 */
function valueFor(name, index, operation) {
  const family = operation.replace('plone.app.querystring.operation.', '');
  const widget = index.operators[operation].widget ?? null;
  // Drawn with no widget: today, beforeToday, currentUser, currentUID, the
  // booleans. There is nothing for an editor to type and nothing to send.
  if (widget === null) return undefined;
  if (family === 'date.between') return [iso(-7), iso(7)];
  if (family.startsWith('date.') && widget === 'RelativeDateWidget') return '7';
  if (family.startsWith('date.')) return iso(-1);
  if (family.startsWith('int.')) return '1';
  if (family === 'string.showInactive') return ['Manager'];
  // A picker's value is a real place, and /_test_data is one every mount has.
  if (widget === 'ReferenceWidget' || family === 'reference.is') return '/_test_data';
  if (widget === 'RelativePathWidget') return './';
  if (family.startsWith('string.path') || family.endsWith('Path')) return '/_test_data';
  // A selection offers terms; send one it offers. `values` is this site's own
  // (QUERYSTRING_VALUES), a `vocabulary` is looked up.
  if (index.values && Object.keys(index.values).length) return [Object.keys(index.values)[0]];
  if (family.startsWith('selection.')) return ['anything'];
  return 'a';
}

describe('@querystring-search applies', () => {
  it('has operations to check', () => {
    const count = Object.values(advertised)
      .filter((index) => index.enabled !== false)
      .reduce((n, index) => n + (index.operations ?? []).length, 0);
    assert.ok(count > 50, `only ${count} operations advertised`);
  });

  it('every operation the query builder offers', async () => {
    const refused = [];
    for (const [name, index] of Object.entries(advertised)) {
      // A disabled index is not offered to an editor, so it promises nothing.
      if (index.enabled === false) continue;
      for (const operation of index.operations ?? []) {
        const v = valueFor(name, index, operation);
        const res = await fetch(`${baseUrl}/@querystring-search`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            query: [{ i: name, o: operation, ...(v === undefined ? {} : { v }) }],
            b_size: 5,
          }),
        });
        if (res.status !== 200) {
          const body = await res.json().catch(() => ({}));
          refused.push(
            `${name}/${operation.replace('plone.app.querystring.operation.', '')} -> ` +
              `${res.status} ${body.message ?? ''}`.trim(),
          );
        }
      }
    }
    assert.deepEqual(refused, [], `${refused.length} advertised operations refused`);
  });
});

// The other half of the same promise: an index that names a VOCABULARY.
//
// The sidebar fills a selection facet from it — `Creator` points at
// plone.app.vocabularies.Users, `Subject` at Keywords — so a vocabulary named
// and not served is a facet that offers an editor nothing to tick. It fails
// loudly rather than emptily, which is how this surfaced: the adapter contract
// suite asked for the Users vocabulary and got a 404, from a mock that lists
// that very name among the ones it closes to anonymous callers.
describe('@querystring points only at vocabularies that answer', () => {
  it('every vocabulary an index names', async () => {
    const named = Object.entries(advertised)
      .filter(([, index]) => index.enabled !== false && index.vocabulary)
      .map(([name, index]) => [name, index.vocabulary]);
    assert.ok(named.length > 0, 'some index names a vocabulary');

    const empty = [];
    for (const [name, vocabulary] of named) {
      const res = await fetch(`${baseUrl}/@vocabularies/${vocabulary}?b_size=1`, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      });
      if (res.status !== 200) {
        empty.push(`${name} -> ${vocabulary}: ${res.status}`);
        continue;
      }
      // A vocabulary that answers with nothing is its own failure: the facet
      // would offer an empty type-ahead.
      const body = await res.json();
      if (!body.items?.length) empty.push(`${name} -> ${vocabulary}: no terms`);
    }
    assert.deepEqual(empty, [], `${empty.length} advertised vocabularies answer nothing`);
  });
});
