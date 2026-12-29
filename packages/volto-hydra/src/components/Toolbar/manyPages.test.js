import { describe, expect, it } from 'vitest';
import { commonForms, commonState, dataFor } from './manyPages';

const page = (name, ...transitions) => ({
  state: { name, label: name },
  transitions,
});
const PUBLISH = { id: 'publish', label: 'Publish', targetState: 'published' };
const DRAFT = { id: 'draft', label: 'Draft', targetState: 'draft' };
const ids = (pas) => pas.transitions.map(({ id }) => id);

describe('the state of several pages', () => {
  it('is theirs where they share it', () => {
    const { state } = commonState([page('draft', PUBLISH), page('draft', PUBLISH)]);
    expect(state.label).toBe('draft');
  });

  it('offers what each page offers, or is already at', () => {
    const pas = commonState([page('draft', PUBLISH), page('published', DRAFT)]);
    expect(pas.state).toEqual({ name: undefined, label: 'Different states' });
    expect(ids(pas)).toEqual(['publish', 'draft']);
  });

  it('leaves out what one of them cannot do', () => {
    // Plone's transitions name no destination, so there is no telling.
    const retract = { id: 'retract', label: 'Retract' };
    expect(ids(commonState([page('a', retract), page('b')]))).toEqual([]);
    // The same id in another workflow may be another thing.
    const other = { id: 'retract', label: 'Withdraw' };
    expect(ids(commonState([page('a', retract), page('b', other)]))).toEqual([]);
  });

  it('leaves out what takes the editor somewhere else', () => {
    const checkout = { id: 'checkout', label: 'Copy', relocates: true };
    expect(ids(commonState([page('a', checkout), page('a', checkout)]))).toEqual([]);
    expect(ids(commonState([page('a', checkout)]))).toEqual(['checkout']);
  });
});

const form = (data, only = {}) => ({
  schema: {
    fieldsets: [{ id: 'default', title: 'Default', fields: Object.keys(data) }],
    properties: Object.fromEntries(
      Object.keys(data).map((name) => [name, { title: name, ...only[name] }]),
    ),
    required: [],
  },
  data,
});

describe('the form of several pages', () => {
  it('has the fields they all take, without those for one page', () => {
    const address = { id: { onePage: true } };
    const { update } = commonForms([
      { update: form({ id: 'a', expires: null, tags: ['x', 'y'], comment: '' }, address) },
      { update: form({ id: 'b', expires: 'today', tags: ['y', 'z'] }, address) },
    ]);
    expect(update.schema.fieldsets[0].fields).toEqual(['expires', 'tags']);
    expect(Object.keys(update.schema.properties)).toEqual(['expires', 'tags']);
    // Unlike values are nobody's: shown empty, and sent only if changed.
    expect(update.data).toEqual({ tags: ['y'] });
  });

  it('asks nothing of pages that stay as they are when nothing is common', () => {
    const address = { id: { onePage: true } };
    expect(commonForms([
      { update: form({ id: 'a' }, address) },
      { update: form({ id: 'b' }, address) },
    ])).toEqual({});
  });

  it("is one page's own when there is one", () => {
    const forms = { update: form({ id: 'a' }, { id: { onePage: true } }) };
    expect(commonForms([forms])).toBe(forms);
  });
});

it('adds to and takes from each list, leaving what else a page has', () => {
  const own = form({ tags: ['x', 'y'], expires: null });
  expect(
    dataFor(own, { tags: ['y'] }, { tags: ['new'], expires: 'today' }),
  ).toEqual({ tags: ['x', 'new'], expires: 'today' });
});
