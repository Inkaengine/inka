/**
 * Form component.
 * @module components/manage/Form/Form
 */

import Icon from '@plone/volto/components/theme/Icon/Icon';
import Toast from '@plone/volto/components/manage/Toast/Toast';
import { Field } from '@plone/volto/components/manage/Form';
import BlocksToolbar from '@plone/volto/components/manage/Form/BlocksToolbar';
import UndoToolbar from '@plone/volto/components/manage/Form/UndoToolbar';
import FormValidation from '@plone/volto/helpers/FormValidation/FormValidation';
import {
  getBlocksFieldname,
  getBlocksLayoutFieldname,
} from '@plone/volto/helpers/Blocks/Blocks';
import { messages } from '@plone/volto/helpers/MessageLabels/MessageLabels';
import { difference } from '@plone/volto/helpers/Utils/Utils';
import aheadSVG from '@plone/volto/icons/ahead.svg';
import clearSVG from '@plone/volto/icons/clear.svg';
import upSVG from '@plone/volto/icons/up-key.svg';
import downSVG from '@plone/volto/icons/down-key.svg';
import findIndex from 'lodash/findIndex';
import isEmpty from 'lodash/isEmpty';
import isEqual from 'lodash/isEqual';
import keys from 'lodash/keys';
import map from 'lodash/map';
import mapValues from 'lodash/mapValues';
import pickBy from 'lodash/pickBy';
import cloneDeep from 'lodash/cloneDeep';
import xor from 'lodash/xor';
import isBoolean from 'lodash/isBoolean';
import PropTypes from 'prop-types';
import React, { Component } from 'react';
import { injectIntl } from 'react-intl';
import { createPortal } from 'react-dom';
import { connect } from 'react-redux';
import {
  Accordion,
  Button,
  Container as SemanticContainer,
  Form as UiForm,
  Message,
  Segment,
  Tab,
} from 'semantic-ui-react';
import { v4 as uuid } from 'uuid';
import { toast } from 'react-toastify';
import {
  stripEmptyBlocks,
  stripForcedLayoutCopies,
} from '../../../../../utils/blockPath';
import {
  stripFixedInsideSlots,
  inheritedLanguageFields,
  withFieldsReadOnly,
  restampTranslatedBlocks,
  sourceFingerprint,
} from '@volto-hydra/helpers';
import { PAGE_BLOCK_UID } from '@volto-hydra/helpers/buildBlockPathMap.js';
import Api from '@plone/volto/helpers/Api/Api';
import { flattenToAppURL, getBaseUrl } from '@plone/volto/helpers/Url/Url';
import {
  releaseImages,
  uploadPendingImages,
  UploadFailed,
} from '../../../../../utils/pendingImages';
import { buildUploadPayload } from '../../../../../utils/uploadPayload';
import { readAsDataURL } from 'promise-file-reader';
import {
  buildIdFieldMap,
  getBlockTypeSchema,
} from '../../../../../utils/blockPath';
import {
  searchTextOptions,
  withSearchableText,
} from '@volto-hydra/helpers/searchableText.js';
import { withPageSearchText } from '../../../../../utils/pageSearchText';
import { normalizeSlateStylesForSave } from '../../../../../utils/blockSync';
import { buildBlockPathMap } from '@volto-hydra/helpers/buildBlockPathMap.js';
import { withoutHiddenBlocks } from '@volto-hydra/helpers/mergeTemplates.js';
import { createLog } from '../../../../../utils/log';
const log = createLog('FORM');
import { updateContent } from '@plone/volto/actions/content/content';
import { setFormData, setUIState } from '@plone/volto/actions/form/form';
import {
  resetMetadataFocus,
  setMetadataFieldsets,
  setSidebarTab,
} from '@plone/volto/actions/sidebar/sidebar';
import { getQuerystring } from '@plone/volto/actions/querystring/querystring';
import { compose } from 'redux';
import config from '@plone/volto/registry';
import withSaveAsDraft from '@plone/volto/helpers/Utils/withSaveAsDraft';
import SlotRenderer from '@plone/volto/components/theme/SlotRenderer/SlotRenderer';
import Iframe from '../../../../../components/Iframe/View';
import { ReadOnlyField } from '../../../../../components/Sidebar/ReadOnlyForm';
import { validateBlocksAgainstSchemas } from '../../../../../utils/validateBlocks';
import { withoutUndeclaredFields } from '../../../../../utils/withoutUndeclaredFields';
import { loadContentTypeSchemas } from '../../../../../utils/contentTypeSchemas';
import { reportBlockErrors } from '../../../../../utils/reportBlockErrors';
import { saveWithTransition } from '../../../../../bridge/saveWithTransition';
import { editingForm } from '../../../../../components/Toolbar/editingForm';
import './styles.css';

/**
 * A field, or its value where the field may be seen but not changed.
 *
 * HYDRA: `readOnly` is Inka's word for this already — a BLOCK carries it, and
 * the sidebar answers by rendering its values as text rather than a disabled
 * form, because a disabled form is only as locked as its least careful widget
 * (Volto's object browser renders a typeable input for an empty field whatever
 * `isDisabled` says). This is that same flag on a FIELD, answered the same way:
 * the value, not a control.
 *
 * What needs it: a language-independent field on a translation, which inherits
 * the canonical's value, so an input would offer a second home for it. Volto's
 * own answer there is CSS — `pointer-events: none` and `opacity: 0.3`, under
 * the comment `Fake "disabled" field` — which leaves the input focusable by
 * keyboard and posted on save.
 *
 * Decided before the widget lookup deliberately: `widgets.id` would otherwise
 * claim a field like `subjects` first, whatever the schema asked for.
 */
const FormField = (props) =>
  props.readOnly ? (
    <ReadOnlyField id={props.id} schema={props} value={props.value} />
  ) : (
    <Field {...props} />
  );

/**
 * Form container class.
 * @class Form
 * @extends Component
 */
/**
 * The fieldsets open when the page's form is shown: only the first, the
 * page's main fields (Default). The rest open on a click.
 */
const firstFieldset = (schema) =>
  schema?.fieldsets?.length ? [schema.fieldsets[0].id] : [];

