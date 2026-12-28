<?php

declare(strict_types=1);

namespace Drupal\hydra_companion;

use Drupal\Core\DependencyInjection\ContainerBuilder;
use Drupal\Core\DependencyInjection\ServiceProviderBase;
use Drupal\hydra_companion\ResourceType\CountingResourceTypeRepository;
use Drupal\jsonapi\ResourceType\ResourceTypeRepository;

/**
 * Has JSON:API say how many there are in all, beside the page it gives.
 *
 * It can, and is told not to in code with no setting. Without the total a
 * listing cannot say how many pages it has.
 */
final class HydraCompanionServiceProvider extends ServiceProviderBase {

  public function alter(ContainerBuilder $container): void {
    $repository = $container->getDefinition('jsonapi.resource_type.repository');
    // JSON:API Extras puts its own here, and has a setting for the count.
    if ($repository->getClass() === ResourceTypeRepository::class) {
      $repository->setClass(CountingResourceTypeRepository::class);
    }
  }

}
