/**
 * Controlpanels component (Mineral 8.1).
 *
 * Volto's Site Setup overview, with the same panels, groups, links, upgrade
 * notice and version overview. Only the way each panel is shown changes:
 * Paper's list of names with a line under each saying what it holds, and
 * Volto's own icon for the panel beside it, so a setting is found by its
 * look as well as by its name. Panels nobody wrote a line for (an add-on's)
 * show their name alone.
 * @module components/manage/Controlpanels/Controlpanels
 */

import Helmet from '@plone/volto/helpers/Helmet/Helmet';
import concat from 'lodash/concat';
import filter from 'lodash/filter';
import last from 'lodash/last';
import map from 'lodash/map';
import sortBy from 'lodash/sortBy';
import uniqBy from 'lodash/uniqBy';
import { useEffect, useState } from 'react';
import { FormattedMessage, defineMessages, useIntl } from 'react-intl';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { Container, Message, Segment } from 'semantic-ui-react';

import Error from '@plone/volto/components/theme/Error/Error';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import Toolbar from '@plone/volto/components/manage/Toolbar/Toolbar';
import VersionOverview from '@plone/volto/components/manage/Controlpanels/VersionOverview';

import config from '@plone/volto/registry';

import backSVG from '@plone/volto/icons/back.svg';
import serverSVG from '@plone/volto/icons/server.svg';
import addUserSVG from '@plone/volto/icons/add-user.svg';
import configurationSVG from '@plone/volto/icons/configuration.svg';
import screenSVG from '@plone/volto/icons/screen.svg';
import discussionSVG from '@plone/volto/icons/discussion.svg';

const messages = defineMessages({
  sitesetup: {
    id: 'Site Setup',
    defaultMessage: 'Site Setup',
  },
  back: {
    id: 'Back',
    defaultMessage: 'Back',
  },
  versionoverview: {
    id: 'Version Overview',
    defaultMessage: 'Version Overview',
  },
  general: {
    id: 'General',
    defaultMessage: 'General',
  },
  addonconfiguration: {
    id: 'Add-on Configuration',
    defaultMessage: 'Add-on Configuration',
  },
  content: {
    id: 'Content',
    defaultMessage: 'Content',
  },
  moderatecomments: {
    id: 'Moderate Comments',
    defaultMessage: 'Moderate Comments',
  },
  usersandgroups: {
    id: 'Users and Groups',
    defaultMessage: 'Users and Groups',
  },
  usersControlPanelCategory: {
    id: 'Users',
    defaultMessage: 'Users',
  },
  users: {
    id: 'Users',
    defaultMessage: 'Users',
  },
  groups: {
    id: 'Groups',
    defaultMessage: 'Groups',
  },
  addons: {
    id: 'Add-Ons',
    defaultMessage: 'Add-Ons',
  },
  blockTypes: {
    id: 'Block Types',
    defaultMessage: 'Block Types',
  },
  database: {
    id: 'Database',
    defaultMessage: 'Database',
  },
  usergroupmemberbership: {
    id: 'User Group Membership',
    defaultMessage: 'User Group Membership',
  },
  undo: {
    id: 'Undo',
    defaultMessage: 'Undo',
  },
  urlmanagement: {
    id: 'URL Management',
    defaultMessage: 'URL Management',
  },
  contentRules: {
    id: 'Content Rules',
    defaultMessage: 'Content Rules',
  },
  relations: {
    id: 'Relations',
    defaultMessage: 'Relations',
  },
});

/* What each panel holds, in a line. Keyed by the panel's id; a panel whose
 * id differs between Plone versions is found by its title too. */