class Form extends Component {
  /**
   * Property types.
   * @property {Object} propTypes Property types.
   * @static
   */
  static propTypes = {
    schema: PropTypes.shape({
      fieldsets: PropTypes.arrayOf(
        PropTypes.shape({
          fields: PropTypes.arrayOf(PropTypes.string),
          id: PropTypes.string,
          title: PropTypes.string,
        }),
      ),
      properties: PropTypes.objectOf(PropTypes.any),
      definitions: PropTypes.objectOf(PropTypes.any),
      required: PropTypes.arrayOf(PropTypes.string),
    }),
    formData: PropTypes.objectOf(PropTypes.any),
    globalData: PropTypes.objectOf(PropTypes.any),
    metadataFieldsets: PropTypes.arrayOf(PropTypes.string),
    metadataFieldFocus: PropTypes.string,
    pathname: PropTypes.string,
    onSubmit: PropTypes.func,
    checkSavedDraft: PropTypes.func,
    onSaveDraft: PropTypes.func,
    onCancelDraft: PropTypes.func,
    onCancel: PropTypes.func,
    submitLabel: PropTypes.string,
    resetAfterSubmit: PropTypes.bool,
    resetOnCancel: PropTypes.bool,
    isEditForm: PropTypes.bool,
    isAdminForm: PropTypes.bool,
    title: PropTypes.string,
    error: PropTypes.shape({
      message: PropTypes.string,
    }),
    loading: PropTypes.bool,
    hideActions: PropTypes.bool,
    description: PropTypes.string,
    visual: PropTypes.bool,
    blocks: PropTypes.arrayOf(PropTypes.object),
    isFormSelected: PropTypes.bool,
    onSelectForm: PropTypes.func,
    editable: PropTypes.bool,
    onChangeFormData: PropTypes.func,
    requestError: PropTypes.string,
    allowedBlocks: PropTypes.arrayOf(PropTypes.string),
    showRestricted: PropTypes.bool,
    global: PropTypes.bool,
  };

  /**
   * Default properties.
   * @property {Object} defaultProps Default properties.
   * @static
   */
  static defaultProps = {
    formData: null,
    onSubmit: null,
    checkSavedDraft: () => {},
    onSaveDraft: () => {},
    onCancelDraft: () => {},
    onCancel: null,
    submitLabel: null,
    resetAfterSubmit: false,
    resetOnCancel: false,
    isEditForm: false,
    isAdminForm: false,
    title: null,
    description: null,
    error: null,
    loading: null,
    hideActions: false,
    visual: false,
    blocks: [],
    pathname: '',
    schema: {},
    isFormSelected: true,
    onSelectForm: null,
    editable: true,
    requestError: null,
    allowedBlocks: null,
    global: false,
  };

  /**
   * Constructor
   * @method constructor
   * @param {Object} props Component properties
   * @constructs Form
   */
  constructor(props) {
    super(props);
    const ids = {
      title: uuid(),
      text: uuid(),
    };
    let { formData, schema: originalSchema } = props;
    const blocksFieldname = getBlocksFieldname(formData);
    const blocksLayoutFieldname = getBlocksLayoutFieldname(formData);

    const schema = this.removeBlocksLayoutFields(originalSchema);

    this.props.setMetadataFieldsets(
      props.uiState?.selected && props.uiState.selected !== PAGE_BLOCK_UID
        ? []
        : firstFieldset(schema),
    );

    if (!props.isEditForm) {
      // It's a normal (add form), get defaults from schema
      formData = {
        ...mapValues(props.schema.properties, 'default'),
        ...formData,
      };
    }

    // We initialize the formData snapshot in here, before the initial data checks
    const initialFormData = cloneDeep(formData);

    // Adding fallback in case the fields are empty, so we are sure that the edit form
    // shows at least one block.  Consistent with getEmptyBlockType() in blockPath.js
    // which also uses config.settings.defaultBlockType for page-level blocks.
    if (
      formData?.hasOwnProperty(blocksFieldname) &&
      formData?.hasOwnProperty(blocksLayoutFieldname)
    ) {
      if (
        (!formData[blocksLayoutFieldname] ||
          isEmpty(formData[blocksLayoutFieldname].items)) &&
        (!formData[blocksFieldname] || isEmpty(formData[blocksFieldname]))
      ) {
        const emptyId = ids.text;
        formData[blocksLayoutFieldname] = {
          items: [emptyId],
        };
        formData[blocksFieldname] = {
          [emptyId]: {
            '@type': config.settings.defaultBlockType,
          },
        };
      }
    }

    // Nested regions saved empty (placeholders are stripped on save) are NOT
    // seeded here: this runs before the frontend's INIT, so the only schemas
    // known are the admin's own, and a block the frontend overrides would get
    // the admin's regions seeded into its data (and saved). INIT seeds every
    // region once the merged config is in (View.jsx, ensureAllContainersHaveBlocks).

    let selectedBlock = null;
    if (
      formData?.hasOwnProperty(blocksLayoutFieldname) &&
      formData[blocksLayoutFieldname].items.length > 0
    ) {
      if (config.blocks?.initialBlocksFocus === null) {
        selectedBlock = null;
      } else if (this.props.type in config.blocks?.initialBlocksFocus) {
        // Default selected is not the first block, but the one from config.
        // TODO Select first block and not an arbitrary one.
        Object.keys(formData[blocksFieldname]).forEach((b_key) => {
          if (
            formData[blocksFieldname][b_key]['@type'] ===
            config.blocks?.initialBlocksFocus?.[this.props.type]
          ) {
            selectedBlock = b_key;
          }
        });
      } else {
        selectedBlock = formData[blocksLayoutFieldname].items[0];
      }
    }

    // Sync state to global state
    if (this.props.global) {
      this.props.setFormData(formData);
    }

    this.props.setUIState({
      selected: selectedBlock,
      multiSelected: [],
      hovered: null,
    });

    // Set initial state
    this.state = {
      formData,
      initialFormData,
      errors: {},
      isClient: false,
      // Ensure focus remain in field after change
      inFocus: {},
      sidebarMetadataIsAvailable: false,
    };
    this.onChangeField = this.onChangeField.bind(this);
    this.onSelectBlock = this.onSelectBlock.bind(this);
    this.onSubmit = this.onSubmit.bind(this);
    this.onCancel = this.onCancel.bind(this);
    this.onTabChange = this.onTabChange.bind(this);
    this.onBlurField = this.onBlurField.bind(this);
    this.onClickInput = this.onClickInput.bind(this);
    this.onToggleMetadataFieldset = this.onToggleMetadataFieldset.bind(this);

    // Ref for Iframe to provide template save function
    this.saveTemplatesRef = { current: null };
    this.flushEditsRef = { current: null };
  }

