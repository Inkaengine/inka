import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UNFILED_PATH } from '@volto-hydra/hydra-adapters-drupal';
import { resolveTarget } from '../targets';

/**
 * A Drupal whose pages go through its own editorial workflow.
 *
 * Only on the real one. What a workflow allows, and to whom, is Drupal's to
 * decide, and a mock of it would be this repo agreeing with itself.
 */
describe.skipIf(process.env.TARGET !== 'drupal-real')('Drupal workflow', () => {
  let target: any;
  let site: any;
  let editor: any;
  let writer: any;

  beforeAll(async () => {
    site = await import('../targets/drupal-real');
    target = await resolveTarget();
    await target.start();
  });
  afterAll(() => target.stop());

  beforeEach(async () => {
    site.restoreWorkflowSite();
    editor = await site.signedInAs('editor');
    writer = await site.signedInAs('writer');
  });

  const labels = async (who: any, path: string) => {
    const { state, transitions } = await who.dispatch('state.get', { path });
    return [state.label, transitions.map((t: any) => t.label)];
  };
  const seenByVisitors = async (path: string) =>
    (await site.publicReader.document(path))?.title ?? null;
  const redraft = (who: any, title: string) =>
    who.dispatch('content.update', {
      path: '/about',
      data: { title },
      transition: { id: 'create_new_draft' },
    });

  it("offers each person the site's own states they may use", async () => {
    expect(await labels(editor, '/about')).toEqual([
      'Published',
      ['Create New Draft', 'Archive'],
    ]);
    expect(await labels(writer, '/about')).toEqual([
      'Published',
      ['Create New Draft'],
    ]);
    // A choice with no form could not be made, nor a form with no choice.
    expect(
      Object.keys(await writer.dispatch('state.getForms', { path: '/about' })),
    ).toEqual(['create_new_draft']);
    expect(
      Object.keys(await editor.dispatch('state.getForms', { path: '/about' })),
    ).toEqual(['create_new_draft', 'archive', 'update']);
  });

  it('keeps the live page as it is while a draft of it is written', async () => {
    await redraft(writer, 'About, redrafted');
    expect(await seenByVisitors('/about')).toBe('About');

    // And again: JSON:API takes no change at all to a page like this one.
    await writer.dispatch('content.update', {
      path: '/about',
      data: { title: 'About, again' },
    });
    const draft = await writer.dispatch('content.get', { path: '/about' });
    expect([draft.title, draft.state]).toEqual(['About, again', 'draft']);
    expect(await seenByVisitors('/about')).toBe('About');
  });

  it('does not let a writer change the live page', async () => {
    await expect(
      writer.dispatch('content.update', {
        path: '/about',
        data: { title: 'Sneaky' },
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('Save it with another state'),
    });
    expect(await seenByVisitors('/about')).toBe('About');
  });

  it('publishes a draft with its tags, for whoever may', async () => {
    await redraft(writer, 'About, redrafted');
    const { items } = await editor.dispatch('vocabulary.get', {
      name: 'categories',
      limit: 1,
    });
    await editor.dispatch('state.transition', {
      path: '/about',
      id: 'publish',
      data: { field_topic: [items[0].token], revision_log: 'Checked' },
    });
    expect(await seenByVisitors('/about')).toBe('About, redrafted');
    const { update } = await editor.dispatch('state.getForms', { path: '/about' });
    expect(update.data.field_topic).toEqual([items[0].token]);
  });

  it('takes a page off the site when it is archived', async () => {
    await editor.dispatch('state.transition', { path: '/about', id: 'archive' });
    expect(await seenByVisitors('/about')).toBeNull();
    expect((await labels(editor, '/about'))[0]).toBe('Archived');
  });

  it('starts a new page as a draft, and in the menu for whoever arranges it', async () => {
    const add = (who: any, title: string) =>
      who.dispatch('content.create', {
        parentPath: '/news',
        data: { type: 'page', title },
      });
    const byEditor = await add(editor, 'From the editor');
    const byWriter = await add(writer, 'From the writer');
    expect([byEditor.state, byWriter.state]).toEqual(['draft', 'draft']);

    const paths = async (parent: string) =>
      (await editor.dispatch('tree.list', { parent })).items.map((d: any) => d.path);
    expect(await paths('/news')).toContain(byEditor.path);
    expect(await paths('/news')).not.toContain(byWriter.path);
    expect(await paths(UNFILED_PATH)).toEqual([byWriter.path]);
  });
});
