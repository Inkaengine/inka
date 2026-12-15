import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import config from '@plone/volto/registry';
import { cspNonce } from '../../../../express-middleware/cspNonce';
import Html from './Html';

vi.mock('@plone/volto/helpers/Helmet/Helmet', () => ({
  default: {
    rewind: () => ({
      base: { toComponent: () => null },
      title: { toComponent: () => null },
      meta: { toComponent: () => null },
      link: { toComponent: () => null },
      script: {
        toComponent: () => [<script key="helmet" src="/from-helmet.js" />],
      },
      style: { toComponent: () => null },
      htmlAttributes: { toComponent: () => ({ lang: 'en' }) },
    }),
  },
}));

vi.mock('@plone/volto/helpers/BodyClass/BodyClass', () => ({
  default: { rewind: () => [] },
}));

config.settings = { ...config.settings, initialReducersBlacklist: [] };

const render = (props = {}) =>
  renderToStaticMarkup(
    <Html
      extractor={{
        getLinkElements: () => [
          <link
            key="preload"
            data-chunk="client"
            rel="preload"
            as="script"
            href="/client.js"
          />,
        ],
        getStyleElements: () => [],
        getScriptElements: () => [
          <script
            key="chunks"
            id="__LOADABLE_REQUIRED_CHUNKS__"
            type="application/json"
            dangerouslySetInnerHTML={{ __html: '[]' }}
          />,
          <script key="client" async data-chunk="client" src="/client.js" />,
        ],
      }}
      markup="<div></div>"
      store={{ getState: () => ({ content: {} }) }}
      {...props}
    />,
  );

/** Html rendered inside a request with this policy, as Volto's server does. */
const renderForRequest = (policy) => {
  let html;
  cspNonce(
    { headers: policy ? { 'content-security-policy': policy } : {} },
    {},
    () => {
      html = render();
    },
  );
  return html;
};

const scripts = (html) => html.match(/<script[^>]*>/g);

describe('Html (shadow): the nonce', () => {
  it("puts the request's nonce on every script", () => {
    const html = renderForRequest(
      "default-src 'self'; script-src 'self' 'nonce-abc123' 'strict-dynamic'",
    );
    // Helmet's, window.env, window.__data, and the chunk scripts.
    expect(scripts(html)).toHaveLength(5);
    for (const tag of scripts(html)) {
      expect(tag).toContain('nonce="abc123"');
    }
    // The chunk's preload too: under 'strict-dynamic' it is blocked without.
    expect(html).toMatch(/<link [^>]*rel="preload"[^>]*nonce="abc123"/);
    expect(html).toContain('window.env = ');
    expect(html).toContain('window.__data=');
  });

  it('puts none on a script without a policy, or with no nonce in it', () => {
    for (const policy of [undefined, "script-src 'self' 'unsafe-inline'"]) {
      const html = renderForRequest(policy);
      expect(scripts(html)).toHaveLength(5);
      expect(html).not.toContain('nonce');
    }
  });

  it('puts none outside a request', () => {
    expect(render()).not.toContain('nonce');
  });
});
