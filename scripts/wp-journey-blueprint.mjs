/**
 * Write the blueprint the journey's WordPress boots from, and print its path.
 *
 * The committed blueprint plus the companion plugin, which a real site has and
 * the adapter asks for what WordPress itself does not say: which page is `/`,
 * the site's own title. Without it `/` has no page to edit.
 *
 * Added by the helper that ships with the plugin, as the contract suite does.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { companionMuPluginSteps } from '../packages/hydra-adapters-wordpress/companion-plugin/blueprint-steps.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'tests-playwright/.generated');

const blueprint = JSON.parse(
  readFileSync(
    join(ROOT, 'tests-adapters/fixtures/wp-blueprint-journey.json'),
    'utf8',
  ),
);
// Before the last step, which runs once WordPress has everything else.
blueprint.steps.splice(-1, 0, ...companionMuPluginSteps());

mkdirSync(OUT_DIR, { recursive: true });
const out = join(OUT_DIR, 'wp-blueprint-journey.json');
writeFileSync(out, JSON.stringify(blueprint));
console.log(out);
