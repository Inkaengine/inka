<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\Controller;

use Drupal\Core\Cache\CacheableJsonResponse;
use Drupal\Core\Cache\CacheableMetadata;
use Drupal\Core\Controller\ControllerBase;
use Drupal\Core\Entity\EntityRepositoryInterface;
use Drupal\Core\Url;
use Drupal\hydra_companion\Editing;
use Drupal\menu_link_content\MenuLinkContentInterface;
use Drupal\node\Entity\NodeType;
use Drupal\node\NodeInterface;
use Drupal\path_alias\AliasManagerInterface;
use Drupal\system\MenuInterface;
use Symfony\Component\DependencyInjection\ContainerInterface;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\HttpKernel\Exception\HttpException;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

/**
 * What the adapter needs and JSON:API cannot answer.
 */
final class CompanionController extends ControllerBase {

  /** How a menu link names another as its parent. */
  private const PARENT_PREFIX = 'menu_link_content:';

  public function __construct(
    private readonly AliasManagerInterface $aliasManager,
    private readonly Editing $editing,
    private readonly EntityRepositoryInterface $entityRepository,
  ) {}

  public static function create(ContainerInterface $container): self {
    return new self(
      $container->get('path_alias.manager'),
      $container->get('hydra_companion.editing'),
      $container->get('entity.repository'),
    );
  }

  /**
   * What an adapter has to know of the site before it starts.
   *
   * Each of these JSON:API tells only whoever may change it, and gives anybody
   * else an entry with its name left out.
   */
  public function index(): JsonResponse {
    $languages = $this->languageManager();
    return new JsonResponse([
      'languages' => array_keys($languages->getLanguages()),
      'defaultLanguage' => $languages->getDefaultLanguage()->getId(),
      'mediaTypes' => array_keys(
        $this->entityTypeManager()->hasDefinition('media_type')
          ? $this->entityTypeManager()->getStorage('media_type')->loadMultiple()
          : []),
    ]);
  }

  /** The content types, and which of them this person may add. */
  public function types(): JsonResponse {
    $types = $this->entityTypeManager()->getStorage('node_type')->loadMultiple();
    // They load in whatever order Drupal's caches happened to hold them.
    uasort($types, [NodeType::class, 'sort']);
    $access = $this->entityTypeManager()->getAccessControlHandler('node');
    return new JsonResponse(['types' => array_values(array_map(fn ($type) => [
      'id' => $type->id(),
      'title' => $type->label(),
      'addable' => $access->createAccess($type->id()),
    ], $types))]);
  }

  /**
   * Which page is at `?path=`, as JSON:API names it.
   *
   * JSON:API cannot filter by address: a node's `path` is computed, and the
   * aliases themselves are readable only by whoever administers them.
   */
  public function find(Request $request): JsonResponse {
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
          [
            'id' => $node->uuid(),
            'type' => $node->bundle(),
            // Whether there is a draft to edit, which JSON:API gives as the
            // page's working copy.
            'draft' => !$this->editing->latest($node)->isDefaultRevision(),
          ], 200, $cache);
      }
    }
    // One answer for "nothing here" and "not yours to see", so asking does not
    // tell a visitor that a draft exists.
    return $this->respond(['message' => "Nothing at $path"], 404, $cache);
  }

  /** What the state dialog offers this person for a page. */
  public function describe(string $uuid): JsonResponse {
    return $this->answer(fn () => $this->editing->describe($this->visible($uuid)));
  }

  /** The fields a site added to a content type, which only its admins may ask JSON:API. */
  public function fields(string $type): JsonResponse {
    return $this->answer(function () use ($type) {
      if (!$this->currentUser()->hasPermission('access content')) {
        throw new AccessDeniedHttpException('You may not see content here.');
      }
      if (!$this->entityTypeManager()->getStorage('node_type')->load($type)) {
        throw new NotFoundHttpException("No content type '$type'.");
      }
      return ['fields' => $this->editing->fields($type)];
    });
  }

  public function add(Request $request): JsonResponse {
    $sent = $this->sent($request);
    return $this->answer(fn () => $this->named(
      $this->editing->create($sent['type'], $sent['fields'])), 201);
  }

  public function save(string $uuid, Request $request): JsonResponse {
    return $this->answer(fn () => $this->named(
      $this->editing->save($this->visible($uuid), $this->sent($request)['fields'])));
  }

  /** The page, named as JSON:API names it, or nothing for who may not see it. */
  private function visible(string $uuid): NodeInterface {
    $node = $this->entityRepository->loadEntityByUuid('node', $uuid);
    if (!$node instanceof NodeInterface || !$node->access('view')) {
      throw new NotFoundHttpException("No page '$uuid'.");
    }
    return $node;
  }

  private function sent(Request $request): array {
    return json_decode($request->getContent(), TRUE, flags: JSON_THROW_ON_ERROR);
  }

  private function named(NodeInterface $node): array {
    return ['id' => $node->uuid(), 'nid' => (int) $node->id()];
  }

  /**
   * The answer, or why there is none.
   *
   * As JSON either way: Drupal draws an exception as a web page.
   */
  private function answer(callable $work, int $status = 200): JsonResponse {
    try {
      return new JsonResponse($work(), $status);
    }
    catch (HttpException $refusal) {
      return new JsonResponse(
        ['message' => $refusal->getMessage()], $refusal->getStatusCode());
    }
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
    return $this->respond([
      'links' => $links,
      // Drupal lets whoever may add a page do so without a place in the menu.
      'mayAdd' => $this->entityTypeManager()
        ->getAccessControlHandler('menu_link_content')->createAccess(),
    ], 200, $cache);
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
