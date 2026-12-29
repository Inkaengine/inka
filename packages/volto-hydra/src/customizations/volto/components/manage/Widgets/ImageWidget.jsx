/**
 * Image Widget - Volto Hydra Shadow
 *
 * VOLTO-HYDRA SHADOW:
 * This file shadows @plone/volto's ImageWidget to:
 * - Add a showPreview option for INLINE use, without the preview/Message
 *   wrapper, plus an onClose so the caller can dismiss itself. The slate
 *   toolbar's image popup renders <ImageInput showPreview={false}> this way.
 * - Take the accepted file types from the FIELD's schema (`accept={accept}`)
 *   rather than hard-coding "image/*".
 * - Use AddLinkForm for the picker, so it matches the toolbar's link popup.
 * - Share the upload logic between the sidebar and inline paths.
 *
 * NOT a reason any more: drag-and-drop. The original header claimed it, but
 * upstream 19.1.1 loads react-dropzone and renders its own <Dropzone onDrop>,
 * so that is parity now, not a differentiator. The Dropzone calls below stay
 * because this is a fork of the whole widget, not because upstream lacks them.
 */

import React, { useEffect, useRef, useCallback, useState } from 'react';
import { Button, Dimmer, Loader, Message } from 'semantic-ui-react';
import { useIntl, defineMessages } from 'react-intl';
import { useDispatch, useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';
import loadable from '@loadable/component';
import { connect } from 'react-redux';
import { compose } from 'redux';
import { toast } from 'react-toastify';
import withObjectBrowser from '@plone/volto/components/manage/Sidebar/ObjectBrowser';
import config from '@plone/volto/registry';

import {
  flattenToAppURL,
  getBaseUrl,
  getParentUrl,
  isInternalURL,
  normalizeUrl,
  removeProtocol,
  addAppURL,
} from '@plone/volto/helpers/Url/Url';
import { validateFileUploadSize } from '@plone/volto/helpers/FormValidation/FormValidation';
import { usePrevious } from '@plone/volto/helpers/Utils/usePrevious';
import { createContent } from '@plone/volto/actions/content/content';
import { readAsDataURL } from 'promise-file-reader';
import FormFieldWrapper from '@plone/volto/components/manage/Widgets/FormFieldWrapper';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import Toast from '@plone/volto/components/manage/Toast/Toast';
import Image from '@plone/volto/components/theme/Image/Image';
import { urlValidator } from '@plone/volto/helpers/FormValidation/validators';
import { searchContent } from '@plone/volto/actions/search/search';

import imageSVG from '@plone/volto/icons/image.svg';
import clearSVG from '@plone/volto/icons/clear.svg';

// Import AddLinkForm for consistent UI
import AddLinkForm from '../AnchorPlugin/components/LinkButton/AddLinkForm';
import Api from '@plone/volto/helpers/Api/Api';
import {
  storedImageShape,
  imageValueInShape,
  imageOnChangeArgs,
  urlInShape,
} from '@volto-hydra/helpers/mappingConversions.js';
import { imagePickMeta } from '@volto-hydra/helpers/linkItem.js';
import {
  checkAllowed,
  holdImage,
  NotAllowedThere,
  isPendingImage,
  previewUrl,
} from '../../../../../utils/pendingImages';

/**
 * The src for an image value, WITHOUT assuming how the CMS names scales.
 *
 * `/@@images/image/<size>` is Plone's convention. WordPress serves its media
 * from its own URLs and Drupal from another shape again, and the adapter
 * already hands back a URL that works — asset.upload returns one, and
 * asset.imageUrl exists precisely to ask for a scale the CMS's own way.
 *
 * So an absolute URL is used as-is: it IS the image. Only a bare content path
 * gets Plone's scale suffix, which is the one case where the convention is the
 * right guess.
 */
function imageSrc(value, size) {
  if (!value) return value;
  // Still being uploaded: the only thing that exists is the preview the admin
  // is holding. First, because the rest of this addresses a server.
  if (isPendingImage(value)) return previewUrl(value);
  if (/^https?:\/\//.test(value)) return value;
  return `${flattenToAppURL(value)}/@@images/image/${size}`;
}

const Dropzone = loadable(() => import('react-dropzone'));

/**
 * Does this file match the field's `accept` list?
 *
 * Accepts the same forms the HTML attribute does — a comma-separated list of
 * mime types, each either exact ("image/svg+xml") or a wildcard ("image/*").
 * An empty list accepts anything.
 */
function fileTypeAccepted(file, accept) {
  if (!accept) return true;
  const type = (file?.type || '').toLowerCase();
  return accept
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) =>
      entry.endsWith('/*')
        ? type.startsWith(entry.slice(0, -1))
        : type === entry,
    );
}

