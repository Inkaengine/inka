/**
 * An admin that talks to Plone directly has no adapter, so nothing answers
 * `state.get`. The adapters' state menu draws nothing there, and Sharing and
 * working copies live inside it: publishing, sharing and working copies all
 * went missing from the More menu. Without an adapter it is Volto's own menu.
 */
import React from 'react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { render, screen } from '@testing-library/react';
import configureStore from 'redux-mock-store';
import { Provider } from 'react-intl-redux';
import { MemoryRouter } from 'react-router-dom';
import config from '@plone/volto/registry';
import { __setLoadables } from '@plone/volto/helpers/Loadable/Loadable';
import { PluggablesProvider } from '@plone/volto/components/manage/Pluggable';
import More from '../../customizations/volto/components/manage/Toolbar/More';
import Workflow from '../../customizations/volto/components/manage/Workflow/Workflow';

// react-select loads lazily; Volto's own mock loads it up front.
vi.mock('@plone/volto/helpers/Loadable/Loadable');
// The view picker is not under test, and wants a store of its own.
vi.mock('@plone/volto/components/manage/Display/Display', () => ({
  default: () => null,
}));

const originalFlag = config.settings.useBridgeBackend;

const store = configureStore()({
  intl: { locale: 'en', messages: {} },
  userSession: { token: null },
  actions: {
    actions: {
      object: [
        { id: 'edit', title: 'Edit' },
        { id: 'history', title: 'History' },
        { id: 'local_roles', title: 'Sharing' },
      ],
      object_buttons: [{ id: 'iterate_checkout', title: 'Check out' }],
      site_actions: [],
      user: [],
    },
  },
  workflow: {
    get: { loaded: true, loading: false },
    transition: { loaded: true },
    history: [{ review_state: 'published' }],
    transitions: [
      { '@id': 'http://localhost/page/@workflow/retract', title: 'Retract' },
    ],
    currentState: { id: 'published', title: 'Published' },
  },
  workingCopy: { apply: {}, create: {}, remove: {} },
  content: {
    data: { '@type': 'Document', title: 'A page', review_state: 'published' },
    create: {},
  },
  schema: { schema: { properties: {} } },
  site: { data: { features: { multilingual: false } } },
});

const draw = (children) =>
  render(
    <Provider store={store}>
      <PluggablesProvider>
        <MemoryRouter>{children}</MemoryRouter>
      </PluggablesProvider>
    </Provider>,
  );

describe('the More menu when the admin talks to Plone directly', () => {
  beforeAll(async () => {
    await __setLoadables();
    config.settings.workflowMapping = {
      published: { value: 'published', color: '#007bc1' },
      retract: { value: 'private', color: '#ed4033' },
    };
  });
  beforeEach(() => {
    config.settings.useBridgeBackend = false;
  });
  afterEach(() => {
    config.settings.useBridgeBackend = originalFlag;
  });

  it('offers Sharing and a working copy', async () => {
    draw(
      <More
        pathname="/page"
        loadComponent={() => {}}
        closeMenu={() => {}}
        theToolbar={{ current: null }}
      />,
    );
    expect(
      (await screen.findByText('Sharing')).closest('a').getAttribute('href'),
    ).toBe('/page/sharing');
    expect(await screen.findByLabelText('Create working copy')).toBeTruthy();
  });

  it("shows the page's state", async () => {
    draw(<Workflow pathname="/page" />);
    expect(await screen.findByText('Published')).toBeTruthy();
  });
});
