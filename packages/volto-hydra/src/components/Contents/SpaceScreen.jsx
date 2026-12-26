import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Container, Dimmer, Loader, Segment } from 'semantic-ui-react';
import { defineMessages, useIntl } from 'react-intl';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import Toolbar from '@plone/volto/components/manage/Toolbar/Toolbar';
import Helmet from '@plone/volto/helpers/Helmet/Helmet';
import backSVG from '@plone/volto/icons/back.svg';
import { Trail } from './SpacesBreadcrumbs';

const messages = defineMessages({
  back: { id: 'Back', defaultMessage: 'Back' },
  loading: { id: 'loading', defaultMessage: 'Loading' },
  contents: { id: 'Contents', defaultMessage: 'Contents' },
});

/**
 * What a space looks like: the Contents screen, with what is in it. `busy` until
 * the CMS has answered: a change is not made before then, and leaving loses it.
 */
const SpaceScreen = ({ trail, actions, busy = false, children }) => {
  const intl = useIntl();
  const [isClient, setIsClient] = useState(false);
  useEffect(() => setIsClient(true), []);
  return (
    <Container id="page-contents" className="folder-contents">
      <Helmet title={intl.formatMessage(messages.contents)} />
      <Dimmer.Dimmable as="div" blurring dimmed={busy}>
        <Dimmer active={busy} inverted>
          <Loader indeterminate size="massive">
            {intl.formatMessage(messages.loading)}
          </Loader>
        </Dimmer>
        <div className="container">
          <article id="content">
            <section id="content-core">
              <Segment.Group raised>
                {actions}
                <Segment secondary attached className="contents-breadcrumbs">
                  <Trail items={trail} />
                </Segment>
                <div className="contents-table-wrapper">{children}</div>
              </Segment.Group>
            </section>
          </article>
        </div>
      </Dimmer.Dimmable>
      {isClient &&
        createPortal(
          <Toolbar
            pathname="/contents"
            inner={
              <Link to="/" aria-label={intl.formatMessage(messages.back)}>
                <Icon
                  name={backSVG}
                  className="contents circled"
                  size="30px"
                  title={intl.formatMessage(messages.back)}
                />
              </Link>
            }
          />,
          document.getElementById('toolbar'),
        )}
    </Container>
  );
};

export default SpaceScreen;
