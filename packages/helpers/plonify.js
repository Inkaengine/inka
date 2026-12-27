/**
 * Render canonical adapter results in the shape Plone's REST API returns.
 *
 * Lives in helpers, not in the admin, because two parties need it: the admin,
 * whose Volto reducers parse this shape, and any FRONTEND that reads a
 * non-Plone CMS through an adapter (see adapterReader.js) and wants to keep
 * the renderers it already has, which were written against the same shape.
 *
 * Render canonical adapter results in the shape Volto's reducers parse.
 *
 * The routing half of this pair turns Plone-shaped requests into canonical
 * intents; without this half the answers come back in the wrong shape and every
 * reducer downstream breaks. Volto's ~40 reducers are the part we are
 * deliberately not rewriting, so the canonical result is translated once, here,
 * rather than teaching each of them a second vocabulary.
 *
 * `@id` is emitted as a bare path. flattenToAppURL() strips a configured
 * apiPath prefix when present and otherwise returns its input untouched, so a
 * path survives it unchanged — which is what every component wants anyway.
 */


/** Plone marks folderishness explicitly; canonical Documents imply it. */
const isFolderish = (doc) =>
  doc.fields?.isFolderish ?? ['Folder', 'Plone Site', 'page'].includes(doc.type);

export function documentToPlone(doc) {
  if (!doc) return doc;
  // `columns` is for a row of a listing (rowToPlone), not for the page itself.
  const { columns, blocks, blocksLayout, fields, _adapter, id, path, type, title, state, context, ...rest } = doc;
  return {
    ...fields,
    ...rest,
    '@id': path,
    '@type': type,
    id: path.split('/').filter(Boolean).pop() ?? '',
    UID: id,
    title,
    blocks: blocks ?? {},
    blocks_layout: blocksLayout ?? { items: [] },
    ...(state !== undefined ? { review_state: state } : {}),
    ...(context ? { '@components': componentsToPlone(context, path) } : {}),
    is_folderish: isFolderish(doc),
  };
}

/**
 * A canonical context bundle as Plone's '@components'.
 *
 * Runs each value through the SAME converter the standalone endpoint uses, so
 * the expanded and separately-fetched forms cannot drift. Volto's reducers
 * read both — breadcrumbs.js populates from action.result['@components']
 * .breadcrumbs on GET_CONTENT and from the endpoint's own response otherwise —
 * and a difference between them would surface as a component that renders
 * correctly on one navigation and wrongly on the next.
 */
function componentsToPlone(context, path) {
  const AS = {
    breadcrumbs: (value) => plonify('breadcrumbs.get', value, { path }),
    navigation: (value) => plonify('navigation.get', value, { path }),
    types: (value) => plonify('types.list', value, { path }),
    actions: (value) => actionsToPlone(value),
    querystring: (value) => plonify('querystring.getIndexes', value, { path }),
    translations: (value) => plonify('translations.get', value, { path }),
  };
  return Object.fromEntries(
    Object.entries(context).map(([name, value]) => {
      const as = AS[name];
      if (!as) {
        throw new Error(
          `bridge: adapter returned an unknown expansion '${name}'`,
        );
      }
      return [name, as(value)];
    }),
  );
}

/** A row has its columns beside its fields, as a catalog result does. */
const rowToPlone = (doc) => ({ ...doc.columns, ...documentToPlone(doc) });

/** Listings, search and folder contents share one envelope in Plone. */
function resultsToPlone(result, path) {
  const items = (result?.items ?? []).map(rowToPlone);
  return {
    '@id': path,
    items,
    items_total: result?.total ?? items.length,
    // Only when the CMS says the results ARE batched. Plone omits the key
    // otherwise ("Don't provide batching links if resultset isn't batched" —
    // plone.restapi's HypermediaBatch.links), and Volto renders its paging
    // controls on `search?.batching &&`. Manufacturing an empty object here
    // meant a single page of results always came with paging controls attached,
    // over every adapter, including one talking to a real Plone.
    ...(result?.batching ? { batching: result.batching } : {}),
  };
}

