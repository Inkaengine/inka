# @inka/types

TypeScript types for Inka frontends. **Alpha**: the shapes follow the
[frontend guide](../../docs/frontend-guide/index.md) and the helpers' code as
they are now, and they'll change as frontends use them.

Types only: there's no JavaScript in it, and nothing to build.

## What's in it

| Module | Types |
| --- | --- |
| `config` | What a frontend gives `initBridge`: `InkaConfig`, `PageConfig` and `PageRegion`, `BlockConfig` (and `BlockRules` for Inka's own `slate`), `FieldMappings`, `VoltoConfig` and the slate settings |
| `schema` | `BlockSchema`, `FieldDef` (Volto's keys and Inka's), the region fields `BlocksLayoutField`, `ObjectListField` and `ObjectField`, `SchemaEnhancerRecipe` |
| `field-rules` | `FieldRules`: `when` conditions and their operators, `set`, `else`, `error`, `warning` |
| `content` | What a frontend renders: `PageData`, `BlockData` and `Block<Type, Fields>`, `ExpandedBlock`, `EmptyBlock`, `Container` and `BlocksLayout`, `TemplateMembership`, links (`LinkRef`, `LinkValue`), images (`ImageRef`, `ImageValue`, scales), `Querystring` |
| `slate` | Rich text: `SlateValue`, `SlateElement`, `SlateText`, a link's `data` |
| `templates` | `Templates`, `TemplateState`, `loadTemplates` and `expandTemplates(Sync)` options |
| `listings` | Fetchers, `ploneFetchItems` options, `Paging`, `expandListingBlocks` and `staticBlocks` options and results |
| `bridge` | `BridgeOptions` (`onEditChange`, `renderEndpoint`, `pathToApiPath`, …) and `Bridge` |

Everything is exported from `@inka/types`:

```ts
import type { Block, InkaConfig, LinkValue } from '@inka/types';

export const config = {
  blocks: {
    teaser: { title: 'Teaser', group: 'common', blockSchema: { properties: { /* … */ } } },
  },
} satisfies InkaConfig;

type Teaser = Block<'teaser', { title?: string; href?: LinkValue }>;
```

A block's own fields are `unknown` on `BlockData`: narrow them with `Block<Type, Fields>`.

### Keys of your own on a block config

`BlockConfig` lists the keys Inka reads. A frontend that keeps keys of its own
in the same config adds them by augmenting the module (and strips any
functions before `initBridge`, which can't send them):

```ts
declare module '@inka/types' {
  interface BlockConfig {
    isFullWidth?: boolean;
  }
}
```

## Types for the bridge and the helpers

`@volto-hydra/hydra-js` and `@volto-hydra/helpers` are JavaScript. To type
what a frontend imports from them, opt in:

```ts
/// <reference types="@inka/types/modules" />
```

or `"types": ["@inka/types/modules"]` in tsconfig. That declares
`@volto-hydra/hydra-js`, `@volto-hydra/helpers`, and the helpers'
`templateMembership.js`, `questionRules.js` and `mappingConversions.js`
(`linkRefs` only).

A module declared there **replaces** the module's JavaScript for your
project: TypeScript reads the declaration instead. So an export it doesn't
declare can't be imported while you're opted in. Add it to `modules.d.ts`.
The helpers' other modules (`fieldRules.js`, `buildBlockPathMap.js`,
`blockSync.js`, …) aren't declared, and keep whatever TypeScript makes of
their JavaScript.

## Tests

```sh
pnpm --filter @inka/types test
```

`tsc` over `test/`: the guide's examples have to type-check, and the mistakes
it warns about (a block with no `title`, `type: 'textarea'`, a conversion Inka
doesn't have) have to fail, each marked `@ts-expect-error`.

## Known gaps

- `FieldDef` accepts keys it doesn't know, because Volto's widgets take options of their own. A misspelt key isn't caught.
- `blocks` can't tell Inka's `slate` from your blocks, so a rules-only entry (`BlockRules`) is accepted under any key.
- `restricted` is typed as a boolean. The guide allows a function, which `initBridge` can't send.
- The `Bridge` instance is typed only as far as a frontend uses it.
- The helpers' JSDoc and these types are kept in step by hand.
