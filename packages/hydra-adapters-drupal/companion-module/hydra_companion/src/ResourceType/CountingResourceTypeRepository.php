<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\ResourceType;

use Drupal\Core\Entity\EntityTypeInterface;
use Drupal\jsonapi\ResourceType\ResourceTypeRepository;

/**
 * JSON:API's own resource types, each of which counts.
 */
final class CountingResourceTypeRepository extends ResourceTypeRepository {

  protected function createResourceType(EntityTypeInterface $entity_type, $bundle) {
    $type = parent::createResourceType($entity_type, $bundle);
    return new CountingResourceType(
      $type->getEntityTypeId(),
      $type->getBundle(),
      $type->getDeserializationTargetClass(),
      $type->isInternal(),
      $type->isLocatable(),
      $type->isMutable(),
      $type->isVersionable(),
      $type->getFields(),
      $type->getTypeName(),
    );
  }

}
