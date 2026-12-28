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

describe('types.list', () => {
  it('includes the types the seed content uses', async () => {
    const res: any = await target.adapter.dispatch('types.list', {});
    const ids = res.items.map((t: any) => t.id);
    expect(ids).toContain(target.types.page);
  });

  it('gives every type an id and a title', async () => {
    const res: any = await target.adapter.dispatch('types.list', {});
    expect(res.items.length).toBeGreaterThan(0);
    for (const t of res.items) {
      expect(typeof t.id).toBe('string');
      expect(typeof t.title).toBe('string');
    }
  });
});

describe('types.getSchema', () => {
  /**
   * Whatever the admin offers in "add", adding it must work HERE.
   *
   * types.list is asked per context — Volto requests /news/@types to mean
   * "what can be created in this folder" — and the WordPress adapter answered
   * with every registered type, `post` first. A post is non-hierarchical, so
   * creating one "inside" /news produced a document that simply was not there,
   * and the journey's add step hung waiting for a URL that never came.
   *
   * Creating the FIRST addable type is exactly what the admin's add menu does,
   * which is why this catches what listing-shape assertions did not.
   */
  it('only advertises types that can be created in that context', async () => {
    const res: any = await target.adapter.dispatch('types.list', {
      path: '/news',
    });
    const addable = res.items.filter((t: any) => t.addable !== false);
    expect(addable.length).toBeGreaterThan(0);

    const created: any = await target.adapter.dispatch('content.create', {
      parentPath: '/news',
      data: { type: addable[0].id, title: 'Addable probe' },
    });
    expect(created.path.startsWith('/news/')).toBe(true);
    // As the type asked for: the admin waits for one, and would wait for ever.
    expect(created.type).toBe(addable[0].id);
  });

  /**
   * A type it lists is a type it can describe.
   *
   * Sibling of the rule above, and the half that was missing: that one creates
   * the FIRST addable type, so a target listing several types only ever had
   * one of them probed. The mock Drupal advertised `page` and `article` from
   * /jsonapi/node_type/node_type while serving field config for `page` alone,
   * so `types.getSchema('article')` threw NOT_FOUND. Nothing here noticed,
   * because `page` is listed first and `page` works.
   *
   * What noticed was the admin, which asks for the schema of what it is about
   * to offer: six journey specs failed with `No such content type: article`,
   * and the visible symptom was `page.waitForURL` timing out 30s later, which
   * names neither the type nor the request.
   *
   * Every advertised type, therefore — not a sample. An addable type whose
   * schema cannot be fetched is an entry in the add menu that cannot be used.
   */
  it('describes every type it advertises', async () => {
    const res: any = await target.adapter.dispatch('types.list', {});
    expect(res.items.length).toBeGreaterThan(0);

    const undescribed: string[] = [];
    for (const type of res.items) {
      // An un-addable type is still a type the admin may have to describe (it
      // reads a schema to render what already exists), so none are skipped.
      try {
        const schema: any = await target.adapter.dispatch('types.getSchema', {
          type: type.id,
        });
        if (!schema?.properties || !schema?.fieldsets) {
          undescribed.push(`${type.id}: answered without a schema`);
        }
      } catch (error: any) {
        undescribed.push(`${type.id}: ${error?.code ?? 'threw'} ${error?.message ?? error}`);
      }
    }
    expect(undescribed).toEqual([]);
  });

  it('returns the canonical Schema shape', async () => {
    const schema: any = await target.adapter.dispatch('types.getSchema', {
      type: target.types.page,
    });
    expect(Array.isArray(schema.fieldsets)).toBe(true);
    expect(typeof schema.properties).toBe('object');
    expect(Array.isArray(schema.required)).toBe(true);
  });

  it('exposes title as a property listed in a fieldset', async () => {
    const schema: any = await target.adapter.dispatch('types.getSchema', {
      type: target.types.page,
    });
    expect(schema.properties.title).toBeDefined();
    const allFields = schema.fieldsets.flatMap((f: any) => f.fields);
    expect(allFields).toContain('title');
  });

  /**
   * A text field must be described as text, not as the CMS's wire shape.
   *
   * WordPress describes editable text as an object with raw/rendered members,
   * and its adapter passed that through untouched. The admin cannot read it,
   * so it rendered the page TITLE as a file-upload input — the add form served
   * a file picker where the title belonged, and no page could be created. The
   * old assertions passed throughout: title existed and sat in a fieldset.
   * Existing is not the same as being usable.
   *
   * Deliberately narrow. Asserting a whole canonical type vocabulary also
   * fails Plone's 'dict' (which Volto renders natively) and Drupal's
   * 'string_long', and settling what that vocabulary should be is a spec
   * decision, not something to decide inside a test.
   */
  it('describes title as text, not as a CMS wire shape', async () => {
    const schema: any = await target.adapter.dispatch('types.getSchema', {
      type: target.types.page,
    });

    expect(schema.properties.title.type).toBe('string');

    for (const [name, field] of Object.entries<any>(schema.properties)) {
      expect(
        field.type === 'object' && field.properties?.raw !== undefined,
        `field '${name}' is exposed as a raw/rendered object; the admin turns ` +
          `that into a file input rather than a text field`,
      ).toBe(false);
    }
  });

  /**
   * The form shows a field for every name in a fieldset, so what the CMS keeps
   * for itself must not be in one: the lock, the column or markup the blocks
   * are stored in. Blocks and blocks_layout ARE properties (the admin looks for
   * them to edit visually), in the `layout` fieldset, which is where the form
   * knows to take them out.
   */
  it('puts nothing internal on the form', async () => {
    const schema: any = await target.adapter.dispatch('types.getSchema', {
      type: target.types.page,
    });
    const shown = schema.fieldsets
      .filter((f: any) => f.id !== 'layout')
      .flatMap((f: any) => f.fields);
    expect(
      shown.filter((name: string) => /hydra|lock|^content$/i.test(name)),
    ).toEqual([]);
  });

  /**
   * A field on the form is one that saves, and comes back.
   *
   * WordPress offered an excerpt and Drupal a summary that their update never
   * sent: the editor typed into it, the save succeeded, and the words were
   * gone. Every text, number and yes/no field is tried, whichever they are.
   */
  it('saves and reads back every field it offers', async () => {
    const schema: any = await target.adapter.dispatch('types.getSchema', {
      type: target.types.page,
    });
    const probe = (field: any) => {
      if (field.choices || field.vocabulary) return undefined;
      if (field.widget && field.widget !== 'textarea') return undefined;
      return { string: 'Typed by an editor', integer: 7, number: 7, boolean: true }[
        field.type as string
      ];
    };
    const data = Object.fromEntries(
      schema.fieldsets
        .flatMap((f: any) => f.fields)
        .map((name: string) => [name, probe(schema.properties[name])])
        .filter(([name, value]: any) => name !== 'id' && value !== undefined),
    );
    expect(data.title).toBeDefined();

    const path = '/news/first-post';
    await target.adapter.dispatch('content.update', { path, data });
    const doc: any = await target.adapter.dispatch('content.get', { path });
    const saved = { ...doc.fields, title: doc.title };
    expect(
      Object.fromEntries(Object.keys(data).map((name) => [name, saved[name]])),
    ).toEqual(data);
  });

  it('rejects an unknown type with NOT_FOUND', async () => {
    await expect(
      target.adapter.dispatch('types.getSchema', { type: 'NoSuchType' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
