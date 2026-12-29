import { afterEach, describe, expect, it } from 'vitest';
import { frontendServesAdapter } from './adapterSetting';

describe('RAZZLE_ADAPTER', () => {
  afterEach(() => {
    delete window.env;
  });

  it('is the admin’s own Plone adapter when nothing is set', () => {
    expect(frontendServesAdapter()).toBe(false);
    window.env = {};
    expect(frontendServesAdapter()).toBe(false);
  });

  it('can say so', () => {
    window.env = { RAZZLE_ADAPTER: 'plone' };
    expect(frontendServesAdapter()).toBe(false);
  });

  it('is the frontend’s when the deployment says so', () => {
    window.env = { RAZZLE_ADAPTER: 'frontend' };
    expect(frontendServesAdapter()).toBe(true);
  });

  it('refuses a value it does not know, rather than pick a side', () => {
    window.env = { RAZZLE_ADAPTER: 'wordpress' };
    expect(() => frontendServesAdapter()).toThrow(/RAZZLE_ADAPTER.*wordpress/);
  });
});
