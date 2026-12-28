<?php

/**
 * @file
 * Turns a stock Drupal into the site the contract tests, holding seed.json.
 *
 * Usage: php seed.php <drupal root> <seed.json>
 *
 * Through Drupal's own entity API, so what is stored is what Drupal would have
 * stored. The mock's fields are repeated here so both answer the same specs.
 */

declare(strict_types=1);

use Drupal\Core\DrupalKernel;
use Drupal\field\Entity\FieldConfig;
use Drupal\field\Entity\FieldStorageConfig;
use Drupal\menu_link_content\Entity\MenuLinkContent;
use Drupal\node\Entity\Node;
use Drupal\taxonomy\Entity\Term;
use Drupal\taxonomy\Entity\Vocabulary;
use Drupal\user\Entity\User;
use Symfony\Component\HttpFoundation\Request;

/** Enough for a listing of terms to need several pages. */
const TERMS = 200;

[, $root, $seed_file] = $argv;
$seed = json_decode(file_get_contents($seed_file), TRUE, flags: JSON_THROW_ON_ERROR);
chdir($root);
$autoloader = require 'autoload.php';
$request = Request::createFromGlobals();
$kernel = DrupalKernel::createFromRequest($request, $autoloader, 'prod');
$kernel->boot();
$kernel->preHandle($request);

// JSON:API is read-only until told otherwise.
\Drupal::configFactory()->getEditable('jsonapi.settings')->set('read_only', FALSE)->save();
User::load(1)->setPassword('admin')->save();

Vocabulary::create(['vid' => 'categories', 'name' => 'Categories'])->save();
$fields = [
  ['field_hydra_blocks', 'Hydra blocks', 'string_long', 1, [], []],
  ['field_rating', 'Rating', 'integer', 1, [], []],
  ['field_summary', 'Summary', 'string', 1, [], []],
  [
    'field_topic', 'Topic', 'entity_reference', -1,
    ['target_type' => 'taxonomy_term'],
    [
      'handler' => 'default:taxonomy_term',
      'handler_settings' => ['target_bundles' => ['categories' => 'categories']],
    ],
  ],
];
foreach ($fields as [$name, $label, $type, $cardinality, $storage, $settings]) {
  FieldStorageConfig::create([
    'field_name' => $name,
    'entity_type' => 'node',
    'type' => $type,
    'cardinality' => $cardinality,
    'settings' => $storage,
  ])->save();
  FieldConfig::create([
    'field_name' => $name,
    'entity_type' => 'node',
    'bundle' => 'page',
    'label' => $label,
    'settings' => $settings,
  ])->save();
}

$categories = $seed['vocabularies']['categories'];
for ($i = 0; $i < TERMS; $i++) {
  Term::create(['vid' => 'categories', 'name' => $categories['titlePrefix'] . $i])->save();
}

$links = [];
$documents = array_filter($seed['documents'], fn (array $doc) => $doc['path'] !== '/');
usort($documents, fn (array $a, array $b) =>
  substr_count($a['path'], '/') <=> substr_count($b['path'], '/'));
$start = strtotime('2026-01-01T00:00:00Z');
foreach ($documents as $i => $doc) {
  $node = Node::create([
    'type' => 'page',
    'uid' => 1,
    'title' => $doc['title'],
    'status' => $doc['state'] === 'published',
    'path' => ['alias' => $doc['path']],
    // No two alike, and one counts up as the other counts down, so an order by
    // date can only be right for the right reason.
    'created' => $start - $i * 60,
    'changed' => $start + $i * 60,
    'field_hydra_blocks' => json_encode([
      'v' => 1,
      'blocks' => (object) ($doc['blocks'] ?? []),
      'blocksLayout' => $doc['blocksLayout'] ?? ['items' => []],
    ], JSON_THROW_ON_ERROR),
  ]);
  $node->save();
  $link = MenuLinkContent::create([
    'title' => $doc['title'],
    'menu_name' => 'main',
    'link' => ['uri' => 'entity:node/' . $node->id()],
    'parent' => $links[dirname($doc['path'])] ?? '',
  ]);
  $link->save();
  $links[$doc['path']] = $link->getPluginId();
}
echo count($documents), " pages, ", TERMS, " terms\n";
