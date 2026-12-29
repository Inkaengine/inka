// A frontend adds keys of its own to BlockConfig by augmenting the module.
import type { BlockConfig } from '@inka/types';

declare module '@inka/types' {
  interface BlockConfig {
    /** A frontend's own: the block spans the page. */
    isFullWidth?: boolean;
  }
}

export const hero: BlockConfig = {
  title: 'Hero',
  group: 'common',
  blockSchema: { properties: {} },
  isFullWidth: true,
};
