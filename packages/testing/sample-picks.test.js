/**
 * Which examples of a block type block sanity renders: up to SANITY_SAMPLES,
 * picked for what they cover rather than as "the richest" and "the simplest".
 *
 * An example covers a value of each of its fields: each option field (a choice
 * or a tick box) the value it has, unset included; each other field whether it
 * is filled; and each rich-text node type it uses. Picks are greedy: the next is
 * the example covering most values no pick has covered yet, an example on a
 * page already being loaded costing less than one needing a page of its own.
 * The first pick is about the richest example, the second about the simplest
 * (it covers the unset and empty values), and a few more cover the choices
 * neither has.
 */
import { describe, test, expect } from 'vitest';
import { sampleTargets, pickSamples, sampleLimit } from './sample-picks.js';

const schema = {
  properties: {
    title: { type: 'string' },
    print: { type: 'boolean' },
    copy: { type: 'boolean' },
    align: { choices: [['', 'Vertical'], ['horizontal', 'Horizontal']] },
    social: { type: 'array', items: { factory: 'Choice', choices: [['fb', 'Facebook'], ['mail', 'Email']] } },
    body: { widget: 'slate' },
  },
};

describe('what an example covers', () => {
  test('each option field its value, unset included; each other field whether filled', () => {
    expect(sampleTargets({ '@type': 'utilityList', title: 'Share', print: true }, schema)).toEqual(
      new Set(['title:filled', 'print=true', 'copy=unset', 'align=unset', 'social=unset', 'body:empty']),
    );
  });

  test('a tick box off is its own value, not unset', () => {
    expect(sampleTargets({ print: false }, schema).has('print=false')).toBe(true);
  });

  test('a list of choices covers each value it holds', () => {
    const t = sampleTargets({ social: ['fb', 'mail'] }, schema);
    expect(t.has('social∋fb')).toBe(true);
    expect(t.has('social∋mail')).toBe(true);
  });

  test('rich text covers each node type it uses', () => {
    const t = sampleTargets({ body: [{ type: 'p', children: [{ type: 'link', children: [{ text: 'x' }] }] }] }, schema);
    expect(t.has('body:filled')).toBe(true);
    expect(t.has('body<p>')).toBe(true);
    expect(t.has('body<link>')).toBe(true);
  });

  test('and each inline mark', () => {
    const t = sampleTargets({ body: [{ type: 'p', children: [{ text: 'x', bold: true }] }] }, schema);
    expect(t.has('body<bold>')).toBe(true);
  });

  test("a block's regions and its @ keys are not values of its own", () => {
    const t = sampleTargets({ '@type': 'x', blocks: {}, blocks_layout: { items: [] } }, { properties: {} });
    expect(t).toEqual(new Set());
  });
});

describe('picking', () => {
  const c = (id, page, targets) => ({ blockId: id, pagePath: page, targets: new Set(targets) });

  test('picks for what is new, up to the number asked', () => {
    const candidates = [
      c('rich', '/a', ['title:filled', 'print=true', 'copy=true']),
      c('same', '/b', ['title:filled', 'print=true']),
      c('empty', '/c', ['title:empty', 'print=false', 'copy=false']),
      c('mixed', '/d', ['title:filled', 'print=false', 'copy=true']),
    ];
    expect(pickSamples(candidates, 2, new Set()).map((p) => p.blockId)).toEqual(['rich', 'empty']);
  });

  test('stops when nothing new is left, however many are asked', () => {
    const candidates = [c('a', '/a', ['x']), c('b', '/b', ['x'])];
    expect(pickSamples(candidates, 10, new Set()).map((p) => p.blockId)).toEqual(['a']);
  });

  test('none, when none are asked', () => {
    expect(pickSamples([c('a', '/a', ['x'])], 0, new Set())).toEqual([]);
  });

  test('an example on a page already loaded is preferred when it covers as much', () => {
    const candidates = [c('elsewhere', '/new', ['x', 'y']), c('here', '/loaded', ['x', 'y'])];
    expect(pickSamples(candidates, 1, new Set(['/loaded'])).map((p) => p.blockId)).toEqual(['here']);
  });

  test('a page an earlier pick loads is cheaper for the next', () => {
    const loaded = new Set();
    pickSamples([c('first', '/p', ['a'])], 1, loaded);
    expect(loaded.has('/p')).toBe(true);
  });

  test('ties keep the order the examples were found in', () => {
    const candidates = [c('first', '/a', ['x']), c('second', '/b', ['x'])];
    expect(pickSamples(candidates, 1, new Set()).map((p) => p.blockId)).toEqual(['first']);
  });
});

describe('SANITY_SAMPLES', () => {
  // The point is more examples, not the old two: picking stops by itself once
  // nothing new is left, so unset means every value the content holds.
  test('unset: no limit, so every value in the content is covered', () => {
    expect(sampleLimit(undefined)).toBe(Infinity);
  });

  test('a number caps the examples per block type; 0 renders none', () => {
    expect(sampleLimit('3')).toBe(3);
    expect(sampleLimit('0')).toBe(0);
  });

  test('anything else is an error, not a guess', () => {
    expect(() => sampleLimit('lots')).toThrow(/SANITY_SAMPLES/);
    expect(() => sampleLimit('-1')).toThrow(/SANITY_SAMPLES/);
    expect(() => sampleLimit('2.5')).toThrow(/SANITY_SAMPLES/);
    expect(() => sampleLimit('')).toThrow(/SANITY_SAMPLES/);
  });
});
