import React, { Component } from 'react';
import PropTypes from 'prop-types';
import { compose } from 'redux';
import { connect } from 'react-redux';
import { defineMessages, FormattedMessage, injectIntl } from 'react-intl';
import { Input, Segment, Breadcrumb } from 'semantic-ui-react';

import debounce from 'lodash/debounce';
import join from 'lodash/join';

// These absolute imports (without using the corresponding centralized index.js) are required
// to cut circular import problems, this file should never use them. This is because of
// the very nature of the functionality of the component and its relationship with others
import loadable from '@loadable/component';
import { readAsDataURL } from 'promise-file-reader';
import { searchContent } from '@plone/volto/actions/search/search';
import { getContent, createContent } from '@plone/volto/actions/content/content';
import { validateFileUploadSize } from '@plone/volto/helpers/FormValidation/FormValidation';
import { buildAnchorTree } from '@volto-hydra/hydra-js';
import { collectAnchorsFromContent } from '../../../../../utils/linkableAnchors';
import {
  downloadPick,
  downloadTargets,
  fileFieldsOf,
  humanSize,
  parseDownloadUrl,
} from '../../../../../utils/downloadTargets';
import { buildUploadPayload } from '../../../../../utils/uploadPayload';
import Api from '@plone/volto/helpers/Api/Api';
import { toast } from 'react-toastify';
import Toast from '@plone/volto/components/manage/Toast/Toast';
import {
  checkAllowed,
  heldImagesIn,
  holdImage,
  NotAllowedThere,
} from '../../../../../utils/pendingImages';
import { checkAddable } from '../../../../../utils/addableTypes';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import { flattenToAppURL, isInternalURL } from '@plone/volto/helpers/Url/Url';
import config from '@plone/volto/registry';

const Dropzone = loadable(() => import('react-dropzone'));

import backSVG from '@plone/volto/icons/back.svg';
import folderSVG from '@plone/volto/icons/folder.svg';
import clearSVG from '@plone/volto/icons/clear.svg';
import searchSVG from '@plone/volto/icons/zoom.svg';
import linkSVG from '@plone/volto/icons/link.svg';
import homeSVG from '@plone/volto/icons/home.svg';
import iconsSVG from '@plone/volto/icons/apps.svg';
import listSVG from '@plone/volto/icons/list-bullet.svg';
import headingSVG from '@plone/volto/icons/heading.svg';
import downloadSVG from '@plone/volto/icons/download.svg';

import ObjectBrowserNav from '@plone/volto/components/manage/Sidebar/ObjectBrowserNav';
import PickFromSpace, {
  PickerTrail,
} from '../../../../../components/Contents/PickFromSpace';
import { pickableSpaces } from '../../../../../components/Contents/pickFrom';

// A type's schema, fetched once per type for every picker: which of its fields
// are files decides whether its items have downloads. A failed fetch is not
// cached, so the next picker asks again.
const typeSchemas = new Map();
function typeSchema(typeName) {
  if (!typeSchemas.has(typeName)) {
    const request = new Api().get(`/@types/${typeName}`);
    typeSchemas.set(typeName, request);
    request.catch(() => typeSchemas.delete(typeName));
  }
  return typeSchemas.get(typeName);
}

// A file's type as a reader knows it: its extension, "PDF".
function fileTypeLabel(filename) {
  const dot = filename.lastIndexOf('.');
  return dot > 0 ? filename.slice(dot + 1).toUpperCase() : filename;
}

// The level a link opens the picker on: a download's own item (its Downloads
// are listed there), or the folder anything else sits in.
function levelOf(url) {
  const download = parseDownloadUrl(url);
  return download ? download.item : getParentURL(url);
}

const messages = defineMessages({
  searchWithin: {
    id: 'Search within',
    defaultMessage: 'Search within',
  },
  wholeSite: {
    id: 'Whole site (all languages)',
    defaultMessage: 'Whole site (all languages)',
  },
  SearchInputPlaceholder: {
    id: 'Search content',
    defaultMessage: 'Search content',
  },
  SelectedItems: {
    id: 'Selected items',
    defaultMessage: 'Selected items',
  },
  back: {
    id: 'Back',
    defaultMessage: 'Back',
  },
  search: {
    id: 'Search SVG',
    defaultMessage: 'Search SVG',
  },
  iconView: {
    id: 'Icon View',
    defaultMessage: 'Icon View',
  },
  listView: {
    id: 'List View',
    defaultMessage: 'List View',
  },
  home: {
    id: 'Home',
    defaultMessage: 'Home',
  },
  of: { id: 'Selected items - x of y', defaultMessage: 'of' },
  upload: { id: 'Upload', defaultMessage: 'Upload' },
  uploadingFile: { id: 'Uploading…', defaultMessage: 'Uploading…' },
  subItems: { id: 'Sub items', defaultMessage: 'Sub items' },
  fragments: { id: 'Fragments', defaultMessage: 'Fragments' },
  downloads: { id: 'Downloads', defaultMessage: 'Downloads' },
  openItem: { id: 'Open', defaultMessage: 'Open' },
  noFragments: {
    id: 'No fragments on this page',
    defaultMessage: 'No fragments on this page',
  },
});

function getParentURL(url) {
  return flattenToAppURL(`${join(url.split('/').slice(0, -1), '/')}`) || '/';
}

/**
 * The language folder a page is in, on a site split into language folders by
 * plone.app.multilingual (`/de` for `/de/ueber-uns/edit`); null elsewhere, and
 * on a single-language site, where a folder named after a language is just a
 * folder.
 */