export const ImageToolbar = ({ className, data, id, onChange, selected }) => (
  <div className="image-upload-widget-toolbar">
    <Button.Group>
      <Button icon basic onClick={() => onChange(id, null)} aria-label="Clear image">
        <Icon className="circled" name={clearSVG} size="24px" color="#e40166" />
      </Button>
    </Button.Group>
  </div>
);

const messages = defineMessages({
  addImage: {
    id: 'Browse the site, drop an image, or type a URL',
    defaultMessage: 'Browse the site, drop an image, or use a URL',
  },
  uploadingImage: {
    id: 'Uploading image',
    defaultMessage: 'Uploading image',
  },
  Error: {
    id: 'Error',
    defaultMessage: 'Error',
  },
  imageUploadWrongType: {
    id: 'imageUploadWrongType',
    defaultMessage: 'That file type cannot be used here. This field takes {accept}.',
  },
  imageUploadErrorMessage: {
    id: 'imageUploadErrorMessage',
    defaultMessage: 'Please upload an image instead.',
  },
  internalImageNotFoundErrorMessage: {
    id: 'internalImageNotFoundErrorMessage',
    defaultMessage: 'No image was found in the internal path you provided.',
  },
});

// Exported unconnected so a test can drive its handlers without a store
// standing in for the object browser and the upload request.
/**
 * The field whose shape this widget's value must take.
 *
 * `id` is the field name in the sidebar, but the canvas renders this widget
 * with a synthetic `inline-image-<field>` id (SyncedSlateToolbar), and
 * `storedImageShape` reads the NAME -- so a synthetic one answered "an object"
 * for `image.url`, which has to be a string, and the held image never drew.
 */
const shapeFieldOf = (props) => props.fieldName ?? props.id;

