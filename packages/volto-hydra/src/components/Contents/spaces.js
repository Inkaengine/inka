/**
 * The spaces of a site: its pages, its uploads where they are kept apart from
 * those, and each menu that is arranged on its own.
 *
 * The adapter says what there is (`views` on site.get). Only the admin draws
 * them, as a level above the pages, and which one is open is in the QUERY of
 * /contents: the path stays that of a page, so nothing else in the admin meets
 * an address that is not content.
 */
export const ALL_SPACES = 'all';

/**
 * A view ordered by the main one is the same tree seen again, as Plone's
 * navigation is. That is not another place, and a site with nothing else has no
 * level above its pages.
 */
export const spacesOf = (siteData) => {
  const spaces = (siteData?.views ?? []).filter(
    (view) => view.main || view.ordered !== 'main',
  );
  return spaces.length > 1 ? spaces : [];
};

/** Which space /contents has open; null is the pages, at the path. */
export const openSpace = (search) => {
  const params = new URLSearchParams(search);
  const id = params.get('space');
  return id ? { id, entry: params.get('in') } : null;
};

/** Where a space is. `entry` is one of its own, to look inside. */
export const spaceUrl = (space, entry) => {
  if (space !== ALL_SPACES && space.main) return '/contents';
  const params = new URLSearchParams({
    space: space === ALL_SPACES ? ALL_SPACES : space.id,
    ...(entry ? { in: entry } : {}),
  });
  return `/contents?${params}`;
};
