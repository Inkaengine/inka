/**
 * The docs pages a markdown re-emit does not reproduce byte for byte. The markdown
 * IS the source: `format: 'markdown'` re-emits every page, and the parent site runs
 * that writeback over docs/ in CI, asserting the source comes back unchanged —
 * decode(emit(source)) == source. Shared by the tests that run it in each search
 * text format (export-markdown-mount.test.js, export-markdown-html-search-text.test.js).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DOCS = path.resolve(import.meta.dirname, '../../docs');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (entry.name.endsWith('.md')) out.push(p);
  }
  return out;
}

/** POST /@export (markdown) on the mock at `baseUrl`: the docs pages that came back changed. */
export async function docsPagesNotReproduced(baseUrl) {
  const { DEFAULT_PROTOTYPES } = await import('@inka/blockmd/default-prototypes.mjs');
  const { restoreDirectives } = await import('@inka/blockmd/restore-directives.mjs');
  const res = await fetch(`${baseUrl}/@export`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format: 'markdown', prototypes: DEFAULT_PROTOTYPES }),
  });
  assert.equal(res.status, 200, `markdown export succeeded: ${res.status}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reemit-'));
  try {
    fs.writeFileSync(path.join(dir, 'e.zip'), Buffer.from(await res.arrayBuffer()));
    execFileSync('unzip', ['-q', '-o', 'e.zip'], { cwd: dir });
    const exported = walk(path.join(dir, 'docs'));
    assert.ok(exported.length > 50, `the whole docs tree was emitted (${exported.length} pages)`);
    const changed = [];
    for (const file of exported) {
      const rel = path.relative(path.join(dir, 'docs'), file);
      const source = path.join(DOCS, rel);
      if (!fs.existsSync(source)) continue; // generated page with no source
      const src = fs.readFileSync(source, 'utf8');
      // The export ships directives expanded; the writeback splices the
      // authored ones back before overwriting, so compare what it would write.
      const baked = restoreDirectives(src, fs.readFileSync(file, 'utf8'), path.dirname(source));
      if (baked !== src) changed.push(rel);
    }
    return changed;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
