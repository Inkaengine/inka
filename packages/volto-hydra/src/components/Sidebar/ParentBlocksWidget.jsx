/**
 * ParentBlocksWidget - Renders parent block settings in the sidebar.
 * Shows the chain of parent containers from root to the current block.
 *
 * The ‹ arrow always navigates UP one level (selects parent, closes current).
 *
 * Example hierarchy for text-1a inside col-1 inside columns-1:
 *   ‹ Columns     [...]   ← Click ‹ to deselect (go to page)
 *     [columns settings]
 *   ‹ Column      [...]   ← Click ‹ to select columns-1
 *     [column settings]
 *   ‹ Text        [...]   ← Click ‹ to select col-1 (current block, highlighted)
 *
 * Uses SidebarPortalTargetContext to redirect each block's Edit component's
 * SidebarPortal content to unique target elements for each block in the hierarchy.
 */

import React from 'react';
import PropTypes from 'prop-types';
import { createPortal } from 'react-dom';
import {
  getTemplateInstanceSchema,
  getTemplateBlockSettingsSchema,
  blockKindFromFlags,
  blockKindFlags,
} from './templateSettingsSchema';
import { useIntl } from 'react-intl';
import { useLocation } from 'react-router-dom';
import { cloneDeep, isEqual } from 'lodash';
import config from '@plone/volto/registry';
import { BlockDataForm } from '@plone/volto/components/manage/Form';
import { Icon } from '@plone/volto/components';
import leftArrowSVG from '@plone/volto/icons/left-key.svg';
import upSVG from '@plone/volto/icons/up-key.svg';
import downSVG from '@plone/volto/icons/down-key.svg';
import TemplateLockToggle from '../Toolbar/TemplateLockToggle';
import { SidebarPortalTargetContext } from './SidebarPortalTargetContext';
import DropdownMenu from '../Toolbar/DropdownMenu';
import ReadOnlyForm from './ReadOnlyForm';
import { getBlockById, updateBlockById, getResolvedSchema, getCommonAncestor, getAllContainerFields } from '../../utils/blockPath';
import { HydraSchemaProvider } from '../../context';
import { findTypeField } from '../../utils/blockSync';
import BlockTypeMenu from './BlockTypeMenu';
import { nestedStatus } from '@volto-hydra/helpers';
import { buildIdFieldMap } from '../../utils/blockPath';
import { sidebarBlockSchema } from '../../utils/sidebarBlockSchema';
import { PAGE_BLOCK_UID } from '@volto-hydra/hydra-js';
import { isRegionField } from '@volto-hydra/helpers/regionWidgets.js';
import { isBlockReadonly, templateIdToPath } from '@volto-hydra/helpers';
import LayoutSelector from './LayoutSelector';
import { flattenToAppURL } from '@plone/volto/helpers';
import { LinkedText } from '../../utils/linkedText';
import { withImageMetadata } from '../../utils/imageMetadata';
import {
  assignTemplate,
  instanceOf,
  isFixed,
  isReadOnly,
  slotOf,
  templateIdOf,
} from '@volto-hydra/helpers/templateMembership.js';

/**
 * Get the display title for a block type
 * For object_list items, looks up the itemSchema.title from the parent's field definition
 */
const getBlockTypeTitle = (blockType, blockPathMap, blockId) => {
  // Check if this is an object_list item via blockPathMap FIRST
  // (object_list items often don't have @type, so blockType may be undefined)
  const pathInfo = blockPathMap?.[blockId];
  if (pathInfo?.isObjectListItem) {
    // Look up title from blocksConfig — works for both typed items (e.g., 'text')
    // and virtual types (e.g., 'slateTable:rows')
    if (pathInfo.blockType) {
      const itemConfig = config.blocks?.blocksConfig?.[pathInfo.blockType];
      if (itemConfig?.title) return itemConfig.title;
    }

    // Fallback: derive from the region/field name (e.g., "subblocks" -> "Subblock")
    if (pathInfo.region) {
      const singular = pathInfo.region.replace(/s$/, '');
      return singular.charAt(0).toUpperCase() + singular.slice(1);
    }
  }

  if (!blockType) return 'Block';

  const blockConfig = config.blocks?.blocksConfig?.[blockType];
  return blockConfig?.title || blockType;
};

/**
 * Get parent chain for a block from blockPathMap
 * Returns array of parent block IDs from root to immediate parent
 */
const getParentChain = (blockId, blockPathMap) => {
  if (!blockId || !blockPathMap) return [];

  const parents = [];
  let currentId = blockId;

  while (currentId) {
    const pathInfo = blockPathMap[currentId];
    // Stop at PAGE_BLOCK_UID - it's the root, not a block to show in hierarchy
    if (pathInfo?.parentId && pathInfo.parentId !== PAGE_BLOCK_UID) {
      parents.unshift(pathInfo.parentId); // Add to front
      currentId = pathInfo.parentId;
    } else {
      break;
    }
  }

  return parents;
};

// getTemplateBlockSettingsSchema (a single `kind` dropdown replacing the fixed + readOnly
// checkboxes, with the inside-slot restriction) lives in the pure ./templateSettingsSchema
// module so it can be unit-tested without the React tree. Imported at the top of this file.

/** The rule warnings a resolved schema carries: `[{ field, title, message }]`. */
const ruleWarningsOf = (schema) =>
  Object.entries(schema?.properties || {})
    .filter(([, def]) => def?.hydraRuleWarning)
    .map(([field, def]) => ({ field, title: def.title || field, message: def.hydraRuleWarning }));

/**
 * The rule ERRORS on a block's regions: `[{ field, title, message }]`. A region
 * is not drawn as a widget in the form, so Volto has nowhere to show its error;
 * it is drawn here, with the warnings, as soon as the rule holds — the save is
 * refused for it (validateBlocksAgainstSchemas), so the author sees why first.
 */
const regionRuleErrorsOf = (schema) =>
  Object.entries(schema?.properties || {})
    .filter(([, def]) => def?.hydraRuleError && isRegionField(def))
    .map(([field, def]) => ({ field, title: def.title || field, message: def.hydraRuleError }));

/** Rule warnings and region rule errors, beside the fields they are about. */
const RuleWarnings = ({ warnings, errors = [] }) => (
  <>
    {errors.length > 0 && (
      <div className="hydra-field-errors" role="alert">
        {errors.map((e) => (
          <p key={e.field} className="hydra-field-error">
            <strong>{e.title}:</strong> <LinkedText text={e.message} />
          </p>
        ))}
      </div>
    )}
    {warnings.length > 0 && (
      <div className="hydra-field-warnings" role="status">
        {warnings.map((w) => (
          <p key={w.field} className="hydra-field-warning">
            <strong>{w.title}:</strong> <LinkedText text={w.message} />
          </p>
        ))}
      </div>
    )}
  </>
);

