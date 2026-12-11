<template>
  <template v-if="node.type === 'link'"><f7-link :href="onSite(node.data.url)" external :data-node-id="node.nodeId">{{ node.text }}<RichText v-for="child in subs" :key="child.nodeId" :node="child" /></f7-link></template>
  <!-- A run with marks has a nodeId: drawn as an element carrying it, so the editor keeps its marks when its text is typed into. -->
  <span v-else-if="!node.type && node.nodeId != null" :data-node-id="node.nodeId"><template v-for="(line, i) in node.text.split('\n')" :key="i"><br v-if="i" />{{ line }}</template><br v-if="node.text.endsWith('\n')" /></span>
  <template v-else-if="!node.type"><!-- "\n" is a line break (Shift+Enter in the editor), drawn as <br>; a break at the very end needs a second <br> to show. --><template v-for="(line, i) in node.text.split('\n')" :key="i"><br v-if="i" />{{ line }}</template><br v-if="node.text.endsWith('\n')" /></template>
  <component v-else :is="node.type" :data-node-id="node.nodeId" :id="anchorId" :data-linkable-id="anchorName">{{ node.text }}<RichText v-for="child in subs" :key="child.nodeId" :node="child" /></component>
</template>

<script>
export default {
  name: 'RichText',
  props: {
    node: {
      type: Object,
      required: true,
    },
  },
  methods: {
    // A link's address on the site. Plone resolves a stored `resolveuid/<uid>`
    // on read and answers with the item's own URL, on the API's origin; a
    // visitor's link has to stay on this site, so that origin is taken off.
    // A genuinely external URL is left as it is.
    onSite(url) {
      const api = import.meta.env.VITE_API_BASE_URL;
      if (!url || !api || !url.startsWith(api)) return url;
      return url.slice(api.length) || '/';
    },
  },
  computed: {
    subs() {
      const children = this.node.children || [];
      // The editor keeps an indented item's sub-list BESIDE the item it
      // belongs to (ul > li, ul); HTML puts it inside that item. The nodes
      // keep their own data-node-id, so editing reads them back where kept.
      if (this.node.type !== 'ul' && this.node.type !== 'ol') return children;
      const out = [];
      for (const child of children) {
        const prev = out[out.length - 1];
        if ((child.type === 'ul' || child.type === 'ol') && prev?.type === 'li') {
          out[out.length - 1] = { ...prev, children: [...prev.children, child] };
        } else {
          out.push(child);
        }
      }
      return out;
    },
    // This frontend tags every heading as a deep-link anchor (a frontend
    // choice), as the Nuxt example does. Explicit node.data.anchorId and
    // anchorName win; otherwise a heading's id and label come from its text.
    // Non-headings without an explicit id get none.
    isHeading() {
      return /^h[1-6]$/.test(this.node.type || '');
    },
    headingText() {
      const collect = (n) =>
        n == null
          ? ''
          : typeof n.text === 'string'
            ? n.text
            : (n.children || []).map(collect).join('');
      return collect(this.node).trim();
    },
    isAnchor() {
      return this.isHeading || !!(this.node.data && this.node.data.anchorId);
    },
    anchorId() {
      const explicit = this.node.data && this.node.data.anchorId;
      if (explicit) return explicit;
      return this.isHeading && this.headingText
        ? this.slugify(this.headingText)
        : undefined;
    },
    anchorName() {
      // Defined (even '') for every anchor element, so data-linkable-id is
      // always there: the link picker reads it, even on an empty heading.
      if (!this.isAnchor) return undefined;
      const explicit = this.node.data && this.node.data.anchorName;
      return explicit || this.headingText || '';
    },
  },
  methods: {
    slugify(s) {
      return s
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    },
  },
};
</script>