  /**
   * On updates caused by props change
   * if errors from Backend come, these will be shown to their corresponding Fields
   * also the first Tab to have any errors will be selected
   * @param {Object} prevProps
   */
  async componentDidUpdate(prevProps, prevState) {
    let { requestError } = this.props;
    let errors = {};
    let activeIndex = 0;

    // The schema usually arrives AFTER mount, and the offer to restore a draft
    // needs it (it decides which fields the draft covers). Without this, coming
    // back to a page you left mid-edit silently keeps the server's copy.
    // In the editor the draft is checked against the page as loaded
    // (onEditorLoaded), once both are here.
    if (!prevProps.schema && this.props.schema) {
      if (!this.props.isEditForm) {
        this.props.checkSavedDraft(
          this.state.formData,
          this.updateFormDataWithSaved,
        );
      } else if (this.draftBaseline) {
        this.props.checkSavedDraft(
          this.draftBaseline,
          this.updateFormDataWithSaved,
        );
      }
    }

    if (!this.props.isFormSelected && prevProps.isFormSelected) {
      this.props.setUIState({
        selected: null,
      });
    }

    if (requestError && prevProps.requestError !== requestError) {
      errors =
        FormValidation.giveServerErrorsToCorrespondingFields(requestError);
      activeIndex = FormValidation.showFirstTabWithErrors({
        errors,
        schema: this.props.schema,
      });

      this.setState({
        errors,
        activeIndex,
      });
    }

    if (this.props.onChangeFormData) {
      if (!isEqual(prevState?.formData, this.state.formData)) {
        this.props.onChangeFormData(this.state.formData);
      }
    }
    if (
      this.props.global &&
      !isEqual(this.props.globalData, prevProps.globalData)
    ) {
      this.setState({
        formData: this.props.globalData,
      });
    }

    // The page's fieldsets: on the page, only the first (Default) is open;
    // each block selected closes them all, so the block's own settings come
    // straight after a row per section, not under the whole page form.
    const selected = this.props.uiState?.selected;
    const onPage = !selected || selected === PAGE_BLOCK_UID;
    const prevSelected = prevProps.uiState?.selected;
    const wasOnPage = !prevSelected || prevSelected === PAGE_BLOCK_UID;
    if (
      !isEqual(prevProps.schema, this.props.schema) ||
      (onPage ? !wasOnPage : selected !== prevSelected)
    ) {
      this.props.setMetadataFieldsets(
        onPage
          ? firstFieldset(this.removeBlocksLayoutFields(this.props.schema))
          : [],
      );
    }

    if (
      this.props.metadataFieldFocus !== '' &&
      !isEqual(prevProps.metadataFieldFocus, this.props.metadataFieldFocus)
    ) {
      // Open the field's fieldset, which may be closed, then scroll to it.
      const focusFieldset = this.props.schema?.fieldsets?.find((fieldset) =>
        fieldset.fields.includes(this.props.metadataFieldFocus),
      );
      if (
        focusFieldset &&
        !this.props.metadataFieldsets.includes(focusFieldset.id)
      ) {
        this.props.setMetadataFieldsets([
          ...this.props.metadataFieldsets,
          focusFieldset.id,
        ]);
      }
      document
        .querySelector(`.field-wrapper-${this.props.metadataFieldFocus}`)
        .scrollIntoView();

      // Set focus to first input if available
      document
        .querySelector(`.field-wrapper-${this.props.metadataFieldFocus} input`)
        ?.focus();

      // Reset focus field
      this.props.resetMetadataFocus();
    }

    if (
      !this.state.sidebarMetadataIsAvailable &&
      document.getElementById('sidebar-metadata')
    ) {
      this.setState(() => ({ sidebarMetadataIsAvailable: true }));
    }
  }

  /**
   * Tab selection is done only by setting activeIndex in state
   */
  onTabChange(e, { activeIndex }) {
    const defaultFocus = this.props.schema.fieldsets[activeIndex].fields[0];
    this.setState({
      activeIndex,
      ...(defaultFocus ? { inFocus: { [defaultFocus]: true } } : {}),
    });
  }

  /**
   * If user clicks on input, the form will be not considered pristine
   * this will avoid onBlur effects without interraction with the form
   * @param {Object} e event
   */
  onClickInput(e) {
    this.setState({ isFormPristine: false });
  }

  /**
   * Validate fields on blur
   * @method onBlurField
   * @param {string} id Id of the field
   * @param {*} value Value of the field
   * @returns {undefined}
   */
  onBlurField(id, value) {
    if (!this.state.isFormPristine) {
      const errors = FormValidation.validateFieldsPerFieldset({
        schema: this.props.schema,
        formData: this.state.formData,
        formatMessage: this.props.intl.formatMessage,
        touchedField: { [id]: value },
      });

      this.setState({
        errors,
      });
    }
  }

  /**
   * Component did mount
   * @method componentDidMount
   * @returns {undefined}
   */
  /**
   * Take a draft the author accepted back into the form. Called by
   * checkSavedDraft when they say yes to the offer.
   */
  updateFormDataWithSaved = (savedFormData) => {
    if (savedFormData) {
      this.setState({ formData: savedFormData });
    }
  };

  componentDidMount() {
    this.setState({ isClient: true });
    // `global` tells the page's own form from one shown beside it.
    if (this.props.isEditForm && this.props.global) editingForm.current = this;

    // The language this page was translated from, read ONCE when the page
    // opens rather than on every save. Kept as the promise so a save that
    // arrives before it lands waits for the same request instead of making a
    // second one.
    this.translationSourceRequest = this.requestTranslationSource();
    // …and hand it to the canvas once it lands: the comparison pane and the
    // per-block markers both want the same page, and one read serves all
    // three.
    this.translationSourceRequest.then((source) => {
      if (source && !this.unmounted)
        this.setState({ translationSource: source });
    });

    // Offer back anything autosaved from a previous visit to this page. (The
    // editor does so once the page has loaded: onEditorLoaded.)
    if (this.props.schema && !this.props.isEditForm) {
      this.props.checkSavedDraft(
        this.state.formData,
        this.updateFormDataWithSaved,
      );
    }

    // Pre-fetch querystring indexes so widgets like QueryWidget don't crash
    // when mounted before their own getQuerystring() call completes
    this.props.getQuerystring();

    // Add Ctrl+S / Cmd+S save shortcut
    this.handleSaveShortcut = (event) => {
      const keyName = event.key?.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && keyName === 's') {
        event.preventDefault();
        event.stopPropagation();
        this.onSubmit(event);
      }
    };
    document.addEventListener('keydown', this.handleSaveShortcut);

