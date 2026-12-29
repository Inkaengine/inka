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
    foreach ([
      // Name, method, path, options.
      ['index', 'GET', '/hydra', []],
      ['find', 'GET', '/hydra/node', []],
      ['add', 'POST', '/hydra/node', []],
      ['save', 'PATCH', '/hydra/node/{uuid}', []],
      ['describe', 'GET', '/hydra/node/{uuid}/state', []],
      ['types', 'GET', '/hydra/type', []],
      ['fields', 'GET', '/hydra/type/{type}/fields', []],
      ['menu', 'GET', '/hydra/menu/{menu}', ['parameters' => ['menu' => ['type' => 'entity:menu']]]],
    ] as [$name, $method, $path, $options]) {
      $route = new Route($path, ['_controller' => CompanionController::class . "::$name"], [], $options);
      $routes->add("hydra_companion.$name", $route->setMethods([$method]));
    }
    $routes->addRequirements([
      '_hydra_companion_sign_in' => 'TRUE',
      // Only for a sign-in kept in a cookie, as everywhere else in Drupal.
      '_csrf_request_header_token' => 'TRUE',
    ]);
    $routes->addOptions(['_auth' => array_keys($this->authenticationProviders)]);
    return $routes;
  }

}
