import React, { useEffect, useRef, useState } from 'react';
import { Breadcrumb, Button, Message, Segment } from 'semantic-ui-react';
import { defineMessages, FormattedMessage, useIntl } from 'react-intl';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import ObjectBrowserNav from '@plone/volto/components/manage/Sidebar/ObjectBrowserNav';
import { plonify } from '@volto-hydra/helpers';
import homeSVG from '@plone/volto/icons/home.svg';
import linkSVG from '@plone/volto/icons/link.svg';
import rightArrowSVG from '@plone/volto/icons/right-key.svg';
import { isImageFile, pickOfEntry, pickOfFile } from './pickFrom';
import { request } from './request';
import { iconOf } from './SpaceList';

const messages = defineMessages({
  home: { id: 'Home', defaultMessage: 'Home' },
  open: { id: 'Open', defaultMessage: 'Open' },
});

const PAGE = 50;

/** Where in the site's spaces the picker is. Without a space: at them all. */
export const PickerTrail = ({ place, pages, onOpen }) => {
  const intl = useIntl();
  // `pages` are the only thing above an image library, which has none.
  const steps = place.space
    ? [
        { title: place.space.title, place: { space: place.space, within: [] } },
        ...place.within.map((entry, index) => ({
          title: entry.title,
          place: { ...place, within: place.within.slice(0, index + 1) },
        })),
      ]
    : [];
  return (
    <Breadcrumb>
      {pages && (
        <Breadcrumb.Section
          as="button"
          type="button"
          aria-label={intl.formatMessage(messages.home)}
          onClick={() => onOpen({ space: null, within: [] })}
        >
          <Icon className="home-icon" name={homeSVG} size="18px" />
        </Breadcrumb.Section>
      )}
      {steps.map((step, index) => (
        <React.Fragment key={index}>
          {(pages || index > 0) && <Breadcrumb.Divider />}
          <Breadcrumb.Section
            as="button"
            type="button"
            onClick={() => onOpen(step.place)}
          >
            {step.title}
          </Breadcrumb.Section>
        </React.Fragment>
      ))}
    </Breadcrumb>
  );
};

/** A row: its name does `onClick`, and `onOpen` looks inside it. */
const Row = ({ icon, title, detail, onClick, onOpen, opens }) => {
  const intl = useIntl();
  return (
    <li className={onClick ? '' : 'disabled'}>
      <button
        type="button"
        className="ob-place"
        disabled={!onClick}
        onClick={onClick}
      >
        <Icon name={icon} size="24px" />
        <span>{title}</span>
        {detail && <span className="ob-place-detail">{detail}</span>}
        {opens && (
          <Icon className="right-arrow-icon" name={rightArrowSVG} size="24px" />
        )}
      </button>
      {onOpen && (
        <button
          type="button"
          className="ob-open-item"
          aria-label={`${intl.formatMessage(messages.open)} ${title}`}
          onClick={onOpen}
        >
          <Icon className="right-arrow-icon" name={rightArrowSVG} size="24px" />
        </button>
      )}
    </li>
  );
};

/** What is at `place`, to pick from or to look further into. */
const PickFromSpace = ({
  place,
  spaces,
  mode,
  view,
  query,
  selected,
  onOpen,
  onPick,
}) => {
  const [found, setFound] = useState(null);
  const [error, setError] = useState(null);
  const { space, within } = place;
  const parent = within.length
    ? within[within.length - 1].path
    : `/${space?.prefix}`;
  // The latest question asked. An answer to an earlier one arrives too late.
  const asked = useRef(0);

  const ask = async (start) => {
    asked.current += 1;
    const mine = asked.current;
    const answer = space.holdsAssets
      ? request('search', {
          path: parent,
          query,
          start,
          limit: PAGE,
          ...(mode === 'image' ? { contentType: 'image' } : {}),
        })
      : request('tree.list', { parent });
    try {
      const { items, total } = await answer;
      if (mine !== asked.current) return;
      setFound((before) => ({
        items: start ? [...before.items, ...items] : items,
        total,
      }));
    } catch (err) {
      if (mine === asked.current) setError(err);
    }
  };

  useEffect(() => {
    setFound(null);
    setError(null);
    if (space) ask(0);
    // `ask` is these, and nothing else.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [space, parent, query, mode]);

  if (!space) {
    return (
      <Segment as="ul" className="object-listing">
        {spaces.map((each) => (
          <Row
            key={each.id}
            icon={iconOf(each)}
            title={each.title}
            opens
            onClick={() => onOpen({ space: each, within: [] })}
          />
        ))}
      </Segment>
    );
  }

  if (error) {
    return <Message negative role="alert" content={error.message} />;
  }
  if (!found) {
    return (
      <Segment className="ob-listing-loading">
        <FormattedMessage id="Loading" defaultMessage="Loading" />
      </Segment>
    );
  }

  if (space.holdsAssets) {
    const files = found.items.map((file) => ({
      ...pickOfFile(file),
      // Something small to draw, which is not for keeping.
      ...(isImageFile(file)
        ? { image: { download: file.fields.preview } }
        : {}),
      file,
    }));
    const pick = ({ file }) => onPick(pickOfFile(file));
    return (
      <>
        <ObjectBrowserNav
          currentSearchResults={{ items: files }}
          selected={selected}
          handleClickOnItem={pick}
          handleSelectItem={pick}
          mode={mode}
          view={view}
          isSelectable={() => true}
        />
        {files.length < found.total && (
          <Segment basic textAlign="center">
            <Button basic onClick={() => ask(files.length)}>
              <FormattedMessage id="Show more" defaultMessage="Show more" />
            </Button>
          </Segment>
        )}
        {!files.length && <Nothing />}
      </>
    );
  }

  // What was taken out of a menu is not in it to pick.
  const entries = found.items.filter((item) => item.type !== 'bucket');
  if (!entries.length) return <Nothing />;
  const pickEntry = async ({ reference, item }) => {
    if (item) {
      onPick(item);
      return;
    }
    try {
      // The page, as picking it among the pages gives it.
      const page = plonify(
        'content.get',
        await request('content.get', { path: reference }),
      );
      onPick(
        Object.fromEntries(
          ['@id', '@type', 'UID', 'title', 'description', 'is_folderish']
            .filter((key) => page[key] !== undefined)
            .map((key) => [key, page[key]]),
        ),
      );
    } catch (err) {
      setError(err);
    }
  };
  return (
    <Segment as="ul" className="object-listing">
      {entries.map((entry) => {
        const pick = pickOfEntry(entry);
        return (
          <Row
            key={entry.path}
            icon={linkSVG}
            title={entry.title}
            detail={entry.fields.reference ?? entry.fields.url}
            onClick={pick && (() => pickEntry(pick))}
            onOpen={() => onOpen({ space, within: [...within, entry] })}
          />
        );
      })}
    </Segment>
  );
};

const Nothing = () => (
  <Segment basic textAlign="center" className="ob-nothing">
    <FormattedMessage id="Nothing here yet" defaultMessage="Nothing here yet" />
  </Segment>
);

export default PickFromSpace;
