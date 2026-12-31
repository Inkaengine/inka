// Compile-time tests for a frontend's side: rendering content, the bridge,
// templates and listings, through the opt-in module declarations.
/// <reference path="../modules.d.ts" />
import type {
  Block,
  BlockData,
  ExpandedBlock,
  LinkValue,
  PageData,
  SlateBlock,
  SlateNode,
  TemplateState,
} from '@inka/types';
import { getAccessToken, initBridge } from '@volto-hydra/hydra-js';
import {
  calculatePaging,
  expandListingBlocks,
  expandTemplatesSync,
  getChildBlockEntries,
  getImageUrl,
  isEmptySlate,
  isFixed,
  loadTemplates,
  ploneFetchItems,
  rulesHold,
  slotOf,
} from '@volto-hydra/helpers';
import { templateIdOf, withTemplate } from '@volto-hydra/helpers/templateMembership.js';
import { linkRefs } from '@volto-hydra/helpers/mappingConversions.js';

declare function render(page: PageData): void;

// live-preview.md
const bridge = initBridge({ onEditChange: (formData) => render(formData), debug: false });
initBridge('https://admin.example.com', { pathToApiPath: (path) => path.replace(/\/@pg_.*$/, '') });
export const token: string | null = getAccessToken();
export const sent: PageData | null = bridge.formData;

// A frontend's own page type flows through.
type MyPage = PageData & { section_colour?: string };
initBridge<MyPage>({ onEditChange: (page) => page.section_colour?.toUpperCase() });

// Narrowing block data.
type Teaser = Block<'teaser', { title?: string; href?: LinkValue }>;
export function teaserHref(block: Teaser): string | null {
  const title: string | undefined = block.title;
  void title;
  return linkRefs(block.href)[0]?.['@id'] ?? null;
}
export function unknownFieldsStayUnknown(block: BlockData) {
  // @ts-expect-error a field of the block's own schema is unknown until narrowed
  const title: string = block.title;
  return title;
}

// Slate.
export function text(node: SlateNode): string {
  return 'text' in node ? node.text : node.children.map(text).join('');
}
export function slateValue(block: SlateBlock): boolean {
  return !isEmptySlate(block.value);
}

// Templates: one state per render, every container re-entered.
export async function renderPage(page: PageData) {
  const { templates, errors } = await loadTemplates(page, async (id) => (await fetch(id)).json());
  for (const { templateId } of errors) console.warn(templateId);
  const templateState: TemplateState = {};
  const top: ExpandedBlock[] = expandTemplatesSync(page.blocks_layout?.items ?? [], {
    blocks: page.blocks ?? {},
    templateState,
    templates,
    allowedLayouts: ['/templates/plain'],
  });
  for (const block of top) {
    const children = getChildBlockEntries(block, { region: 'items' });
    expandTemplatesSync(
      children.map((entry) => entry.id),
      { blocks: Object.fromEntries(children.map((entry) => [entry.id, entry.block])), templateState, templates },
    );
    const uid: string = block['@uid'];
    void uid;
    void [isFixed(block), slotOf(block), templateIdOf(block)];
  }
  return withTemplate(top[0], { slot: 'default', fixed: false });
}

// Listings.
export async function listing(page: PageData) {
  const { items, paging } = await expandListingBlocks(page.blocks_layout?.items ?? [], {
    blocks: page.blocks,
    fetchItems: { listing: ploneFetchItems({ apiUrl: 'https://plone.example.org/Plone', contextPath: '/news', extraCriteria: { sort_on: null, SearchableText: 'report' } }) },
    paging: { start: 0, size: 10 },
    itemTypeField: 'variation',
  });
  const next: number | null = paging.next;
  void [next, calculatePaging(paging.total, 10, 0).pages];
  return items.map((item) => getImageUrl(item.image as never, 'https://plone.example.org'));
}

// Form question rules.
export const shown: boolean | null = rulesHold([{ action: 'show', question: 'q1', condition: 'filled' }], 'show', { q1: 'yes' });
