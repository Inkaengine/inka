<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\Hook;

use Drupal\Core\Access\AccessResult;
use Drupal\Core\Entity\EntityTypeInterface;
use Drupal\Core\Hook\Attribute\Hook;
use Drupal\Core\Session\AccountInterface;
use Drupal\jsonapi\JsonApiFilter;

final class ListingHooks {

  /**
   * Lists other people's drafts for whoever may open them.
   *
   * JSON:API leaves them out of any filtered listing for all but those who
   * bypass access altogether: it does not know of the permission Drupal's
   * workflows add. Each page is still checked on its own after this.
   *
   * @return array<string, \Drupal\Core\Access\AccessResultInterface>
   */
  #[Hook('jsonapi_node_filter_access')]
  public function drafts(EntityTypeInterface $entity_type, AccountInterface $account): array {
    return [
      JsonApiFilter::AMONG_ALL => AccessResult::allowedIfHasPermission(
        $account, 'view any unpublished content'),
    ];
  }

}
