/**
 * A form question's rules: one list, `rules`, read the same way by a
 * frontend's form, the mock's @submit-form and the backend (the formsupport
 * fork's field.py, whose tests carry the same cases as questionRules.test.js).
 *
 * A rule is an action, the earlier question it reads, a condition and a value:
 *
 *   { '@id', action: 'show' | 'lock' | 'readonly', question: <field_id>, condition, value }
 *
 * - `show`: the question applies only while its show rules hold.
 * - `lock`: while its lock rules hold, the question takes no answer.
 * - `readonly`: while its read-only rules hold, the answer is the question's
 *   own stored value.
 *
 * Rules with the same action must all hold. A rule whose question has not been
 * picked yet (no `question`, and not `always`) is not a rule yet: it decides
 * nothing, as an author writing it expects.
 */

/** An answer as the non-empty strings it gives: a list answer gives each. */
function given(answer) {
  const values = Array.isArray(answer) ? answer : [answer];
  return values
    .filter((value) => value !== undefined && value !== null)
    .map(String)
    .filter((value) => value.trim() !== '');
}

/** Each condition, given the earlier question's answers and the rule's `value`. */
export const CONDITIONS = {
  always: () => true,
  value_is: (answers, to) => answers.includes(to),
  value_is_not: (answers, to) => !answers.includes(to),
  filled: (answers) => answers.length > 0,
  empty: (answers) => answers.length === 0,
};

export const ACTIONS = ['show', 'lock', 'readonly'];

/** Does the rule say what it reads: a question, or `always`? */
export function isComplete(rule) {
  return rule.condition === 'always' || Boolean(rule.question);
}

/**
 * Does one rule hold, for answers { field_id: answer }?
 * @param {{condition: string, question?: string, value?: string}} rule
 * @param {Record<string, unknown>} answers
 */
export function ruleMet(rule, answers) {
  const condition = CONDITIONS[rule.condition];
  if (!condition) {
    throw new Error(`A question's rule has an unknown condition: ${JSON.stringify(rule.condition)}`);
  }
  const answered = rule.condition === 'always' ? [] : given(answers[rule.question]);
  return condition(answered, String(rule.value ?? ''));
}

/**
 * Do all of a question's rules for `action` hold? `null` when it has none, so
 * a caller says what a question with no rule of that kind is (shown, open).
 * @param {Array<{action: string}>} rules
 * @param {'show' | 'lock' | 'readonly'} action
 * @param {Record<string, unknown>} answers
 * @returns {boolean | null}
 */
export function rulesHold(rules, action, answers) {
  for (const rule of rules) {
    if (!ACTIONS.includes(rule.action)) {
      throw new Error(`A question's rule has an unknown action: ${JSON.stringify(rule.action)}`);
    }
  }
  const chosen = rules.filter((rule) => rule.action === action && isComplete(rule));
  if (chosen.length === 0) return null;
  return chosen.every((rule) => ruleMet(rule, answers));
}
