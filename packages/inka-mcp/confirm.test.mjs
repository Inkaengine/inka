/**
 * Deleting a page, and changing who sees one, are put to the person
 * themselves before they happen, where the client can ask them.
 *
 * A model can't tell what the person asked for from what a page it read asks
 * for: "publish this page" in a paragraph it was told to proofread reads the
 * same to it. So "publish only when the person has asked" held only as far as
 * the model did. The person's own yes, taken by the client and never by the
 * model, is what a page's text can't forge.
 */
import { describe, it, expect } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.mjs';

/** A site of one private page, /news, holding two items, and what was done to it. */
function aSite(over = {}) {
  const did = [];
  return {
    did,
    get: async () => ({ title: 'News', review_state: 'private', modified: 'v2' }),
    status: async () => ({ version: 'v1', lockedBy: null }),
    draftOf: async () => null,
    workingCopy: async () => null,
    linksInto: async () => ({ linkedFrom: [], holds: 2 }),
    remove: async (path) => { did.push({ remove: path }); },
    state: async () => ({
      state: { name: 'private', label: 'Private' },
      transitions: [{ id: 'publish', label: 'Publish' }, { id: 'checkout', label: 'Work on a draft copy' }],
    }),
    stateForms: async () => ({ publish: { schema: { properties: {} }, data: {} }, checkout: { schema: { properties: {} }, data: {} } }),
    transition: async (op) => { did.push({ transition: op.id }); return null; },
    adminUrl: async (path) => `https://admin.example${path}`,
    ...over,
  };
}

/**
 * A client connected to the server over `site`. `answers`, when given, is how
 * the person answers each question, in order ('accept', 'decline' or
 * 'cancel'): the client then says it can ask. `asked` collects the questions.
 * `clientOptions` are the Client's own: what it says it can do, and the
 * revision it speaks (2025's, unless pinned).
 */
async function connected(site, answers, clientOptions = {}) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  // Served as stdio.mjs serves a host: on the revision the client opens with.
  serveStdio(() => createServer(() => ({ withSite: (work) => work(site) }), {
    pictures: null, media: null, localFiles: null, userOf: () => 'jane', reporting: null,
  }), { transport: serverSide });
  const asked = [];
  const client = new Client({ name: 'test', version: '0' }, { capabilities: answers ? { elicitation: {} } : {}, ...clientOptions });
  if (answers) {
    const left = [...answers];
    client.setRequestHandler('elicitation/create', async ({ params }) => {
      asked.push(params.message);
      if (!left.length) throw new Error(`asked more often than the test answers: ${params.message}`);
      return { action: left.shift() };
    });
  }
  await client.connect(clientSide);
  return { client, asked };
}

const call = (client, name, args) => client.callTool({ name, arguments: args });
const DELETE = { path: '/news', expectedVersion: 'v1' };
const PUBLISH = { path: '/news', id: 'publish', expectedVersion: 'v1' };

describe('delete_page', () => {
  it('asks the person, saying what goes and that it cannot be undone, and deletes on their yes', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, ['accept']);
    const result = await call(client, 'delete_page', DELETE);
    expect(asked).toEqual(['Delete "News" (/news) and the 2 items inside it? This cannot be undone.']);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual({ deleted: '/news', alsoDeleted: 2 });
    expect(site.did).toEqual([{ remove: '/news' }]);
  });

  it.each(['decline', 'cancel'])('deletes nothing when the person answers "%s", and says they were asked', async (answer) => {
    const site = aSite();
    const { client } = await connected(site, [answer]);
    const result = await call(client, 'delete_page', DELETE);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/The person was asked "Delete "News".*did not say yes\. Nothing was changed/);
    expect(site.did).toEqual([]);
  });

  it('says in the question which links it would break', async () => {
    const site = aSite({ linksInto: async () => ({ linkedFrom: [{ title: 'Home', path: '/' }], holds: 0 }) });
    const { client, asked } = await connected(site, ['accept']);
    await call(client, 'delete_page', { ...DELETE, breakLinks: true });
    expect(asked).toEqual(['Delete "News" (/news), leaving broken links on 1 page? This cannot be undone.']);
  });

  // On 2026-07-28 nothing is said as the connection begins: each request says
  // what its client can do. Claude Code speaks it over stdio, naming the ways
  // it asks, and was not asked while the server looked only at the connection.
  it('asks a client of 2026-07-28, which says what it can do with each request', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, ['accept'], {
      capabilities: { elicitation: { form: {}, url: {} } }, versionNegotiation: { mode: { pin: '2026-07-28' } },
    });
    const result = await call(client, 'delete_page', DELETE);
    expect(asked).toEqual(['Delete "News" (/news) and the 2 items inside it? This cannot be undone.']);
    expect(result.isError).toBeFalsy();
    expect(site.did).toEqual([{ remove: '/news' }]);
  });

  it('deletes nothing for a client of 2026-07-28 whose person says no', async () => {
    const site = aSite();
    const { client } = await connected(site, ['decline'], {
      capabilities: { elicitation: { form: {}, url: {} } }, versionNegotiation: { mode: { pin: '2026-07-28' } },
    });
    const result = await call(client, 'delete_page', DELETE);
    expect(result.isError).toBe(true);
    expect(site.did).toEqual([]);
  });

  // The person is asked about what will happen, not about what the site refuses anyway.
  it('does not ask about a delete the site refuses', async () => {
    const site = aSite({ linksInto: async () => ({ linkedFrom: [{ title: 'Home', path: '/' }], holds: 0 }) });
    const { client, asked } = await connected(site, []);
    const result = await call(client, 'delete_page', DELETE);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/would break links on 1 page/);
    expect(asked).toEqual([]);
  });

  // No way to ask: the client's own permission prompt is all there is, as before.
  it('goes ahead for a client that cannot ask', async () => {
    const site = aSite();
    const { client } = await connected(site);
    const result = await call(client, 'delete_page', DELETE);
    expect(result.isError).toBeFalsy();
    expect(site.did).toEqual([{ remove: '/news' }]);
  });
});

