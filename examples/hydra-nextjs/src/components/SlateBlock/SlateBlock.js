"use client";

/**
 * A link's address on the site. Plone resolves a stored `resolveuid/<uid>` on
 * read and answers with the item's own URL, on the API's origin; a visitor's
 * link has to stay on this site, so that origin is taken off. A genuinely
 * external URL is left as it is.
 */
function onSite(url) {
  const api = process.env.NEXT_PUBLIC_BACKEND_BASE_URL;
  if (!url || !api || !url.startsWith(api)) return url;
  return url.slice(api.length) || "/";
}

/**
 * Serializes Slate JSON into JSX elements
 * @param {Array} value - The Slate JSON value (array of nodes)
 * @returns {Array} - An array of JSX elements
 */
function serializeSlateJSON(value) {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.map((node, index) => serializeNode(node, index));
}

/**
 * A leaf's text with its line breaks: "\n" is Shift+Enter in the editor, drawn as
 * <br>. A break at the very end needs a second <br> to show, as it does there.
 */
function lineBreaks(text) {
  const [first, ...rest] = text.split("\n");
  return [
    first,
    ...rest.flatMap((line, i) => [<br key={`br${i}`} />, line]),
    text.endsWith("\n") ? <br key="trailing" /> : null,
  ];
}

/**
 * The editor keeps an indented item's sub-list BESIDE the item it belongs to
 * (ul > li, ul); HTML puts it inside that item (ul > li > ul). The nodes keep
 * their own data-node-id, so editing reads them back where they are kept.
 */
function nestSubLists(children) {
  const isList = (n) => n.type === "ul" || n.type === "ol";
  const out = [];
  for (const child of children) {
    const prev = out[out.length - 1];
    if (isList(child) && prev?.type === "li") {
      out[out.length - 1] = { ...prev, children: [...prev.children, child] };
    } else {
      out.push(child);
    }
  }
  return out;
}

/**
 * The design system's styles from the style menu, as classes. A paragraph style
 * is the node's `styleName` (space separated); a text style is a `style-<class>`
 * mark on the text leaf.
 */
function styleClasses(node) {
  const classes = node.text !== undefined
    ? Object.keys(node).filter((k) => k.startsWith("style-") && node[k]).map((k) => k.slice(6))
    : (node.styleName || "").split(/\s+/).filter(Boolean);
  return classes.length ? { className: classes.join(" ") } : {};
}

/** A node's words, all of them, for a heading's derived anchor. */
function plainText(node) {
  if (!node) return "";
  if (typeof node.text === "string") return node.text;
  return (node.children || []).map(plainText).join("");
}

/**
 * This frontend tags every heading as a deep-link anchor (a frontend choice),
 * as the Nuxt and F7 examples do: the link picker reads `data-linkable-id`, and
 * a link to `#id` scrolls to it. Explicit `data.anchorId` and `data.anchorName`
 * win; otherwise a heading's id and label come from its text. Other elements
 * are anchors only with an explicit id.
 */
function anchorProps(node) {
  const isHeading = /^h[1-6]$/.test(node.type || "");
  const explicitId = node.data?.anchorId;
  if (!isHeading && !explicitId) return {};
  const text = plainText(node).trim();
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const id = explicitId || slug;
  return {
    ...(id ? { id } : {}),
    // Present (even "") on every anchor, so the picker finds empty headings too.
    "data-linkable-id": node.data?.anchorName || text || "",
  };
}

/**
 * Recursively serializes a single Slate node into a JSX element. Keys are the
 * node's position among its siblings: stable across renders, so React updates
 * the DOM it already has instead of replacing it on every edit.
 * @param {Object} node - The Slate node object
 * @param {number} index - The node's position among its siblings
 * @returns {JSX.Element} - The JSX representation of the node
 */
function serializeNode(node, index) {
  if (!node) {
    return null;
  }
  if (node.text !== undefined) {
    // A run with marks has a nodeId (addNodeIds gives one to a run carrying
    // marks, so the editor keeps them when its text is typed into); a plain run
    // has none, and rendering "undefined" would break hydra.js lookups.
    const nodeIdProps = node.nodeId != null ? { "data-node-id": `${node.nodeId}` } : {};
    return (
      <span key={index} {...nodeIdProps} {...styleClasses(node)}>
        {lineBreaks(node.text)}
      </span>
    );
  }

  const kids = node.type === "ul" || node.type === "ol" ? nestSubLists(node.children || []) : node.children;
  const children = kids ? kids.map((child, i) => serializeNode(child, i)) : null;
  // Only attach data-node-id when nodeId is a valid path. The previous
  // `${node?.nodeId}` template would emit the literal string "undefined"
  // when missing, which the bridge then treated as a real (broken) anchor
  // path and the DOM-to-Slate round-trip would short-circuit to [].
  const nodeIdProps = node?.nodeId != null ? { "data-node-id": `${node.nodeId}` } : {};

  switch (node.type) {
    case "link":
      return (
        <a key={index} href={onSite(node.data?.url)} {...nodeIdProps}>
          {children}
        </a>
      );

    default:
      const Tag = node.type;
      if (Tag)
        return (
          <Tag key={index} {...nodeIdProps} {...styleClasses(node)} {...anchorProps(node)}>
            {children}
          </Tag>
        );
      else return null;
  }
}

export default function SlateBlock({ value }) {
  return <div data-edit-text="value">{serializeSlateJSON(value)}</div>;
}

/**
 * Render slate nodes WITHOUT the [data-edit-text="value"] wrapper. Use this
 * when the slate value is a FIELD of another block (e.g. hero.description),
 * since that parent already owns the edit-text container for its own field.
 */
export function SlateInline({ value }) {
  return <>{serializeSlateJSON(value)}</>;
}