    // Redo is Ctrl+Shift+Z (Cmd+Shift+Z) on the canvas, where hydra.js asks
    // for it; Volto's undo manager here knows only Ctrl+Y. Undo moves the
    // focus while the block re-renders, so a redo pressed straight after it
    // often lands here, in the sidebar or around the canvas, and did nothing.
    // Handed on as the undo manager's own redo key. Capture phase, so it never
    // sees a Shift+Z: a lower-case 'z' with Shift would be taken as UNDO.
    this.handleRedoShortcut = (event) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key?.toLowerCase() === 'z'
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        document.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'y',
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    };
    document.addEventListener('keydown', this.handleRedoShortcut, true);
  }

  /**
   * Component will unmount
   * @method componentWillUnmount
   * @returns {undefined}
   */
  componentWillUnmount() {
    this.unmounted = true;
    if (editingForm.current === this) editingForm.current = null;
    // Saved or cancelled: the images held for this edit are done with.
    releaseImages();
    if (this.handleSaveShortcut) {
      document.removeEventListener('keydown', this.handleSaveShortcut);
    }
    if (this.handleRedoShortcut) {
      document.removeEventListener('keydown', this.handleRedoShortcut, true);
    }
  }

  /**
   * Change field handler
   * Remove errors for changed field
   * @method onChangeField
   * @param {string} id Id of the field
   * @param {*} value Value of the field
   * @returns {undefined}
   */
  onChangeField(id, value) {
    // Autosave (debounced inside the HOC) what the form holds AFTER this
    // change: drafting the state before it left the last edit out of the
    // draft.
    this.setState(
      (prevState) => {
        const { errors, formData } = prevState;
        const newFormData = {
          ...formData,
          // We need to catch also when the value equals false this fixes #888
          [id]:
            value || (value !== undefined && isBoolean(value)) ? value : null,
        };
        delete errors[id];
        if (this.props.global) {
          this.props.setFormData(newFormData);
        }
        return {
          errors,
          formData: newFormData,
          // Changing the form data re-renders the select widget which causes the
          // focus to get lost. To circumvent this, we set the focus back to
          // the input.
          // This could fix other widgets too but currently targeted
          // against the select widget only.
          // Ensure field to be in focus after the change
          inFocus: { [id]: true },
        };
      },
      () => this.saveDraft(this.state.formData),
    );
  }

  /**
   * Select block handler
   * @method onSelectBlock
   * @param {string} id Id of the field
   * @param {string} isMultipleSelection true if multiple blocks are selected
   * @returns {undefined}
   */
  onSelectBlock(id) {
    // In selection mode (multiSelected has blocks), preserve the selection
    // so users can navigate the sidebar without losing what they've selected
    const inSelectionMode =
      (this.props.uiState?.multiSelected?.length || 0) > 0;
    this.props.setUIState({
      selected: id,
      ...(inSelectionMode ? {} : { multiSelected: [], gridSelected: null }),
    });

    if (this.props.onSelectForm) {
      this.props.onSelectForm();
    }
  }

  /**
   * Cancel handler
   * It prevents event from triggering submit, reset form if props.resetAfterSubmit
   * and calls this.props.onCancel
   * @method onCancel
   * @param {Object} event Event object.
   * @returns {undefined}
   */
  onCancel(event) {
    if (event) {
      event.preventDefault();
    }
    // Cancelling means the author does not want this work; the draft must not
    // outlive that decision and be offered back next time.
    this.props.onCancelDraft();
    if (this.props.resetOnCancel || this.props.resetAfterSubmit) {
      this.setState({
        formData: this.props.formData,
      });
      if (this.props.global) {
        this.props.setFormData(this.props.formData);
      }
    }
    this.props.onCancel(event);
  }

  /**
   * Upload each image held for this edit that `formData` uses
   * (pendingImages.js), into the folder it was held for; resolves to
   * `formData` naming the uploaded images.
   */
  uploadHeldImages(formData) {
    const api = new Api();
    return uploadPendingImages(formData, {
      // The file becomes text only now, for the upload (Plone takes it as
      // base64 in JSON).
      upload: async (image) =>
        api.post(image.folder, {
          data: buildUploadPayload(image.file, await readAsDataURL(image.file)),
        }),
      remove: (url) => api.del(flattenToAppURL(url)),
    });
  }

  /**
   * Submit handler also validate form and collect errors
   * @method onSubmit
   * @param {Object} event Event object.
   * @returns {undefined}
   */
  async onSubmit(event) {
    if (event) {
      event.preventDefault();
    }
    await this.saveThrough(this.props.onSubmit);
  }

  /**
   * Save, and change the page's state with it. Answers where the session goes
   * next, or null when the form refused to save, which it says itself.
   */
  async saveWithTransition(transition) {
    const { pathname, formData } = this.props;
    let result;
    const saved = await this.saveThrough(async (data) => {
      result = await saveWithTransition({
        path: getBaseUrl(pathname),
        data,
        lockToken: formData?.lock?.token,
        transition,
      });
    });
    if (!saved) return null;
    // As Edit leaves it: the next form starts from its own page.
    this.props.setFormData({});
    return result?.redirect ?? (getBaseUrl(pathname) || '/');
  }

  /**
   * Save with `send`, keeping the author's draft in step with what became of it.
   */
  async saveThrough(send) {
    // Nothing is drafted while saving: the save's own flush would set a draft
    // write going (Volto's, 300ms on) that lands after the save, newer than
    // the page, and is offered back as unsaved work.
    this.saving = true;
    let saved = false;
    try {
      saved = await this.save(send);
    } finally {
      this.saving = false;
      if (saved) {
        // Saved, so the draft goes now. onCancelDraft clears it 500ms later,
        // which a tab closed straight after the save never sees.
        this.draftBaseline = this.state.formData;
        localStorage.removeItem(this.draftKey());
      } else {
        // Not saved (refused, or an upload failed): still the author's work.
        this.saveDraft(this.state.formData);
      }
    }
    return saved;
  }

  /**
   * Where Volto keeps this form's draft: withSaveAsDraft's getFormId, which it
   * does not export. Edit names the page (`pathname`); Add does not, so the
   * route's path stands in, as it does there (useLocation: in the browser,
   * where saving happens, the window's path).
   */
  draftKey() {
    const { type, isEditForm, schema } = this.props;
    const pathname = this.props.pathname || window.location.pathname;
    if (isEditForm) return ['form', type, pathname].join('-');
    if (type) return ['form', pathname, type].join('-');
    if (schema?.properties?.comment) return ['form', pathname, 'comment'].join('-');
    return ['form', pathname].join('-');
  }

  /**
   * Validate, and hand what is to be stored to `send`. Resolves true once it has
   * been sent.
   */
  async save(send) {
    // Flush the iframe's pending inline edits FIRST: text typed on the canvas
    // reaches formData after a debounce, so a required field typed and saved
    // straight away would otherwise be validated as empty and the save refused.
    if (this.flushEditsRef.current) {
      await this.flushEditsRef.current();
    }
    // formData for validation + the template-save pre-pass, read post-flush.
    // Anchors are merged at the PATCH site, not here.
    const formData = this.state.formData;

    const errors = this.props.schema
      ? FormValidation.validateFieldsPerFieldset({
          schema: this.props.schema,
          formData,
          formatMessage: this.props.intl.formatMessage,
        })
      : {};

    // Template slots are not checked here: they are checked when a template is
    // locked, and a page can't be saved with an existing template unlocked. A
    // new template, saved with the page, is checked as it is saved.
    //
    // Every block against its own schema. Core's Form does this and this
    // shadow had lost it, so a block's `required`, `maxLength`, `pattern` — and
    // a fieldRules `error` — were never enforced on save. Nested, because
    // hydra's blocks nest and core's top-level walk would miss everything
    // inside a container.
    // Validate what will actually be PERSISTED. Empty slot blocks exist for the
    // canvas and are stripped on the way out (getOnlyFormModifiedValues), so a
    // block that will not be saved must not be able to refuse the save.
    // Nor can content a layout switch hid, which the save drops.
    const persistedFormData = stripEmptyBlocks(
      withoutHiddenBlocks(formData),
      config.blocks.blocksConfig,
      this.props.intl,
    );
    const schemaValidation = validateBlocksAgainstSchemas(persistedFormData, {
      blocksConfig: config.blocks.blocksConfig,
      intl: this.props.intl,
      formatMessage: this.props.intl.formatMessage,
      // What a listing's mapped site columns hold (cached after the first save).
      contentTypes: await loadContentTypeSchemas(),
    });
    const blocksErrors = {
      ...schemaValidation.blocksErrors,
    };

    if (keys(errors).length > 0) {
      const activeIndex = FormValidation.showFirstTabWithErrors({
        errors,
        schema: this.props.schema,
      });
      this.setState(
        {
          errors: {
            ...errors,
            ...(!isEmpty(blocksErrors) && { blocks: blocksErrors }),
          },
          activeIndex,
        },
        () => {
          Object.keys(errors).forEach((err) =>
            toast.error(
              <Toast
                error
                title={this.props.schema.properties[err].title || err}
                content={errors[err].join(', ')}
              />,
            ),
          );
        },
      );
      // Changes the focus to the metadata tab in the sidebar if error
      this.props.setSidebarTab(0);
    } else if (keys(blocksErrors).length > 0) {
      // Block errors — say that the save is blocked and how many blocks to
      // fix, and go to the first; each says why beside its toolbar.
      this.setState({
        errors: { blocks: blocksErrors },
        blocksErrorTitles: schemaValidation.fieldTitles || {},
      });
      reportBlockErrors({
        blocksErrors,
        goToBlock: (blockId) => {
          this.props.setUIState({
            selected: blockId,
            multiSelected: [],
            hovered: null,
          });
          this.props.setSidebarTab(1);
        },
      });
    } else {
      // The page save is refused while a template is unlocked: a template is
      // saved by locking it. The Iframe raises "lock your templates first" and
      // returns { blocked }; otherwise it has flushed the iframe's pending edits.
      if (this.props.isEditForm && this.saveTemplatesRef.current) {
        const result = await this.saveTemplatesRef.current(
          formData,
          this.props.pathname,
        );
        if (result?.blocked) return;
      }

      // Then save the page. Source the PATCH from this.state.formData READ HERE,
      // after saveTemplatesRef has flushed the iframe's pending inline edits, so
      // an edit typed and saved before the 300ms debounce still lands (a pre-flush
      // snapshot taken at the top of onSubmit would drop it). Deep-link anchors
      // already ride in formData (merged in as they're harvested), so there's
      // nothing extra to fold in at save.
      let pageFormData = this.state.formData;
      // Images held until save (a front end that sets deferImageUploads):
      // uploaded now, beside the page as ImageWidget would have at drop time,
      // and put in place of their references. A failed upload refuses the save.
      try {
        pageFormData = await this.uploadHeldImages(pageFormData);
      } catch (error) {
        if (!(error instanceof UploadFailed)) throw error;
        toast.error(<Toast error title="Can't save yet" content={error.message} />);
        return;
      }
      // Each block holds what its schema declares. A conversion keeps a block's
      // other fields while editing, so switching the type back restores them;
      // they stop here, as the content check requires of stored content.
      pageFormData = withoutUndeclaredFields(pageFormData, {
        blocksConfig: config.blocks.blocksConfig,
        intl: this.props.intl,
      });
      // What a region refuses never reaches the server, however it got into the
      // form: the sidebar's slate editor writes to it with no rules of its own.
      pageFormData = normalizeSlateStylesForSave(
        pageFormData,
        buildBlockPathMap(pageFormData, config.blocks.blocksConfig, this.props.intl),
        config.blocks.blocksConfig,
        this.props.intl,
      );
      // What the page is found by, from the blocks as they are saved (Inka #634), in the
      // format the frontend asks for (`searchableTextFormat`: plain text unless 'html').
      pageFormData = withSearchableText(
        pageFormData,
        searchTextOptions(config.blocks.blocksConfig, this.props.intl, pageFormData, {
          format: config.settings.searchableTextFormat,
        }),
      );
      // A translator who rewrites a block has caught it up with the original,
      // so the copy records the source it is now level with and the "the
      // original changed" marker clears, and the block's words are a person's
      // (`@translation.by`). Only the blocks whose WORDS changed: restyling one
      // is no evidence anyone read the English that changed, and clearing the
      // marker on that loses the drift it exists to catch. After the search
      // text, which is what the words are compared by (sourceFingerprint).
      pageFormData = await this.restampTranslation(pageFormData);
      if (this.props.isEditForm) {
        await send(this.getOnlyFormModifiedValues(pageFormData));
      } else {
        await send(pageFormData);
      }
      // Saved: the draft was this work, and must not be offered back on the
      // next edit (or to the next page added here) as if it were unsaved.
      // Volto's own onSubmit does the same.
      this.props.onCancelDraft();
      if (this.props.resetAfterSubmit) {
        this.setState({
          formData: this.props.formData,
        });
        if (this.props.global) {
          this.props.setFormData(this.props.formData);
        }
      }
      return true;
    }
    return false;
  }

  /**
   * Move the translation fingerprints forward for blocks this save brought up
   * to date. Costs one read of the source page — only on a translation, and
   * only at save — which is what makes the markers clearable at all.
   */
  /**
   * The page this one was translated from, or null when this is not a
   * translation. Read on mount: the save path then costs nothing, and repeated
   * saves of the same page cost nothing again.
   */
  requestTranslationSource = () => {
    if (!this.props.isEditForm) return Promise.resolve(null);
    const content = this.props.content;
    const language =
      typeof content?.language === 'object'
        ? content.language?.token
        : content?.language;
    const defaultLanguage = this.props.defaultLanguage;
    if (!language || !defaultLanguage || language === defaultLanguage) {
      return Promise.resolve(null);
    }
    const translations = content?.['@components']?.translations?.items || [];
    const origin = translations.find(
      (item) => item.language === defaultLanguage,
    );
    if (!origin?.['@id']) return Promise.resolve(null);

    return new Api().get(flattenToAppURL(origin['@id'])).catch(() => {
      // The original cannot be read. Saving the page matters more than
      // moving a marker, so the save goes ahead and the blocks keep the
      // fingerprints they had — staying flagged, which is the safe
      // direction to be wrong in.
      log(
        'translation source could not be read; fingerprints left as they are',
      );
      return null;
    });
  };

  restampTranslation = async (pageFormData) => {
    const source = await (this.translationSourceRequest ||
      Promise.resolve(null));
    if (!source) return pageFormData;

    // The page as it was loaded and the original, each with its search text
    // as this save writes it, so words compare like for like (`pageFormData`
    // has its own already).
    const blocks = restampTranslatedBlocks(
      pageFormData?.blocks,
      withPageSearchText(this.state.initialFormData, this.props.intl)?.blocks,
      withPageSearchText(source, this.props.intl)?.blocks,
      {
        idFieldMap: buildIdFieldMap(
          config.blocks.blocksConfig,
          this.props.intl,
        ),
        fingerprintOf: (block) => sourceFingerprint(block),
      },
    );
    return { ...pageFormData, blocks };
  };

  /**
   * getOnlyFormModifiedValues handler
   * It returns only the values of the fields that are have really changed since the
   * form was loaded. Useful for edit forms and PATCH operations, when we only want to
   * send the changed data.
   * @method getOnlyFormModifiedValues
   * @param {Object} event Event object.
   * @returns {undefined}
   */
  getOnlyFormModifiedValues = (sourceFormData = this.state.formData) => {
    // Strip empty slot blocks before diffing — they exist only for UX
    // in edit mode and must never be persisted. Needs the full page formData
    // so buildBlockPathMap can traverse all page-level blocks fields.
    // Also enforce fixed-XOR-inside-slot: scrub fixed/readOnly from any block inside a slot
    // (a paste/programmatic path may have created that malformed state) before persisting.
    // `sourceFormData` defaults to state, but the save flow passes the template-id-
    // finalized page data so those rewritten references reach the PATCH.
    // Content a layout switch hid (a slot the layout lacks) is kept only while
    // the page is edited, as a converted block's unmapped fields are.
    // A forced layout's locked copy isn't stored: every renderer applies it to
    // its empty region from the template (stripForcedLayoutCopies).
    const formData = stripFixedInsideSlots(
      stripForcedLayoutCopies(
        stripEmptyBlocks(
          withoutHiddenBlocks(sourceFormData),
          config.blocks.blocksConfig,
          this.props.intl,
        ),
        config.blocks.blocksConfig,
        this.props.intl,
      ),
    );

    const fieldsModified = Object.keys(
      difference(formData, this.state.initialFormData),
    );
    return {
      ...pickBy(formData, (value, key) => fieldsModified.includes(key)),
      ...(formData['@static_behaviors'] && {
        '@static_behaviors': formData['@static_behaviors'],
      }),
    };
  };

  /**
   * Removed blocks and blocks_layout fields from the form.
   * @method removeBlocksLayoutFields
   * @param {object} schema The schema definition of the form.
   * @returns A modified copy of the given schema.
   */
  /**
   * Stable callback for Iframe's onChangeFormData prop.
   * Defined as a class property so the reference never changes between renders,
   * preventing unnecessary re-renders of the Iframe (View.jsx) component.
   */
  onIframeChangeFormData = (newData) => {
    const formData = this.state.formData;
    const newFormData = {
      ...formData,
      ...newData,
    };
    this.setState({
      formData: newFormData,
    });
    // Autosave the canvas too. This is THE path that matters in hydra: almost
    // everything an author does happens in the iframe and arrives here, not
    // through onChangeField.
    this.saveDraft(newFormData);
    if (this.props.global) {
      this.props.setFormData(newFormData);
    }
  };

  /**
   * The page as the editor loaded it (Iframe's onEditorLoaded): its blocks'
   * defaults filled in, templates merged, empty regions seeded. Loading
   * changes the form, as Volto's own form never does; a draft is what the
   * AUTHOR changed, so it is measured from here, not from the server's copy.
   */
  onEditorLoaded = (loadedFormData) => {
    // Merged as onIframeChangeFormData merged the same data a moment ago.
    this.draftBaseline = { ...this.state.formData, ...loadedFormData };
    this.props.checkSavedDraft(
      this.draftBaseline,
      this.updateFormDataWithSaved,
    );
  };

  /**
   * Autosave the form, if it holds the author's work. In the editor, nothing
   * is until the page has loaded, and the page as loaded is not.
   */
  saveDraft = (formData) => {
    if (this.saving) return;
    if (this.props.isEditForm) {
      if (!this.draftBaseline) return;
      if (isEqual(formData, this.draftBaseline)) return;
    }
    this.props.onSaveDraft(formData);
  };

  removeBlocksLayoutFields = (schema) => {
    const newSchema = { ...schema };
    const layoutFieldsetIndex = findIndex(
      newSchema.fieldsets,
      (fieldset) => fieldset.id === 'layout',
    );
    if (layoutFieldsetIndex > -1) {
      const layoutFields = newSchema.fieldsets[layoutFieldsetIndex].fields;
      newSchema.fieldsets[layoutFieldsetIndex].fields = layoutFields.filter(
        (field) => field !== 'blocks' && field !== 'blocks_layout',
      );
      if (newSchema.fieldsets[layoutFieldsetIndex].fields.length === 0) {
        newSchema.fieldsets = [
          ...newSchema.fieldsets.slice(0, layoutFieldsetIndex),
          ...newSchema.fieldsets.slice(layoutFieldsetIndex + 1),
        ];
      }
    }
    return newSchema;
  };

  /**
   * Toggle metadata fieldset handler
   * @method onToggleMetadataFieldset
   * @param {Object} event Event object.
   * @param {Object} blockProps Block properties.
   * @returns {undefined}
   */
  onToggleMetadataFieldset(event, blockProps) {
    const { index } = blockProps;
    this.props.setMetadataFieldsets(xor(this.props.metadataFieldsets, [index]));
  }

  /**
   * Render method.
   * @method render
   * @returns {string} Markup for the component.
   */
  render() {
    const { settings } = config;
    const {
      schema: originalSchema,
      onCancel,
      onSubmit,
      navRoot: navRootProp,
      type,
      metadataFieldsets,
    } = this.props;

    // Stabilize navRoot reference — it gets a new object from parent on every
    // render even when content is identical, causing unnecessary View.jsx re-renders.
    if (!isEqual(navRootProp, this._stableNavRoot)) {
      this._stableNavRoot = navRootProp;
    }
    const navRoot = this._stableNavRoot;
    const formData = this.state.formData;
    // HYDRA: a language-independent field is ONE value shared by a translation
    // group, so it has one home — the page in the site's default language. On a
    // translation it is shown, not asked for again, the same way the add form
    // shows it while the translation is being created. (Volto marks these
    // fields only on that add form and lets every translation type into them
    // afterwards, which offers a home per language.)
    const schema = withFieldsReadOnly(
      this.removeBlocksLayoutFields(originalSchema),
      inheritedLanguageFields(
        originalSchema,
        this.props.content,
        this.props.defaultLanguage,
      ),
    );
    const Container =
      config.getComponent({ name: 'Container' }).component || SemanticContainer;

    return this.props.visual ? (
      // Removing this from SSR is important, since react-beautiful-dnd supports SSR,
      // but draftJS don't like it much and the hydration gets messed up
      this.state.isClient && (
        <>
          <SlotRenderer
            name="aboveContent"
            content={this.props.content}
            navRoot={navRoot}
          />

          <Container>
            <BlocksToolbar
              formData={formData}
              selectedBlock={this.props.uiState.selected}
              selectedBlocks={this.props.uiState.multiSelected}
              onSetSelectedBlocks={(blockIds) =>
                this.props.setUIState({ multiSelected: blockIds })
              }
              onSelectBlock={this.onSelectBlock}
            />
            <UndoToolbar
              // Track CONTENT (formData) only. useUndoManager/Undoo saves a new
              // snapshot whenever the tracked state changes, and dedupes only
              // against the immediately-current one. Including selection made
              // every selection change a snapshot — and, worse, after an undo the
              // iframe re-settles the selection, so the re-render saved a
              // DUPLICATE-formData entry (same content, different selection). That
              // wasted an undo step on an invisible selection change: undo the
              // remove, then the next press reverts selection-only and the move
              // before it becomes unreachable. selected/multiSelected were never
              // actually restored on undo anyway (selection is uiState/props, not
              // Form state — setState(state) wrote phantom fields), so dropping
              // them loses nothing and makes each undo map to one edit.
              state={{ formData }}
              enableHotKeys
              onUndoRedo={({ state }) => {
                if (this.props.global) {
                  this.props.setFormData(state.formData);
                }
                return this.setState({ formData: state.formData });
              }}
            />
          </Container>
          <Iframe
            formData={formData}
            // The language this page was translated from, read once when the
            // page opened. The canvas uses it for the comparison pane (when
            // that is the language being compared) and for the translation
            // markers, which no longer wait for a comparison to be switched on.
            translationSource={this.state.translationSource}
            // Per-block validation errors from the last refused save, so the
            // sidebar can mark the field. The toast names the block; this is
            // what shows the author WHICH field and why, where they fix it.
            blocksErrors={this.state.errors?.blocks}
            blocksErrorTitles={this.state.blocksErrorTitles}
            schema={this.props.schema}
            onChangeFormData={this.onIframeChangeFormData}
            onChangeField={this.onChangeField}
            onSelectBlock={this.onSelectBlock}
            properties={formData}
            navRoot={navRoot}
            type={type}
            pathname={this.props.pathname}
            selectedBlock={this.props.uiState.selected}
            multiSelected={this.props.uiState.multiSelected}
            onSetMultiSelected={(blockIds) =>
              this.props.setUIState({
                multiSelected: blockIds,
              })
            }
            manage={this.props.isAdminForm}
            allowedBlocks={this.props.allowedBlocks}
            showRestricted={this.props.showRestricted}
            editable={this.props.editable}
            isMainForm={this.props.editable}
            history={this.props.history}
            location={this.props.location}
            token={this.props.token}
            saveTemplatesRef={this.saveTemplatesRef}
            flushEditsRef={this.flushEditsRef}
            onEditorLoaded={this.onEditorLoaded}
          />
          {/* BlocksForm removed - Hydra uses Iframe for block editing */}
          {this.state.isClient &&
            this.state.sidebarMetadataIsAvailable &&
            this.props.editable &&
            createPortal(
              <UiForm
                method="post"
                onSubmit={this.onSubmit}
                error={keys(this.state.errors).length > 0}
              >
                {schema &&
                  map(schema.fieldsets, (fieldset) => (
                    <Accordion
                      fluid
                      styled
                      className="form"
                      key={fieldset.title}
                    >
                      <div
                        key={fieldset.id}
                        id={`metadataform-fieldset-${fieldset.id}`}
                      >
                        <Accordion.Title
                          active={metadataFieldsets.includes(fieldset.id)}
                          index={fieldset.id}
                          onClick={this.onToggleMetadataFieldset}
                        >
                          {fieldset.title}
                          {metadataFieldsets.includes(fieldset.id) ? (
                            <Icon name={upSVG} size="20px" />
                          ) : (
                            <Icon name={downSVG} size="20px" />
                          )}
                        </Accordion.Title>
                        <Accordion.Content
                          active={metadataFieldsets.includes(fieldset.id)}
                        >
                          <Segment className="attached">
                            {map(fieldset.fields, (field, index) => (
                              <FormField
                                {...schema.properties[field]}
                                id={field}
                                fieldSet={fieldset.title.toLowerCase()}
                                formData={formData}
                                focus={
                                  this.state.isClient &&
                                  document
                                    .getElementById('sidebar-metadata')
                                    ?.contains(document.activeElement)
                                    ? this.state.inFocus[field]
                                    : false
                                }
                                value={formData?.[field]}
                                required={schema.required.indexOf(field) !== -1}
                                onChange={this.onChangeField}
                                onBlur={this.onBlurField}
                                onClick={this.onClickInput}
                                key={field}
                                error={this.state.errors[field]}
                              />
                            ))}
                          </Segment>
                        </Accordion.Content>
                      </div>
                    </Accordion>
                  ))}
              </UiForm>,
              document.getElementById('sidebar-metadata'),
            )}

          <SlotRenderer
            name="belowContent"
            content={this.props.content}
            navRoot={navRoot}
          />
        </>
      )
    ) : (
      <Container>
        <UiForm
          method="post"
          onSubmit={this.onSubmit}
          error={keys(this.state.errors).length > 0}
          className={settings.verticalFormTabs ? 'vertical-form' : ''}
        >
          <fieldset className="invisible">
            <Segment.Group raised>
              {schema && schema.fieldsets.length > 1 && (
                <>
                  {settings.verticalFormTabs && this.props.title && (
                    <Segment secondary attached key={this.props.title}>
                      {this.props.title}
                    </Segment>
                  )}
                  <Tab
                    menu={{
                      secondary: true,
                      pointing: true,
                      attached: true,
                      tabular: true,
                      className: 'formtabs',
                      vertical: settings.verticalFormTabs,
                    }}
                    grid={{ paneWidth: 9, tabWidth: 3, stackable: true }}
                    onTabChange={this.onTabChange}
                    activeIndex={this.state.activeIndex}
                    panes={map(schema.fieldsets, (item) => ({
                      menuItem: item.title,
                      render: () => [
                        !settings.verticalFormTabs && this.props.title && (
                          <Segment secondary attached key={this.props.title}>
                            {this.props.title}
                          </Segment>
                        ),
                        item.description && (
                          <Message attached="bottom">
                            {item.description}
                          </Message>
                        ),
                        ...map(item.fields, (field, index) => (
                          <FormField
                            {...schema.properties[field]}
                            id={field}
                            formData={formData}
                            fieldSet={item.id}
                            focus={this.state.inFocus[field]}
                            value={formData?.[field]}
                            required={schema.required.indexOf(field) !== -1}
                            onChange={
                              this.props.editable
                                ? this.onChangeField
                                : () => {}
                            }
                            onBlur={this.onBlurField}
                            onClick={this.onClickInput}
                            key={field}
                            error={this.state.errors[field]}
                          />
                        )),
                      ],
                    }))}
                  />
                </>
              )}
              {schema && schema.fieldsets.length === 1 && (
                <Segment>
                  {this.props.title && (
                    <Segment className="primary">
                      <h1 style={{ fontSize: '16px' }}> {this.props.title}</h1>
                    </Segment>
                  )}
                  {this.props.description && (
                    <Segment secondary>{this.props.description}</Segment>
                  )}
                  {keys(this.state.errors).length > 0 && (
                    <Message
                      icon="warning"
                      negative
                      attached
                      header={this.props.intl.formatMessage(messages.error)}
                      content={this.props.intl.formatMessage(
                        messages.thereWereSomeErrors,
                      )}
                    />
                  )}
                  {this.props.error && (
                    <Message
                      icon="warning"
                      negative
                      attached
                      header={this.props.intl.formatMessage(messages.error)}
                      content={this.props.error.message}
                    />
                  )}
                  {map(schema.fieldsets[0].fields, (field) => (
                    <FormField
                      {...schema.properties[field]}
                      id={field}
                      value={formData?.[field]}
                      required={schema.required.indexOf(field) !== -1}
                      onChange={this.onChangeField}
                      onBlur={this.onBlurField}
                      onClick={this.onClickInput}
                      key={field}
                      error={this.state.errors[field]}
                    />
                  ))}
                </Segment>
              )}
              {!this.props.hideActions && (
                <Segment className="actions" clearing>
                  {onSubmit && (
                    <Button
                      basic
                      primary
                      floated="right"
                      type="submit"
                      aria-label={
                        this.props.submitLabel
                          ? this.props.submitLabel
                          : this.props.intl.formatMessage(messages.save)
                      }
                      title={
                        this.props.submitLabel
                          ? this.props.submitLabel
                          : this.props.intl.formatMessage(messages.save)
                      }
                      loading={this.props.loading}
                    >
                      <Icon className="circled" name={aheadSVG} size="30px" />
                    </Button>
                  )}
                  {onCancel && (
                    <Button
                      basic
                      secondary
                      aria-label={this.props.intl.formatMessage(
                        messages.cancel,
                      )}
                      title={this.props.intl.formatMessage(messages.cancel)}
                      floated="right"
                      onClick={this.onCancel}
                    >
                      <Icon className="circled" name={clearSVG} size="30px" />
                    </Button>
                  )}
                </Segment>
              )}
            </Segment.Group>
          </fieldset>
        </UiForm>
      </Container>
    );
  }
}

