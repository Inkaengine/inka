import { beforeAll, afterAll, beforeEach, describe, it, expect } from 'vitest';
import { resolveTarget, type Target } from '../targets';

let target: Target;

beforeAll(async () => {
  target = await resolveTarget();
  await target.start();
});

afterAll(async () => {
  await target.stop();
});

beforeEach(async () => {
  await target.seed();
});

const PATH = '/about';

const advertises = (capability: string) =>
  target.adapter.capabilities.includes(capability as never);

/**
 * The state menu, and what each entry asks for before it fires.
 *
 * Split across two intents on purpose. `state.get` is on the hot path — Plone's
 * `@actions` maps to it and the admin requests that on every content view — so
 * it stays cheap: ids and labels. `state.getForms` is fetched once when the
 * menu opens, and returns every transition's form together because the
 * expensive part, the current grants, is shared between them.
 */
describe('state.get', () => {
  it('returns the canonical shape', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });

    expect(typeof pas.state.name).toBe('string');
    expect(pas.state.name.length).toBeGreaterThan(0);
    expect(typeof pas.state.label).toBe('string');

    expect(Array.isArray(pas.transitions)).toBe(true);
    const ids = new Set<string>();
    for (const t of pas.transitions) {
      expect(typeof t.id).toBe('string');
      expect(t.id.length).toBeGreaterThan(0);
      expect(typeof t.label).toBe('string');
      // Optional: Plone's @workflow names no destination. See
      // tests-adapters/fixtures/plone/README.md.
      if (t.targetState !== undefined) expect(typeof t.targetState).toBe('string');
      // Ids address the entry; a duplicate silently overrides its twin.
      expect(ids.has(t.id)).toBe(false);
      ids.add(t.id);
    }

    for (const flag of ['canEdit', 'canPublish', 'canDelete', 'canShare']) {
      expect(typeof pas.effective[flag]).toBe('boolean');
    }
  });

  it('does not offer a transition it says the user cannot make', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });

    // The suite runs as an administrator, so this is not a vacuous pass: it
    // catches `effective` being derived from the wrong place — hardcoded, or
    // read from a response key that does not exist — in either direction. A
    // false canPublish beside a Publish transition disables the button the
    // menu is offering; a true one puts a button in front of a Contributor
    // that the CMS then refuses.
    const publishes = pas.transitions.filter((t: any) =>
      ['published', 'public'].includes(t.targetState),
    );
    if (publishes.length) expect(pas.effective.canPublish).toBe(true);
  });

  it('offers a transition that actually moves the document', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const before: any = await target.adapter.dispatch('state.get', { path: PATH });
    const move = before.transitions[0];
    // A document with nowhere to go is a legitimate state, but not for the
    // seed's /about — if this is empty the adapter is not reading permissions.
    expect(move).toBeDefined();

    await target.adapter.dispatch('state.transition', {
      path: PATH,
      id: move.id,
    });

    const after: any = await target.adapter.dispatch('state.get', { path: PATH });
    if (move.targetState !== undefined) {
      expect(after.state.name).toBe(move.targetState);
    } else {
      // Still must MOVE. An adapter that cannot name the destination is not
      // excused from reaching one.
      expect(after.state.name).not.toBe(before.state.name);
    }
  });

  it('rejects cleanly where the capability is absent', async (ctx) => {
    if (advertises('state')) ctx.skip();
    await expect(
      target.adapter.dispatch('state.get', { path: PATH }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });
});

