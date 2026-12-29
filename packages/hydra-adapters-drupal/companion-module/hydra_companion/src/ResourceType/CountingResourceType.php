<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\ResourceType;

use Drupal\jsonapi\ResourceType\ResourceType;

/**
 * A resource type whose listings carry `meta.count`.
 */
final class CountingResourceType extends ResourceType {

  public function includeCount(): bool {
    return TRUE;
  }

}
