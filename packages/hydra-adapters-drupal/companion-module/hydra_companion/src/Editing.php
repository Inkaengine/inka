<?php

declare(strict_types=1);

namespace Drupal\hydra_companion;

use Drupal\content_moderation\ContentModerationState;
use Drupal\content_moderation\ModerationInformationInterface;
use Drupal\content_moderation\StateTransitionValidationInterface;
use Drupal\Component\Datetime\TimeInterface;
use Drupal\Core\Entity\EntityFieldManagerInterface;
use Drupal\Core\Entity\EntityRepositoryInterface;
use Drupal\Core\Entity\EntityTypeManagerInterface;
use Drupal\Core\Field\EntityReferenceFieldItemListInterface;
use Drupal\Core\Field\FieldConfigInterface;
use Drupal\Core\Session\AccountInterface;
use Drupal\node\NodeInterface;
use Drupal\workflows\WorkflowInterface;
use Symfony\Component\HttpKernel\Exception\AccessDeniedHttpException;
use Symfony\Component\HttpKernel\Exception\UnprocessableEntityHttpException;

/**
 * Reading and saving a page as Drupal's own form would.
 *
 * JSON:API refuses every change to a page whose newest version is not the live
 * one, which is each published page somebody has started a draft of
 * (https://www.drupal.org/project/drupal/issues/2795279). It also leaves out the
 * check that a person may save in the state a page is in, so whoever may only
 * write drafts could change the live page.
 */
final class Editing {

  public function __construct(
    private readonly EntityTypeManagerInterface $entityTypeManager,
    private readonly EntityFieldManagerInterface $fieldManager,
    private readonly EntityRepositoryInterface $entityRepository,
    private readonly AccountInterface $account,
    private readonly TimeInterface $time,
    private readonly ?ModerationInformationInterface $moderation = NULL,
    private readonly ?StateTransitionValidationInterface $transitions = NULL,
  ) {}

  /**
   * The version of a page there is to edit: a draft newer than the live one, for
   * whoever may see it.
   */
  public function latest(NodeInterface $node): NodeInterface {
    if (!$this->hasDraft($node)) {
      return $node;
    }
    $storage = $this->entityTypeManager->getStorage('node');
    $draft = $storage->loadRevision($storage->getLatestRevisionId($node->id()));
    assert($draft instanceof NodeInterface);
    // JSON:API's conditions for giving it out as the working copy.
    $sees = $draft->access('view all revisions')
      && $this->account->hasPermission('view latest version')
      && ($this->account->hasPermission('view any unpublished content')
        || ($this->account->hasPermission('view own unpublished content')
          && $draft->getOwnerId() == $this->account->id()));
    return $sees ? $draft : $node;
  }

  /**
   * What the state dialog needs to know of a page.
   */
  public function describe(NodeInterface $live): array {
    $node = $this->latest($live);
    $hidden = $this->hasDraft($live) && $node->isDefaultRevision();
    $may_update = $node->access('update') && !$hidden;
    $workflow = $this->workflow($node);
    $answer = [
      'draft' => !$node->isDefaultRevision(),
      'live' => $live->isPublished(),
      'mayDelete' => $live->access('delete'),
      'mayUpdate' => $may_update,
      // Drupal changes an address only along with the live version.
      'mayMove' => $may_update && $node->isDefaultRevision() && $node->get('path')->access('edit'),
      'terms' => $may_update ? $this->termFields($node) : [],
    ];
    if (!$workflow) {
      $may_publish = $may_update && $node->get('status')->access('edit');
      return $answer + [
        'state' => NULL,
        'keeps' => $may_update,
        'transitions' => [],
        'mayPublish' => $may_publish,
      ];
    }
    $state = $this->state($workflow, $node);
    $transitions = $may_update
      ? $this->transitions->getValidTransitions($node, $this->account)
      : [];
    $away = array_filter($transitions, fn ($each) => $each->to()->id() !== $state->id());
    return $answer + [
      'state' => $this->describeState($state),
      // Staying where it is takes a transition too, from a state to itself.
      'keeps' => count($away) < count($transitions),
      'transitions' => array_values(array_map(fn ($each) => [
        'id' => $each->id(),
        'label' => $each->label(),
        'to' => $this->describeState($each->to()),
      ], $away)),
      'mayPublish' => (bool) array_filter(
        $transitions, fn ($each) => $each->to()->isPublishedState()),
    ];
  }

