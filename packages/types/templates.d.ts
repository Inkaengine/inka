/**
 * Templates and layouts: `loadTemplates`, `expandTemplates` and
 * `expandTemplatesSync`. Every renderer expands every container's children
 * through the merge, with one shared `templateState` per render.
 */
import type { BlocksDict, PageData } from './content';

/** Loaded templates, by the id they were referenced by (a path). */
export type Templates = Record<string, PageData>;

/**
 * The merge's state for one render pass. Create it once (`{}`) and pass the
 * same object to every call, at every depth. Its contents are the merge's.
 */
export type TemplateState = Record<string, unknown>;

export type LoadTemplate = (templateId: string) => Promise<PageData>;

export interface LoadTemplatesResult {
  templates: Templates;
  errors: Array<{ templateId: string; error: unknown }>;
}

export interface ExpandTemplatesSyncOptions {
  /** The dict the ids key into. Omit for an `object_list` array, whose items are inline. */
  blocks?: BlocksDict | Record<string, unknown>;
  templateState: TemplateState;
  templates?: Templates;
  /**
   * A template missing from `templates` is asked for here, and must come back
   * at once: a Promise throws. Load templates ahead (`loadTemplates`), or use `expandTemplates`.
   */
  loadTemplate?: (templateId: string) => PageData;
  /**
   * Force the first of these layouts on a region that has none (`null` first:
   * no layout is forced). Never on a template's own document (`isUnlabelledDefinition`).
   */
  allowedLayouts?: Array<string | null>;
  /** For an `object_list` array: the field its items are keyed by. Required there; never guessed. */
  idField?: string;
  /** Say whether this is an edit render (for SSR frontends, which have no `window.name`). */
  editMode?: boolean;
}

export interface ExpandTemplatesOptions extends Omit<ExpandTemplatesSyncOptions, 'templates' | 'loadTemplate'> {
  loadTemplate: LoadTemplate;
  preloadedTemplates?: Templates;
}
