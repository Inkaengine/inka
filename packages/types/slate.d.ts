/**
 * Rich text, as Inka's editor stores it: volto-slate's model.
 *
 * A text block's `value`, and every `widget: 'slate'` field, is a list of
 * elements. Bold, italic and the like are inline ELEMENTS (`strong`, `em`),
 * not marks on a text leaf; a link is an element of type `link` with its
 * address in `data.url`.
 */

/** The element types Inka's editor writes. Others come from a site's own styles or from conversions. */
export type SlateElementType =
  | 'p'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'ul'
  | 'ol'
  | 'li'
  | 'blockquote'
  | 'link'
  | 'strong'
  | 'em'
  | 'u'
  | 'del'
  | 's'
  | 'sub'
  | 'sup'
  | 'code'
  | (string & {});

/**
 * What a link the editor picked from the object browser kept of its target:
 * the catalog's metadata, without where the item is (`data.url` is the
 * address) or who made it. A snapshot from when it was picked.
 */
export interface LinkItemSnapshot {
  title?: string;
  description?: string;
  portal_type?: string;
  review_state?: string;
  mime_type?: string;
  getObjSize?: string;
  created?: string;
  modified?: string;
  effective?: string;
  /** A site's own metadata columns come through too. */
  [column: string]: unknown;
}

export interface SlateLinkData {
  /** The link's only address. Plone turns an internal one into resolveuid on save. */
  url?: string;
  /** Present when the link was picked from the site, not typed. */
  item?: LinkItemSnapshot;
  [key: string]: unknown;
}

/**
 * A run of text. A line break is a `\n` inside it.
 *
 * `'text' in node` tells a run from an element (an element has no `text`).
 */
export interface SlateText {
  text: string;
  /** Set while editing, on a run that carries marks. */
  nodeId?: string;
  /**
   * Leaf marks: a site's text styles (`style-dropcap: true`) and plugins'
   * marks. Bold, italic and links are elements, not marks.
   */
  [mark: string]: unknown;
}

export interface SlateElement {
  type: SlateElementType;
  children: SlateNode[];
  /** Set by the bridge while editing, on every element. Render it as `data-node-id`. */
  nodeId?: string;
  /** A paragraph style from the style menu (`voltoConfig.settings.slate.styleMenu`), e.g. `nsw-small`. */
  styleName?: string;
  /** A link's address and target. */
  data?: SlateLinkData;
}

export type SlateNode = SlateElement | SlateText;

/**
 * A slate field's value. A `widget: 'slate'` field holds one top-level node;
 * a text block's `value` may hold several.
 */
export type SlateValue = SlateElement[];