  /**
   * The fields a site has added to a content type.
   */
  public function fields(string $bundle): array {
    $fields = [];
    foreach ($this->fieldManager->getFieldDefinitions('node', $bundle) as $name => $field) {
      if ($field instanceof FieldConfigInterface) {
        $fields[] = [
          'name' => $name,
          'label' => (string) $field->getLabel(),
          'type' => $field->getType(),
          'required' => $field->isRequired(),
          'vocabulary' => $this->vocabulary($field),
        ];
      }
    }
    return $fields;
  }

  /** A new page, unpublished unless the site's workflow starts them otherwise. */
  public function create(string $bundle, array $values): NodeInterface {
    if (!$this->entityTypeManager->getStorage('node_type')->load($bundle)) {
      throw new UnprocessableEntityHttpException("No content type '$bundle'.");
    }
    $access = $this->entityTypeManager->getAccessControlHandler('node')
      ->createAccess($bundle, $this->account, [], TRUE);
    if (!$access->isAllowed()) {
      throw new AccessDeniedHttpException("You may not add a page of type '$bundle'.");
    }
    $node = $this->entityTypeManager->getStorage('node')->create([
      'type' => $bundle,
      'uid' => $this->account->id(),
    ]);
    assert($node instanceof NodeInterface);
    if (!$this->workflow($node)) {
      $node->setUnpublished();
    }
    return $this->write($node, $values);
  }

  /** Changes to the newest version of a page, as one new version. */
  public function save(NodeInterface $live, array $values): NodeInterface {
    $node = $this->latest($live);
    if ($this->hasDraft($live) && $node->isDefaultRevision()) {
      throw new AccessDeniedHttpException(
        'This page has a newer draft, which you may not see. Saving would lose it.');
    }
    $access = $node->access('update', $this->account, TRUE);
    if (!$access->isAllowed()) {
      throw new AccessDeniedHttpException('You may not change this page.');
    }
    $workflow = $this->workflow($node);
    if ($workflow) {
      $from = $this->state($workflow, $node);
      $to = $values['moderation_state'] ?? $from->id();
      $allowed = array_filter(
        $this->transitions->getValidTransitions($node, $this->account),
        fn ($each) => $each->to()->id() === $to);
      if (!$allowed) {
        throw new AccessDeniedHttpException($to === $from->id()
          ? sprintf("This page is '%s', and you may not save changes to it as that. Save it with another state.", $from->label())
          : sprintf("You may not take this page from '%s' to '%s'.", $from->label(), $to));
      }
    }
    return $this->write($node, $values);
  }

  /** Whether a page has a version newer than the live one. */
  private function hasDraft(NodeInterface $node): bool {
    return (bool) $this->moderation?->hasPendingRevision($node);
  }

  private function workflow(NodeInterface $node): ?WorkflowInterface {
    return $this->moderation?->getWorkflowForEntity($node);
  }

  private function state(WorkflowInterface $workflow, NodeInterface $node): ContentModerationState {
    return $workflow->getTypePlugin()->getState($node->get('moderation_state')->value);
  }

  private function describeState(ContentModerationState $state): array {
    return [
      'id' => $state->id(),
      'label' => $state->label(),
      'published' => $state->isPublishedState(),
      // Whether visitors get this version, or keep the one they have.
      'replacesLive' => $state->isDefaultRevisionState(),
    ];
  }

