import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The admin asks its CMS through the adapter, and in no other way: a request
 * of its own goes to a Plone, whatever the site runs on.
 */
describe('the admin’s requests', () => {
  it('are none of them its own', () => {
    const src = path.resolve(import.meta.dirname, '..');
    const own = readdirSync(src, { recursive: true })
      .filter((file) => /\.jsx?$/.test(file) && !/\.test\.jsx?$/.test(file))
      .flatMap((file) =>
        readFileSync(path.join(src, file), 'utf8')
          .split('\n')
          .map((line, i) => [`${file}:${i + 1}`, line.trim()])
          .filter(([, line]) => !/^(\*|\/\/|\/\*)/.test(line))
          .filter(([, line]) =>
            /(?<![\w.])fetch\(|\bXMLHttpRequest\b|from 'superagent'/.test(line),
          )
          .map(([where]) => where),
      );
    expect(own).toEqual([]);
  });
});