describe('state.getForms', () => {
  it('answers for every transition state.get offered', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });

    for (const t of pas.transitions) {
      // A transition the menu can show but not open is a dead entry.
      expect(forms[t.id]).toBeDefined();
    }
  });

  it('returns a renderable schema and its current values', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });

    for (const [id, form] of Object.entries<any>(forms)) {
      expect(Array.isArray(form.schema.fieldsets), `${id} fieldsets`).toBe(true);
      expect(typeof form.schema.properties, `${id} properties`).toBe('object');
      expect(Array.isArray(form.schema.required), `${id} required`).toBe(true);
      expect(typeof form.data, `${id} data`).toBe('object');

      // Every fieldset's fields must exist as properties, or the renderer
      // draws a legend over nothing.
      for (const fieldset of form.schema.fieldsets) {
        for (const field of fieldset.fields) {
          expect(form.schema.properties[field], `${id}.${field}`).toBeDefined();
        }
      }

      // Values the schema cannot describe cannot be rendered or sent back.
      for (const key of Object.keys(form.data)) {
        expect(form.schema.properties[key], `${id} data key ${key}`).toBeDefined();
      }
    }
  });

  it('asks who has access with every change of state, where grants exist', async (ctx) => {
    if (!advertises('state') || !advertises('per-content-permissions')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });
    if (!pas.effective.canShare) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });
    const people = (id: string) =>
      Object.values<any>(forms[id].schema.properties).filter(
        (field) => field.vocabulary === 'principals',
      ).length;
    // Making a copy is not a change to who can see this page.
    for (const { id, relocates } of pas.transitions) {
      if (!relocates) expect(people(id), id).toBeGreaterThan(0);
    }
  });

  it('marks the address as one page\'s own', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });
    // The admin puts the forms of several pages together. Offered there, the
    // address would be given to all of them.
    const own = PATH.split('/').pop();
    for (const [id, form] of Object.entries<any>(forms)) {
      for (const [name, value] of Object.entries<any>(form.data)) {
        if (value !== own && value !== PATH) continue;
        expect(form.schema.properties[name].onePage, `${id}.${name}`).toBe(true);
      }
    }
  });

  it('puts principal fields in the stay-here form exactly where grants exist', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });

    // The stay-here entry is not a sharing entry. It is for the state the
    // document is already in, so any CMS with something changeable in place
    // may offer one — Drupal has an address to edit and no per-document grants
    // at all. What is gated is the PEOPLE half.
    const update = forms.update;
    if (!update) ctx.skip();

    const principalFields = Object.entries<any>(update.schema.properties).filter(
      ([, p]) => p.vocabulary === 'principals',
    );

    if (!advertises('per-content-permissions') || !pas.effective.canShare) {
      // Not a shortcoming to paper over: a CMS whose permissions are site-wide
      // has nothing to put here, and an empty people list would read as
      // "nobody has access" rather than "not answered here".
      expect(principalFields).toEqual([]);
      return;
    }

    // One field per role, not a permission matrix.
    expect(principalFields.length).toBeGreaterThan(0);
    for (const [name, prop] of principalFields) {
      expect(typeof prop.title, `${name}.title`).toBe('string');
      // The description is what makes a role name mean something — "will be
      // able to update when published" — and no CMS volunteers it.
      expect(typeof prop.description, `${name}.description`).toBe('string');
      expect(prop.description.length).toBeGreaterThan(0);
    }
  });

  it('rejects cleanly where the capability is absent', async (ctx) => {
    if (advertises('state')) ctx.skip();
    await expect(
      target.adapter.dispatch('state.getForms', { path: PATH }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });
});

/**
 * Taking a transition, carrying its form's answers.
 *
 * This has to work with no content edit involved. The state menu is in view
 * mode as well as edit mode, so publishing must not require going through a
 * save — `state.transition` is the standalone carrier, and `content.update`
 * the one used when there IS a body to save at the same time.
 */
