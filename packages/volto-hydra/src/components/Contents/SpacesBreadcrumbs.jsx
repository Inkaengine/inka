import React from 'react';
import { Breadcrumb } from 'semantic-ui-react';
import { Link } from 'react-router-dom';
import { defineMessages, useIntl } from 'react-intl';
import { useSelector } from 'react-redux';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import ContentsBreadcrumbs from '@plone/volto/components/manage/Contents/ContentsBreadcrumbs';
import homeSVG from '@plone/volto/icons/home.svg';
import { ALL_SPACES, spacesOf, spaceUrl } from './spaces';

const messages = defineMessages({
  all: { id: 'Everything on this site', defaultMessage: 'Everything on this site' },
});

/** Home, then the trail: each `{title, url}`, the last being where we are. */
export const Trail = ({ items }) => {
  const intl = useIntl();
  return (
    <Breadcrumb>
      <Link
        to={spaceUrl(ALL_SPACES)}
        className="section"
        title={intl.formatMessage(messages.all)}
      >
        <Icon
          name={homeSVG}
          size="18px"
          title={intl.formatMessage(messages.all)}
        />
      </Link>
      {items.map(({ title, url }, index) => (
        <React.Fragment key={url}>
          <Breadcrumb.Divider />
          {index < items.length - 1 ? (
            <Link to={url} className="section">
              {title}
            </Link>
          ) : (
            <Breadcrumb.Section active>{title}</Breadcrumb.Section>
          )}
        </React.Fragment>
      ))}
    </Breadcrumb>
  );
};

/** The trail to a page. Volto's own, on a site with one space. */
const SpacesBreadcrumbs = ({ items }) => {
  const pages = useSelector((state) => spacesOf(state.site.data)).find(
    (space) => space.main,
  );
  if (!pages) return <ContentsBreadcrumbs items={items} />;
  return (
    <Trail
      items={[
        { title: pages.title, url: spaceUrl(pages) },
        ...items.map((item) => ({
          title: item.nav_title || item.title,
          url: `${item.url}/contents`,
        })),
      ]}
    />
  );
};

export default SpacesBreadcrumbs;
