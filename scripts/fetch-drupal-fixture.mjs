/**
 * Build the Drupal the `drupal-real` contract target runs against.
 *
 * A stock Drupal from drupal.org on SQLite, served by PHP itself: no Docker, no
 * composer. Needs `php` with pdo_sqlite and gd. The app is not committed; what
 * is committed is what makes it OUR site, in tests-adapters/fixtures/drupal-app.
 *
 * DRUPAL_APP names an app kept elsewhere, as STRAPI_APP does for Strapi.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import queryVocabulary from '../tests-adapters/fixtures/query-vocabulary.cjs';

// Both from https://www.drupal.org/project/drupal/releases, and bumped together.
const VERSION = '11.5.1';
const MD5 = '309a430c863f27c90e2b1733cc5ac072';

const { VOCABULARIES, projectQueryVocabulary } = queryVocabulary;

const FIXTURES = resolve('tests-adapters/fixtures');
const APP = resolve(process.env.DRUPAL_APP ?? join(FIXTURES, 'drupal-app/app'));
const MODULE = resolve(
  'packages/hydra-adapters-drupal/companion-module/hydra_companion',
);
const FILES = join(APP, 'sites/default/files');
/** The database, and copies of it as installed and as seeded. */
const LIVE = join(FILES, '.sqlite');
const INSTALLED = join(FILES, 'installed.sqlite');
const SEEDED = join(FILES, 'seeded.sqlite');
const WORKFLOW = join(FILES, 'workflow.sqlite');

// Without Xdebug, which GitHub's runners have on. Drupal commits a transaction
// when its object is destroyed, and Xdebug keeps objects until after the
// connection has closed.
const php = (...args) =>
  execFileSync('php', args, {
    cwd: APP,
    stdio: 'inherit',
    env: { ...process.env, XDEBUG_MODE: 'off' },
  });
const drupal = (...args) => php('core/scripts/dr', ...args);

async function download() {
  const url = `https://ftp.drupal.org/files/projects/drupal-${VERSION}.tar.gz`;
  console.log(`drupal app: fetching ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sum = createHash('md5').update(bytes).digest('hex');
  if (sum !== MD5) {
    throw new Error(`${url} is not the release: md5 ${sum}, expected ${MD5}`);
  }
  mkdirSync(APP, { recursive: true });
  const archive = join(dirname(APP), `drupal-${VERSION}.tar.gz`);
  writeFileSync(archive, bytes);
  execFileSync('tar', ['xzf', archive, '-C', APP, '--strip-components=1']);
  rmSync(archive);
}

if (!existsSync(join(APP, 'core/scripts/dr'))) await download();

if (!existsSync(INSTALLED)) {
  if (existsSync(LIVE)) {
    throw new Error(
      `${LIVE} exists but was not made by this script. Remove ${APP} and rerun.`,
    );
  }
  drupal('install', 'standard', '--site-name=HydraReal');
  drupal(
    'en',
    '-y',
    'jsonapi,basic_auth,menu_link_content,media,path,taxonomy',
  );
  for (const recipe of [
    'page_content_type',
    'article_content_type',
    'image_media_type',
  ]) {
    drupal('recipe:apply', '-n', `core/recipes/${recipe}`);
  }
  copyFileSync(LIVE, INSTALLED);
}

// From here on, every run: what is ours may have changed since the last one.
// Without what SQLite keeps beside it: a journal left by a run that was stopped
// would be applied to the copy.
for (const kept of ['-journal', '-wal', '-shm'])
  rmSync(LIVE + kept, { force: true });
copyFileSync(INSTALLED, LIVE);
mkdirSync(join(APP, 'modules/custom'), { recursive: true });
const link = join(APP, 'modules/custom/hydra_companion');
if (!existsSync(link)) symlinkSync(MODULE, link);
const site = join(APP, 'sites/default');
// Drupal makes this read-only once it is installed.
chmodSync(site, 0o755);
copyFileSync(
  join(FIXTURES, 'drupal-app/services.yml'),
  join(site, 'services.yml'),
);
drupal('cr');
drupal('en', '-y', 'hydra_companion');
// Stored listings ask in the words of the CMS they are in.
const seed = JSON.parse(readFileSync(join(FIXTURES, 'seed.json'), 'utf8'));
const seedFile = join(FILES, 'seed.json');
writeFileSync(
  seedFile,
  JSON.stringify({
    ...seed,
    documents: projectQueryVocabulary(seed.documents, VOCABULARIES.drupal),
  }),
);
php(join(FIXTURES, 'drupal-app/seed.php'), APP, seedFile);
drupal('cr');
copyFileSync(LIVE, SEEDED);

// The same site with a workflow, which changes what every save has to pass.
drupal('recipe:apply', '-n', 'core/recipes/editorial_workflow');
php(join(FIXTURES, 'drupal-app/workflow.php'), APP);
drupal('cr');
copyFileSync(LIVE, WORKFLOW);
console.log('drupal app: ready');