export function languageRootOf(path, { multilingual, languages } = {}) {
  if (!multilingual) return null;
  const first = flattenToAppURL(path || '').split('/').filter(Boolean)[0];
  return first && (languages || []).includes(first) ? `/${first}` : null;
}

/** A language's name in itself: "Deutsch" for de. */
function languageName(code) {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(code) + name.slice(1) : code;
  } catch {
    return code;
  }
}

/**
 * ObjectBrowserBody container class.
 * @class ObjectBrowserBody
 * @extends Component
 */
class ObjectBrowserBody extends Component {
  /**
   * Property types.
   * @property {Object} propTypes Property types.
   * @static
   */
  static propTypes = {
    block: PropTypes.string.isRequired,
    mode: PropTypes.string.isRequired,
    data: PropTypes.any.isRequired,
    searchSubrequests: PropTypes.objectOf(PropTypes.any).isRequired,
    searchContent: PropTypes.func.isRequired,
    closeObjectBrowser: PropTypes.func.isRequired,
    onChangeBlock: PropTypes.func.isRequired,
    onSelectItem: PropTypes.func,
    dataName: PropTypes.string,
    maximumSelectionSize: PropTypes.number,
    initialPath: PropTypes.string,
    contextURL: PropTypes.string,
    searchableTypes: PropTypes.arrayOf(PropTypes.string),
    onlyFolderishSelectable: PropTypes.bool,
    addableType: PropTypes.string,
  };

  /**
   * Default properties.
   * @property {Object} defaultProps Default properties.
   * @static
   */
  static defaultProps = {
    image: '',
    href: '',
    onSelectItem: null,
    dataName: null,
    selectableTypes: [],
    searchableTypes: null,
    maximumSelectionSize: null,
    onlyFolderishSelectable: false,
    addableType: null,
  };

  /**
   * Constructor
   * @method constructor
   * @param {Object} props Component properties
   * @constructs WysiwygEditor
   */
  constructor(props) {
    super(props);
    const defaultMultiplePath = props.initialPath || '/';
    // A link to a download opens the picker on the download itself (the link
    // editor passes it as the context): browse its item, with it selected.
    const contextDownload =
      props.mode === 'link' && props.contextURL
        ? parseDownloadUrl(props.contextURL)
        : null;
    const uploads = this.spaces().find((space) => space.holdsAssets);
    this.state = {
      // Where in the site's spaces this is (PickFromSpace); null is among the
      // pages. An image is chosen from the uploads, where those have a space.
      place:
        props.mode === 'image' && uploads
          ? { space: uploads, within: [] }
          : null,
      placeQuery: '',
      currentFolder:
        this.props.mode === 'multiple'
          ? defaultMultiplePath
          : contextDownload
            ? contextDownload.item
            : this.props.contextURL || '/',
      currentImageFolder:
        this.props.mode === 'multiple'
          ? defaultMultiplePath
          : this.props.mode === 'image' && this.props.data?.url
            ? getParentURL(this.props.data.url)
            : '/',
      currentLinkFolder:
        this.props.mode === 'multiple'
          ? defaultMultiplePath
          : this.props.mode === 'link' && this.props.data?.href
            ? getParentURL(this.props.data.href)
            : '/',
      parentFolder: '',
      selectedImage:
        this.props.mode === 'multiple'
          ? ''
          : this.props.mode === 'image' && this.props.data?.url
            ? flattenToAppURL(this.props.data.url)
            : '',
      selectedHref:
        this.props.mode === 'multiple'
          ? ''
          : contextDownload
            ? this.props.contextURL
            : this.props.mode === 'link' && this.props.data?.href
              ? flattenToAppURL(this.props.data.href)
              : '',
      showSearchInput: false,
      // Where Home goes and a search looks: the page's language folder on a
      // multilingual site, which an editor can widen to the whole site.
      searchWithin: this.languageRoot() || '/',
      // In image mode, the searchable types default to the image types which
      // can be overridden with the property if specified.
      // If selectableTypes are passed, the searchableTypes are the selectableTypes
      searchableTypes:
        this.props.mode === 'image'
          ? this.props.searchableTypes || config.settings.imageObjects
          : [
              ...(this.props.searchableTypes ?? []),
              ...(this.props.selectableTypes ?? []),
            ],
      view: this.props.mode === 'image' ? 'icons' : 'list',
      // What the CURRENT level lists: its child items, or its deep-link
      // fragments. Toggled from the bar and reset to 'items' on navigation, so
      // the fragments of one page never linger over another level's listing.
      levelMode: 'items',
      levelAnchors: [],
      levelAnchorsLoading: false,
      // Whether we've already auto-picked a mode for this level. A level with no
      // sub-items opens on its fragments instead of a dead empty list — but only
      // once, so switching back to Sub items by hand sticks.
      levelAutoDecided: false,
      // The level's downloads (downloadTargets) and the item they belong to,
      // loaded on entering a level, so its Downloads button shows only when it
      // has any. `levelDownloadsFor` names the level they were loaded for.
      levelContent: null,
      levelDownloads: [],
      levelDownloadsFor: null,
      // Types in the listing whose items can have downloads: their rows get an
      // arrow that opens the item's level, as a folder's row does.
      typesWithFiles: [],
      // Upload-into-folder state.
      uploading: false,
    };
    this.searchInputRef = React.createRef();
    this.uploadInputRef = React.createRef();
    // Upstream 2d25b07d5: debounce the live-search dispatch so rapid keystrokes
    // do not produce a burst of overlapping requests whose responses may
    // resolve out of order (an older, less-filtered response arriving after
    // the latest one would visually "reset" the list to look unfiltered).
    this.debouncedSearch = debounce(this.doSearch, 300);
  }

