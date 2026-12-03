import { describe, test, expect } from 'vitest';
import { expandTemplatesSync, assertAllExpanded } from '@volto-hydra/helpers';
import { mergeInstanceIntoTemplate } from '@volto-hydra/helpers/mergeTemplates.js';
import { inheritTemplateMembershipDeep } from '@volto-hydra/helpers/blockPath.js';

/**
 * inka#231: a template made from a section, then made "Fixed, read-only" and
 * saved with "Change on all pages", showed its section empty on published pages,
 * while the editor showed the section's button.
 *
 * "Make template" labelled only the section. The merge takes a template's blocks
 * by their templateId, so the unlabelled button was dropped from the template on
 * "Change on all pages", and so from every page using it.
 *
 * This follows the editor's steps: Make template (labelling as the editor does),
 * set the section fixed and read-only, name the slot of the button inside it
 * (an open block inside a fixed one is a place of its own: locking the template
 * refuses it sharing the section's), commit, then render another page that uses
 * the template as a published frontend does, every container re-entered with one
 * templateState ("Expand every container" in the templates guide).
 */
describe('a template made from a section keeps its button on published pages (#231)', () => {
  const T = '/templates/untitled-template-1';

  async function makeFixCommit() {
    // The page's section, made into a template (onMakeTemplate).
    const section = inheritTemplateMembershipDeep({
      '@type': 'section',
      blocks: { b1: { '@type': 'button', title: 'Contact us', href: '/contact' } },
      blocks_layout: { items: ['b1'] },
      '@template': { '@id': T, instance: T, slot: 'primary' },
    }, {});
    const template = { '@id': T, blocks: { 'sec-1': section }, blocks_layout: { items: ['sec-1'] } };
    // Set "Fixed, read-only", name the button's slot, then "Change on all pages".
    const fixedSection = {
      ...section,
      '@template': { ...section['@template'], fixed: true, readOnly: true },
      blocks: { b1: { ...section.blocks.b1, '@template': { ...section.blocks.b1['@template'], slot: 'button' } } },
    };
    const page = { blocks: { 'sec-1': fixedSection }, blocks_layout: { items: ['sec-1'] } };
    let n = 0;
    const { merged } = await mergeInstanceIntoTemplate(template, page, T, { idFieldMap: {}, uuidGenerator: () => `u${++n}` });
    return merged;
  }

  /** Another page using the template, rendered as a published frontend does. */
  function renderPublished(template) {
    const [secId] = template.blocks_layout.items;
    const page = {
      blocks: { s: { ...template.blocks[secId], '@template': { ...template.blocks[secId]['@template'], instance: 'other-page' } } },
      blocks_layout: { items: ['s'] },
    };
    const templateState = {};
    const opts = { templates: { [T]: template }, templateState, editMode: false };
    const [sec] = expandTemplatesSync(page.blocks_layout.items, { ...opts, blocks: page.blocks });
    const children = expandTemplatesSync(sec.blocks_layout.items, { ...opts, blocks: sec.blocks });
    return { sec, children, templateState };
  }

  test('the saved template keeps the button', async () => {
    const template = await makeFixCommit();
    const sec = Object.values(template.blocks)[0];
    expect(sec).toMatchObject({ '@template': { fixed: true, readOnly: true } });
    expect(Object.values(sec.blocks).map((b) => b.title)).toEqual(['Contact us']);
  });

  test('a published page using it shows the section with its button', async () => {
    const { children, templateState } = renderPublished(await makeFixCommit());
    expect(children.map((c) => [c['@type'], c.title, c.href])).toEqual([['button', 'Contact us', '/contact']]);
    expect(() => assertAllExpanded(templateState)).not.toThrow();
  });
});

/**
 * inka#708: the same steps without naming the button's slot. An open block
 * sharing the slot of the fixed block it is in was found by the merge as
 * content of its own slot, and nested in itself until memory ran out. Locking
 * the template refuses it; content that has it anyway stops the merge with an
 * error that says what to fix, instead of looping.
 */
describe('an open block sharing the slot of a fixed block it is in', () => {
  const T = '/templates/untitled-template-2';
  test('stops the merge with an error naming the slot', async () => {
    const section = inheritTemplateMembershipDeep({
      '@type': 'section',
      blocks: { b1: { '@type': 'button', title: 'Contact us', href: '/contact' } },
      blocks_layout: { items: ['b1'] },
      '@template': { '@id': T, instance: T, slot: 'primary' },
    }, {});
    const template = { '@id': T, blocks: { 'sec-1': section }, blocks_layout: { items: ['sec-1'] } };
    const page = { blocks: { 'sec-1': { ...section, '@template': { ...section['@template'], fixed: true, readOnly: true } } }, blocks_layout: { items: ['sec-1'] } };
    let n = 0;
    await expect(
      mergeInstanceIntoTemplate(template, page, T, { idFieldMap: {}, uuidGenerator: () => `u${++n}` }),
    ).rejects.toThrow(/"primary"/);
  });
});