function indexesToPlone(result) {
  // Volto's query builder reads `indexes` for the dropdown and
  // `sortable_indexes` for the sort-on select; they are separate maps, and
  // each adapter answers with BOTH.
  //
  // This used to take the intent's whole result and walk it looking for a
  // `sortable` flag — but the result is `{ indexes, sortable_indexes }`, so the
  // names it walked were the two KEYS, neither of which carries a flag. Every
  // adapter-backed CMS therefore got `sortable_indexes: {}` and an `indexes`
  // nested one level too deep. The sort-on select was empty and the index
  // dropdown offered one bogus entry called "indexes". The unit test covering
  // this passed a bare index map, a shape no caller sends, so it asserted a
  // split that never happened in production.
  //
  // Nor is the sortable subset DERIVABLE from a flag. Plone's sort keys are
  // their own vocabulary: the queryable index is `Title` while the sort key is
  // `sortable_title`, and `getObjPositionInParent` is a sort key that is no
  // queryable index at all. Deriving would silently rename half of them, so
  // the adapter's own answer is passed through.
  //
  // Missing keys THROW rather than default to empty: an empty map renders as a
  // CMS that cannot sort or cannot be queried, which looks like a backend
  // limitation instead of an adapter that did not answer.
  if (!result?.indexes) {
    throw new Error(
      'querystring.getIndexes answered no `indexes` map — the query builder ' +
        'cannot be built from nothing',
    );
  }
  if (!result?.sortable_indexes) {
    throw new Error(
      'querystring.getIndexes answered no `sortable_indexes` map — the sort ' +
        'menus read it, and an empty one reads as a CMS that cannot sort',
    );
  }
  // Passed through, both maps, exactly as the adapter answered. Every field
  // the query builder reads about an operation — its title, and WHICH WIDGET
  // draws its value — comes from the CMS, because the CMS is the only thing
  // that knows what it can be queried on and how. Plone's /@querystring says
  // it outright; the other adapters state it themselves. Deriving any of it
  // here would mean overriding the backend's own answer: a real Plone
  // advertises `string.showInactive` as a multi-select and `reference.is` as a
  // content picker, and neither is guessable from the operation's name.
  return {
    indexes: result.indexes,
    sortable_indexes: result.sortable_indexes,
  };
}

function permissionsToPlone(pas) {
  // Volto's @workflow endpoint returns the transitions list plus the current
  // state; history is a Plone-only affordance and is legitimately empty here.
  return {
    '@id': '',
    history: [],
    transitions: (pas?.transitions ?? []).map((t) => ({
      '@id': t.id,
      title: t.label,
      new_state_id: t.targetState,
    })),
    state: pas?.state?.name,
  };
}

/**
 * Volto's toolbar and contents view read @actions to decide which controls to
 * show. Derive them from the canonical permissions rather than asking adapters
 * to model Plone's action registry.
 */
/**
 * Actions the admin renders, from what the user MAY do plus what the CMS wants
 * to answer for itself.
 *
 * The permission flags below decide which built-ins exist at all. An adapter's
 * own `actions` list is then folded in by id: an id Volto knows takes that
 * button over — a destination on the CMS, or merely `permitted: false` to
 * withhold it — and any other id is an entry Volto had no concept of.
 *
 * `url` carries the destination. That is the field Plone 6 actually emits and
 * the one Volto reads (Footer.jsx renders `item.url`); an earlier version of
 * this wrote `@id`, which the mock was then written to match, so nothing
 * caught it. Verified against demo.plone.org — see
 * tests-adapters/fixtures/plone/live_actions_anon.json. An entry without a
 * destination keeps Volto's own screen.
 */
function actionsToPlone(pas) {
  const e = pas?.effective ?? {};
  const object = [{ id: 'view', title: 'View' }];
  if (e.canEdit) object.push({ id: 'edit', title: 'Edit' });
  if (e.canEdit) object.push({ id: 'folderContents', title: 'Contents' });
  if (e.canDelete) object.push({ id: 'delete', title: 'Delete' });
  if (e.canShare) object.push({ id: 'sharing', title: 'Sharing' });

  // Keys are Plone's own category names, because Volto reads them directly
  // (state.actions.actions.site_actions). The canonical `site` an adapter
  // declares maps onto site_actions here.
  // Keys are Plone's own category names, because Volto reads them directly
  // (state.actions.actions.site_actions, .object_buttons). The canonical names
  // an adapter declares map onto them here.
  const categories = {
    object,
    object_buttons: [],
    user: [],
    site_actions: [],
  };
  const CATEGORY_NAMES = {
    site: 'site_actions',
    'object-buttons': 'object_buttons',
  };

  for (const declared of pas?.actions ?? []) {
    const requested = declared.category ?? 'object';
    const category = categories[CATEGORY_NAMES[requested] ?? requested] ?? object;
    const existing = category.findIndex((a) => a.id === declared.id);

    if (declared.permitted === false) {
      // Withheld: the adapter is answering for this button by removing it.
      if (existing !== -1) category.splice(existing, 1);
      continue;
    }

    const entry = {
      id: declared.id,
      title: declared.title,
      ...(declared.url ? { url: declared.url } : {}),
      // How it opens travels with it; the toolbar decides nothing on its own.
      ...(declared.target ? { target: declared.target } : {}),
      // Which of the admin's own screens this one answers, where the adapter
      // says so. The category cannot carry that: a CMS may offer several `site`
      // screens and only one of them is Site Setup.
      ...(declared.panel ? { panel: declared.panel } : {}),
      native: Boolean(declared.url),
    };
    if (existing === -1) category.push(entry);
    else category[existing] = { ...category[existing], ...entry };
  }

  return categories;
}

