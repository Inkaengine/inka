<?php

/**
 * @file
 * Puts the seeded site's pages under Drupal's own editorial workflow.
 *
 * Usage: php workflow.php <drupal root>
 *
 * With two people beside the administrator: `editor`, who may do everything the
 * workflow has, and `writer`, who may only write drafts.
 */

declare(strict_types=1);

use Drupal\Core\DrupalKernel;
use Drupal\user\Entity\Role;
use Drupal\user\Entity\User;
use Drupal\workflows\Entity\Workflow;
use Symfony\Component\HttpFoundation\Request;

[, $root] = $argv;
chdir($root);
$autoloader = require 'autoload.php';
$request = Request::createFromGlobals();
$kernel = DrupalKernel::createFromRequest($request, $autoloader, 'prod');
$kernel->boot();
$kernel->preHandle($request);

$workflow = Workflow::load('editorial');
$workflow->getTypePlugin()->addEntityTypeAndBundle('node', 'page');
$workflow->save();

$writes = [
  'access content',
  'create page content',
  'create url aliases',
  'edit any page content',
  'view any unpublished content',
  'view latest version',
  'view all revisions',
  'use editorial transition create_new_draft',
];
$people = [
  'writer' => $writes,
  'editor' => [
    ...$writes,
    'administer menu',
    'delete any page content',
    'use editorial transition archive',
    'use editorial transition archived_draft',
    'use editorial transition archived_published',
    'use editorial transition publish',
  ],
];
foreach ($people as $name => $permissions) {
  $role = Role::create(['id' => $name, 'label' => $name]);
  foreach ($permissions as $permission) {
    $role->grantPermission($permission);
  }
  $role->save();
  User::create([
    'name' => $name,
    'pass' => $name,
    'mail' => "$name@example.com",
    'status' => 1,
    'roles' => [$name],
  ])->save();
}
echo "workflow on, with ", implode(' and ', array_keys($people)), "\n";
