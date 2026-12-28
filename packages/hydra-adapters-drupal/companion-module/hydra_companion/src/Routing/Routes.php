<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\Routing;

use Drupal\Core\DependencyInjection\ContainerInjectionInterface;
use Drupal\hydra_companion\Controller\CompanionController;
use Symfony\Component\DependencyInjection\ContainerInterface;
use Symfony\Component\Routing\Route;
use Symfony\Component\Routing\RouteCollection;

/**
 * The module's routes, open to every way of signing in JSON:API is open to.
 *
 * Which ones a site has is only known at runtime, so this is a callback and not
 * a list in the routing file. Who may see what is decided per item, by Drupal's
 * own access checks, in the controller.
 */
final class Routes implements ContainerInjectionInterface {

  /**
   * @param array<string, mixed> $authenticationProviders
   *   The site's authentication providers, keyed by id.
   */
  public function __construct(private readonly array $authenticationProviders) {}

  public static function create(ContainerInterface $container): self {
    return new self($container->getParameter('authentication_providers'));
  }

  public function routes(): RouteCollection {
    $routes = new RouteCollection();
    $routes->add('hydra_companion.index', new Route('/hydra', [
      '_controller' => CompanionController::class . '::index',
    ]));
    $routes->add('hydra_companion.node', new Route('/hydra/node', [
      '_controller' => CompanionController::class . '::node',
    ]));
    $routes->add('hydra_companion.menu', new Route('/hydra/menu/{menu}', [
      '_controller' => CompanionController::class . '::menu',
    ], [], ['parameters' => ['menu' => ['type' => 'entity:menu']]]));
    $routes->addRequirements(['_custom_access' => CompanionController::class . '::access']);
    $routes->addOptions(['_auth' => array_keys($this->authenticationProviders)]);
    $routes->setMethods(['GET']);
    return $routes;
  }

}
