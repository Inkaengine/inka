import { describe, test, expect } from 'vitest';
import {
  assignTemplate,
  clearTemplate,
  instanceOf,
  isFixed,
  isReadOnly,
  isTemplateMember,
  slotOf,
  templateIdOf,
  templateOf,
  withTemplate,
  withoutTemplate,
  MEMBERSHIP_KEYS,
  templateRefMatcher,
  migrateTemplateMembership,
  withDerivedMembership,
  withFlatMembership,
} from './templateMembership.js';

// Only the interface: these hold whatever shape a block keeps membership in.
const MEMBERSHIP = {
  id: '/templates/hero',
  instance: 'i1',
  slot: 'default',
  fixed: true,
  readOnly: true,
};

describe('template membership', () => {
  test('what is set is read back', () => {
    const block = assignTemplate({ '@type': 'slate' }, MEMBERSHIP);
    expect(templateIdOf(block)).toBe('/templates/hero');
    expect(instanceOf(block)).toBe('i1');
    expect(slotOf(block)).toBe('default');
    expect(isFixed(block)).toBe(true);
    expect(isReadOnly(block)).toBe(true);
    expect(templateOf(block)).toEqual(MEMBERSHIP);
    expect(isTemplateMember(block)).toBe(true);
  });

  test("a block's own fields are left alone", () => {
    const block = withTemplate({ '@type': 'slate', value: [1] }, MEMBERSHIP);
    expect(block['@type']).toBe('slate');
    expect(block.value).toEqual([1]);
    expect(withoutTemplate(block)).toEqual({ '@type': 'slate', value: [1] });
  });

  test('a block outside any template has none', () => {
    const block = { '@type': 'slate' };
    expect(templateOf(block)).toBeNull();
    expect(isTemplateMember(block)).toBe(false);
    expect(isFixed(block)).toBe(false);
    expect(isReadOnly(block)).toBe(false);
    expect(templateIdOf(undefined)).toBeUndefined();
  });

  test("a template's definition names no template: its slot is enough", () => {
    const block = withTemplate({}, { slot: 'header', fixed: true });
    expect(templateIdOf(block)).toBeUndefined();
    expect(isTemplateMember(block)).toBe(true);
    expect(templateOf(block)).toEqual({ slot: 'header', fixed: true });
  });

  test('undefined removes a field; clearing removes them all', () => {
    const block = withTemplate({}, MEMBERSHIP);
    assignTemplate(block, { readOnly: undefined, fixed: undefined });
    expect(templateOf(block)).toEqual({ id: '/templates/hero', instance: 'i1', slot: 'default' });
    clearTemplate(block);
    expect(templateOf(block)).toBeNull();
    expect(block).toEqual({});
  });

  test('withTemplate copies; assignTemplate changes the block', () => {
    const block = {};
    const copy = withTemplate(block, { slot: 'a' });
    expect(slotOf(block)).toBeUndefined();
    expect(slotOf(copy)).toBe('a');
    expect(assignTemplate(block, { slot: 'b' })).toBe(block);
    expect(slotOf(block)).toBe('b');
  });

  test('a name that is not membership is refused', () => {
    expect(() => assignTemplate({}, { slotId: 'a' })).toThrow(/slotId/);
  });
});

test('the membership keys hold all of it', () => {
  const block = withTemplate({ '@type': 'slate', value: 1 }, MEMBERSHIP);
  const content = Object.fromEntries(
    Object.entries(block).filter(([key]) => !MEMBERSHIP_KEYS.includes(key)),
  );
  expect(content).toEqual({ '@type': 'slate', value: 1 });
});

describe('templateRefMatcher', () => {
  const page = { '@id': 'http://site/templates/hero', UID: 'abc' };
  const isOwn = templateRefMatcher(page);

  test('a reference to the page by path, URL or uid is its own', () => {
    expect(isOwn('/templates/hero')).toBe(true);
    expect(isOwn('http://other/templates/hero')).toBe(true);
    expect(isOwn('resolveuid/abc')).toBe(true);
  });

  test('anything else is not', () => {
    expect(isOwn('/templates/other')).toBe(false);
    expect(isOwn(undefined)).toBe(false);
    expect(isOwn(42)).toBe(false);
    expect(templateRefMatcher({})('/templates/hero')).toBe(false);
  });
});

