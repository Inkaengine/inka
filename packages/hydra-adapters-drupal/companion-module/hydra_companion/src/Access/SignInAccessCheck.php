<?php

declare(strict_types=1);

namespace Drupal\hydra_companion\Access;

use Drupal\Core\Access\AccessResult;
use Drupal\Core\Access\AccessResultInterface;
use Drupal\Core\Routing\Access\AccessInterface;
use Drupal\Core\Session\AccountInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Exception\UnauthorizedHttpException;

/**
 * Refuses a sign-in Drupal did not accept, rather than answer a visitor.
 *
 * Drupal takes a wrong or expired one for no sign-in at all. An editor would be
 * told their draft does not exist, and not that they need to sign in.
 */
final class SignInAccessCheck implements AccessInterface {

  public function access(Request $request, AccountInterface $account): AccessResultInterface {
    if ($request->headers->has('Authorization') && $account->isAnonymous()) {
      throw new UnauthorizedHttpException('Basic', 'The sign-in sent was not accepted.');
    }
    return AccessResult::allowed()->setCacheMaxAge(0);
  }

}