export const UnconnectedImageInput = (props) => {
  const {
    id,
    onChange,
    onFocus,
    openObjectBrowser,
    value,
    imageSize = 'teaser',
    selected = true,
    restrictFileUpload = false,
    objectBrowserPickerType = 'image',
    description,
    placeholder,
    // HYDRA: which file types this FIELD takes, from its schema. A pictogram
    // field is SVG-only (a raster cannot take its colour from the page), and
    // without this the widget offered every image type and the wrong file
    // failed silently much later, at render.
    accept = 'image/*',
    showPreview = true, // HYDRA: New prop - set to false for inline use
    onClose, // HYDRA: Optional callback when form should close (for inline use)
  } = props;
  // Read at the shape this field declares, the same one the writes use.
  const imageValue = urlInShape(storedImageShape(shapeFieldOf(props), props), value);

  const intl = useIntl();
  const location = useLocation();
  const dispatch = useDispatch();
  const isFolderish = useSelector(
    (state) => state?.content?.data?.is_folderish,
  );
  const contextUrl = location.pathname;

  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const requestId = `image-upload-${id}`;

  const loaded = props.request.loaded;
  const { content } = props;
  const imageId = content?.['@id'];
  const image = content?.image;
  let loading = false;
  const isRelationChoice = props.factory === 'Relation Choice';

  // Handle upload completion
  useEffect(() => {
    if (uploading && loading && loaded) {
      setUploading(false);
      if (isRelationChoice) {
        onChange(id, content, {
          image_field: 'image',
          image_scales: { image: [image] },
        });
      } else {
        onChange(
          ...[
            id,
            ...imageOnChangeArgs(storedImageShape(shapeFieldOf(props), props), imageId, {
              image_field: 'image',
              image_scales: { image: [image] },
            }),
          ],
        );
      }
      // Close form after successful upload (for inline use)
      onClose?.();
    }
  }, [
    loading,
    loaded,
    uploading,
    imageId,
    image,
    id,
    content,
    isRelationChoice,
    onChange,
    onClose,
  ]);

  // Handle upload error
  useEffect(() => {
    if (uploading && props.request?.error) {
      setUploading(false);
      toast.error(
        <Toast
          error
          title={intl.formatMessage(messages.Error)}
          content={
            props.request.error?.message ||
            intl.formatMessage(messages.imageUploadErrorMessage)
          }
        />,
      );
    }
  }, [uploading, props.request?.error, intl]);

  loading = usePrevious(props.request?.loading);

  // File upload handler - reused for both click and drag-drop
  const handleUpload = useCallback(
    (file) => {
      let uploadUrl = getBaseUrl(contextUrl);
      if (!isFolderish) uploadUrl = getParentUrl(uploadUrl);
      if (restrictFileUpload === true) return;

      setUploading(true);
      // `accept` on a dropzone is advisory — it greys files out in the picker
      // and is skipped entirely by a drag. This is the one place both the drop
      // and the file input arrive, so check the actual file here.
      if (!fileTypeAccepted(file, accept)) {
        setUploading(false);
        toast.error(
          <Toast
            error
            title={intl.formatMessage(messages.Error)}
            content={intl.formatMessage(messages.imageUploadWrongType, {
              accept,
            })}
          />,
        );
        return;
      }
      if (!validateFileUploadSize(file, intl.formatMessage)) {
        setUploading(false);
        return;
      }
      // A front end that defers uploads (settings.deferImageUploads) gets the
      // image held until the page is saved: the field names it by reference,
      // and Save uploads it (pendingImages.js). Nothing is created now, so a
      // cancelled edit leaves nothing behind. Whether the folder takes images
      // from this user is asked now, so a refusal comes at the drop.
      if (config.settings.deferImageUploads) {
        const folder = flattenToAppURL(uploadUrl);
        checkAllowed(file, folder, (path) => new Api().get(`${path}/@types`))
          .then(() => {
            setUploading(false);
            // The ref must sit where withUploaded will find it: bare on a
            // string field, at `@id` on an object one (pendingImages.js).
            onChange(
              id,
              imageValueInShape(
                storedImageShape(shapeFieldOf(props), props),
                holdImage(file, folder),
              ),
            );
            onClose?.();
          })
          .catch((error) => {
            setUploading(false);
            if (!(error instanceof NotAllowedThere)) throw error;
            toast.error(
              <Toast
                error
                title={intl.formatMessage(messages.Error)}
                content={error.message}
              />,
            );
          });
        return;
      }
      readAsDataURL(file).then((fileData) => {
        const fields = fileData.match(/^data:(.*);(.*),(.*)$/);
        if (!fields) {
          console.error('[ImageWidget] Invalid file data format:', fileData?.substring(0, 100));
          setUploading(false);
          toast.error(
            <Toast
              error
              title={intl.formatMessage(messages.Error)}
              content={intl.formatMessage(messages.imageUploadErrorMessage)}
            />,
          );
          return;
        }
        dispatch(
          createContent(
            uploadUrl,
            {
              '@type': 'Image',
              title: file.name,
              image: {
                data: fields[3],
                encoding: fields[2],
                'content-type': fields[1],
                filename: file.name,
              },
            },
            props.block || requestId,
          ),
        );
      });
    },
    [
      contextUrl,
      isFolderish,
      restrictFileUpload,
      intl.formatMessage,
      dispatch,
      props.block,
      requestId,
      accept,
      id,
      onChange,
      onClose,
    ],
  );

  // Handle dropzone file drop
  const handleDrop = useCallback(
    (acceptedFiles) => {
      setDragging(false);
      if (acceptedFiles.length > 0) {
        handleUpload(acceptedFiles[0]);
      } else {
        toast.error(
          <Toast
            error
            title={intl.formatMessage(messages.Error)}
            content={intl.formatMessage(messages.imageUploadErrorMessage)}
          />,
        );
      }
    },
    [handleUpload, intl],
  );

  const onDragEnter = useCallback(() => {
    if (restrictFileUpload === false) setDragging(true);
  }, [restrictFileUpload]);
  const onDragLeave = useCallback(() => setDragging(false), []);

  // Handle URL submission from AddLinkForm
  const handleUrlChange = useCallback(
    (url) => {
      const flatUrl = isInternalURL(url) ? flattenToAppURL(url) : url;

      if (isInternalURL(flatUrl)) {
        // Search for internal image to get metadata
        props
          .searchContent(
            '/',
            {
              portal_type: config.settings.imageObjects,
              'path.query': flatUrl,
              'path.depth': '0',
              sort_on: 'getObjPositionInParent',
              metadata_fields: '_all',
              b_size: 1000,
            },
            `${props.block}-${props.mode}`,
          )
          .then((resp) => {
            if (resp.items?.length > 0) {
              const item = resp.items[0];
              onChange(
                ...[
                  id,
                  ...imageOnChangeArgs(storedImageShape(shapeFieldOf(props), props), flatUrl, imagePickMeta(item)),
                ],
              );
              onClose?.();
            } else {
              toast.error(
                <Toast
                  error
                  title={intl.formatMessage(messages.Error)}
                  content={intl.formatMessage(
                    messages.internalImageNotFoundErrorMessage,
                  )}
                />,
              );
            }
          });
      } else {
        // External URL
        if (isRelationChoice) {
          toast.error(
            <Toast
              error
              title={intl.formatMessage(messages.Error)}
              content={intl.formatMessage(messages.imageUploadErrorMessage)}
            />,
          );
        } else {
          // An external URL has no uid and no scales, so the only open
          // question is the shape THIS field stores -- and it is not a free
          // choice. On Volto's image block `url` must be a bare string:
          // restapi's ImageBlockDeserializer calls path2uid() on the value
          // with no type check, so an object there raises AttributeError and
          // every later save of the page returns 500, whatever the author
          // then tries to change. A custom-named field keeps the object,
          // which is the only form the server resolves under a name it does
          // not know. storedImageShape() derives which, and a schema can say
          // so outright with `return`.
          onChange(
            ...[
              id,
              ...imageOnChangeArgs(
                storedImageShape(shapeFieldOf(props), props),
                normalizeUrl(url),
                { title: removeProtocol(url) },
              ),
            ],
          );
          onClose?.();
        }
      }
    },
    [props, id, onChange, isRelationChoice, intl, onClose],
  );

  // Handle direct selection from object browser (with full item metadata)
  // NOTE: This hook MUST be before any conditional returns to satisfy React's rules of hooks
  const handleSelectItem = useCallback(
    (url, item) => {
      const flatUrl = flattenToAppURL(url);
      // Use metadata directly from object browser item (no search needed)
      onChange(
        ...[
          id,
          ...imageOnChangeArgs(storedImageShape(shapeFieldOf(props), props), flatUrl, imagePickMeta(item)),
        ],
      );
      onClose?.();
    },
    [id, onChange, onClose],
  );

  // When image exists - show preview (if showPreview is true)
  if (imageValue) {
    if (!showPreview) {
      // For inline use, just render nothing when image exists
      // (the actual image is rendered by the frontend)
      return null;
    }
    return (
      <div
        className="image-upload-widget-image"
        onClick={onFocus}
        onKeyDown={onFocus}
        role="toolbar"
      >
        {selected && <ImageToolbar {...props} />}
        {isRelationChoice ? (
          <Image
            item={value}
            width="fit-content"
            height="auto"
            loading="lazy"
            sizes="320px"
          />
        ) : (
          <Image
            className={props.className}
            src={imageSrc(imageValue, imageSize)}
            alt=""
          />
        )}
        {isPendingImage(imageValue) && (
          <div className="image-upload-widget-pending">Saved with the page</div>
        )}
      </div>
    );
  }

  // No image - show picker UI
  const pickerContent = (
    <AddLinkForm
      // Mounted because a block was selected, not because the author asked for
      // this form — so it must not steal the caret from the preview iframe.
      autoFocus={false}
      data={{ url: '' }}
      theme={{}}
      objectBrowserPickerType="image"
      placeholder={placeholder || description || intl.formatMessage(messages.addImage)}
      onChangeValue={handleUrlChange}
      onSelectItem={handleSelectItem}
      onClear={() => {}}
      onOverrideContent={() => onClose?.()}
      openObjectBrowser={openObjectBrowser}
      isObjectBrowserOpen={props.isObjectBrowserOpen}
      onFileUpload={restrictFileUpload ? undefined : handleUpload}
    />
  );

  // For inline use (showPreview=false), just return AddLinkForm with dropzone
  if (!showPreview) {
    return (
      <Dropzone
        noClick
        accept={accept}
        onDrop={handleDrop}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
      >
        {({ getRootProps, getInputProps }) => (
          /* A test hook, so it says so. This used to be a bare
             `hydra-image-picker-inline` class, which reads as styling, is
             styled by nothing, and duly got deleted as dead CSS. data-testid
             is how Volto marks an element that exists only for tests to find
             (e.g. DiffField). The drag-and-drop specs grab this element:
             inline-media-link-editing.spec.ts, block-sync.spec.ts. */
          <div
            {...getRootProps()}
            data-testid="image-picker-inline"
            style={{
              // Don't use position:absolute - parent overlay already positions via flexbox
              // This allows clicks to pass through empty areas of the overlay
              pointerEvents: 'auto', // Capture events only on form content
            }}
          >
            <input {...getInputProps()} />
            {dragging && <div className="dropzone-dragging-overlay" />}
            {uploading && (
              <Dimmer active>
                <Loader indeterminate>
                  {intl.formatMessage(messages.uploadingImage)}
                </Loader>
              </Dimmer>
            )}
            {pickerContent}
          </div>
        )}
      </Dropzone>
    );
  }

  // Sidebar use - matching the inline overlay style
  return (
    <div
      className="image-upload-widget"
      onClick={onFocus}
      onKeyDown={onFocus}
      role="toolbar"
    >
      <Dropzone
        noClick
        accept="image/*"
        onDrop={handleDrop}
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        className="dropzone"
      >
        {({ getRootProps, getInputProps }) => (
          <div {...getRootProps()}>
            <input {...getInputProps()} />
            <Message>
              {dragging && <Dimmer active />}
              {uploading && (
                <Dimmer active>
                  <Loader indeterminate>
                    {intl.formatMessage(messages.uploadingImage)}
                  </Loader>
                </Dimmer>
              )}
              {/* Circular icon matching inline overlay */}
              <div
                style={{
                  width: '80px',
                  height: '80px',
                  borderRadius: '50%',
                  background: 'rgba(0, 123, 255, 0.15)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 12px',
                }}
              >
                <Icon name={imageSVG} size="40px" color="#007bff" />
              </div>
              {/* "Add your Image" text */}
              <p style={{ color: '#333', fontSize: '14px', fontWeight: 500, marginBottom: '16px', textAlign: 'center' }}>
                {placeholder || description || intl.formatMessage(messages.addImage)}
              </p>
              {/* Action row with AddLinkForm */}
              <div className="toolbar-wrapper" style={{ display: 'flex', justifyContent: 'center' }}>
                <div className="toolbar-inner">
                  {pickerContent}
                </div>
              </div>
            </Message>
          </div>
        )}
      </Dropzone>
    </div>
  );
};

export const ImageInput = compose(
  withObjectBrowser,
  connect(
    (state, ownProps) => {
      const requestId = `image-upload-${ownProps.id}`;
      return {
        request: state.content.subrequests[ownProps.block || requestId] || {},
        content: state.content.subrequests[ownProps.block || requestId]?.data,
      };
    },
    { createContent, searchContent },
  ),
)(UnconnectedImageInput);

const ImageUploadWidget = (props) => {
  const { fieldSet, id, title } = props;
  return (
    <FormFieldWrapper
      {...props}
      columns={1}
      className="block image-upload-widget"
    >
      <div className="wrapper">
        <label
          id={`fieldset-${fieldSet}-field-label-${id}`}
          htmlFor={`field-${id}`}
        >
          {title}
        </label>
      </div>
      <ImageInput {...props} />
    </FormFieldWrapper>
  );
};

export default ImageUploadWidget;
