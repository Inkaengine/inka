<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\Controller;

use Drupal\Core\Access\AccessResult;
use Drupal\Core\Access\AccessResultInterface;
use Drupal\Core\Cache\CacheableJsonResponse;
use Drupal\Core\Cache\CacheableMetadata;
use Drupal\Core\Controller\ControllerBase;
use Drupal\Core\Session\AccountInterface;
use Drupal\Core\Url;
use Drupal\menu_link_content\MenuLinkContentInterface;
use Drupal\node\NodeInterface;
use Drupal\path_alias\AliasManagerInterface;
use Drupal\system\MenuInterface;
use Symfony\Component\DependencyInjection\ContainerInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;

/**
 * What the adapter needs and JSON:API cannot answer.
 */
final class CompanionController extends ControllerBase {

  /** How a menu link names another as its parent. */
  private const PARENT_PREFIX = 'menu_link_content:';

  public function __construct(private readonly AliasManagerInterface $aliasManager) {}

  public static function create(ContainerInterface $container): self {
    return new self($container->get('path_alias.manager'));
  }

  /**
   * Refuses a sign-in Drupal did not accept, rather than answer a visitor.
   *
   * Drupal takes a wrong or expired one for no sign-in at all. An editor would
   * be told their draft does not exist, and not that they need to sign in.
   */
  public function access(Request $request, AccountInterface $account): AccessResultInterface {
    return AccessResult::forbiddenIf(
      $request->headers->has('Authorization') && $account->isAnonymous(),
      'The sign-in sent with this request was not accepted.',
    )->orIf(AccessResult::allowed())->setCacheMaxAge(0);
  }

  /** That the module is here, for an adapter to check before it relies on it. */
  public function index(): JsonResponse {
    return new CacheableJsonResponse(['module' => 'hydra_companion']);
  }

  /**
   * Which page is at `?path=`, as JSON:API names it.
   *
   * JSON:API cannot filter by address: a node's `path` is computed, and the
   * aliases themselves are readable only by whoever administers them.
   */
  public function node(Request $request): JsonResponse {
    $path = (string) $request->query->get('path');
    $cache = (new CacheableMetadata())
      ->addCacheContexts(['url.query_args:path', 'user.permissions', 'user'])
      ->addCacheTags(['node_list', 'path_alias_list']);

    $system = $this->aliasManager->getPathByAlias($path);
    $node = preg_match('#^/node/(\d+)$#', $system, $match)
      ? $this->entityTypeManager()->getStorage('node')->load($match[1])
      : NULL;
    if ($node instanceof NodeInterface) {
      $access = $node->access('view', NULL, TRUE);
      $cache->addCacheableDependency($node)->addCacheableDependency($access);
      if ($access->isAllowed()) {
        return $this->respond(
          ['id' => $node->uuid(), 'type' => $node->bundle()], 200, $cache);
      }
    }
    // One answer for "nothing here" and "not yours to see", so asking does not
    // tell a visitor that a draft exists.
    return $this->respond(['message' => "Nothing at $path"], 404, $cache);
  }

  /**
   * A menu's links, each with the page it points at.
   *
   * JSON:API gives menu links only to whoever administers menus, and to anybody
   * else an empty list, which reads as a site with no menu.
   */
  public function menu(MenuInterface $menu): JsonResponse {
    $cache = (new CacheableMetadata())
      ->addCacheContexts(['user.permissions', 'user'])
      ->addCacheTags(['node_list', 'path_alias_list', 'menu_link_content_list'])
      ->addCacheableDependency($menu);
    $storage = $this->entityTypeManager()->getStorage('menu_link_content');
    // Each link is checked below, by what a menu shows and not by who may edit.
    $ids = $storage->getQuery()
      ->accessCheck(FALSE)
      ->condition('menu_name', $menu->id())
      ->sort('weight')
      ->sort('title')
      ->execute();

    $links = [];
    foreach ($storage->loadMultiple($ids) as $link) {
      assert($link instanceof MenuLinkContentInterface);
      // A disabled link is out of the menu: only who arranges it sees it there.
      if (!$link->isEnabled() && !$link->access('update')) {
        continue;
      }
      $url = $link->getUrlObject();
      $node = $this->nodeOf($url);
      if ($node) {
        $access = $node->access('view', NULL, TRUE);
        $cache->addCacheableDependency($access);
        if (!$access->isAllowed()) {
          continue;
        }
      }
      $parent = (string) $link->getParentId();
      $links[] = [
        'id' => $link->uuid(),
        'title' => $link->getTitle(),
        'weight' => $link->getWeight(),
        'enabled' => $link->isEnabled(),
        'parent' => str_starts_with($parent, self::PARENT_PREFIX)
          ? substr($parent, strlen(self::PARENT_PREFIX))
          : NULL,
        'node' => $node ? [
          'id' => $node->uuid(),
          'type' => $node->bundle(),
          'path' => $this->aliasManager->getAliasByPath('/node/' . $node->id()),
        ] : NULL,
        'url' => $node ? NULL : $url->toString(TRUE)->getGeneratedUrl(),
      ];
    }
    return $this->respond(['links' => $links], 200, $cache);
  }

  /** The node a link points at, if it points at one. */
  private function nodeOf(Url $url): ?NodeInterface {
    if (!$url->isRouted() || $url->getRouteName() !== 'entity.node.canonical') {
      return NULL;
    }
    $id = $url->getRouteParameters()['node'];
    $node = $this->entityTypeManager()->getStorage('node')->load($id);
    return $node instanceof NodeInterface ? $node : NULL;
  }

  private function respond(array $data, int $status, CacheableMetadata $cache): JsonResponse {
    $response = new CacheableJsonResponse($data, $status);
    return $response->addCacheableDependency($cache);
  }

}
