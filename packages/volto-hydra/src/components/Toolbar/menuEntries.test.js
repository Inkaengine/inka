import { describe, it, expect } from 'vitest';
import { drawable, menuEntriesFrom } from './menuEntries';

const forms = {
  publish: {
    schema: { fieldsets: [], properties: { comment: {} }, required: [] },
    data: {},
  },
  retract: {
    schema: { fieldsets: [], properties: {}, required: [] },
    data: {},
  },
  update: {
    schema: {
      fieldsets: [],
      properties: { Reader: { vocabulary: 'principals' } },
      required: [],
    },
    data: { Reader: ['alice'] },
  },
};

describe('menuEntriesFrom', () => {
  it('lists a transition per available move, with its form attached', () => {
    const entries = menuEntriesFrom(
      {
        state: { name: 'private' },
        transitions: [{ id: 'publish', label: 'Publish' }],
      },
      forms,
    );
    expect(entries.map((e) => e.id)).toEqual(['update', 'publish']);
    expect(entries[1].schema.properties.comment).toBeDefined();
  });

  it('drops a transition that leads where we already are', () => {
    // The design's rule: choosing the current state does nothing, so offering
    // it invites a click that cannot have an effect.
    const entries = menuEntriesFrom(
      {
        state: { name: 'published' },
        transitions: [
          { id: 'publish', label: 'Publish', targetState: 'published' },
          { id: 'retract', label: 'Retract', targetState: 'private' },
        ],
      },
      forms,
    );
    expect(entries.map((e) => e.id)).toEqual(['update', 'retract']);
  });

  it('keeps a transition that cannot say where it leads', () => {
    // Plone names no destination. Dropping those would empty its menu.
    const entries = menuEntriesFrom(
      {
        state: { name: 'private' },
        transitions: [{ id: 'publish', label: 'Publish' }],
      },
      forms,
    );
    expect(entries.map((e) => e.id)).toContain('publish');
  });

  it('offers the stay-here entry separately, and only when the CMS has it', () => {
    const withUpdate = menuEntriesFrom(
      { state: { name: 'x', label: 'Published' }, transitions: [] },
      forms,
    );
    expect(withUpdate.map((e) => e.kind)).toEqual(['update']);
    // Named for the state it keeps you in, so it reads as "change something
    // else" rather than as a transition that does nothing.
    expect(withUpdate[0].label).toContain('Published');

    const without = menuEntriesFrom(
      { state: { name: 'x' }, transitions: [] },
      { publish: forms.publish },
    );
    expect(without).toEqual([]);
  });

  it('says which entries will ask something before they fire', () => {
    // Drives the dialog: an entry with nothing to ask is a sentence and a
    // confirm, not an empty form.
    const entries = menuEntriesFrom(
      {
        state: { name: 'private' },
        transitions: [
          { id: 'publish', label: 'Publish' },
          { id: 'retract', label: 'Retract' },
        ],
      },
      forms,
    );
    expect(entries.find((e) => e.id === 'publish').asks).toBe(true);
    expect(entries.find((e) => e.id === 'retract').asks).toBe(false);
  });

  it('carries whether committing will move the editor elsewhere', () => {
    // Checking out a copy puts the draft at another path. The dialog has to say
    // so before it happens rather than leave it to be discovered.
    const entries = menuEntriesFrom(
      {
        state: { name: 'published' },
        transitions: [
          { id: 'checkout', label: 'Work on a draft copy', relocates: true },
          { id: 'retract', label: 'Retract' },
        ],
      },
      forms,
    );
    expect(entries.find((e) => e.id === 'checkout').relocates).toBe(true);
    expect(entries.find((e) => e.id === 'retract').relocates).toBe(false);
  });

  it('does not offer staying put where that would change nothing', () => {
    // Several pages with no field in common have an `update` form with nothing
    // in it. While editing it still saves.
    const pas = {
      state: { name: 'published', label: 'Published' },
      transitions: [{ id: 'retract', label: 'Retract' }],
    };
    const empty = {
      ...forms,
      update: { schema: { fieldsets: [], properties: {}, required: [] }, data: {} },
    };
    const ids = (options) =>
      menuEntriesFrom(pas, empty, options).map((e) => e.id);
    expect(ids({ many: true })).toEqual(['retract']);
    expect(ids({ saving: true })).toEqual(['update', 'retract']);
  });

  it('survives a transition the adapter offered no form for', () => {
    const entries = menuEntriesFrom(
      {
        state: { name: 'private' },
        transitions: [{ id: 'mystery', label: 'Mystery' }],
      },
      forms,
    );
    expect(entries.find((e) => e.id === 'mystery').asks).toBe(false);
  });
});

