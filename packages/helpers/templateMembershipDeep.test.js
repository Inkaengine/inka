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
  const member = { templateId: T, templateInstanceId: T };

  test('every block inside a template block becomes its, at every depth and in every region', () => {
    const section = {
      '@type': 'section',
      ...member,
      slotId: 'primary',
      blocks: {
        col: {
          '@type': 'column',
          blocks: { txt: { '@type': 'slate', value: [] } },
          blocks_layout: { items: ['txt'] },
        },
        btn: { '@type': 'button', title: 'Contact us' },
      },
      blocks_layout: { items: ['col'], footer: ['btn'] },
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
      slotId: 'primary',
      blocks: {
        txt: { '@type': 'slate', value: [] },
        own: { '@type': 'slate', slotId: 'aside', value: [] },
        btn: { '@type': 'button' },
      },
      blocks_layout: { items: ['txt', 'own'], footer: ['btn'] },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(out.slotId).toBe('primary');
    expect([out.blocks.txt.slotId, out.blocks.own.slotId, out.blocks.btn.slotId]).toEqual(['primary', 'primary', 'primary']);
  });

  test('inside an open block nothing is fixed: its contents are example content', () => {
    const section = {
      '@type': 'section',
      ...member,
      slotId: 'primary',
      blocks: { txt: { '@type': 'slate', fixed: true, readOnly: true, value: [] } },
      blocks_layout: { items: ['txt'] },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(out.blocks.txt.fixed).toBeUndefined();
    expect(out.blocks.txt.readOnly).toBeUndefined();
  });

  test("inside a fixed block, a fixed one takes its slot and an open one keeps its own", () => {
    const section = {
      '@type': 'section',
      ...member,
      slotId: 'primary',
      fixed: true,
      readOnly: true,
      blocks: {
        head: { '@type': 'slate', fixed: true, readOnly: true, value: [] },
        body: { '@type': 'slate', slotId: 'body', value: [] },
      },
      blocks_layout: { items: ['head', 'body'] },
    };
    const out = inheritTemplateMembershipDeep(section, {});
    expect(out.blocks.head.slotId).toBe('primary');
    expect(out.blocks.body.slotId).toBe('body');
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
    expect(out.subblocks.map((f) => [f.field_id, f.templateId, f.templateInstanceId])).toEqual([
      ['name', T, T],
      ['email', T, T],
    ]);
  });

  test('children do not take the block\'s fixed or readOnly: each keeps its own', () => {
    const section = {
      '@type': 'section',
      ...member,
      fixed: true,
      readOnly: true,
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
      templateId: '/templates/layout', templateInstanceId: 'layout-1', slotId: 'main',
      blocks: {
        h: { '@type': 'slate', templateId: S, templateInstanceId: 'snip-1', slotId: 'heading', fixed: true },
        b: { '@type': 'slate', templateId: S, templateInstanceId: 'snip-1', slotId: 'body' },
        own: { '@type': 'slate', templateId: '/templates/layout', templateInstanceId: 'layout-1', slotId: 'main' },
      },
      blocks_layout: { items: ['h', 'b', 'own'] },
    };
    const before = JSON.stringify(group);
    const out = freshNestedInstances(group, {}, () => 'snip-2');
    expect(out.templateInstanceId).toBe('layout-1');
    expect(out.blocks.own.templateInstanceId).toBe('layout-1');
    expect([out.blocks.h.templateInstanceId, out.blocks.b.templateInstanceId]).toEqual(['snip-2', 'snip-2']);
    expect([out.blocks.h.slotId, out.blocks.b.slotId]).toEqual(['heading', 'body']);
    expect(JSON.stringify(group), 'the input is not changed').toBe(before);
  });
});
