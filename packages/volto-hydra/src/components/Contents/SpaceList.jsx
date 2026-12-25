import React from 'react';
import { Link } from 'react-router-dom';
import { Table } from 'semantic-ui-react';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import folderSVG from '@plone/volto/icons/folder.svg';
import listSVG from '@plone/volto/icons/list-bullet.svg';
import SpaceScreen from './SpaceScreen';
import { spaceUrl } from './spaces';

/** The level above the pages. Its rows open, and that is all they do. */
const SpaceList = ({ spaces }) => (
  <SpaceScreen trail={[]}>
    <Table compact singleLine attached>
      <Table.Body>
        {spaces.map((space) => (
          <Table.Row key={space.id}>
            <Table.Cell>
              <Link className="icon-align-name" to={spaceUrl(space)}>
                <Icon
                  name={space.main ? folderSVG : listSVG}
                  size="20px"
                  className="icon-margin"
                  color="#878f93"
                />{' '}
                <span>{space.title}</span>
              </Link>
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  </SpaceScreen>
);

export default SpaceList;
