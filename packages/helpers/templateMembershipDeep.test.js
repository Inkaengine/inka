import { instanceOf, slotOf, templateIdOf, templateOf } from './templateMembership.js';
import { describe, test, expect } from 'vitest';
import { inheritTemplateMembershipDeep, freshNestedInstances } from './blockPath.js';

/**
 * inka#231: "Make template" labelled only the block it was made from. The
 * merge takes a template's blocks by their templateId, so its unlabelled
 * children were dropped: from the template on "Change on all pages", and from
 * every published page using it.
 */
describe('inheritTemplateMembershipDeep', () => {
  const T = '/templates/cta';
  const member = { '@template': { '@id': T, instance: T } };

  test('every block inside a template block becomes its, at every depth and in every region', () => {
    const section = {
      '@type': 'section',
      ...member,
      blocks: {
        col: {
          '@type': 'column',
          blocks: { txt: { '@type': 'slate', value: [] } },
          blocks_layout: { items: ['txt'] },
        },
        btn: { '@type': 'button', title: 'Contact us' },
      },
      blocks_layout: { items: ['col'], footer: ['btn'] },
      '@template': { ...member['@template'], slot: 'primary' },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(out.blocks.col).toMatchObject(member);
    expect(out.blocks.col.blocks.txt).toMatchObject(member);
    expect(out.blocks.btn).toMatchObject(member);
    expect(out.blocks_layout).toEqual(section.blocks_layout);
  });

  // Every block of a template has a slot, nested ones too. Inside an open block
  // (as Make template's block is) everything takes its slot: an open block is
  // example content, taken whole. Inside a fixed one, a fixed block takes its
  // slot and an open block keeps its own: where a page puts its content is a
  // different place. Slot names are the author's; none is made up.
  test("inside an open block, every block takes the block's slot", () => {
    const section = {
      '@type': 'section',
      ...member,
      blocks: {
        txt: { '@type': 'slate', value: [] },
        own: { '@type': 'slate', '@template': { slot: 'aside' }, value: [] },
        btn: { '@type': 'button' },
      },
      blocks_layout: { items: ['txt', 'own'], footer: ['btn'] },
      '@template': { ...member['@template'], slot: 'primary' },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(slotOf(out)).toBe('primary');
    expect([slotOf(out.blocks.txt), slotOf(out.blocks.own), slotOf(out.blocks.btn)]).toEqual(['primary', 'primary', 'primary']);
  });

  test('inside an open block nothing is fixed: its contents are example content', () => {
    const section = {
      '@type': 'section',
      ...member,
      blocks: { txt: { '@type': 'slate', '@template': { fixed: true, readOnly: true }, value: [] } },
      blocks_layout: { items: ['txt'] },
      '@template': { ...member['@template'], slot: 'primary' },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(templateOf(out.blocks.txt)?.fixed).toBeUndefined();
    expect(templateOf(out.blocks.txt)?.readOnly).toBeUndefined();
  });

  test("inside a fixed block, a fixed one takes its slot and an open one keeps its own", () => {
    const section = {
      '@type': 'section',
      ...member,
      blocks: {
        head: { '@type': 'slate', '@template': { fixed: true, readOnly: true }, value: [] },
        body: { '@type': 'slate', '@template': { slot: 'body' }, value: [] },
      },
      blocks_layout: { items: ['head', 'body'] },
      '@template': { ...member['@template'], slot: 'primary', fixed: true, readOnly: true },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(slotOf(out.blocks.head)).toBe('primary');
    expect(slotOf(out.blocks.body)).toBe('body');
  });

  test('a list keyed by its own id field is labelled too, ids kept', () => {
    const form = {
      '@type': 'form',
      ...member,
      subblocks: [
        { field_id: 'name', field_type: 'text' },
        { field_id: 'email', field_type: 'from' },
      ],
    };
    const out = inheritTemplateMembershipDeep(form, { form: { subblocks: 'field_id' } });
    expect(out.subblocks.map((f) => [f.field_id, templateIdOf(f), instanceOf(f)])).toEqual([
      ['name', T, T],
      ['email', T, T],
    ]);
  });

  test('children do not take the block\'s fixed or readOnly: each keeps its own', () => {
    const section = {
      '@type': 'section',
      '@template': { ...member['@template'], fixed: true, readOnly: true },
      blocks: { btn: { '@type': 'button' } },
      blocks_layout: { items: ['btn'] },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(out.blocks.btn.fixed).toBeUndefined();
    expect(out.blocks.btn.readOnly).toBeUndefined();
  });

  test('the input is not changed', () => {
    const section = {
      '@type': 'section',
      ...member,
      blocks: { btn: { '@type': 'button' } },
      blocks_layout: { items: ['btn'] },
    };
    const before = JSON.stringify(section);
    inheritTemplateMembershipDeep(Object.freeze(section), {});
    expect(JSON.stringify(section)).toBe(before);
  });

  test('a block that is in no template is returned as it is', () => {
    const plain = { '@type': 'section', blocks: { b: { '@type': 'button' } }, blocks_layout: { items: ['b'] } };
    expect(inheritTemplateMembershipDeep(plain, {})).toBe(plain);
  });
});

/**
 * A paste is a new block (docs/architecture.md "Template membership"), and so is
 * a template nested in it: the copy of a snippet is another instance of it, not
 * the same one in two places. Keeping the instance id gave one instance its
 * slots twice, which the merge cannot tell apart (inka#708).
 */
describe('freshNestedInstances', () => {
  const S = '/templates/snippet';
  test("a template nested in a copy is a new instance: one fresh id for all its blocks", () => {
    const group = {
      '@type': 'group',
      '@template': { '@id': '/templates/layout', instance: 'layout-1', slot: 'main' }, blocks: {
        h: { '@type': 'slate', '@template': { '@id': S, instance: 'snip-1', slot: 'heading', fixed: true } },
        b: { '@type': 'slate', '@template': { '@id': S, instance: 'snip-1', slot: 'body' } },
        own: { '@type': 'slate', '@template': { '@id': '/templates/layout', instance: 'layout-1', slot: 'main' } },
      },
      blocks_layout: { items: ['h', 'b', 'own'] },
    };
    const before = JSON.stringify(group);
    const out = freshNestedInstances(group, {}, () => 'snip-2');
    expect(instanceOf(out)).toBe('layout-1');
    expect(instanceOf(out.blocks.own)).toBe('layout-1');
    expect([instanceOf(out.blocks.h), instanceOf(out.blocks.b)]).toEqual(['snip-2', 'snip-2']);
    expect([slotOf(out.blocks.h), slotOf(out.blocks.b)]).toEqual(['heading', 'body']);
    expect(JSON.stringify(group), 'the input is not changed').toBe(before);
  });
});