describe('state.transition with data', () => {
  it('accepts the values its own form asked for', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', {
      path: PATH,
    });
    const [id, form] =
      Object.entries<any>(forms).find(
        ([, f]) => Object.keys(f.schema.properties).length > 0,
      ) ?? [];
    if (!id) return; // nothing this CMS asks for; covered by the plain case

    await target.adapter.dispatch('state.transition', {
      path: PATH,
      id,
      data: form.data,
    });

    const after: any = await target.adapter.dispatch('state.get', { path: PATH });
    expect(typeof after.state.name).toBe('string');
  });

  it('a transition that relocates the session says where, and it resolves', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });
    const move = pas.transitions.find((t: any) => t.relocates);
    if (!move) ctx.skip(); // this CMS has nothing that moves you

    const result: any = await target.adapter.dispatch('state.transition', {
      path: PATH,
      id: move.id,
    });

    // Declaring `relocates` and then not saying where would leave the editor
    // looking at the version they did not choose to work on.
    expect(result?.redirect).toBeTruthy();
    expect(result.redirect).not.toBe(PATH);
    // And it has to be somewhere that exists.
    await target.adapter.dispatch('content.get', { path: result.redirect });
  });

  /**
   * And so does the one waiting at the other end.
   *
   * The test above takes the FIRST relocating transition it is offered, which
   * on Plone is checkout — the one that works. The transitions that end a
   * draft, checkin and cancel-checkout, are only ever offered ON the copy, so
   * nothing here had ever dispatched one: the adapter read the baseline off
   * the reply to its own PATCH or DELETE, and plone.restapi answers both with
   * 204 and no body. `redirect` came back null, and the editor was left
   * looking at a path that no longer existed.
   *
   * A second hop is the general form of that: wherever a relocation puts you,
   * the relocation offered there has to say where it goes too. A CMS with a
   * one-way move skips at the second hop rather than failing.
   */
  it('and so does the relocation waiting where it sent you', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const here: any = await target.adapter.dispatch('state.get', { path: PATH });
    const out = here.transitions.find((t: any) => t.relocates);
    if (!out) ctx.skip();

    const first: any = await target.adapter.dispatch('state.transition', {
      path: PATH,
      id: out.id,
    });
    expect(first?.redirect).toBeTruthy();

    const there: any = await target.adapter.dispatch('state.get', {
      path: first.redirect,
    });
    const back = there.transitions.find((t: any) => t.relocates);
    if (!back) ctx.skip(); // nothing offers to move you on from here

    const second: any = await target.adapter.dispatch('state.transition', {
      path: first.redirect,
      id: back.id,
    });

    expect(
      second?.redirect,
      `'${back.id}' declares relocates and said nowhere`,
    ).toBeTruthy();
    expect(second.redirect).not.toBe(first.redirect);
    await target.adapter.dispatch('content.get', { path: second.redirect });
  });

  it('refuses a field its form did not declare', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });
    const move = pas.transitions[0];
    if (!move) ctx.skip();

    // Silently dropping it is the failure mode worth preventing: the dialog
    // would report success for a setting that never took, and nobody finds
    // out until the wrong audience sees the document.
    await expect(
      target.adapter.dispatch('state.transition', {
        path: PATH,
        id: move.id,
        data: { notAFieldAnyoneDeclared: 'x' },
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('refuses a transition the document does not offer', async (ctx) => {
    // Gated like every other test in this describe. Without it, a CMS with no
    // workflow fails here for not implementing state.transition, which is the
    // one thing it already said about itself.
    if (!advertises('state')) ctx.skip();

    // WordPress took a missing id as status undefined, ignored it with a 200,
    // and reported the transition done: an import left every page a draft
    // while saying it had published them.
    await expect(
      target.adapter.dispatch('state.transition', { path: PATH, id: 'no-such-transition' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

/**
 * A page's terms, asked with its state: a field over a vocabulary, which the
 * admin searches as the editor types. `choices` names only those it has.
 */
describe('terms in the state forms', () => {
  const field = () => target.termField as string;
  const update = async (): Promise<any> =>
    ((await target.adapter.dispatch('state.getForms', { path: PATH })) as any)
      .update;
  const give = (tokens: string[], id = 'update') =>
    target.adapter.dispatch('state.transition', {
      path: PATH,
      id,
      data: { [field()]: tokens },
    });
  const find = async (title: string) =>
    (
      (await target.adapter.dispatch('vocabulary.get', {
        name: target.vocabularies.categories,
        title,
      })) as any
    ).items[0];

  it('adds and takes away terms, naming those the page has', async (ctx) => {
    if (!target.termField) ctx.skip();
    const before: any = await target.adapter.dispatch('state.get', { path: PATH });
    const form = await update();
    expect(form.schema.properties[field()]).toMatchObject({
      type: 'array',
      vocabulary: target.vocabularies.categories,
      choices: [],
    });
    expect(form.data[field()]).toEqual([]);

    const [one, two] = [await find('Category 7'), await find('Category 8')];
    await give([one.token, two.token]);
    const both = await update();
    expect([...both.data[field()]].sort()).toEqual([one.token, two.token].sort());
    expect(Object.fromEntries(both.schema.properties[field()].choices)).toEqual({
      [one.token]: one.title,
      [two.token]: two.title,
    });

    await give([two.token]);
    expect((await update()).data[field()]).toEqual([two.token]);
    await give([]);
    expect((await update()).data[field()]).toEqual([]);

    const after: any = await target.adapter.dispatch('state.get', { path: PATH });
    expect(after.state.name).toBe(before.state.name);
  });

  it('sets them with a change of state', async (ctx) => {
    if (!target.termField) ctx.skip();
    const path = '/news/draft-post';
    const term = await find('Category 7');
    await target.adapter.dispatch('state.transition', {
      path,
      id: 'publish',
      data: { [field()]: [term.token] },
    });
    const state: any = await target.adapter.dispatch('state.get', { path });
    expect(state.state.name).toBe('published');
    const forms: any = await target.adapter.dispatch('state.getForms', { path });
    expect(forms.update.data[field()]).toEqual([term.token]);
  });
});

/**
 * A save that changes the state too.
 *
 * Publishing while the form holds unsaved edits must publish THOSE edits, so
 * the two travel as one request and the adapter decides how: in one write where
 * its CMS can, and otherwise in whichever order keeps the promise.
 */
describe('content.update with a transition', () => {
  const titleAt = async (path: string) =>
    (await target.adapter.dispatch('content.get', { path }) as any).title;
  const stateAt = async (path: string) =>
    (await target.adapter.dispatch('state.get', { path }) as any).state.name;
  const offered = async () =>
    ((await target.adapter.dispatch('state.get', { path: PATH })) as any)
      .transitions;

  it('saves the edits and changes the state', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const before = await stateAt(PATH);
    const move = (await offered()).find((t: any) => !t.relocates);
    if (!move) ctx.skip();

    await target.adapter.dispatch('content.update', {
      path: PATH,
      data: { title: 'Saved with its state' },
      transition: { id: move.id },
    });

    expect(await titleAt(PATH)).toBe('Saved with its state');
    expect(await stateAt(PATH)).not.toBe(before);
  });

  it('keeps the state, when that is what was chosen', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const forms: any = await target.adapter.dispatch('state.getForms', { path: PATH });
    if (!forms.update) ctx.skip(); // nothing to ask, so a plain save does it
    const before = await stateAt(PATH);

    await target.adapter.dispatch('content.update', {
      path: PATH,
      data: { title: 'Saved as it was' },
      transition: { id: 'update', data: {} },
    });

    expect(await titleAt(PATH)).toBe('Saved as it was');
    expect(await stateAt(PATH)).toBe(before);
  });

  it('sends the edits to the copy it makes, and leaves the page alone', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const copy = (await offered()).find((t: any) => t.edits === 'copied');
    if (!copy) ctx.skip(); // this CMS keeps no copy beside the live page
    const before = await titleAt(PATH);

    const result: any = await target.adapter.dispatch('content.update', {
      path: PATH,
      data: { title: 'Only in the copy' },
      transition: { id: copy.id },
    });

    expect(await titleAt(result.redirect)).toBe('Only in the copy');
    expect(await titleAt(PATH)).toBe(before);
  });

  it('saves nothing when the state change is not one it can make', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const before = await titleAt(PATH);
    const move = (await offered())[0];

    for (const transition of [
      { id: 'no-such-transition' },
      ...(move ? [{ id: move.id, data: { notAFieldAnyoneDeclared: 'x' } }] : []),
    ]) {
      await expect(
        target.adapter.dispatch('content.update', {
          path: PATH,
          data: { title: 'Should not be saved' },
          transition,
        }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(await titleAt(PATH)).toBe(before);
  });
});

/**
 * Screens the CMS answers for itself.
 *
 * Volto has its own Profile and Site Setup. Against a CMS that is not Plone
 * they would call endpoints that do not exist, so an adapter may declare an
 * action that answers one of those screens instead, marked with `panel`.
 *
 * The mark is what the toolbar looks for, and it is only useful if it is
 * honest: a panel with no destination is a dead link where a working screen
 * used to be, and two actions claiming the same panel means the toolbar picks
 * by position — the coin flip the mark exists to avoid.
 */
describe('native screens', () => {
  const PANELS = ['profile', 'site-setup'];

  it('marks at most one action per screen, and each has somewhere to go', async (ctx) => {
    if (!advertises('state')) ctx.skip();
    const pas: any = await target.adapter.dispatch('state.get', { path: PATH });
    const declared = (pas.actions ?? []).filter((a: any) => a.panel);

    for (const action of declared) {
      expect(
        PANELS,
        `${action.id} claims an unknown screen '${action.panel}'`,
      ).toContain(action.panel);
      expect(
        typeof action.url === 'string' && action.url.length > 0,
        `${action.id} claims '${action.panel}' with no url`,
      ).toBe(true);
    }

    const claimed = declared.map((a: any) => a.panel);
    expect(
      claimed.length,
      `two actions claim the same screen: ${claimed.join(', ')}`,
    ).toBe(new Set(claimed).size);
  });
});
