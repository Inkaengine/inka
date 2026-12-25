import { afterEach, describe, it, expect, vi } from 'vitest';
import { WordPressAdapter, serializeBlocks, parseBlocks } from './index.js';

/**
 * Blocks ride in post_content, and what carries them decides whether the
 * PUBLIC site can render at all.
 *
 * The block comment we used first is stripped twice over: kses removes HTML
 * comments on save for anyone without `unfiltered_html`, and `do_blocks`
 * removes an unregistered block type on render. Measured against a real
 * WordPress, a published page came back to an anonymous reader with
 * `content.rendered` EMPTY — the editor looked perfect and the site served
 * nothing. An element survives both.
 *
 * The frontend reads the CMS directly, with no adapter and no session, so this
 * has to work for a client holding no credentials.
 */
describe('blocks in post_content', () => {
  const roundTrip = (blocks, blocksLayout = { items: Object.keys(blocks) }) =>
    parseBlocks(serializeBlocks(blocks, blocksLayout));

  it('carries blocks in an element, not a comment', () => {
    const html = serializeBlocks({ a: { '@type': 'slate' } }, { items: ['a'] });
    expect(html).not.toContain('<!--');
    expect(html).toContain('data-hydra-blocks');
  });

  it('round-trips an apostrophe, which is what breaks a naive attribute', () => {
    // The sharp edge of this carrier. Quoting the attribute with single quotes
    // and dropping the JSON in works until someone types "don't", at which
    // point the attribute ends early and the JSON is truncated.
    const blocks = { a: { '@type': 'slate', plaintext: "don't stop" } };
    expect(roundTrip(blocks).blocks).toEqual(blocks);
  });

  it('round-trips the characters HTML itself reserves', () => {
    const blocks = {
      a: {
        '@type': 'slate',
        plaintext: 'a < b && c > d, "quoted", \'single\', ümlaut',
      },
    };
    expect(roundTrip(blocks).blocks).toEqual(blocks);
  });

  it('round-trips a nested structure with a link', () => {
    const blocks = {
      a: {
        '@type': 'slate',
        value: [
          {
            type: 'p',
            children: [
              { text: 'see ' },
              { type: 'link', data: { url: '/about' }, children: [{ text: 'about' }] },
            ],
          },
        ],
      },
    };
    expect(roundTrip(blocks)).toMatchObject({
      blocks,
      blocksLayout: { items: ['a'] },
    });
  });

  it('keeps content authored elsewhere, rather than destroying it', () => {
    const html = `<p>written in Gutenberg</p>${serializeBlocks({ a: {} }, { items: ['a'] })}`;
    const parsed = parseBlocks(html);
    expect(parsed.blocks).toEqual({ a: {} });
    expect(parsed.legacy).toBe('<p>written in Gutenberg</p>');
  });

  it('still reads the comment form a previous version wrote', () => {
    // Someone's site was edited before this changed. Refusing to open it would
    // turn a storage change into data loss.
    const legacyComment =
      '<!-- wp:hydra-blocks/document {"v":1,"blocks":{"a":{"@type":"slate"}},"blocksLayout":{"items":["a"]}} /-->';
    expect(parseBlocks(legacyComment).blocks).toEqual({ a: { '@type': 'slate' } });
  });

  it('treats content with no blocks as empty, not an error', () => {
    expect(parseBlocks('<p>just a page</p>')).toMatchObject({
      blocks: {},
      blocksLayout: { items: [] },
      legacy: '<p>just a page</p>',
    });
  });
});

/** WordPress, answering these routes and no others. */
const answers = (routes) =>
  vi.stubGlobal('fetch', async (input) => {
    const route = new URL(input).searchParams.get('rest_route');
    const [status, body] = routes[route] ?? [404, { code: 'rest_no_route', message: 'No route' }];
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });

/**
 * WordPress shows /wp/v2/settings to administrators only, and an EDITOR is who
 * edits. The admin asks for the site before anything else, so the refusal left
 * an editor able to change a page and unable to list any.
 */
describe('site.get for somebody who may not read the settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  const refused = [403, { code: 'rest_forbidden', message: 'Sorry' }];
  const site = () =>
    new WordPressAdapter({
      cmsBaseUrl: 'https://cms.example',
      credentials: { username: 'demo', appPassword: 'x' },
    }).dispatch('site.get', {});

  it('asks the companion plugin', async () => {
    answers({
      '/wp/v2/settings': refused,
      '/hydra/v1/site': [200, { title: 'Demo', language: 'fr_FR' }],
      '/wp/v2/menus': [200, []],
    });
    expect(await site()).toMatchObject({ title: 'Demo', defaultLanguage: 'fr' });
  });

  it('names the plugin when it is missing', async () => {
    answers({ '/wp/v2/settings': refused, '/wp/v2/menus': [200, []] });
    await expect(site()).rejects.toThrow(/hydra-companion/);
  });
});

/** The page at `/` is whichever one WordPress is set to show there. */
describe('the front page', () => {
  afterEach(() => vi.unstubAllGlobals());

  const front = () =>
    new WordPressAdapter({
      cmsBaseUrl: 'https://cms.example',
      credentials: { username: 'demo', appPassword: 'x' },
    }).dispatch('content.get', { path: '/' });

  it('is a page like any other', async () => {
    answers({
      '/hydra/v1/front-page': [200, { shows: 'page', front_page: { id: 7, slug: 'home' } }],
      '/wp/v2/pages/7': [
        200,
        {
          id: 7, slug: 'home', type: 'page', status: 'publish', parent: 0,
          link: 'https://cms.example/', title: { raw: 'Home' }, content: { raw: '' },
        },
      ],
    });
    expect(await front()).toMatchObject({ id: '7', path: '/', title: 'Home' });
  });

  it('is not there on a site that shows its latest posts', async () => {
    answers({ '/hydra/v1/front-page': [200, { shows: 'posts', front_page: null }] });
    await expect(front()).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('has pages to list all the same, and nothing at / to edit', async () => {
    answers({ '/hydra/v1/front-page': [200, { shows: 'posts', front_page: null }] });
    const state = await new WordPressAdapter({
      cmsBaseUrl: 'https://cms.example',
      credentials: { username: 'demo', appPassword: 'x' },
    }).dispatch('state.get', { path: '/' });
    expect(state.state).toBeNull();
    expect(state.effective.canEdit).toBe(false);
    expect(state.actions.map((action) => action.id)).toEqual([
      'folderContents',
      'preferences',
      'wp-settings',
    ]);
  });
});
