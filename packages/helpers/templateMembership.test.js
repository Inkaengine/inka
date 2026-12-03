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