/**
 * An uploaded asset, in the shape the image widget reads back.
 *
 * It uses content['@id'] as the stored value and content.image as
 * image_scales.image[0], so those two are the contract here — not the whole
 * canonical Document.
 *
 * `scales` is a SLOT, and what goes in it is the adapter's business.
 *
 * It used to be emptied — `scales: {}` — which threw away whatever the CMS knew
 * about its own image. Nothing in the admin reads inside it: the image widget
 * wants `@id` for identity, and the only other handling is rewriting a RELATIVE
 * `download` against the content url, because Plone's scales are relative. An
 * absolute url passes through untouched. So an adapter can put its CMS's own
 * sizes here, in that CMS's own terms, and the frontend — which ships with the
 * adapter — reads them.
 *
 * Mapping one CMS's sizes onto another's scale names would be the mistake the
 * index vocabulary used to make: a shared helper holding knowledge about one
 * particular CMS, and a frontend reading a dialect its backend does not speak.
 */
function assetToPlone(doc) {
  const url = doc?.fields?.url ?? doc?.path;
  return {
    '@id': url,
    '@type': 'Image',
    id: doc?.id,
    title: doc?.title,
    image: {
      filename: doc?.fields?.filename,
      download: url,
      scales: doc?.fields?.scales ?? {},
    },
  };
}

export function plonify(intent, result, { path, endpoint } = {}) {
  if (intent === 'asset.upload') return assetToPlone(result);
  if (endpoint === 'actions') return actionsToPlone(result);
  switch (intent) {
    case 'content.get':
    case 'content.update':
    case 'content.create':
    case 'content.move':
      return documentToPlone(result);

    case 'content.delete':
      return result ?? {};

    case 'search':
    case 'tree.list':
    case 'querystringSearch':
      return resultsToPlone(result, path);

    case 'types.getSchema':
      // `layouts` is Plone's alternative views of a page. A type with none has
      // an empty list of them: Volto's Display menu does not ask whether.
      return { layouts: [], ...result };

    case 'types.list':
      // Canonical listings are always {items}, never a bare array — Volto's
      // types reducer stores the response as-is and the toolbar maps over it.
      return (result?.items ?? []).map((t) => ({
        '@id': `/@types/${t.id}`,
        id: t.id,
        title: t.title,
        addable: t.addable ?? true,
      }));

    case 'querystring.getIndexes':
      return indexesToPlone(result);

    case 'auth.whoami':
      return { '@id': `/@users/${result?.id}`, ...result };

    case 'vocabulary.get':
      return {
        '@id': path,
        items: result?.items ?? [],
        items_total: result?.total ?? (result?.items ?? []).length,
      };

    case 'breadcrumbs.get':
      return {
        '@id': path,
        items: (result?.items ?? []).map((i) => ({ '@id': i.path, title: i.title })),
      };

    case 'navigation.get':
      return {
        '@id': path,
        items: (result?.items ?? []).map(function toItem(i) {
          return {
            '@id': i.path,
            title: i.title,
            ...(i.items ? { items: i.items.map(toItem) } : {}),
          };
        }),
      };

    case 'state.get':
    case 'state.transition':
      return permissionsToPlone(result);

    // The translation group, in the shape Volto's table reads: it walks
    // `items` and takes `@id` and `language` off each entry. An empty list
    // matters as much as a full one — the view reads `.items` before checking
    // it, so a missing list throws where an empty one renders "not translated
    // yet".
    case 'translations.get':
      return {
        ...(path ? { '@id': `${path}/@translations` } : {}),
        items: (result?.items ?? []).map((item) => ({
          '@id': item.path,
          language: item.language,
          ...(item.title ? { title: item.title } : {}),
        })),
      };

    // Where a translation belongs. The CMS decides — plone.app.multilingual
    // walks up for the closest translated parent — and Volto reads the place
    // off `@id`.
    case 'translations.locate':
      return { '@id': result?.path };

    // Linking and unlinking answer with nothing; Volto only checks they
    // succeeded, and the table refetches the group afterwards.
    case 'translations.link':
    case 'translations.unlink':
      return result ?? {};

    // What the deployment is. Volto reads these keys by name —
    // `state.site.data['plone.default_language']`, `.features.multilingual` —
    // so the canonical answer arrives under Plone's own spellings or the admin
    // decides it is a single-language site with no default language, whatever
    // the CMS actually said.
    //
    // `multilingual` is false unless the adapter says otherwise: a CMS that
    // cannot hold translations must not have the admin offer to make them.
    case 'site.get':
      return {
        'plone.default_language': result?.defaultLanguage,
        'plone.available_languages': result?.languages ?? [
          result?.defaultLanguage,
        ].filter(Boolean),
        ...(result?.title ? { 'plone.site_title': result.title } : {}),
        // The places the Contents screen offers. Not a Plone key.
        ...(result?.views ? { views: result.views } : {}),
        features: {
          multilingual: Boolean(result?.features?.multilingual),
          // How this site holds translations, which decides whether the admin
          // offers to link and unlink them. Not a Plone key — Plone has only
          // the grouped kind, so it never had to say — and absent means the
          // same thing here: grouped.
          ...(result?.features?.translations
            ? { translations: result.features.translations }
            : {}),
        },
      };

    default:
      return result;
  }
}

export default plonify;