describe('drawable', () => {
  const sharing = {
    schema: {
      fieldsets: [
        { id: 'default', title: 'Default', fields: ['Editor', 'Reader', 'id'] },
      ],
      properties: {
        Editor: {
          title: 'Can edit',
          vocabulary: 'principals',
          choices: [['staff', 'All staff']],
        },
        Reader: {
          title: 'Can view',
          vocabulary: 'principals',
          choices: [['staff', 'All staff']],
        },
        id: { title: 'Short name' },
      },
      required: [],
    },
    data: { Editor: [], Reader: ['staff'], id: 'news' },
  };

  it('draws a field per role as one field about people', () => {
    const { schema, data } = drawable(sharing, '/news');
    expect(schema.fieldsets[0].fields).toEqual(['principals', 'id']);
    expect(schema.properties.principals).toMatchObject({
      widget: 'principals',
      path: '/news',
      roles: [
        { id: 'Editor', title: 'Can edit' },
        { id: 'Reader', title: 'Can view' },
      ],
      choices: [['staff', 'All staff']],
    });
    expect(data).toEqual({
      id: 'news',
      principals: { Editor: [], Reader: ['staff'] },
    });
  });

  it('gives a change back in the fields the adapter asked for', () => {
    const { changed } = drawable(sharing, '/news');
    expect(changed('principals', { Editor: ['staff'], Reader: [] })).toEqual({
      Editor: ['staff'],
      Reader: [],
    });
    expect(changed('id', 'latest')).toEqual({ id: 'latest' });
  });

  it('searches a vocabulary the adapter names, and leaves Plone its own', () => {
    const properties = {
      topics: { title: 'Topics', type: 'array', vocabulary: 'tags', choices: [['3', 'Roads']] },
      subjects: { type: 'array', vocabulary: { '@id': 'plone.app.vocabularies.Keywords' } },
    };
    const form = { schema: { fieldsets: [], properties, required: [] }, data: { topics: ['3'] } };
    const { schema, data, changed } = drawable(form, '/news');
    expect(schema.properties.topics).toEqual({ ...properties.topics, widget: 'terms' });
    expect(schema.properties.subjects).toBe(properties.subjects);
    expect(data).toEqual({ topics: ['3'] });
    expect(changed('topics', [])).toEqual({ topics: [] });
  });

  it('leaves a form with no people in it as the adapter wrote it', () => {
    const { schema, data, changed } = drawable(forms.publish, '/news');
    expect(schema).toBe(forms.publish.schema);
    expect(data).toBe(forms.publish.data);
    expect(changed('comment', 'x')).toEqual({ comment: 'x' });
  });
});

describe('entries that save the edits', () => {
  const pas = {
    state: { name: 'published', label: 'Published' },
    transitions: [
      { id: 'checkout', label: 'Work on a draft copy', edits: 'copied' },
      { id: 'cancel-checkout', label: 'Discard the draft', edits: 'discarded' },
    ],
  };
  const ids = (options) => menuEntriesFrom(pas, {}, options).map(({ id }) => id);

  it('leave out what would throw the edits away', () => {
    expect(ids({ saving: true })).toEqual(['update', 'checkout']);
    expect(ids()).toEqual(['checkout', 'cancel-checkout']);
  });

  it('can always leave the state alone, and only save where nothing is asked', () => {
    const [keep] = menuEntriesFrom(pas, {}, { saving: true });
    expect(keep).toMatchObject({ label: 'Keep it Published', onlySaves: true });
    expect(menuEntriesFrom(pas, forms, { saving: true })[0].onlySaves).toBe(false);
  });

  it('say which one puts them in a copy', () => {
    expect(menuEntriesFrom(pas, {})[0].copies).toBe(true);
  });
});
