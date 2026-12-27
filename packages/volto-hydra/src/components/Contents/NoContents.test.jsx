import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import NoContents from './NoContents';

vi.mock('@plone/volto/components/theme/Unauthorized/Unauthorized', () => ({
  default: () => <h1>Unauthorized</h1>,
}));

const show = (props) =>
  render(
    <IntlProvider locale="en" onError={() => {}}>
      <NoContents {...props} />
    </IntlProvider>,
  );

const refusal = () => screen.queryByText('Unauthorized');

describe('where Contents has nothing to list', () => {
  it('is loading until the CMS says what may be done here', () => {
    show({ token: 'x', actions: { loaded: false, error: null } });
    expect(screen.getByText('Loading')).toBeTruthy();
    expect(refusal()).toBeNull();
  });

  it('is refused when the CMS does not offer it', () => {
    show({ token: 'x', actions: { loaded: true, error: null } });
    expect(refusal()).toBeTruthy();
  });

  it('does not wait for an answer that failed', () => {
    show({ token: 'x', actions: { loaded: false, error: { status: 401 } } });
    expect(refusal()).toBeTruthy();
  });

  it('is refused when nobody is signed in', () => {
    show({ token: undefined, actions: { loaded: false, error: null } });
    expect(refusal()).toBeTruthy();
  });
});