/** What a block is for: its `description`, which may link to its guidance. */
const BlockAbout = ({ blockConfig }) =>
  blockConfig?.description ? (
    <p className="hydra-block-about">
      <LinkedText text={blockConfig.description} />
    </p>
  ) : null;

/** The advice at the top of a block's settings: what it is for, then any region errors and warnings. */
const BlockAdvice = ({ blockConfig, warnings, errors }) => (
  <>
    <BlockAbout blockConfig={blockConfig} />
    <RuleWarnings warnings={warnings} errors={errors} />
  </>
);

/**
 * Single parent block section with header and settings
 * Renders the block's Edit component with SidebarPortal redirected to this section
 */
/**
 * Schema for template instance settings
 * Used by BlockDataForm to render a consistent form
 */
// getTemplateInstanceSchema (with editTemplate permission gating) lives in the pure,
// dependency-free ./templateSettingsSchema module so it can be unit-tested without the
// React/Volto component tree. Imported at the top of this file.

/** What the marker says out loud. */
const NESTED_STATUS_WORDING = {
  error: ['could not be saved', 'could not be saved'],
  warning: ['need attention', 'needs attention'],
  untranslated: ['are not translated yet', 'is not translated yet'],
  // Translated, then the original moved on: the words here are a revision
  // behind, which is a different job from never having been translated.
  stale: [
    'were translated before the original changed',
    'was translated before the original changed',
  ],
};

function nestedStatusLabel({ status, count }) {
  const [many, one] =
    NESTED_STATUS_WORDING[status] || NESTED_STATUS_WORDING.untranslated;
  return count === 1 ? `1 block inside ${one}` : `${count} blocks inside ${many}`;
}

/**
 * What a LOCKED template is, and how to change it (inka#774): shown in the
 * template's own section, where the canvas lock leads. Unlocking is done here,
 * with the reason spelled out, and still asked once more before it happens.
 */
const TemplateLockedInfo = ({ title, canEdit, onUnlock, layout }) => (
  <div className="template-locked-info">
    <p>
      {title ? <strong>{title}</strong> : 'This template'} is locked. Changes to
      it apply to every page using this template.
    </p>
    {layout && (
      <div className="template-locked-info-layout">
        <span className="template-locked-info-label">Layout</span>
        {layout}
      </div>
    )}
    <button
      type="button"
      className="ui button template-unlock-button"
      disabled={!onUnlock}
      title={
        canEdit
          ? 'Unlock this template to edit it'
          : 'You don’t have permission to edit this template (requires “Modify portal content”).'
      }
      onClick={() => onUnlock && onUnlock()}
    >
      Unlock template
    </button>
  </div>
);

