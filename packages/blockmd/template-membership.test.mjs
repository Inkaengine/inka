// Markdown spells a block's template membership as plain attributes
// (templateId=, slotId=, :fixed=); stored it is the block's @template (#895).
import { describe, it, expect } from 'vitest';
import { parsePrototypes, decodePage, emitPage } from './prototype-mapping.mjs';

const md = [
  '---',
  '"@type": Document',
  'assignments:',
  '  - { uid: p-1, type: slate }',
  'prototypes: |',
  '  <block is="slate" value="${p/slate}" />',
  '---',
  '',
  '<block is="slate" templateId="/templates/t" slotId="main" :fixed="false">',
  '',
  'Hello world.',
  '',
  '</block>',
  '',
].join('\n');

describe('template membership in Markdown', () => {
  it('is stored as @template', () => {
    const page = decodePage(md);
    expect(page.blocks['p-1']).toEqual({
      '@type': 'slate',
      value: [{ type: 'p', children: [{ text: 'Hello world.' }] }],
      '@template': { '@id': '/templates/t', slot: 'main', fixed: false },
    });
  });

  it('is written back as the same attributes', () => {
    const page = decodePage(md);
    const protos = parsePrototypes('<block is="slate" value="${p/slate}" />');
    const { markdown } = emitPage(protos, page);
    expect(markdown).toContain('templateId="/templates/t"');
    expect(markdown).toContain('slotId="main"');
    expect(markdown).not.toContain('@template');
    expect(decodePage(md.replace(/\n---\n\n[\s\S]*$/, `\n---\n\n${markdown}\n`)).blocks['p-1']).toEqual(page.blocks['p-1']);
  });
});
