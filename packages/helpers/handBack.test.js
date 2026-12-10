import { describe, it, expect } from 'vitest';
import { canHandBack, handedBack } from './index.js';

/**
 * Handing a block back to machine translation.
 *
 * A translated block a person wrote (`@translation.by: "manual"`) is never
 * written over by a machine translator. An editor who wants the machine's
 * translation back hands the block back: it becomes the machine's, with no
 * fingerprint, so the machine translator sees it as changed and translates it
 * afresh.
 */
const manual = {
  '@type': 'slate',
  '@canonical': 'source-1',
  '@translation': { fingerprint: '5646dfa26d09d690', by: 'manual' },
  value: [{ type: 'p', children: [{ text: 'Corrigé à la main' }] }],
};

describe('canHandBack', () => {
  it('is a translated block a person wrote', () => {
    expect(canHandBack(manual)).toBe(true);
  });

  it('is not a block the machine wrote, an original, or one with no record', () => {
    expect(canHandBack({ ...manual, '@translation': { fingerprint: 'x', by: 'machine' } })).toBe(false);
    expect(canHandBack({ '@type': 'slate', value: [] })).toBe(false);
    expect(canHandBack({ '@type': 'slate', '@canonical': 'source-1' })).toBe(false);
  });
});

describe('handedBack', () => {
  it("is the machine's, with no fingerprint, so it is translated afresh", () => {
    const out = handedBack(manual);
    expect(out['@translation']).toEqual({ by: 'machine' });
    expect(out['@canonical']).toBe('source-1');
    expect(out.value).toEqual(manual.value);
    expect(manual['@translation'].by, 'the input is not changed').toBe('manual');
  });
});