const ParentBlockSection = ({
  blocksErrors = {},
  blockStatuses,
  blockId,
  blockType,
  blockData,
  parentId,
  index,
  isCurrentBlock,
  onSelectBlock,
  onChangeBlock,
  onBlockAction,
  blockMenuProps,
  convertTargetsFor,
  onConvertBlock,
  formData,
  pathname,
  intl,
  blockPathMap,
  liveBlockDataRef,
  templateEditMode,
  onChangeTemplateSettings,
  onToggleTemplateEditMode,
  templatePermissions,
  onChangeFormData,
  open = true, // a parent's settings are shown (the current block's always are)
  onToggleOpen,
}) => {
  // Get intl from context if not passed (needed for getTemplateInstanceSchema)
  const contextIntl = useIntl();
  // Errors are per block id already; untranslated copies are worked out by the
  // form (it is the page that knows what it was translated from).
  const nested = React.useMemo(
    () =>
      nestedStatus(blockData, {
        statuses: {
          ...Object.fromEntries(
            Object.keys(blocksErrors || {}).map((id) => [id, 'error']),
          ),
          // Per-block translation status: untranslated (copied, never
          // touched) or stale (its source changed since). Errors above win —
          // one stops a save, these are work still to do.
          ...(blockStatuses || {}),
        },
        idFieldMap: buildIdFieldMap(config.blocks.blocksConfig, intl || contextIntl),
      }),
    [blockData, blocksErrors, blockStatuses, intl, contextIntl],
  );
  // Store current block data in liveBlockDataRef on every render
  // This ensures child schemaEnhancers can see parent's current data
  if (liveBlockDataRef && blockData) {
    liveBlockDataRef.current[blockId] = blockData;
  }

  // Get pathInfo for template instance detection
  const pathInfo = blockPathMap?.[blockId];

  // This section IS a top-level template instance → it carries the lock/unlock
  // toggle (on this "blind" header bar) + the "Edit template" dropdown item, which
  // replace the old standalone Edit-template button. Locked (🔒) = not editing;
  // unlocked (🔓) = editing this template. Permission-gated on the template doc.
  const isThisTemplateInstance =
    !!pathInfo?.isTemplateInstance && !pathInfo?.isNestedTemplateInstance;
  // v2: templateEditMode is the set of unlocked instance ids. The instance's
  // block id IS its templateInstanceId (see the toggle handler in View.jsx).
  const isEditingThisTemplate = (templateEditMode || []).includes(blockId);
  const canEditTemplate =
    templatePermissions?.[templateIdOf(pathInfo)]?.can_edit ?? true;
  const canToggleTemplateEdit =
    isThisTemplateInstance && !!onToggleTemplateEditMode && canEditTemplate;
  // The handler decides unlock (warning modal) vs lock (decision modal) from the
  // instance's current membership, so we always pass the instance id.
  const toggleTemplateEdit = () => onToggleTemplateEditMode(blockId);

  const [menuOpen, setMenuOpen] = React.useState(false);
  const [menuButtonRect, setMenuButtonRect] = React.useState(null);
  const menuButtonRef = React.useRef(null);

  const title = getBlockTypeTitle(blockType, blockPathMap, blockId);

  // The types this block can be changed to (the toolbar's "Convert to…" list).
  // A block that can't be edited, or has nowhere to go, keeps a plain title.
  const [typeMenuRect, setTypeMenuRect] = React.useState(null);
  const titleRef = React.useRef(null);
  const convertTargets =
    blockId !== PAGE_BLOCK_UID &&
    convertTargetsFor &&
    onConvertBlock &&
    !isBlockReadonly(blockData, templateEditMode)
      ? convertTargetsFor(blockId)
      : [];
  const openTypeMenu = () => {
    if (titleRef.current) setTypeMenuRect(titleRef.current.getBoundingClientRect());
  };
  // Use sidebar-properties for current block (backwards compat), parent-sidebar-{id} for parents
  const targetId = isCurrentBlock ? 'sidebar-properties' : `parent-sidebar-${blockId}`;
  // A parent's settings go into the element this section draws itself, which
  // is not in the document yet while the section first renders: looked up by
  // id then, the settings were left out until something else re-rendered the
  // sidebar, and came in a frame or more later, pushing the selected block's
  // row and settings down. Held as a callback ref, the element arrives as it
  // is attached, and the re-render it causes happens before the browser draws.
  const [ownTarget, setOwnTarget] = React.useState(null);
  const sectionTarget = isCurrentBlock ? document.getElementById(targetId) : ownTarget;

  // Get the Edit component for this block type
  // Skip Edit component if disableCustomSidebarEditForm is set (e.g., slateTable's Edit expects specific data structures)
  // For readonly blocks, use the View component instead (like Volto core does)
  // Use shared isBlockReadonly to handle template edit mode correctly
  const blockConfig = config.blocks?.blocksConfig?.[blockType];
  const useSchemaOnly = blockConfig?.disableCustomSidebarEditForm;
  const isReadonly = isBlockReadonly(blockData, templateEditMode);
  // Read-only blocks render through ReadOnlyForm (below), never an editable Edit
  // component (nor a hidden View, which produced no sidebar form and left view-less
  // read-only blocks with an empty panel). So a read-only block always shows its
  // values as static text, and never an editable input.
  const BlockEdit = useSchemaOnly || isReadonly ? null : blockConfig?.edit;

  // Get schema for fallback rendering (when no Edit component or disableCustomSidebarEditForm)
  const schema = !BlockEdit ? sidebarBlockSchema(blockPathMap, blockId) : null;

  // Field rules that SAY something rather than refuse it. A warning is
  // deliberately not a validator — it must not block the save — so it has no
  // route through Volto's error machinery and is drawn by this widget, from the
  // resolved schema: for EVERY block, whether its sidebar is a form built from
  // that schema or its own Edit component (the text block's is).
  const resolvedSchema = isReadonly ? null : schema || getResolvedSchema(pathInfo, blockPathMap);
  const ruleWarnings = isReadonly ? [] : ruleWarningsOf(resolvedSchema);
  const regionRuleErrors = isReadonly ? [] : regionRuleErrorsOf(resolvedSchema);

  // Compute a key suffix that changes when parent's block sync state changes.
  // This forces BlockEdit to remount when parent's typeField changes, ensuring child gets fresh schema.
  // Without this, Volto's BlockEdit caches its internal form and doesn't re-render with new schema.
  const parentSchemaKey = React.useMemo(() => {
    if (!parentId || !liveBlockDataRef?.current) return '';
    const parentBlock = liveBlockDataRef.current[parentId];
    if (!parentBlock) return '';
    const parentConfig = config.blocks?.blocksConfig?.[parentBlock['@type']];
    const parentTypeField = findTypeField(parentConfig, contextIntl);
    if (!parentTypeField) return '';
    return `-parent-${parentTypeField}:${parentBlock[parentTypeField] || 'none'}`;
  }, [parentId, liveBlockDataRef?.current?.[parentId], contextIntl]);

  const handleMenuClick = (e) => {
    e.stopPropagation();
    if (menuButtonRef.current) {
      setMenuButtonRect(menuButtonRef.current.getBoundingClientRect());
    }
    setMenuOpen(!menuOpen);
  };

  return (
    <div className="sidebar-section parent-block-section">
      <div
        className="sidebar-section-header sticky-header"
        data-is-current={isCurrentBlock}
        data-block-id={blockId}
      >
        <div className="parent-nav">
          {blockId !== PAGE_BLOCK_UID && (
            <button
              className="nav-back"
              onClick={() => onSelectBlock(parentId || null)}
              title={parentId ? 'Go to parent' : 'Deselect block'}
            >
              <Icon name={leftArrowSVG} size="24px" />
            </button>
          )}
          {/* The current block's title is its type: a dropdown of the types it
              can be changed to. A parent's title selects that parent. */}
          {isCurrentBlock && convertTargets.length > 0 ? (
            <button
              ref={titleRef}
              type="button"
              className="nav-title nav-title--type-menu"
              data-testid="block-type-dropdown"
              aria-haspopup="menu"
              aria-expanded={!!typeMenuRect}
              onClick={() => (typeMenuRect ? setTypeMenuRect(null) : openTypeMenu())}
              title={`Change ${title} to another type`}
            >
              {title} <span aria-hidden="true">▾</span>
            </button>
          ) : (
            <button
              ref={titleRef}
              className="nav-title"
              onClick={() => onSelectBlock(blockId)}
              title={`Select ${title}`}
            >
              {title}
            </button>
          )}
          {typeMenuRect && (
            <BlockTypeMenu
              anchorRect={typeMenuRect}
              anchorRef={titleRef}
              currentTitle={title}
              targets={convertTargets}
              onPick={(newType) => onConvertBlock(blockId, newType)}
              onClose={() => setTypeMenuRect(null)}
            />
          )}
          {/* What the blocks INSIDE need. A blind is collapsed, so a teaser
              three levels down that refuses to save — or still holds the
              language it was copied from — is invisible until someone goes
              looking. One marker, whatever the reason: the status it shows is
              the worst one under it. */}
          {nested && (
            <span
              className={`nested-status nested-status--${nested.status}`}
              data-nested-status={nested.status}
              data-nested-count={nested.count}
              title={nestedStatusLabel(nested)}
              aria-label={nestedStatusLabel(nested)}
            />
          )}
        </div>
        <div className="block-actions-menu" style={{ display: 'flex', alignItems: 'center', gap: '2px' }}>
          {/* Toolbar action buttons (e.g., add row/column for tables) */}
          {(() => {
            const pathInfo = blockPathMap?.[blockId];
            const toolbarActions = pathInfo?.actions?.toolbar || [];
            if (toolbarActions.length === 0 || !onBlockAction) return null;
            const actionsRegistry = config.settings.hydraActions || {};
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: '1px' }}>
                {toolbarActions.map((actionId) => {
                  const actionDef = actionsRegistry[actionId] || { label: actionId };
                  return (
                    <button
                      key={actionId}
                      title={actionDef.label}
                      onClick={() => onBlockAction(actionId, blockId)}
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: '4px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderRadius: 'var(--radius-xs)',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--color-surface-sunken)')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'none')}
                    >
                      {actionDef.icon ? (
                        <Icon name={actionDef.icon} size="18px" />
                      ) : (
                        actionDef.label
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })()}
          {/* The ONE shared template lock/unlock control (same component the quanta
              toolbar renders) — a whole-template action shown on the instance's row. */}
          {isThisTemplateInstance && onToggleTemplateEditMode && (
            <TemplateLockToggle
              instanceId={blockId}
              editing={isEditingThisTemplate}
              canEdit={canEditTemplate}
              onToggle={onToggleTemplateEditMode}
              variant="sidebar"
            />
          )}
          {/* A parent's settings are closed when a block is selected, so the
              block's own come first; this opens them again. */}
          {!isCurrentBlock && onToggleOpen && (
            <button
              className="parent-toggle"
              aria-expanded={open}
              aria-controls={targetId}
              title={open ? 'Hide settings' : 'Show settings'}
              aria-label={open ? 'Hide settings' : 'Show settings'}
              onClick={() => onToggleOpen(blockId)}
            >
              <Icon name={open ? upSVG : downSVG} size="20px" />
            </button>
          )}
          <button
            ref={menuButtonRef}
            className="menu-trigger"
            title="Block actions"
            onClick={handleMenuClick}
          >
            •••
          </button>
          {menuOpen && (
            <DropdownMenu
              {...blockMenuProps(blockId)}
              menuButtonRect={menuButtonRect}
              onClose={() => setMenuOpen(false)}
              // "Convert to…" opens the type list under the block's title here,
              // the same targets the toolbar's chooser offers.
              onOpenConvertChooser={openTypeMenu}
            />
          )}
        </div>
      </div>

      {/* Portal target for parent blocks only - they render their own sidebar content
          Current block's #sidebar-properties is a static element in Sidebar.jsx */}
      {/* Hidden rather than removed when closed: the parent's Edit component
          stays mounted and keeps portalling into it. */}
      {!isCurrentBlock && (
        <div
          id={targetId}
          ref={setOwnTarget}
          className="sidebar-section-content parent-block-settings"
          hidden={!open}
        />
      )}

      {/* Render Edit component for sidebar content
          We take full control - SidebarPortal only renders when context is set
          Parent blocks: render to their own target div
          Current block: render to sidebar-properties */}
      {/* A block with its own Edit component renders its own sidebar, so the
          block advice (what it is for, rule warnings) goes beside it here (the schema form below draws it
          inside itself). */}
      {BlockEdit && (() => {
        const targetElement = sectionTarget;
        return targetElement
          ? createPortal(<BlockAdvice blockConfig={blockConfig} warnings={ruleWarnings} errors={regionRuleErrors} />, targetElement)
          : null;
      })()}
      {BlockEdit && (
        <HydraSchemaProvider value={{ blockPathMap, currentBlockId: blockId, formData, blocksConfig: config.blocks?.blocksConfig, liveBlockDataRef, onChangeBlock }}>
          <SidebarPortalTargetContext.Provider value={targetId}>
            {/* Hidden container - Edit component's center content is hidden, only sidebar renders */}
            {/* Key includes parentSchemaKey to force remount when parent's block sync changes */}
            <div key={`${blockId}${parentSchemaKey}`} style={{ display: 'none' }}>
              <BlockEdit
                type={blockType}
                id={blockId}
                data={blockData}
                selected={true}
                index={index}
                properties={formData}
                pathname={pathname}
                intl={intl}
                manage={true}
                onChangeBlock={onChangeBlock}
                onChangeField={() => {}}
                // For parent blocks, use no-op to prevent Edit components from changing
                // selection when they initialize/render. This was causing parent blocks
                // to get selected when clicking on child blocks (e.g., empty blocks).
                // For current block, use real onSelectBlock for sub-selections.
                onSelectBlock={isCurrentBlock ? onSelectBlock : () => {}}
                // These are needed but not used for sidebar-only rendering
                onMoveBlock={() => {}}
                onDeleteBlock={() => {}}
                onAddBlock={() => {}}
                onFocusPreviousBlock={() => {}}
                onFocusNextBlock={() => {}}
                handleKeyDown={() => {}}
                block={blockId}
                blocksConfig={config.blocks?.blocksConfig}
                navRoot={{}}
                contentType={formData?.['@type']}
              />
            </div>
          </SidebarPortalTargetContext.Provider>
        </HydraSchemaProvider>
      )}

      {/* Fallback: If no Edit component but has schema, render BlockDataForm directly.
          NOT for a read-only block: that one renders its values as static text
          through ReadOnlyForm below, and rendering an editable form as well —
          however thoroughly disabled — means every widget has to honour
          `isDisabled` for the panel to be trustworthy. Volto's object browser
          does not: it disables its browse button but still renders a typeable
          <input> for an empty field, so a locked block had a box an author
          could type into whose value was then dropped on the way out. A form
          that isn't rendered has nothing to lock. */}
      {!BlockEdit && schema && !isReadonly && !pathInfo?.isTemplateInstance && (() => {
        const formSchema = schema;
        const formContent = (
          <HydraSchemaProvider value={{ blockPathMap, currentBlockId: blockId, formData, blocksConfig: config.blocks?.blocksConfig, liveBlockDataRef, onChangeBlock }}>
            <>
            <BlockAdvice blockConfig={blockConfig} warnings={ruleWarnings} errors={regionRuleErrors} />
            <BlockDataForm
              errors={blocksErrors?.[blockId] ? { [blockId]: blocksErrors[blockId] } : {}}
              schema={formSchema}
              onChangeField={(fieldId, value, itemInfo) => {
                // Belt and braces: the widgets are disabled, and a change that
                // reaches here anyway (a widget that ignores `isDisabled`) is
                // not written to a block the page may not edit.
                if (isReadonly) return;
                // A field id is the schema's property name: a plain key in the
                // block, never a path (dots are for field rules and markers).
                // An image widget hands over the image's metadata as well; it
                // goes beside the field, as the canvas's image editor puts it.
                onChangeBlock(blockId, withImageMetadata({ ...blockData, [fieldId]: value }, value, itemInfo));
              }}
              onChangeBlock={(id, data) => {
                onChangeBlock(id, data);
              }}
              formData={blockData}
              block={blockId}
              applySchemaEnhancers={true}
            />
            </>
          </HydraSchemaProvider>
        );
        // Portal to the target element (sidebar-properties for current, parent-sidebar-{id} for parents)
        const targetElement = sectionTarget;
        return targetElement ? createPortal(formContent, targetElement) : null;
      })()}

      {/* Read-only block (fixed/readonly template chrome, or a readonly block in
          normal mode): render its schema fields as static text, never editable. */}
      {schema && isReadonly && !pathInfo?.isTemplateInstance && (() => {
        const targetElement = sectionTarget;
        return targetElement
          ? createPortal(
              <ReadOnlyForm schema={schema} formData={blockData} />,
              targetElement,
            )
          : null;
      })()}

      {/* Template instance settings form — only for top-level, not nested */}
      {pathInfo?.isTemplateInstance && !pathInfo?.isNestedTemplateInstance && onChangeTemplateSettings && (() => {
        // Template instance settings: name / save location. These are the TEMPLATE'S
        // OWN metadata (its document title + where it lives), so read them from the
        // cached template document — NOT the instance block, which only carries them
        // right after "Make Template". The doc is fetched + cached during the merge and
        // passed here as templatePermissions; onChangeTemplateSettings writes edits back
        // into it, so it stays the live source of truth. Editable only while editing.
        const tplDoc = templatePermissions?.[templateIdOf(pathInfo)];
        const tplDocId = tplDoc?.['@id'];
        const tplLocation =
          tplDocId && tplDocId.lastIndexOf('/') > 0
            ? flattenToAppURL(tplDocId.slice(0, tplDocId.lastIndexOf('/')))
            : undefined;
        const templateFormData = {
          title: tplDoc?.title,
          // Short name = the template's URL id (its filename). Empty for a brand-new
          // template until the author sets it (or it's derived from the name at save).
          id: tplDoc?.id,
          // A pending Save-Location edit lives on the doc's `folder`; otherwise show
          // where the template currently lives (its @id's parent folder).
          folder:
            tplDoc?.folder ||
            (tplLocation ? [{ '@id': tplLocation, title: tplLocation }] : undefined),
        };
        // The Short name is only editable for a not-yet-saved template; renaming a
        // saved template's id is a move (out of scope here).
        // Where a template can be saved depends on its type: only the
        // template's own document says which type that is. (While a new
        // template's id is being changed, the document briefly isn't under
        // the new id yet; the form shows nothing of it then.)
        const templateSchema = getTemplateInstanceSchema(contextIntl, {
          idEditable: !!tplDoc?._isNew,
          templateType: tplDoc?.['@type'],
        });
        // The layouts the template's region allows, when this template is one
        // of them and there is another to switch to: the choice the region's
        // own control offers, here beside the template it replaces (inka#774).
        // Layouts are applied to a region of the page.
        const regionLayouts =
          pathInfo.parentId === PAGE_BLOCK_UID && onChangeFormData
            ? getAllContainerFields(
                PAGE_BLOCK_UID,
                blockPathMap,
                formData,
                config.blocks.blocksConfig,
                contextIntl,
                templateEditMode,
              ).find((f) => f.region === pathInfo.region)?.allowedLayouts
            : null;
        const isLayout = (regionLayouts || []).some(
          (l) => l && templateIdToPath(l) === templateIdToPath(templateIdOf(pathInfo)),
        );
        const layoutChoice =
          isLayout && regionLayouts.length > 1 ? (
            <LayoutSelector
              formData={formData}
              onChangeFormData={onChangeFormData}
              allowedLayouts={regionLayouts}
              region={pathInfo.region}
            />
          ) : null;
        const formContent = isEditingThisTemplate ? (
          <HydraSchemaProvider value={{ blockPathMap, currentBlockId: blockId, formData, blocksConfig: config.blocks?.blocksConfig, liveBlockDataRef, onChangeBlock }}>
            <BlockDataForm
              schema={templateSchema}
              onChangeField={(fieldId, value) => {
                onChangeTemplateSettings(blockId, { [fieldId]: value });
              }}
              formData={templateFormData}
              block={blockId}
            />
          </HydraSchemaProvider>
        ) : isCurrentBlock ? (
          // Locked: what the template is and how to unlock it. Its name and
          // location are only fields to fill in once it is being edited;
          // shown read-only here they repeated what this already says.
          <TemplateLockedInfo
            title={tplDoc?.title}
            canEdit={canEditTemplate}
            onUnlock={canToggleTemplateEdit ? toggleTemplateEdit : null}
            layout={layoutChoice}
          />
        ) : null;
        const targetElement = sectionTarget;
        return targetElement && formContent
          ? createPortal(formContent, targetElement)
          : null;
      })()}

      {/* Template block settings form - shown when editing a block inside a template during edit mode */}
      {(() => {
        // Check if this block is inside the template being edited. object_list items
        // (slides, rows) are template members too — every block in a template can set
        // fixed/readOnly, so they show this panel as well. Only the template-instance
        // host block itself is excluded (it's the container, not a member).
        const isBlockInEditedTemplate =
          !pathInfo?.isTemplateInstance &&
          blockData &&
          templateIdOf(blockData) &&
          (templateEditMode || []).includes(instanceOf(blockData));

        if (!isBlockInEditedTemplate) return null;

        // fixed-XOR-inside-slot: a block is "inside a slot" when any ancestor is a slot
        // (a template block that is neither fixed nor readOnly). Inside a slot the only
        // allowed kind is `slot`, so the dropdown drops the fixed-bearing options.
        const isInsideSlot = (bid) => {
          let pid = blockPathMap[bid]?.parentId;
          while (pid) {
            const anc = getBlockById(formData, blockPathMap, pid);
            if (!anc) break;
            if (instanceOf(anc) && !isFixed(anc) && !isReadOnly(anc)) return true;
            pid = blockPathMap[pid]?.parentId;
          }
          return false;
        };
        const insideSlot = isInsideSlot(blockId);
        // Build form data with current template block settings — `kind` is derived from the
        // block's fixed/readOnly flags (the single dropdown replaces the two checkboxes).
        const templateBlockFormData = {
          slotId: slotOf(blockData) || '',
          kind: blockKindFromFlags(isFixed(blockData), isReadOnly(blockData)),
        };
        const templateBlockSchema = getTemplateBlockSettingsSchema({ insideSlot });
        const formContent = (
          <HydraSchemaProvider value={{ blockPathMap, currentBlockId: blockId, formData, blocksConfig: config.blocks?.blocksConfig, liveBlockDataRef, onChangeBlock }}>
            <BlockDataForm
              // A template rule's refusal is about this block's slot, so it is
              // shown on its Slot ID, where it is fixed.
              errors={
                blocksErrors?.[blockId]?._layout
                  ? { [blockId]: { slotId: [blocksErrors[blockId]._layout.message] } }
                  : {}
              }
              schema={templateBlockSchema}
              onChangeField={(fieldId, value) => {
                const newBlockData = cloneDeep(blockData);
                if (fieldId === 'kind') {
                  // Map the chosen kind back to its fixed/readOnly flags.
                  const { fixed, readOnly } = blockKindFlags(value);
                  assignTemplate(newBlockData, { fixed, readOnly });
                } else if (fieldId === 'slotId') {
                  assignTemplate(newBlockData, { slot: value });
                } else {
                  newBlockData[fieldId] = value;
                }
                onChangeBlock(blockId, newBlockData);
              }}
              formData={templateBlockFormData}
              block={blockId}
              applySchemaEnhancers={false}
            />
          </HydraSchemaProvider>
        );
        // Portal each block's template settings to ITS OWN target — the current
        // block's dedicated #sidebar-template-settings area, a parent's into its own
        // #parent-sidebar-{id} section — the same per-block routing the regular
        // settings use above. A single shared target stacked EVERY hierarchy block's
        // template settings into the current block's area (showing it twice).
        const targetElement = isCurrentBlock
          ? document.getElementById('sidebar-template-settings')
          : sectionTarget;
        return targetElement ? createPortal(formContent, targetElement) : null;
      })()}
    </div>
  );
};

// A layout effect on the client (React warns about one on the server).
const useClientLayoutEffect =
  typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/**
 * How long the sidebar keeps a new selection's settings in place after it
 * last moved, once they and the page's form are drawn.
 */
const SETTLE_MS = 2000;
/** And at most, however long its sections keep moving (or a container's settings, which have neither). */
const SETTLE_MAX_MS = 8000;

/**
 * Scroll the sidebar so the selected block's settings start right under the
 * stuck rows above them (the page's, its parents', its own), and keep them
 * there while the sidebar settles: until the author scrolls or reaches into
 * it, or until its settings and the page's form are drawn and nothing in it
 * has moved for SETTLE_MS (SETTLE_MAX_MS at most). Returns the stop.
 *
 * This used to poll every 100ms for up to 2s, waiting for a form or a text
 * box to appear in the settings, and scroll once when one did. So the new
 * hierarchy was drawn first where the old scroll left it and jumped a frame or
 * more later; a block whose settings have neither (a container's) jumped
 * when the polling gave up, two seconds after it was selected, under an author
 * who had scrolled meanwhile; and a section that filled in after the scroll
 * moved the settings away again. Placed in a layout effect, and again from a
 * ResizeObserver (which runs after layout and before paint) as each section
 * fills in, the settings are where they belong in every frame drawn.
 *
 * With `tail` (a block selected, Mineral), the sidebar is given room under
 * the settings, --inka-sidebar-tail, so that however short they are they can
 * be brought to its top: the parents' and the page's settings, open above
 * them, are then reached by scrolling up. Without it (the page selected) the
 * room is taken away.
 */
export function holdSettingsInView(scroller, settings, { tail = false } = {}) {
  const TAIL = '--inka-sidebar-tail';
  const makeRoom = (stuck) => {
    if (!tail) {
      scroller.style.removeProperty(TAIL);
      return;
    }
    const had = parseFloat(scroller.style.getPropertyValue(TAIL)) || 0;
    const settingsTop =
      settings.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop;
    const below = scroller.scrollHeight - had - settingsTop;
    const need = Math.max(0, Math.ceil(scroller.clientHeight - stuck - below));
    if (need !== had) scroller.style.setProperty(TAIL, `${need}px`);
  };
  const place = () => {
    const headers = scroller.querySelectorAll(
      '.sidebar-section-header.sticky-header',
    );
    const current = scroller.querySelector(
      '.sidebar-section-header.sticky-header[data-is-current="true"]',
    );
    let stuck = 0;
    for (const header of headers) {
      stuck += header.offsetHeight;
      if (header === current) break;
    }
    makeRoom(stuck);
    const offset =
      settings.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      stuck;
    if (Math.abs(offset) >= 1) scroller.scrollTop += offset;
    placedAt = scroller.scrollTop;
  };
  let placedAt = null;

  let quietTimer = null;
  let maxTimer = null;
  let resizeObserver = null;
  const userEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
  // Scrolled from anywhere else (a scrollbar, a script): theirs from now on.
  const onScroll = () => {
    if (Math.abs(scroller.scrollTop - placedAt) > 1) stop();
  };
  const stop = () => {
    clearTimeout(quietTimer);
    clearTimeout(maxTimer);
    if (resizeObserver) resizeObserver.disconnect();
    userEvents.forEach((type) => scroller.removeEventListener(type, stop));
    scroller.removeEventListener('scroll', onScroll);
  };
  // Not before the page's own form and the block's settings are drawn: the
  // page's form is above the settings, and on a busy machine it can come in
  // well after them and push them out of view.
  const drawn = () =>
    !!settings.querySelector('form, [role="textbox"]') &&
    !!scroller.querySelector('#sidebar-metadata form');
  const settleLater = () => {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => (drawn() ? stop() : settleLater()), SETTLE_MS);
  };

  place();
  settleLater();
  maxTimer = setTimeout(stop, SETTLE_MAX_MS);
  // The author takes over: their scroll, or a click or a key in the sidebar.
  userEvents.forEach((type) =>
    scroller.addEventListener(type, stop, { passive: true }),
  );
  scroller.addEventListener('scroll', onScroll, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      place();
      settleLater();
    });
    // Everything that takes room in the sidebar: its own parts, and the rows
    // and settings of the hierarchy (their sections are display: contents).
    scroller
      .querySelectorAll(':scope > *, #sidebar-parents .sidebar-section > *')
      .forEach((el) => resizeObserver.observe(el));
  }
  return stop;
}

