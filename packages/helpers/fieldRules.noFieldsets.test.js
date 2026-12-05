/**
 * A schema can declare properties and no fieldsets. Volto passes a block's own
 * schema that way through its schema enhancers when it fills a new block's
 * defaults (applyBlockDefaults), and a block type's built-in schema may have
 * none. A rule that fired on such a schema threw ("Cannot read properties of
 * undefined (reading 'map')"), so adding a block whose rule matched straight
 * away broke the editor. The rules still apply to its properties; the result
 * has no fieldsets either, as the schema it came from had none.
 */
import { createFieldRulesEnhancer } from './fieldRules.js';

const withoutFieldsets = () => ({
  properties: { value: { title: 'Text' }, extra: { title: 'Extra' } },
  required: ['extra'],
});

describe('a schema without fieldsets', () => {
  test('a warning applies to its field, and no fieldsets are added', () => {
    const out = createFieldRulesEnhancer({ value: { when: { mode: 'a' }, warning: 'Advice' } })({
      schema: withoutFieldsets(),
      formData: { mode: 'a' },
    });
    expect(out.properties.value).toEqual({ title: 'Text', hydraRuleWarning: 'Advice' });
    expect(out).not.toHaveProperty('fieldsets');
  });

  test('a hidden field goes from its properties and from required', () => {
    const out = createFieldRulesEnhancer({ extra: { when: { mode: 'b' }, else: false } })({
      schema: withoutFieldsets(),
      formData: { mode: 'a' },
    });
    expect(out.properties).not.toHaveProperty('extra');
    expect(out.required).toEqual([]);
    expect(out).not.toHaveProperty('fieldsets');
  });

  test('a field set by a rule is added to its properties', () => {
    const out = createFieldRulesEnhancer({ added: { when: { mode: 'a' }, set: { title: 'Added' } } })({
      schema: withoutFieldsets(),
      formData: { mode: 'a' },
    });
    expect(out.properties.added).toEqual({ title: 'Added' });
    expect(out).not.toHaveProperty('fieldsets');
  });
});