describe('where membership is stored (#895)', () => {
  test('in one @template object: its @id is a link plone.restapi resolves', () => {
    const block = withTemplate({ '@type': 'slate' }, MEMBERSHIP);
    expect(block).toEqual({
      '@type': 'slate',
      '@template': {
        '@id': '/templates/hero',
        instance: 'i1',
        slot: 'default',
        fixed: true,
        readOnly: true,
      },
    });
  });

  test('fixed and readOnly are kept as written, false included', () => {
    const block = withTemplate({}, { slot: 'a', fixed: false, readOnly: false });
    expect(block['@template']).toEqual({ slot: 'a', fixed: false, readOnly: false });
  });

  test('a block left with no membership has no @template', () => {
    const block = withTemplate({}, { slot: 'a' });
    assignTemplate(block, { slot: undefined });
    expect(block).toEqual({});
  });

  test('a display lock (not a template) still reads as read-only', () => {
    expect(isReadOnly({ '@type': 'slate', readOnly: true })).toBe(true);
    expect(templateOf({ '@type': 'slate', readOnly: true })).toBeNull();
  });
});

describe('migrateTemplateMembership', () => {
  test('moves the old fields into @template, at any depth', () => {
    const page = {
      blocks: {
        a: {
          '@type': 'section',
          templateId: '/t',
          templateInstanceId: 'i',
          slotId: 's',
          fixed: false,
          readOnly: false,
          blocks: { b: { '@type': 'slate', slotId: 's2', fixed: true } },
        },
      },
    };
    expect(migrateTemplateMembership(page)).toBe(2);
    expect(page.blocks.a['@template']).toEqual({
      '@id': '/t',
      instance: 'i',
      slot: 's',
      fixed: false,
      readOnly: false,
    });
    expect(page.blocks.a.blocks.b).toEqual({
      '@type': 'slate',
      '@template': { slot: 's2', fixed: true },
    });
  });

  test("leaves fixed elsewhere alone: a table's, a display lock", () => {
    const block = { '@type': 'slateTable', table: { fixed: true, rows: [] }, readOnly: true };
    expect(migrateTemplateMembership(block)).toBe(0);
    expect(block).toEqual({ '@type': 'slateTable', table: { fixed: true, rows: [] }, readOnly: true });
  });

  test('refuses a block with both shapes', () => {
    expect(() => migrateTemplateMembership({ slotId: 'a', '@template': { slot: 'a' } })).toThrow(/both/);
  });
});

describe('withDerivedMembership', () => {
  test('takes the derived template, instance and slot; keeps its own fixed', () => {
    const block = withTemplate({}, { id: '/old', slot: 'x', fixed: false });
    const out = withDerivedMembership(block, { id: '/t', instance: 'i', slot: 's', fixed: true, readOnly: true });
    expect(templateOf(out)).toEqual({ id: '/t', instance: 'i', slot: 's', fixed: false, readOnly: true });
  });

  test('outside a template: no template, instance or slot', () => {
    const block = withTemplate({ '@type': 'slate' }, { id: '/t', instance: 'i', slot: 's' });
    expect(withDerivedMembership(block, null)).toEqual({ '@type': 'slate' });
  });

  test('the same block when nothing changes', () => {
    const block = { '@type': 'slate' };
    expect(withDerivedMembership(block, null)).toBe(block);
  });
});

describe('the template a block names, as a path', () => {
  test('plone.restapi serves @id as a URL: the path is what is compared', () => {
    const block = { '@template': { '@id': 'https://site.example/en/templates/hero', slot: 'a' } };
    expect(templateIdOf(block)).toBe('/en/templates/hero');
  });

  test('a path, or an unresolved resolveuid, is as stored', () => {
    expect(templateIdOf({ '@template': { '@id': '/templates/hero' } })).toBe('/templates/hero');
    expect(templateIdOf({ '@template': { '@id': 'resolveuid/abc' } })).toBe('resolveuid/abc');
  });
});

describe('withFlatMembership', () => {
  test('spells each @template as the five fields, the reverse of the migration', () => {
    const stored = {
      blocks: {
        a: { '@type': 'slate', '@template': { '@id': '/t', instance: 'i', slot: 's', fixed: false, readOnly: true } },
        b: { '@type': 'slateTable', table: { fixed: true } },
      },
    };
    const flat = withFlatMembership(stored);
    expect(flat.blocks.a).toEqual({ '@type': 'slate', templateId: '/t', templateInstanceId: 'i', slotId: 's', fixed: false, readOnly: true });
    expect(flat.blocks.b).toEqual({ '@type': 'slateTable', table: { fixed: true } });
    expect(stored.blocks.a['@template'].slot).toBe('s'); // a copy
    const back = structuredClone(flat);
    migrateTemplateMembership(back);
    expect(back).toEqual(stored);
  });
});

test('the migration and its reverse keep where membership sits among the keys', () => {
  const block = { dateField: 'effective', slotId: 'date', showTime: false };
  migrateTemplateMembership(block);
  expect(Object.keys(block)).toEqual(['dateField', '@template', 'showTime']);
  expect(Object.keys(withFlatMembership(block))).toEqual(['dateField', 'slotId', 'showTime']);
});
