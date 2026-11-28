/**
 * Which blocks sit in a region their container's own rules hide.
 *
 * A container's fieldRules can hide one of its regions: a hero that takes the
 * page's description hides its own intro, a layout with no sidebar hides its
 * rails. The editor offers nothing there and the frontend draws nothing there,
 * though the blocks stay in the data. A check that expects every block in the
 * data to be drawn has to leave those out, or it waits for blocks that are
 * correctly absent.
 *
 * Which regions a container has is the admin's answer: its container API
 * (getAllContainerFields, through the mock parent's listRegions) reads the
 * schema with the rules applied, and a region they hide isn't listed. Reading
 * the schema's fieldsets instead is wrong: plenty of containers list no
 * regions there at all. The facts are read in the page; the decision is made
 * here, in Node, where it is unit-tested.
 */

export interface RegionFacts {
  /** Each block's container and the region of it the block is in (the bridge's blockPathMap). */
  where: Record<string, { parentId: string | null; region: string | null }>;
  /** The regions the admin offers on each container; null where it isn't asked (a template instance). */
  regions: Record<string, string[] | null>;
}

/** The nearest region above `uid` that its container hides, or null if every one is shown. */
export function hiddenRegionOf(
  uid: string,
  facts: RegionFacts,
): { container: string; region: string } | null {
  if (!facts.where[uid]) throw new Error(`hiddenRegionOf: no block "${uid}" in the page's block map`);
  for (let cur = facts.where[uid]; cur?.parentId; cur = facts.where[cur.parentId]) {
    const offered = facts.regions[cur.parentId];
    if (cur.region && offered && !offered.includes(cur.region)) {
      return { container: cur.parentId, region: cur.region };
    }
  }
  return null;
}