/** The parent whose settings the author is reading changed (detail: its uid, or null). */
export const IN_VIEW_EVENT = 'inka-block-in-view';

/**
 * Which parent's settings the author is reading, scrolled up from the
 * selected block's (Mineral): the deepest open parent whose settings have
 * come down to the upper third of the sidebar. Null while the selected
 * block's own settings are there, or once the page's are.
 */
export function parentInView(scroller) {
  const line =
    scroller.getBoundingClientRect().top + scroller.clientHeight / 3;
  const own = document.getElementById('sidebar-properties');
  if (own && own.getBoundingClientRect().top <= line) return null;
  const parents = [...scroller.querySelectorAll('.parent-block-settings')];
  for (let i = parents.length - 1; i >= 0; i--) {
    const settings = parents[i];
    // Closed, or nothing in it: the author reads no settings of it.
    if (settings.hidden || !settings.offsetParent) continue;
    if (settings.getBoundingClientRect().top <= line) {
      return settings.id.replace(/^parent-sidebar-/, '');
    }
  }
  return null;
}

/**
 * ParentBlocksWidget - Main component
 * Renders the parent chain for the selected block with settings forms
 */
const ParentBlocksWidget = ({
  blockStatuses,
  selectedBlock,
  multiSelected = [],
  // blockId → { field: [messages] }, from the last refused save. Volto's
  // InlineForm takes `errors` keyed the same way and marks the field, so the
  // author sees WHICH field is wrong where they would fix it — the toast only
  // names the block.
  blocksErrors = {},
  formData,
  blockPathMap,
  onSelectBlock,
  onChangeBlock,
  onBlockAction,
  blockMenuProps, // (blockId) => a block's ⋯ menu, the same the Quanta toolbar draws
  convertTargetsFor,
  onConvertBlock,
  templateEditMode,
  onChangeTemplateSettings,
  onToggleTemplateEditMode,
  templatePermissions,
  onChangeFormData,
}) => {
  const isMultiSelected = multiSelected.length > 1;
  const [isClient, setIsClient] = React.useState(false);
  const prevSelectedBlockRef = React.useRef(null);
  // The parents whose chevron the author clicked. Mineral: each block
  // selected starts with its parents' settings open, just above its own,
  // which the sidebar brings to its top; scrolling up reads outward, parent
  // by parent, to the page, with nothing to click open. A click on a
  // parent's chevron closes it, until the next block is selected.
  const [openParents, setOpenParents] = React.useState({ for: null, ids: [] });
  const toggledParentIds =
    openParents.for === selectedBlock ? openParents.ids : [];
  const isParentOpen = (parentId) => !toggledParentIds.includes(parentId);
  const toggleParentOpen = React.useCallback(
    (parentId) =>
      setOpenParents((prev) => {
        const ids = prev.for === selectedBlock ? prev.ids : [];
        return {
          for: selectedBlock,
          ids: ids.includes(parentId)
            ? ids.filter((id) => id !== parentId)
            : [...ids, parentId],
        };
      }),
    [selectedBlock],
  );
  const intl = useIntl();
  const location = useLocation();
  const pathname = location?.pathname || '';

  // Track live block data from each form's internal state
  // This ref is updated synchronously when any block's form changes,
  // so child schemaEnhancers see fresh parent data immediately
  const liveBlockDataRef = React.useRef({});

  // Wrapper that captures block data changes before propagating to parent
  const handleBlockChange = React.useCallback((blockId, newBlockData) => {
    // Skip no-op changes: BlockEdit/BlockDataForm applies schema defaults on
    // mount/update, calling onChangeBlock even when data hasn't actually changed.
    // Without this guard, selecting a block causes parent blocks to re-render
    // (schema defaults → onChangeBlock → onChangeFormData → setState → re-render)
    // which flickers the toolbar/outline.
    const oldData = liveBlockDataRef.current[blockId] ??
      getBlockById(formData, blockPathMap, blockId);
    if (isEqual(oldData, newBlockData)) {
      return;
    }
    // Update ref immediately (synchronous, no React batching)
    liveBlockDataRef.current = { ...liveBlockDataRef.current, [blockId]: newBlockData };
    // Propagate to parent
    onChangeBlock(blockId, newBlockData);
  }, [onChangeBlock, formData, blockPathMap]);

  React.useEffect(() => {
    setIsClient(true);
  }, []);

  // Bring the selected block's settings into view when the selection changes:
  // in the frame the new hierarchy is first drawn, and held there while its
  // sections fill in (see holdSettingsInView).
  useClientLayoutEffect(() => {
    if (!isClient || !selectedBlock) return undefined;

    // Only scroll when selecting a different block
    if (prevSelectedBlockRef.current === selectedBlock) return undefined;
    prevSelectedBlockRef.current = selectedBlock;

    // A block selected as the editor opens (the page's title) comes before
    // the sidebar has drawn its settings: wait for them, a frame at a time.
    let stop = null;
    let frame = null;
    let tries = 0;
    const start = () => {
      frame = null;
      const scroller = document.querySelector('.sidebar-content-wrapper');
      const settings = document.getElementById('sidebar-properties');
      if (!scroller || !settings) {
        if (++tries < 120) frame = requestAnimationFrame(start);
        return;
      }
      stop = holdSettingsInView(scroller, settings, {
        tail: selectedBlock !== PAGE_BLOCK_UID,
      });
    };
    start();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (stop) stop();
    };
  }, [isClient, selectedBlock]);

  // Mineral: as the author scrolls up from the selected block's settings
  // into a parent's, that parent's row is marked (data-in-view) and the page
  // is told (IN_VIEW_EVENT, sent on by View as HIGHLIGHT_BLOCK) to draw a
  // light line round it. Only a mark: the selection, and the toolbar with
  // it, stay on the block the author picked, so scrolling back down still
  // finds its settings.
  React.useEffect(() => {
    if (!isClient) return undefined;
    const scroller = document.querySelector('.sidebar-content-wrapper');
    if (!scroller) return undefined;
    let frame = null;
    let shown = null;
    const mark = (uid) => {
      scroller
        .querySelectorAll('.sidebar-section-header[data-in-view]')
        .forEach((header) => header.removeAttribute('data-in-view'));
      if (!uid) return;
      scroller
        .querySelectorAll('.sidebar-section-header[data-block-id]')
        .forEach((header) => {
          if (header.getAttribute('data-block-id') === uid) {
            header.setAttribute('data-in-view', 'true');
          }
        });
    };
    const tell = (uid) =>
      window.dispatchEvent(new CustomEvent(IN_VIEW_EVENT, { detail: uid }));
    const update = () => {
      frame = null;
      const uid =
        selectedBlock && selectedBlock !== PAGE_BLOCK_UID
          ? parentInView(scroller)
          : null;
      if (uid === shown) return;
      shown = uid;
      mark(uid);
      tell(uid);
    };
    const onScroll = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    update();
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
      if (shown) {
        mark(null);
        tell(null);
      }
    };
  }, [isClient, selectedBlock]);

  if (!isClient) {
    return null;
  }
  const parentsTarget = document.getElementById('sidebar-parents');
  if (!parentsTarget) {
    return null;
  }

  // Page-level or no selection: still render the multi-select bar if any
  if (!selectedBlock || selectedBlock === PAGE_BLOCK_UID) {
    if (multiSelected.length > 0) {
      const commonAncestor = getCommonAncestor(blockPathMap, multiSelected);
      return createPortal(
        <div className="multi-select-bar" style={{
          padding: '8px 12px',
          background: 'var(--color-accent-wash)',
          borderTop: '1px solid var(--color-accent-soft)',
          fontSize: '13px',
          color: 'var(--color-accent-strong)',
        }}>
          <div style={{ fontWeight: 'bold', marginBottom: '6px' }}>
            {multiSelected.length} selected
          </div>
          {multiSelected.map((uid) => {
            const pathSegments = [];
            let current = uid;
            while (current && current !== commonAncestor && current !== PAGE_BLOCK_UID) {
              pathSegments.unshift(getBlockTypeTitle(blockPathMap[current]?.blockType, blockPathMap, current));
              current = blockPathMap[current]?.parentId;
            }
            return (
              <div
                key={uid}
                className="selected-block-path"
                style={{
                  padding: '4px 8px', margin: '2px 0',
                  background: 'var(--color-surface-raised)', borderRadius: 'var(--radius-xs)',
                  fontSize: '12px', cursor: 'pointer',
                }}
                onClick={() => onSelectBlock(uid)}
              >
                {pathSegments.join(' > ')}
              </div>
            );
          })}
        </div>,
        parentsTarget,
      );
    }
    return null;
  }

  // Get parent chain
  const parentIds = getParentChain(selectedBlock, blockPathMap);

  // Get current block data and type from blockPathMap (single source of truth)
  // For virtual blocks (like template instances), use blockData from pathMap
  const pathInfo = blockPathMap[selectedBlock];
  const currentBlockData = pathInfo?.blockData || getBlockById(formData, blockPathMap, selectedBlock);
  const currentBlockType = pathInfo?.blockType;

  // Guard: If block data is undefined, skip rendering (data may be out of sync during drag operations)
  if (!currentBlockData) {
    console.warn('[ParentBlocksWidget] Block data undefined for:', selectedBlock, 'blockPathMap entry:', pathInfo);
    return null;
  }

  return (
    <>
      {createPortal(
        <>
          {/* The template edit toggle is no longer a standalone button here — it now
              lives as a lock/unlock icon on the template instance's header bar (and in
              that bar's ⋯ dropdown), plus the Quanta toolbar lock in-canvas. */}
          {/* Parent blocks with headers + settings */}
          {parentIds.map((parentId, index) => {
            // For virtual blocks (like template instances), use blockData from pathMap
            const parentPathInfo = blockPathMap[parentId];
            const parentData = parentPathInfo?.blockData || getBlockById(formData, blockPathMap, parentId);
            const parentType = parentPathInfo?.blockType;
            // Parent of this parent (or null if root)
            const grandparentId = index > 0 ? parentIds[index - 1] : null;

            return (
              <ParentBlockSection
                key={parentId}
                blocksErrors={blocksErrors}
                blockStatuses={blockStatuses}
                blockId={parentId}
                blockType={parentType}
                blockData={parentData}
                templatePermissions={templatePermissions}
                parentId={grandparentId}
                index={index}
                isCurrentBlock={false}
                open={isParentOpen(parentId)}
                onToggleOpen={toggleParentOpen}
                onSelectBlock={onSelectBlock}
                onChangeBlock={handleBlockChange}
                onBlockAction={onBlockAction}
                blockMenuProps={blockMenuProps}
                convertTargetsFor={convertTargetsFor}
                onConvertBlock={onConvertBlock}
                formData={formData}
                pathname={pathname}
                intl={intl}
                blockPathMap={blockPathMap}
                liveBlockDataRef={liveBlockDataRef}
                templateEditMode={templateEditMode}
                onChangeTemplateSettings={onChangeTemplateSettings}
                onToggleTemplateEditMode={onToggleTemplateEditMode}
                onChangeFormData={onChangeFormData}
              />
            );
          })}

          {/* Current block form (ChildBlocksWidget renders inside its schema fields) */}
          <ParentBlockSection
            key={selectedBlock}
            blocksErrors={blocksErrors}
            blockStatuses={blockStatuses}
            blockId={selectedBlock}
            blockType={currentBlockType}
            blockData={currentBlockData}
            templatePermissions={templatePermissions}
            parentId={parentIds.length > 0 ? parentIds[parentIds.length - 1] : null}
            index={parentIds.length}
            isCurrentBlock={true}
            onSelectBlock={onSelectBlock}
            onChangeBlock={handleBlockChange}
            onBlockAction={onBlockAction}
            blockMenuProps={blockMenuProps}
            convertTargetsFor={convertTargetsFor}
            onConvertBlock={onConvertBlock}
            formData={formData}
            pathname={pathname}
            intl={intl}
            blockPathMap={blockPathMap}
            liveBlockDataRef={liveBlockDataRef}
            templateEditMode={templateEditMode}
            onChangeTemplateSettings={onChangeTemplateSettings}
            onToggleTemplateEditMode={onToggleTemplateEditMode}
            onChangeFormData={onChangeFormData}
          />

          {/* Multi-select summary bar at bottom of sidebar, below ChildBlocksWidget */}
          {multiSelected.length > 0 && (() => {
            const commonAncestor = getCommonAncestor(blockPathMap, multiSelected);
            return (
              <div className="multi-select-bar" style={{
                padding: '8px 12px',
                background: 'var(--color-accent-wash)',
                borderTop: '1px solid var(--color-accent-soft)',
                fontSize: '13px',
                color: 'var(--color-accent-strong)',
              }}>
                <div style={{ fontWeight: 'bold', marginBottom: '6px' }}>
                  {multiSelected.length} selected
                </div>
                {multiSelected.map((uid) => {
                  const pathSegments = [];
                  let current = uid;
                  while (current && current !== commonAncestor && current !== PAGE_BLOCK_UID) {
                    pathSegments.unshift(getBlockTypeTitle(blockPathMap[current]?.blockType, blockPathMap, current));
                    current = blockPathMap[current]?.parentId;
                  }
                  return (
                    <div
                      key={uid}
                      className="selected-block-path"
                      style={{
                        padding: '4px 8px',
                        margin: '2px 0',
                        background: 'white',
                        borderRadius: '3px',
                        fontSize: '12px',
                        cursor: 'pointer',
                      }}
                      onClick={() => onSelectBlock(uid)}
                    >
                      {pathSegments.join(' > ')}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </>,
        parentsTarget,
      )}
    </>
  );
};

ParentBlocksWidget.propTypes = {
  selectedBlock: PropTypes.string,
  formData: PropTypes.object,
  blockPathMap: PropTypes.object,
  onSelectBlock: PropTypes.func,
  onChangeBlock: PropTypes.func,
  onBlockAction: PropTypes.func,
  blockMenuProps: PropTypes.func.isRequired,
  // (blockId) → [{ type, title }]: what the block can be changed to.
  convertTargetsFor: PropTypes.func,
  // (blockId, newType): change it, asking first when content would be lost.
  onConvertBlock: PropTypes.func,
};

export default ParentBlocksWidget;