const descriptions = defineMessages({
  site: {
    id: 'mineral.setup.site',
    defaultMessage: 'Site name, logo and what search engines see',
  },
  navigation: {
    id: 'mineral.setup.navigation',
    defaultMessage: 'What the top menu shows',
  },
  language: {
    id: 'mineral.setup.language',
    defaultMessage: 'The languages the site speaks',
  },
  'date-and-time': {
    id: 'mineral.setup.date-and-time',
    defaultMessage: 'Time zone and first day of the week',
  },
  mail: {
    id: 'mineral.setup.mail',
    defaultMessage: 'How the site sends email',
  },
  search: {
    id: 'mineral.setup.search',
    defaultMessage: 'What visitors can find, and how it is sorted',
  },
  socialmedia: {
    id: 'mineral.setup.socialmedia',
    defaultMessage: 'How links look when shared elsewhere',
  },
  addons: {
    id: 'mineral.setup.addons',
    defaultMessage: 'Extra features: install, update, remove',
  },
  database: {
    id: 'mineral.setup.database',
    defaultMessage: 'Size of the store, and packing it',
  },
  undo: {
    id: 'mineral.setup.undo',
    defaultMessage: 'Take back a recent change',
  },
  aliases: {
    id: 'mineral.setup.aliases',
    defaultMessage: 'Old addresses that forward to pages',
  },
  'volto-settings': {
    id: 'mineral.setup.volto-settings',
    defaultMessage: 'Settings of this editing screen',
  },
  'dexterity-types': {
    id: 'mineral.setup.dexterity-types',
    defaultMessage: 'The kinds of page and their fields',
  },
  rules: {
    id: 'mineral.setup.rules',
    defaultMessage: 'Things that happen by themselves',
  },
  'block-types': {
    id: 'mineral.setup.block-types',
    defaultMessage: 'Which blocks are used, and where',
  },
  relations: {
    id: 'mineral.setup.relations',
    defaultMessage: 'How pages point to each other',
  },
  editing: {
    id: 'mineral.setup.editing',
    defaultMessage: 'Locks, link checks and editor defaults',
  },
  imaging: {
    id: 'mineral.setup.imaging',
    defaultMessage: 'Sizes and quality of pictures',
  },
  discussion: {
    id: 'mineral.setup.discussion',
    defaultMessage: 'Whether and how visitors comment',
  },
  'moderate-comments': {
    id: 'mineral.setup.moderate-comments',
    defaultMessage: 'Comments waiting for a decision',
  },
  users: {
    id: 'mineral.setup.users',
    defaultMessage: 'Who can sign in, and their roles',
  },
  groups: {
    id: 'mineral.setup.groups',
    defaultMessage: 'Teams of people and their roles',
  },
  usergroupmembership: {
    id: 'mineral.setup.usergroupmembership',
    defaultMessage: 'Who is in which group',
  },
  usergroup: {
    id: 'mineral.setup.usergroup',
    defaultMessage: 'Long lists of people, and member fields',
  },
  security: {
    id: 'mineral.setup.security',
    defaultMessage: 'Sign-up, passwords and who sees what',
  },
});

const byTitle = {
  'volto settings': 'volto-settings',
  'user and group settings': 'usergroup',
  'date and time': 'date-and-time',
  'social media': 'socialmedia',
  'content types': 'dexterity-types',
  'image handling': 'imaging',
  discussion: 'discussion',
};

/* Volto's icon map has no icon for these; the closest of Volto's own. */
const moreIcons = {
  database: serverSVG,
  usergroupmembership: addUserSVG,
  usergroup: configurationSVG,
  'volto-settings': screenSVG,
  discussion: discussionSVG,
};

const keyOf = (controlpanel) =>
  descriptions[controlpanel.id]
    ? controlpanel.id
    : byTitle[(controlpanel.title || '').toLowerCase()] || controlpanel.id;

/**
 * Controlpanels container class.
 */