  /** The vocabulary a field holds terms of, or NULL for any other field. */
  private function vocabulary(FieldConfigInterface $field): ?string {
    if ($field->getType() !== 'entity_reference'
      || $field->getSetting('handler') !== 'default:taxonomy_term') {
      return NULL;
    }
    // A field over several has no one vocabulary to look its terms up in.
    $names = array_keys($field->getSetting('handler_settings')['target_bundles'] ?? []);
    return count($names) === 1 ? $names[0] : NULL;
  }

  /** The page's term fields this person may change, with what each holds. */
  private function termFields(NodeInterface $node): array {
    $fields = [];
    foreach ($node->getFieldDefinitions() as $name => $field) {
      $vocabulary = $field instanceof FieldConfigInterface ? $this->vocabulary($field) : NULL;
      $items = $node->get($name);
      if (!$vocabulary || !$items->access('edit')) {
        continue;
      }
      assert($items instanceof EntityReferenceFieldItemListInterface);
      $fields[] = [
        'name' => $name,
        'label' => (string) $field->getLabel(),
        'vocabulary' => $vocabulary,
        'many' => $field->getFieldStorageDefinition()->getCardinality() !== 1,
        'holds' => array_map(fn ($term) => [
          'id' => $term->uuid(),
          'name' => $this->entityRepository->getTranslationFromContext($term)->label(),
        ], array_values($items->referencedEntities())),
      ];
    }
    return $fields;
  }

  /**
   * Sets the values and saves a new version, or says why Drupal would not.
   *
   * @param array<string, mixed> $values
   *   Each field's value. A reference is a list of uuids.
   */
  private function write(NodeInterface $node, array $values): NodeInterface {
    foreach ($values as $name => $value) {
      if (!$node->hasField($name)) {
        throw new UnprocessableEntityHttpException("This page has no field '$name'.");
      }
      $items = $node->get($name);
      $before = clone $items;
      if ($items instanceof EntityReferenceFieldItemListInterface) {
        $type = $items->getFieldDefinition()->getSetting('target_type');
        $value = array_map(fn (string $uuid) =>
          $this->entityRepository->loadEntityByUuid($type, $uuid)
            ?? throw new UnprocessableEntityHttpException("'$name' has no $type '$uuid'."),
          $value);
      }
      if ($name === 'path') {
        // With what is there already, so that the address changes and the page
        // does not end up with two.
        $value += $items->isEmpty() ? [] : $items->first()->getValue();
      }
      $items->setValue($value);
      // An unchanged field is not a change this person has to be allowed.
      if (!$node->isNew() && $items->equals($before)) {
        continue;
      }
      if (!$items->access('edit', $this->account)) {
        throw new AccessDeniedHttpException(
          sprintf("You may not change '%s'.", $items->getFieldDefinition()->getLabel()));
      }
    }
    if (!$node->isNew()) {
      $node->setNewRevision();
      $node->setRevisionUserId($this->account->id());
      $node->setRevisionCreationTime($this->time->getRequestTime());
      $node->setRevisionLogMessage($values['revision_log'] ?? NULL);
      $node->setChangedTime($this->time->getRequestTime());
    }
    $violations = $node->validate();
    if (!$node->isNew()) {
      // Of what was sent, and of the state it would be saved in: something wrong
      // elsewhere in the page was wrong before.
      $violations->filterByFields(array_diff(
        array_keys($node->getFieldDefinitions()),
        [...array_keys($values), 'moderation_state'],
      ));
    }
    if (count($violations)) {
      $said = [];
      foreach ($violations as $violation) {
        $message = strip_tags((string) $violation->getMessage());
        // Beside a form's field it is clear which value is meant.
        [$name] = explode('.', $violation->getPropertyPath());
        $said[] = str_starts_with($message, 'This value') && $node->hasField($name)
          ? $node->getFieldDefinition($name)->getLabel() . ": $message"
          : $message;
      }
      throw new UnprocessableEntityHttpException(implode(' ', $said));
    }
    $node->save();
    return $node;
  }

}
