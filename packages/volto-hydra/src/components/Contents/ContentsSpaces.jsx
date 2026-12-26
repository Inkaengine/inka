import React from 'react';
import { useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';
import { Message } from 'semantic-ui-react';
import { FormattedMessage } from 'react-intl';
import { ALL_SPACES, openSpace, spacesOf } from './spaces';
import MediaContents from './MediaContents';
import MenuContents from './MenuContents';
import SpaceList from './SpaceList';
import SpaceScreen from './SpaceScreen';

/** The Contents screen: `Pages` at its path, unless another space is open. */
const ContentsSpaces = ({ Pages, ...props }) => {
  const open = openSpace(useLocation().search);
  const site = useSelector((state) => state.site);
  if (!open) return <Pages {...props} />;
  // Which spaces there are is the site's to say, and it has not yet.
  if (!site.loaded) return null;
  const spaces = spacesOf(site.data);
  if (open.id === ALL_SPACES && spaces.length) {
    return <SpaceList spaces={spaces} />;
  }
  const space = spaces.find(({ id }) => id === open.id);
  if (!space) {
    return (
      <SpaceScreen trail={[]}>
        <Message negative>
          <FormattedMessage
            id="This site has no such place."
            defaultMessage="This site has no such place."
          />
        </Message>
      </SpaceScreen>
    );
  }
  if (space.holdsAssets) return <MediaContents space={space} />;
  return (
    <MenuContents
      key={space.id}
      space={space}
      entry={open.entry}
      location={props.location}
      pathname="/"
      // What goes in a menu from the picker is a page.
      pagesOnly
    />
  );
};

export default ContentsSpaces;