export default function Controlpanels({ location }) {
  const intl = useIntl();
  const [isClient, setIsClient] = useState(false);

  const { pathname } = location;
  const controlpanels = useSelector(
    (state) => state.controlpanels.controlpanels,
  );
  const controlpanelsRequest = useSelector((state) => state.controlpanels.list);
  const systemInformation = useSelector(
    (state) => state.controlpanels.systeminformation,
  );

  useEffect(() => {
    setIsClient(true);
  }, []);

  const error = controlpanelsRequest?.error;

  if (error) {
    return <Error error={error} />;
  }

  /**
   * Determine whether the backend exposes the Discussion control panel.
   * The Moderate Comments view should only be shown if the Discussion
   * control panel is available to the current user.
   */
  const hasDiscussionControlPanel = controlpanels?.some((panel) =>
    panel['@id']?.endsWith('/discussion'),
  );

  let customcontrolpanels = config.settings.controlpanels
    ? config.settings.controlpanels.map((el) => {
        el.group =
          intl.formatMessage({
            id: el.group,
            defaultMessage: el.group,
          }) || el.group;
        return el;
      })
    : [];
  const { filterControlPanels } = config.settings;

  const filteredControlPanels = map(
    concat(filterControlPanels(controlpanels), customcontrolpanels, [
      {
        '@id': '/addons',
        group: intl.formatMessage(messages.general),
        title: intl.formatMessage(messages.addons),
      },
      {
        '@id': '/block-types',
        group: intl.formatMessage(messages.content),
        title: intl.formatMessage(messages.blockTypes),
      },
      {
        '@id': '/database',
        group: intl.formatMessage(messages.general),
        title: intl.formatMessage(messages.database),
      },
      {
        '@id': '/rules',
        group: intl.formatMessage(messages.content),
        title: intl.formatMessage(messages.contentRules),
      },
      {
        '@id': '/undo',
        group: intl.formatMessage(messages.general),
        title: intl.formatMessage(messages.undo),
      },
      {
        '@id': '/aliases',
        group: intl.formatMessage(messages.general),
        title: intl.formatMessage(messages.urlmanagement),
      },
      {
        '@id': '/relations',
        group: intl.formatMessage(messages.content),
        title: intl.formatMessage(messages.relations),
      },
      // only shown if Discussion support addon is available from the backend.
      ...(hasDiscussionControlPanel
        ? [
            {
              '@id': '/moderate-comments',
              group: intl.formatMessage(messages.content),
              title: intl.formatMessage(messages.moderatecomments),
            },
          ]
        : []),
      {
        '@id': '/users',
        group: intl.formatMessage(messages.usersControlPanelCategory),
        title: intl.formatMessage(messages.users),
      },
      {
        '@id': '/usergroupmembership',
        group: intl.formatMessage(messages.usersControlPanelCategory),
        title: intl.formatMessage(messages.usergroupmemberbership),
      },
      {
        '@id': '/groups',
        group: intl.formatMessage(messages.usersControlPanelCategory),
        title: intl.formatMessage(messages.groups),
      },
    ]),
    (controlpanel) => ({
      ...controlpanel,
      id: last(controlpanel['@id'].split('/')),
    }),
  );
  const groups = map(uniqBy(filteredControlPanels, 'group'), 'group');
  const { controlPanelsIcons: icons } = config.settings;

  return (
    <div className="view-wrapper">
      <Helmet title={intl.formatMessage(messages.sitesetup)} />
      <Container className="controlpanel mineral-setup">
        <Segment.Group raised>
          <Segment className="primary">
            <FormattedMessage id="Site Setup" defaultMessage="Site Setup" />
          </Segment>
          {systemInformation && systemInformation.upgrade && (
            <Message attached warning>
              <FormattedMessage
                id="The site configuration is outdated and needs to be upgraded."
                defaultMessage="The site configuration is outdated and needs to be upgraded."
              />{' '}
              <Link to={`/controlpanel/plone-upgrade`}>
                <FormattedMessage
                  id="Please continue with the upgrade."
                  defaultMessage="Please continue with the upgrade."
                />
              </Link>
            </Message>
          )}
          <div className="mineral-setup-groups">
            {map(groups, (group) => {
              const panels = sortBy(
                filter(filteredControlPanels, { group }),
                (controlpanel) => controlpanel.title,
              );
              return (
                <section
                  className="mineral-setup-group"
                  key={`group-${group}`}
                  aria-label={group}
                >
                  <h2 className="mineral-setup-group-title">
                    {group}
                    <span className="mineral-setup-count">{panels.length}</span>
                  </h2>
                  <ul className="mineral-setup-list">
                    {map(panels, (controlpanel) => {
                      const key = keyOf(controlpanel);
                      const description = descriptions[key];
                      return (
                        <li key={controlpanel.id}>
                          <Link
                            to={`/controlpanel/${controlpanel.id}`}
                            className="mineral-setup-item"
                          >
                            <span className="mineral-setup-icon">
                              <Icon
                                name={
                                  icons?.[controlpanel.id] ||
                                  moreIcons[key] ||
                                  icons?.[key] ||
                                  icons.default
                                }
                                size="22px"
                              />
                            </span>
                            <span className="mineral-setup-text">
                              <span className="mineral-setup-name">
                                {controlpanel.title}
                              </span>
                              {description && (
                                <span className="mineral-setup-desc">
                                  {intl.formatMessage(description)}
                                </span>
                              )}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </Segment.Group>
        <Segment.Group raised className="mineral-setup-versions">
          <Segment className="primary">
            <FormattedMessage
              id="Version Overview"
              defaultMessage="Version Overview"
            />
          </Segment>
          <Segment attached>
            {systemInformation ? (
              <VersionOverview {...systemInformation} />
            ) : null}
          </Segment>
        </Segment.Group>
      </Container>
      {isClient &&
        createPortal(
          <Toolbar
            pathname={pathname}
            hideDefaultViewButtons
            inner={
              <Link to="/" className="item">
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
    </div>
  );
}
