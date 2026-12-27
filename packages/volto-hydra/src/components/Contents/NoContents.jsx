import React from 'react';
import { FormattedMessage } from 'react-intl';
import { Loader } from 'semantic-ui-react';
import Unauthorized from '@plone/volto/components/theme/Unauthorized/Unauthorized';

/**
 * What Contents shows in place of a listing.
 *
 * Whether you may see one comes from the CMS, with the page's actions. Until
 * it has answered this is loading: Volto says Unauthorized meanwhile, which
 * on a slow CMS an editor has time to read and believe.
 */
const NoContents = ({ token, actions, staticContext }) =>
  token && !actions.loaded && !actions.error ? (
    <Loader active indeterminate size="massive">
      <FormattedMessage id="loading" defaultMessage="Loading" />
    </Loader>
  ) : (
    <Unauthorized staticContext={staticContext} />
  );

export default NoContents;