const FormIntl = injectIntl(Form, { forwardRef: true });

/**
 * A form mounts only once it has something to edit.
 *
 * Volto's Edit renders the form as soon as the user MAY edit — it gates on the
 * `edit` action alone and trusts SSR to have loaded the content first. A bridge
 * session strips the server-side prefetch, so nothing orders the two: on Drupal,
 * whose actions arrive by their own request, LIST_ACTIONS landed before
 * GET_CONTENT and the constructor read hasOwnProperty on a null formData,
 * taking the whole editor down with it.
 *
 * Rendering nothing until the content arrives is not a stand-in value: there is
 * no form to show without the thing it edits. The add form always passes an
 * object, so this only ever holds back an edit whose content is still loading.
 */
const withFormData = (WrappedComponent) => {
  const WithFormData = React.forwardRef((props, ref) =>
    props.formData ? <WrappedComponent {...props} ref={ref} /> : null,
  );
  WithFormData.displayName = 'WithFormData(Form)';
  return WithFormData;
};

export default compose(
  // Outermost, so the draft HOC and the store binding do not mount early either.
  withFormData,
  connect(
    (state, props) => ({
      content: state.content.data,
      // Where a language-independent value lives: the site's default language.
      defaultLanguage: state.site?.data?.['plone.default_language'],
      globalData: state.form?.global,
      uiState: state.form?.ui,
      metadataFieldsets: state.sidebar?.metadataFieldsets,
      metadataFieldFocus: state.sidebar?.metadataFieldFocus,
    }),
    {
      setMetadataFieldsets,
      setSidebarTab,
      setFormData,
      setUIState,
      resetMetadataFocus,
      updateContent,
      getQuerystring,
    },
    null,
    { forwardRef: true },
  ),
  withSaveAsDraft({ forwardRef: true }),
)(FormIntl);