  /**
   * Component will unmount
   * @method componentWillUnmount
   * @returns {undefined}
   */
  componentWillUnmount() {
    if (this.debouncedSearch) {
      this.debouncedSearch.cancel();
    }
  }

  /**
   * Component did mount
   * @method componentDidMount
   * @returns {undefined}
   */
  componentDidMount() {
    if (this.state.place) return;
    this.initialSearch(this.props.mode);
    this.loadLevelDownloads();
  }

  /**
   * A level with no sub-items (a leaf page) would otherwise show an empty list,
   * so open it on its fragments instead. Runs once per level — `levelAutoDecided`
   * means an explicit switch back to Sub items isn't undone on the next render.
   */
  componentDidUpdate(prevProps, prevState) {
    if (this.state.currentFolder !== prevState.currentFolder) {
      this.loadLevelDownloads();
    }
    this.findTypesWithFiles();
    if (
      this.props.mode !== 'link' ||
      this.state.place ||
      this.state.showSearchInput ||
      this.state.currentFolder === '/' ||
      this.state.levelMode !== 'items' ||
      this.state.levelAutoDecided
    ) {
      return;
    }
    const results =
      this.props.searchSubrequests[
        `${this.props.block}-${this.props.mode}`
      ];
    if (!results || results.loading || !Array.isArray(results.items)) return;
    if (results.items.length > 0) {
      // Has sub-items — nothing to decide, and don't re-check this level.
      this.setState({ levelAutoDecided: true });
      return;
    }
    this.setState({ levelAutoDecided: true });
    this.openLeafLevel();
  }

  /**
   * A leaf level opens on what it has to link to: its fragments when it has
   * any, else its downloads when it has any, else its (empty) fragments. A
   * download link reopened opens on its downloads.
   */
  openLeafLevel = async () => {
    const level = this.state.currentFolder;
    const [anchors, downloads] = await Promise.all([
      this.anchorsOf(flattenToAppURL(level)),
      this.downloadsOf(level),
    ]);
    if (level !== this.state.currentFolder) return;
    const reopenedDownload = downloads.some(
      (target) => target.url === this.state.selectedHref,
    );
    if (downloads.length && (reopenedDownload || !anchors.length)) {
      this.setState({ levelMode: 'downloads' });
      return;
    }
    this.setState({
      levelMode: 'fragments',
      levelAnchors: anchors,
      levelAnchorsLoading: false,
    });
  };

  // The level's content: the page being edited from the live form, any other
  // from the content API (its search entry has no blocks and no files).
  levelContentOf = async (id) => {
    const editingPath = this.props.pathname
      ? this.props.pathname.replace(/\/(edit|add)$/, '')
      : null;
    if (
      editingPath &&
      flattenToAppURL(editingPath) === id &&
      this.props.formData?.blocks
    ) {
      return this.props.formData;
    }
    return this.props.getContent(id, null, `level-${id}`);
  };

  anchorsOf = async (id) => {
    const content = await this.levelContentOf(id);
    return content
      ? collectAnchorsFromContent(
          content,
          config.blocks.blocksConfig,
          this.props.intl,
        )
      : [];
  };

  // The downloads of a level, loaded once per level into state.
  downloadsOf = async (level) => {
    if (this.state.levelDownloadsFor === level) return this.state.levelDownloads;
    const id = flattenToAppURL(level);
    const content = await this.levelContentOf(id);
    const downloads = content
      ? downloadTargets(
          id,
          content,
          await typeSchema(content['@type']),
          config.settings.imageObjects,
        )
      : [];
    if (level === this.state.currentFolder) {
      this.setState({
        levelContent: content,
        levelDownloads: downloads,
        levelDownloadsFor: level,
      });
    }
    return downloads;
  };

  // On entering a level, learn its downloads, so the switch can offer them.
  loadLevelDownloads = () => {
    if (
      this.props.mode !== 'link' ||
      this.state.showSearchInput ||
      this.state.currentFolder === '/'
    ) {
      return;
    }
    this.downloadsOf(this.state.currentFolder);
  };

  // Learn which types in the listing have file fields, once per type, so their
  // rows can be opened on their downloads.
  findTypesWithFiles = () => {
    if (this.props.mode !== 'link') return;
    const items = this.listing()?.items;
    if (!Array.isArray(items)) return;
    this.typesAsked = this.typesAsked || new Set();
    for (const item of items) {
      const typeName = item['@type'];
      if (item.is_folderish || !typeName || this.typesAsked.has(typeName)) continue;
      this.typesAsked.add(typeName);
      typeSchema(typeName).then((schema) => {
        if (fileFieldsOf(schema, typeName, config.settings.imageObjects).length) {
          this.setState((state) => ({
            typesWithFiles: [...state.typesWithFiles, typeName],
          }));
        }
      });
    }
  };

  // Open a non-folderish item's level (its row itself selects it).
  openItem = (item) => this.navigateTo(item['@id']);

  // Pick one of the level's downloads: `<item>/@@download/<field>`.
  onSelectDownload = (target) =>
    this.selectItem(downloadPick(target, this.state.levelContent));