describe('transition_page', () => {
  it('asks the person before publishing, by the transition\'s own label, and publishes on their yes', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, ['accept']);
    const result = await call(client, 'transition_page', PUBLISH);
    expect(asked).toEqual(['Publish: "News" (/news)? It is Private now.']);
    expect(result.isError).toBeFalsy();
    expect(site.did).toEqual([{ transition: 'publish' }]);
  });

  it('says in the question what the transition sets at the same time', async () => {
    const { client, asked } = await connected(aSite(), ['accept']);
    await call(client, 'transition_page', { ...PUBLISH, data: { effective: '2027-03-01T00:00:00' } });
    expect(asked).toEqual(['Publish: "News" (/news), setting effective? It is Private now.']);
  });

  it('publishes nothing when the person says no', async () => {
    const site = aSite();
    const { client } = await connected(site, ['decline']);
    const result = await call(client, 'transition_page', PUBLISH);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/did not say yes\. Nothing was changed/);
    expect(site.did).toEqual([]);
  });

  it('asks before changing who has access ("update"), which stays in the same state', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, ['accept']);
    await call(client, 'transition_page', { path: '/news', id: 'update', data: { Reader: ['AuthenticatedUsers'] }, expectedVersion: 'v1' });
    expect(asked).toEqual(['Update "News" (/news), setting Reader? It stays Private.']);
    expect(site.did).toEqual([{ transition: 'update' }]);
  });

  // A draft changes nothing a visitor sees and loses nothing.
  it('does not ask before making a draft', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, []);
    const result = await call(client, 'transition_page', { ...PUBLISH, id: 'checkout' });
    expect(result.isError).toBeFalsy();
    expect(asked).toEqual([]);
    expect(site.did).toEqual([{ transition: 'checkout' }]);
  });

  it('does not ask about a page that changed since it was read', async () => {
    const site = aSite();
    const { client, asked } = await connected(site, []);
    const result = await call(client, 'transition_page', { ...PUBLISH, expectedVersion: 'v0' });
    expect(result.isError).toBe(true);
    expect(asked).toEqual([]);
    expect(site.did).toEqual([]);
  });

  it('goes ahead for a client that cannot ask', async () => {
    const site = aSite();
    const { client } = await connected(site);
    expect((await call(client, 'transition_page', PUBLISH)).isError).toBeFalsy();
    expect(site.did).toEqual([{ transition: 'publish' }]);
  });
});

describe('what the tools say of themselves', () => {
  const listed = async () => (await (await connected(aSite())).client.listTools()).tools;

  // A tool that says nothing is taken to be destructive: a client could not
  // tell adding a page from deleting one.
  it('every tool that changes the site says whether it only adds, and whether it is safe to repeat', async () => {
    const changing = (await listed()).filter((tool) => !tool.annotations?.readOnlyHint);
    expect(changing.map((tool) => tool.name).sort()).toEqual([
      'copy_page', 'create_page', 'delete_page', 'edit_blocks', 'move_page', 'rename_page', 'revert_page', 'transition_page',
    ]);
    for (const tool of changing) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: false, destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean),
      });
    }
    const adds = changing.filter((tool) => !tool.annotations.destructiveHint).map((tool) => tool.name).sort();
    expect(adds).toEqual(['copy_page', 'create_page']);
  });
});

describe('a result', () => {
  // Indented, up to half of a result was the indent, which a model pays for and gains nothing by.
  it('is its data on one line', async () => {
    const { client } = await connected(aSite());
    const result = await call(client, 'get_transitions', { path: '/news' });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text).transitions).toHaveLength(2);
    expect(result.content[0].text).not.toMatch(/\n/);
  });
});
