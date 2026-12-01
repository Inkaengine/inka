/**
 * A form question's rules: one list, `rules`, read the same way by the
 * visitor's form, the mock's @submit-form and the backend (the formsupport
 * fork's field.py, whose tests carry these same cases).
 *
 * A rule is an action (`show`, `lock`, `readonly`), the earlier question it
 * reads (`question`, that question's field_id), a `condition` and a `value`. Rules with the same action must all hold.
 */
import { describe, test, expect } from 'vitest';
import { ruleMet, rulesHold } from './questionRules.js';

const rule = (condition, value, extra = {}) => ({ '@id': 'r', action: 'show', question: 'topic', condition, ...(value === undefined ? {} : { value }), ...extra });

describe('a rule', () => {
  test.each([
    ['value_is', 'other', 'other', true],
    ['value_is', 'other', 'news', false],
    ['value_is_not', 'other', 'news', true],
    ['value_is_not', 'other', 'other', false],
    ['filled', undefined, 'anything', true],
    ['filled', undefined, '', false],
    ['filled', undefined, '   ', false],
    ['empty', undefined, '', true],
    ['empty', undefined, 'anything', false],
  ])('%s %s, answered %j: %s', (condition, value, answer, met) => {
    expect(ruleMet(rule(condition, value), { topic: answer })).toBe(met);
  });

  test('an unanswered question has no answer', () => {
    expect(ruleMet(rule('empty'), {})).toBe(true);
    expect(ruleMet(rule('value_is', 'x'), {})).toBe(false);
  });

  test('a list answer gives each of its values', () => {
    expect(ruleMet(rule('value_is', 'other'), { topic: ['news', 'other'] })).toBe(true);
    expect(ruleMet(rule('value_is_not', 'other'), { topic: ['news', 'other'] })).toBe(false);
  });

  test('always holds, with no earlier question', () => {
    expect(ruleMet({ '@id': 'r', action: 'lock', condition: 'always' }, {})).toBe(true);
  });

  test('an unknown condition is an error, not a guess', () => {
    expect(() => ruleMet(rule('resembles', 'x'), { topic: 'x' })).toThrow(/resembles/);
  });
});

describe("a question's rules for one action", () => {
  const show = (condition, question, value) => ({ '@id': question, action: 'show', question, condition, value });

  test('none: no answer either way', () => {
    expect(rulesHold([], 'show', {})).toBe(null);
    expect(rulesHold([{ '@id': 'l', action: 'lock', condition: 'always' }], 'show', {})).toBe(null);
  });

  test('all of them must hold', () => {
    const rules = [show('value_is', 'topic', 'other'), show('filled', 'consent')];
    expect(rulesHold(rules, 'show', { topic: 'other', consent: '' })).toBe(false);
    expect(rulesHold(rules, 'show', { topic: 'other', consent: 'yes' })).toBe(true);
  });

  test('a rule with no question yet is not a rule yet', () => {
    // An author adds a rule, then picks its question: until then it decides
    // nothing, rather than hiding or locking the question on its own.
    expect(rulesHold([{ '@id': 'new', action: 'show', condition: 'value_is' }], 'show', {})).toBe(null);
    const rules = [show('value_is', 'topic', 'other'), { '@id': 'new', action: 'show', condition: 'filled' }];
    expect(rulesHold(rules, 'show', { topic: 'other' })).toBe(true);
    expect(rulesHold([{ '@id': 'l', action: 'lock', condition: 'always' }], 'lock', {})).toBe(true);
  });

  test('an unknown action is an error', () => {
    expect(() => rulesHold([{ '@id': 'x', action: 'hide', condition: 'always' }], 'show', {})).toThrow(/hide/);
  });
});