  renderDownloads = () => (
    <ul className="ob-download-list">
      {this.state.levelDownloads.map((target) => (
        <li
          key={target.field}
          className={`ob-download-item${
            target.url === this.state.selectedHref ? ' selected' : ''
          }`}
          role="button"
          tabIndex={0}
          onClick={() => this.onSelectDownload(target)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              this.onSelectDownload(target);
            }
          }}
        >
          <Icon name={downloadSVG} size="24px" />
          <span className="ob-download-title">{target.title}</span>
          <span className="ob-download-file">
            {target.filename} ({fileTypeLabel(target.filename)},{' '}
            {humanSize(target.size)})
          </span>
        </li>
      ))}
    </ul>
  );

  initialSearch = (mode) => {
    const currentSelected =
      mode === 'multiple'
        ? ''
        : mode === 'image'
          ? this.state.selectedImage
          : this.state.selectedHref;
    if (currentSelected && isInternalURL(currentSelected)) {
      this.props.searchContent(
        levelOf(currentSelected),
        {
          'path.depth': 1,
          sort_on: 'getObjPositionInParent',
          metadata_fields: '_all',
          b_size: 1000,
        },
        `${this.props.block}-${mode}`,
      );
    } else {
      this.props.searchContent(
        this.state.currentFolder,
        {
          'path.depth': 1,
          sort_on: 'getObjPositionInParent',
          metadata_fields: '_all',
          b_size: 1000,
        },
        `${this.props.block}-${mode}`,
      );
    }
    // Back reads `parentFolder`, which was otherwise only ever written BY a
    // navigation — so until the author navigated somewhere it was '', and
    // navigateTo('') is navigateTo('/'). The browser opens on the level of the
    // page being edited, usually a leaf with no children, which makes Back the
    // first control an author reaches for: it left the folder the page lives in
    // and landed on the site root. Not one level too far — a different tree, so
    // every folder opened from there is a same-named folder somewhere else.
    //
    // Seed both from the level actually opened, which is the one just searched.
    const level =
      currentSelected && isInternalURL(currentSelected)
        ? levelOf(currentSelected)
        : this.state.currentFolder;
    this.setState({
      currentFolder: level || '/',
      parentFolder: getParentURL(level || '/'),
    });
  };

  spaces = () => pickableSpaces(this.props.siteData, this.props);

  // The spaces, where the site has some to go to; else the top of its pages.
  goHome = () => {
    if (this.spaces().length) {
      this.openPlace({ space: null, within: [] });
    } else {
      this.navigateTo(this.languageRoot() || '/');
    }
  };

  openPlace = (place) => {
    if (place.space?.main) {
      this.navigateTo('/');
    } else {
      this.setState({ place, placeQuery: '', showSearchInput: false });
    }
  };

  // One step out: of an entry, of a space, or up a folder.
  goBack = () => {
    const { place } = this.state;
    if (!place) {
      this.navigateTo(this.state.parentFolder);
    } else if (place.within.length) {
      this.openPlace({ ...place, within: place.within.slice(0, -1) });
    } else {
      this.goHome();
    }
  };

  canGoBack = () => {
    const { place } = this.state;
    if (!place) return this.state.currentFolder !== '/';
    // The uploads are all an image is chosen from: there is nothing outside.
    return place.within.length > 0 || (!!place.space && this.props.mode !== 'image');
  };

  languageRoot = () =>
    languageRootOf(this.props.contextURL || this.props.pathname, {
      multilingual: this.props.multilingual,
      languages: this.props.languages,
    });

  navigateTo = (id) => {
    this.props.searchContent(
      id,
      {
        'path.depth': 1,
        sort_on: 'getObjPositionInParent',
        metadata_fields: '_all',
        b_size: 1000,
      },
      `${this.props.block}-${this.props.mode}`,
    );
    this.setState(() => ({
      place: null,
      parentFolder: getParentURL(id),
      currentFolder: id || '/',
      // A new level starts on its items; if it turns out to have none,
      // componentDidUpdate flips it to fragments once they've loaded.
      levelMode: 'items',
      levelAnchors: [],
      levelAutoDecided: false,
      levelDownloads: [],
      levelDownloadsFor: null,
    }));
  };

  toggleSearchInput = () =>
    this.setState(
      (prevState) => ({
        showSearchInput: !prevState.showSearchInput,
        placeQuery: '',
        // The uploads have a search of their own. Anywhere else it is for pages.
        place: prevState.place?.space?.holdsAssets ? prevState.place : null,
      }),
      () => {
        if (this.searchInputRef?.current) {
          this.searchInputRef.current.focus();
        } else if (!this.state.place) {
          this.props.searchContent(
            this.state.currentFolder,
            {
              'path.depth': 1,
              sort_on: 'getObjPositionInParent',
              metadata_fields: '_all',
              b_size: 1000,
            },
            `${this.props.block}-${this.props.mode}`,
          );
        }
      },
    );

  toggleView = () =>
    this.setState((prevState) => ({
      view: prevState.view === 'icons' ? 'list' : 'icons',
    }));

  doSearch = (text) => {
    if (this.state.place) {
      this.setState({ placeQuery: text.trim() });
      return;
    }
    if (text.startsWith('/')) {
      this.setState({ currentFolder: text });
      this.props.searchContent(
        text,
        {
          'path.depth': 1,
          sort_on: 'getObjPositionInParent',
          metadata_fields: '_all',
          portal_type: this.state.searchableTypes,
        },
        `${this.props.block}-${this.props.mode}`,
      );
    } else {
      text.length > 2
        ? this.props.searchContent(
            this.state.searchWithin,
            {
              SearchableText: `${text}*`,
              metadata_fields: '_all',
              portal_type: this.state.searchableTypes,
            },
            `${this.props.block}-${this.props.mode}`,
          )
        : this.props.searchContent(
            this.state.searchWithin,
            {
              'path.depth': 1,
              sort_on: 'getObjPositionInParent',
              metadata_fields: '_all',
              portal_type: this.state.searchableTypes,
            },
            `${this.props.block}-${this.props.mode}`,
          );
    }
  };

  onSearch = (e) => {
    const text = flattenToAppURL(e.target.value);
    this.debouncedSearch(text);
  };

  onSelectItem = (item) => {
    const url = item['@id'];
    const { block, data, mode, dataName, onChangeBlock } = this.props;

    const updateState = (mode) => {
      switch (mode) {
        case 'image':
          this.setState({
            selectedImage: url,
            currentImageFolder: getParentURL(url),
          });
          break;
        case 'link':
          this.setState({
            selectedHref: url,
            currentLinkFolder: getParentURL(url),
          });
          break;
        default:
          break;
      }
    };

    if (dataName) {
      onChangeBlock(block, {
        ...data,
        [dataName]: url,
      });
    } else if (this.props.onSelectItem) {
      this.props.onSelectItem(url, item);
    } else if (mode === 'image') {
      onChangeBlock(block, {
        ...data,
        url: flattenToAppURL(item.getURL),
        alt: '',
      });
    } else if (mode === 'link') {
      onChangeBlock(block, {
        ...data,
        href: flattenToAppURL(url),
      });
    }
    updateState(mode);
  };

  onChangeBlockData = (key, value) => {
    this.props.onChangeBlock(this.props.block, {
      ...this.props.data,
      [key]: value,
    });
  };

  // The current folder's listing, with the images held for it until the page
  // is saved (pendingImages.js) first: they will be Images here once saved.
  listing = () => {
    const results =
      this.props.searchSubrequests[`${this.props.block}-${this.props.mode}`];
    const held = heldImagesIn(flattenToAppURL(this.state.currentFolder));
    if (!held.length || !results) return results;
    return { ...results, items: [...held, ...(results.items || [])] };
  };

  // Re-run the search that populates the current folder listing.
  refreshListing = () => {
    this.props.searchContent(
      this.state.currentFolder,
      {
        'path.depth': 1,
        sort_on: 'getObjPositionInParent',
        metadata_fields: '_all',
        b_size: 1000,
      },
      `${this.props.block}-${this.props.mode}`,
    );
  };

  // Upload a file into the folder being browsed, then auto-select it. image/*
  // becomes an Image, anything else a File (see buildUploadPayload). Reuses the
  // image-widget upload mechanism (readAsDataURL + createContent).
  handleUpload = (file) => {
    if (!file) return;
    if (!validateFileUploadSize(file, this.props.intl.formatMessage)) return;
    // A front end that defers uploads (settings.deferImageUploads) gets the
    // image held until the page is saved, listed in this folder meanwhile
    // (heldImagesIn), and picked as an uploaded one would be.
    if (config.settings.deferImageUploads && file.type.startsWith('image/')) {
      const folder = flattenToAppURL(this.state.currentFolder);
      checkAllowed(file, folder, (path) => new Api().get(`${path}/@types`))
        .then(() => {
          const ref = holdImage(file, folder);
          this.handleSelectItem(
            heldImagesIn(folder).find((item) => item['@id'] === ref),
          );
        })
        .catch((error) => {
          if (!(error instanceof NotAllowedThere)) throw error;
          toast.error(<Toast error title="Can't add this image" content={error.message} />);
        });
      return;
    }
    this.setState({ uploading: true });
    readAsDataURL(file).then((dataUrl) => {
      const payload = buildUploadPayload(file, dataUrl);
      this.props
        .createContent(
          this.state.currentFolder,
          payload,
          `${this.props.block}-ob-upload`,
        )
        .then((created) => {
          this.setState({ uploading: false });
          if (!created) return;
          this.refreshListing();
          // Auto-select via the normal path: select+close (link/image) or add
          // to the selection (multiple).
          this.handleSelectItem(created);
        })
        .catch(() => this.setState({ uploading: false }));
    });
  };

  // Toggle the deep-link anchor list for an item. On first expand, fetch the
  // FULL object (search metadata carries no blocks) and collect its anchors in
  // document order.
  // Switch what the current level lists. 'fragments' loads the deep-link
  // anchors of the level itself (the page you have navigated into), so they get
  // the full list area instead of being squeezed in beside a row.
  setLevelMode = async (levelMode) => {
    if (levelMode === this.state.levelMode) return;
    if (levelMode === 'items' || levelMode === 'downloads') {
      this.setState({ levelMode });
      return;
    }
    this.setState({ levelMode: 'fragments', levelAnchorsLoading: true });
    // The page being edited gives its anchors from the live form (hydra
    // harvests them into the blocks as they're edited), so a just-added heading
    // is linkable without saving; any other page from its saved content.
    const anchors = await this.anchorsOf(flattenToAppURL(this.state.currentFolder));
    this.setState({ levelAnchors: anchors, levelAnchorsLoading: false });
  };

  // Pick a fragment of the level being browsed: select the level itself with
  // `#id` appended, so every link surface stores the deep link.
  onSelectLevelAnchor = (anchor) => {
    this.onSelectItem({
      '@id': `${this.state.currentFolder}#${anchor.id}`,
    });
  };

  // Render the fragments as a genuinely nested list, so the heading hierarchy is
  // structural (a screen reader conveys it from the list nesting) rather than a
  // visual indent. buildAnchorTree (hydra-js) turns the flat, document-ordered
  // leveled list into the tree: a deeper heading nests under the nearest
  // preceding shallower one, level-less leaves attach without opening a depth,
  // and no levels → a flat list. Anchors carry `level` from hydra's harvest
  // (data-linkable-h{n} / inferred from the heading tag).
  renderFragmentTree = (nodes) => (
    <ul className="ob-fragment-list">
      {nodes.map((node, index) => (
        <li
          key={`${node.id}-${index}`}
          className="ob-fragment-item"
          data-anchor-level={node.level ?? ''}
        >
          <span
            className="ob-fragment-label"
            role="button"
            tabIndex={0}
            onClick={() => this.onSelectLevelAnchor(node)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                this.onSelectLevelAnchor(node);
              }
            }}
          >
            {node.name}
          </span>
          {node.children.length ? this.renderFragmentTree(node.children) : null}
        </li>
      ))}
    </ul>
  );

  isSelectable = (item) => {
    const {
      maximumSelectionSize,
      data,
      mode,
      selectableTypes,
      onlyFolderishSelectable,
    } = this.props;

    if (onlyFolderishSelectable && !item.is_folderish) {
      return false;
    }
    if (
      maximumSelectionSize &&
      data &&
      mode === 'multiple' &&
      maximumSelectionSize <= data.length
    )
      // The item should actually be selectable, but only for removing it from already selected items list.
      // handleClickOnItem will handle the deselection logic.
      // The item is not selectable if we reached/exceeded maximumSelectionSize and is not already selected.
      return data.some(
        (d) => flattenToAppURL(d['@id']) === flattenToAppURL(item['@id']),
      );
    return selectableTypes.length > 0
      ? selectableTypes.indexOf(item['@type']) >= 0
      : true;
  };

  // HYDRA: explicit selection handler — ALWAYS selects, never navigates.
  // Wired into the radio/checkbox controls in ObjectBrowserNav so the user
  // can click a folder name to navigate into it AND independently select
  // the folder via its control (upstream couples these into one click).
  handleSelectItem = (item) => {
    const { addableType } = this.props;
    // A field that says which content type will be put in what it picks (a
    // template's save location) takes only folders the site lets this user
    // add that type to: their @types, not a type named in code.
    if (addableType) {
      const folder = flattenToAppURL(item['@id']);
      checkAddable(
        addableType,
        folder,
        (path) => new Api().get(`${path}/@types`),
        (title, where) => `A ${title} can’t be saved in ${where}.`,
      )
        .then(() => this.selectItem(item))
        .catch((error) => {
          if (!(error instanceof NotAllowedThere)) throw error;
          toast.error(<Toast error title="Can't save here" content={error.message} />);
        });
      return;
    }
    this.selectItem(item);
  };

  selectItem = (item) => {
    const { mode, maximumSelectionSize, data } = this.props;

    if (mode === 'multiple') {
      const isDeselecting =
        Array.isArray(data) &&
        data.some(
          (d) => flattenToAppURL(d['@id']) === flattenToAppURL(item['@id']),
        );
      this.onSelectItem(item);
      const length = data ? data.length : 0;
      const newLength = isDeselecting ? length - 1 : length + 1;
      if (maximumSelectionSize > 0 && newLength >= maximumSelectionSize) {
        this.props.closeObjectBrowser();
      }
    } else {
      // Single-select (link, image): select and close.
      this.onSelectItem(item);
      this.props.closeObjectBrowser();
    }
  };

  // HYDRA: simplified row click.
  //   - Folderish items ALWAYS navigate (every mode), so the file tree
  //     stays navigable independent of selection state — upstream
  //     conditionally selects-or-navigates, which gets confusing when
  //     the folder itself is also selectable.
  //   - Non-folderish items fall through to handleSelectItem.
  // (Upstream handleDoubleClickOnItem is dropped — single-click is now
  // unambiguous and the double-click affordance isn't needed.)
  handleClickOnItem = (item) => {
    if (item.is_folderish) {
      this.navigateTo(item['@id']);
    } else if (this.props.mode === 'image') {
      if (config.settings.imageObjects.includes(item['@type'])) {
        this.handleSelectItem(item);
      }
    } else if (this.isSelectable(item)) {
      this.handleSelectItem(item);
    }
  };

  // In the trail to a page: which of the site's spaces it is in.
  renderPagesStep = () => {
    const pages = this.spaces().find((space) => space.main);
    return (
      pages && (
        <>
          <Breadcrumb.Divider />
          <Breadcrumb.Section
            as="button"
            type="button"
            onClick={() => this.navigateTo('/')}
          >
            {pages.title}
          </Breadcrumb.Section>
        </>
      )
    );
  };

  /**
   * Render method.
   * @method render
   * @returns {string} Markup for the component.
   */
  render() {
    return (
      <Segment.Group raised className="object-browser">
        <header className="header pulled">
          <div className="vertical divider" />
          {this.state.showSearchInput ? (
            <Input
              className="search"
              ref={this.searchInputRef}
              onChange={this.onSearch}
              placeholder={this.props.intl.formatMessage(
                messages.SearchInputPlaceholder,
              )}
            />
          ) : (
            <>
              {!this.canGoBack() ? (
                <>
                  {this.props.mode === 'image' ? (
                    <Icon name={folderSVG} size="24px" />
                  ) : (
                    <Icon name={linkSVG} size="24px" />
                  )}
                </>
              ) : (
                <button
                  aria-label={this.props.intl.formatMessage(messages.back)}
                  onClick={this.goBack}
                >
                  <Icon name={backSVG} size="24px" />
                </button>
              )}
              {this.props.mode === 'image' ? (
                <h2>
                  <FormattedMessage
                    id="Choose Image"
                    defaultMessage="Choose Image"
                  />
                </h2>
              ) : (
                <h2>
                  <FormattedMessage
                    id="Choose Target"
                    defaultMessage="Choose Target"
                  />
                </h2>
              )}
            </>
          )}

          <button
            aria-label={this.props.intl.formatMessage(messages.search)}
            onClick={this.toggleSearchInput}
          >
            <Icon name={searchSVG} size="24px" />
          </button>
          <button className="clearSVG" onClick={this.props.closeObjectBrowser}>
            <Icon name={clearSVG} size="24px" />
          </button>
        </header>
        <Segment secondary className="breadcrumbs" vertical>
          {this.props.mode === 'image' && (
            <button
              onClick={this.toggleView}
              className="mode-switch"
              aria-label={this.props.intl.formatMessage(
                this.state.view === 'list'
                  ? messages.iconView
                  : messages.listView,
              )}
            >
              <Icon
                name={this.state.view === 'list' ? iconsSVG : listSVG}
                size="24px"
                className="mode-switch"
                title={this.props.intl.formatMessage(
                  this.state.view === 'list'
                    ? messages.iconView
                    : messages.listView,
                )}
              />
            </button>
          )}
          {this.state.place && !this.state.showSearchInput ? (
            <PickerTrail
              place={this.state.place}
              pages={this.props.mode !== 'image'}
              onOpen={this.openPlace}
            />
          ) : !this.state.showSearchInput ? (
            <Breadcrumb>
              {this.state.currentFolder !== '/' ? (
                this.state.currentFolder
                  .split('/')
                  .map((item, index, items) => {
                    return (
                      <React.Fragment key={`divider-${item}-${index}`}>
                        {index === 0 ? (
                          <Breadcrumb.Section
                            onClick={this.goHome}
                            as="button"
                            type="button"
                            aria-label={this.props.intl.formatMessage(
                              messages.home,
                            )}
                          >
                            <Icon
                              className="home-icon"
                              name={homeSVG}
                              size="18px"
                              title={this.props.intl.formatMessage(
                                messages.home,
                              )}
                            />
                          </Breadcrumb.Section>
                        ) : (
                          <>
                            {index === 1 && this.renderPagesStep()}
                            <Breadcrumb.Divider key={`divider-${item.url}`} />
                            <Breadcrumb.Section
                              as="button"
                              type="button"
                              onClick={() =>
                                this.navigateTo(
                                  items.slice(0, index + 1).join('/'),
                                )
                              }
                            >
                              {item}
                            </Breadcrumb.Section>
                          </>
                        )}
                      </React.Fragment>
                    );
                  })
              ) : (
                <Breadcrumb.Section
                  as="button"
                  type="button"
                  onClick={this.goHome}
                  aria-label={this.props.intl.formatMessage(messages.home)}
                >
                  <Icon
                    className="home-icon"
                    name={homeSVG}
                    size="18px"
                    title={this.props.intl.formatMessage(messages.home)}
                  />
                </Breadcrumb.Section>
              )}
              {this.state.currentFolder === '/' && this.renderPagesStep()}
            </Breadcrumb>
          ) : (
            <div className="searchResults">
              <FormattedMessage
                id="Search results"
                defaultMessage="Search results"
              />
            </div>
          )}
          {this.languageRoot() && !this.state.place && (
            <select
              className="ob-search-within"
              aria-label={this.props.intl.formatMessage(messages.searchWithin)}
              value={this.state.searchWithin}
              onChange={(e) => {
                const searchWithin = e.target.value;
                this.setState({ searchWithin }, () => {
                  const text = this.searchInputRef?.current?.inputRef?.current?.value;
                  if (this.state.showSearchInput && text) this.doSearch(flattenToAppURL(text));
                });
              }}
            >
              <option value={this.languageRoot()}>
                {languageName(this.languageRoot().slice(1))}
              </option>
              <option value="/">
                {this.props.intl.formatMessage(messages.wholeSite)}
              </option>
            </select>
          )}
          {/* Switch what THIS level lists: its child items, or its deep-link
              fragments. Scoped to the level (not a row) so fragments get the
              whole list area. Link mode only — fragments are link targets. */}
          {this.props.mode === 'link' &&
            !this.state.showSearchInput &&
            !this.state.place &&
            this.state.currentFolder !== '/' && (
              <div className="ob-level-mode">
                <button
                  type="button"
                  className={`ob-level-mode-items${
                    this.state.levelMode === 'items' ? ' active' : ''
                  }`}
                  aria-pressed={this.state.levelMode === 'items'}
                  aria-label={this.props.intl.formatMessage(messages.subItems)}
                  onClick={() => this.setLevelMode('items')}
                >
                  <Icon
                    name={listSVG}
                    size="24px"
                    title={this.props.intl.formatMessage(messages.subItems)}
                  />
                </button>
                <button
                  type="button"
                  className={`ob-level-mode-fragments${
                    this.state.levelMode === 'fragments' ? ' active' : ''
                  }`}
                  aria-pressed={this.state.levelMode === 'fragments'}
                  aria-label={this.props.intl.formatMessage(messages.fragments)}
                  onClick={() => this.setLevelMode('fragments')}
                >
                  <Icon
                    name={headingSVG}
                    size="24px"
                    title={this.props.intl.formatMessage(messages.fragments)}
                  />
                </button>
                {this.state.levelDownloads.length > 0 && (
                  <button
                    type="button"
                    className={`ob-level-mode-downloads${
                      this.state.levelMode === 'downloads' ? ' active' : ''
                    }`}
                    aria-pressed={this.state.levelMode === 'downloads'}
                    aria-label={this.props.intl.formatMessage(messages.downloads)}
                    onClick={() => this.setLevelMode('downloads')}
                  >
                    <Icon
                      name={downloadSVG}
                      size="24px"
                      title={this.props.intl.formatMessage(messages.downloads)}
                    />
                  </button>
                )}
              </div>
            )}
        </Segment>
        {this.props.mode === 'multiple' && (
          <Segment className="infos">
            {this.props.intl.formatMessage(messages.SelectedItems)}:{' '}
            {this.props.data?.length}
            {this.props.maximumSelectionSize > 0 && (
              <>
                {' '}
                {this.props.intl.formatMessage(messages.of)}{' '}
                {this.props.maximumSelectionSize}
              </>
            )}
          </Segment>
        )}
        <Dropzone
          noClick
          multiple={false}
          onDrop={(files) => files?.[0] && this.handleUpload(files[0])}
        >
          {({ getRootProps, getInputProps, open }) => (
            <div {...getRootProps()} className="ob-upload-dropzone">
              <Segment className="ob-upload-bar">
                <input {...getInputProps({ className: 'ob-upload-input' })} />
                <button
                  type="button"
                  className="ob-upload-button"
                  onClick={open}
                >
                  {this.state.uploading
                    ? this.props.intl.formatMessage(messages.uploadingFile)
                    : this.props.intl.formatMessage(messages.upload)}
                </button>
              </Segment>
              {this.state.place ? (
                <PickFromSpace
                  place={this.state.place}
                  spaces={this.spaces()}
                  mode={this.props.mode}
                  view={this.state.view}
                  query={this.state.placeQuery}
                  selected={[
                    {
                      '@id':
                        this.props.mode === 'image'
                          ? this.state.selectedImage
                          : this.state.selectedHref,
                    },
                  ]}
                  onOpen={this.openPlace}
                  onPick={this.handleSelectItem}
                />
              ) : this.state.levelMode === 'downloads' ? (
                <Segment className="ob-downloads">{this.renderDownloads()}</Segment>
              ) : this.state.levelMode === 'fragments' ? (
                <Segment className="ob-fragments">
                  {this.state.levelAnchorsLoading ? (
                    <div className="ob-fragments-loading">
                      <FormattedMessage id="Loading" defaultMessage="Loading" />
                    </div>
                  ) : this.state.levelAnchors.length ? (
                    this.renderFragmentTree(
                      buildAnchorTree(this.state.levelAnchors),
                    )
                  ) : (
                    <div className="ob-fragments-empty">
                      {this.props.intl.formatMessage(messages.noFragments)}
                    </div>
                  )}
                </Segment>
              ) : this.props.searchSubrequests[
                  `${this.props.block}-${this.props.mode}`
                ]?.loading ? (
                // Say that a level is being fetched. Without this an empty
                // listing and a listing still on its way look identical: the
                // browser opens on a leaf page, shows nothing, and the author
                // cannot tell whether the folder is empty or the request is
                // still out — so they wait, or click Back on a level that was
                // about to fill. The flag is already in props; it was just
                // never rendered.
                <Segment className="ob-listing-loading">
                  <FormattedMessage id="Loading" defaultMessage="Loading" />
                </Segment>
              ) : (
              <ObjectBrowserNav
                currentSearchResults={this.listing()}
          selected={
            this.props.mode === 'multiple'
              ? this.props.data
              : [
                  {
                    '@id':
                      this.props.mode === 'image'
                        ? this.state.selectedImage
                        : this.state.selectedHref,
                  },
                ]
          }
          handleClickOnItem={this.handleClickOnItem}
          handleSelectItem={this.handleSelectItem}
          mode={this.props.mode}
          view={this.state.view}
          navigateTo={this.navigateTo}
          isSelectable={this.isSelectable}
          canOpen={(item) => this.state.typesWithFiles.includes(item['@type'])}
          openItem={this.openItem}
          openLabel={this.props.intl.formatMessage(messages.openItem)}
              />
              )}
            </div>
          )}
        </Dropzone>
      </Segment.Group>
    );
  }
}

export default compose(
  injectIntl,
  connect(
    (state) => ({
      searchSubrequests: state.search.subrequests,
      lang: state.intl.locale,
      // Live edit-form data (block order + each block's harvested
      // _linkableAnchors) + current path, so anchors for the page being edited
      // come straight from the form rather than persisted content.
      formData: state.form.global,
      pathname: state.router?.location?.pathname,
      multilingual: !!state.site?.data?.features?.multilingual,
      languages: state.site?.data?.['plone.available_languages'],
      siteData: state.site?.data,
    }),
    { searchContent, getContent, createContent },
  ),
)(ObjectBrowserBody);
