import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Menu, Message, Table } from 'semantic-ui-react';
import { defineMessages, useIntl } from 'react-intl';
import { compose } from 'redux';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import Popup from '@plone/volto/components/theme/Popup/Popup';
import withObjectBrowser from '@plone/volto/components/manage/Sidebar/ObjectBrowser';
import { injectLazyLibs } from '@plone/volto/helpers/Loadable/Loadable';
import addDocumentSVG from '@plone/volto/icons/add-document.svg';
import dragSVG from '@plone/volto/icons/drag.svg';
import indentSVG from '@plone/volto/icons/indent.svg';
import linkSVG from '@plone/volto/icons/link.svg';
import moreSVG from '@plone/volto/icons/more.svg';
import moveDownSVG from '@plone/volto/icons/move-down.svg';
import moveUpSVG from '@plone/volto/icons/move-up.svg';
import outdentSVG from '@plone/volto/icons/outdent.svg';
import removeSVG from '@plone/volto/icons/remove.svg';
import renameSVG from '@plone/volto/icons/rename.svg';
import undoSVG from '@plone/volto/icons/undo.svg';
import EntryForm from './EntryForm';
import SpaceScreen from './SpaceScreen';
import { request } from './request';
import { spaceUrl } from './spaces';

const messages = defineMessages({
  addPage: { id: 'Add a page', defaultMessage: 'Add a page' },
  address: { id: 'Web address', defaultMessage: 'Web address' },
  addLink: { id: 'Add a link', defaultMessage: 'Add a link' },
  drag: { id: 'Drag to reorder', defaultMessage: 'Drag to reorder' },
  empty: { id: 'Nothing here yet', defaultMessage: 'Nothing here yet' },
  goesTo: { id: 'Goes to', defaultMessage: 'Goes to' },
  label: { id: 'Label', defaultMessage: 'Label' },
  more: { id: 'Actions for {title}', defaultMessage: 'Actions for {title}' },
  moveDown: { id: 'Move down', defaultMessage: 'Move down' },
  moveOut: { id: 'Move up a level', defaultMessage: 'Move up a level' },
  moveUnder: { id: 'Put under {title}', defaultMessage: 'Put under {title}' },
  moveUp: { id: 'Move up', defaultMessage: 'Move up' },
  putBack: { id: 'Put back in the menu', defaultMessage: 'Put back in the menu' },
  remove: { id: 'Remove from menu', defaultMessage: 'Remove from menu' },
  rename: { id: 'Change the label', defaultMessage: 'Change the label' },
});

const EXCLUDED = '@@excluded';

const Action = ({ icon, children, onClick }) => (
  <Menu.Item className="right-dropdown icon-align" onClick={onClick}>
    <Icon name={icon} color="#007eb1" size="24px" /> {children}
  </Menu.Item>
);

const Row = ({ entry, url, actions, dndKitSortable, dndKitUtilities }) => {
  const intl = useIntl();
  const { attributes, listeners, setNodeRef, transform, transition } =
    dndKitSortable.useSortable({ id: entry.path, disabled: !actions });
  return (
    <tr
      ref={setNodeRef}
      style={{
        transform: dndKitUtilities.CSS.Transform.toString(transform),
        transition,
      }}
    >
      <Table.Cell collapsing>
        {actions && (
          <Button
            icon
            basic
            {...attributes}
            {...listeners}
            aria-label={intl.formatMessage(messages.drag)}
          >
            <Icon name={dragSVG} size="20px" color="#878f93" />
          </Button>
        )}
      </Table.Cell>
      <Table.Cell>
        <Link to={url}>{entry.title}</Link>
      </Table.Cell>
      <Table.Cell>{entry.fields.reference ?? entry.fields.url}</Table.Cell>
      <Table.Cell textAlign="right">
        {actions && (
          <Popup
            menu
            position="bottom right"
            flowing
            basic
            on="click"
            popper={{ className: 'dropdown-popup' }}
            trigger={
              <Button
                icon
                basic
                aria-label={intl.formatMessage(messages.more, {
                  title: entry.title,
                })}
              >
                <Icon name={moreSVG} size="24px" color="#007eb1" />
              </Button>
            }
          >
            <Menu vertical borderless fluid>
              {actions}
            </Menu>
          </Popup>
        )}
      </Table.Cell>
    </tr>
  );
};

/**
 * One menu: what is in it, in its order. An entry is a link to a page or an
 * address, so taking it out leaves the page alone, and it can be put back.
 */
const MenuContents = ({
  space,
  entry,
  openObjectBrowser,
  dndKitCore,
  dndKitModifiers,
  dndKitSortable,
  dndKitUtilities,
}) => {
  const intl = useIntl();
  const root = `/${space.prefix}`;
  // Where the entries are: the menu, what was taken out of it, or an entry.
  const here = entry ? `${root}/${entry}` : root;
  const outside = entry === EXCLUDED || entry?.startsWith(`${EXCLUDED}/`);
  const [entries, setEntries] = useState(null);
  const [busy, setBusy] = useState(true);
  const [above, setAbove] = useState([]);
  const [error, setError] = useState(null);
  const [form, setForm] = useState(null);

  const load = useCallback(async () => {
    // Down from the menu to the entry that is open, for the trail.
    const trail = [];
    const find = async (parent, wanted) => {
      const { items } = await request('tree.list', { parent });
      for (const item of items) {
        if (item.path === wanted) return [item];
        if (item.type === 'bucket' && !wanted.startsWith(`${item.path}/`)) {
          continue;
        }
        const below = await find(item.path, wanted);
        if (below) return [item, ...below];
      }
      return null;
    };
    if (here !== root) trail.push(...((await find(root, here)) ?? []));
    const { items } = await request('tree.list', { parent: here });
    setAbove(trail);
    setEntries(items);
  }, [here, root]);

  useEffect(() => {
    setEntries(null);
    setError(null);
    setBusy(true);
    load()
      .catch(setError)
      .finally(() => setBusy(false));
  }, [load]);

  // Read again even after a refusal: the CMS says what the menu is now.
  const change = async (intent, args) => {
    setError(null);
    setBusy(true);
    try {
      await request(intent, args);
    } catch (err) {
      setError(err);
    }
    await load().catch(setError);
    setBusy(false);
  };
  const move = (item, targetParentPath) =>
    change('content.move', { path: item.path, targetParentPath });

  const addPage = () =>
    openObjectBrowser({
      mode: 'link',
      overlay: true,
      currentPath: '/',
      onSelectItem: (url, item) =>
        change('content.create', {
          parentPath: here,
          data: { reference: item['@id'] },
        }),
    });

  const within = (item) => item.path.slice(root.length + 1);
  const inMenu = (entries ?? []).filter((item) => item.type !== 'bucket');
  const bucket = (entries ?? []).find((item) => item.type === 'bucket');
  const parentOfHere = above.length > 1 ? above[above.length - 2].path : root;

  const actionsFor = (item, index) => {
    const before = inMenu[index - 1];
    if (outside) {
      return entry === EXCLUDED ? (
        <Action icon={undoSVG} onClick={() => move(item, root)}>
          {intl.formatMessage(messages.putBack)}
        </Action>
      ) : null;
    }
    const order = (delta) => () =>
      change('content.order', { path: item.path, delta });
    return (
      <>
        {before && (
          <Action icon={moveUpSVG} onClick={order(-1)}>
            {intl.formatMessage(messages.moveUp)}
          </Action>
        )}
        {index < inMenu.length - 1 && (
          <Action icon={moveDownSVG} onClick={order(1)}>
            {intl.formatMessage(messages.moveDown)}
          </Action>
        )}
        {before && (
          <Action icon={indentSVG} onClick={() => move(item, before.path)}>
            {intl.formatMessage(messages.moveUnder, { title: before.title })}
          </Action>
        )}
        {entry && (
          <Action icon={outdentSVG} onClick={() => move(item, parentOfHere)}>
            {intl.formatMessage(messages.moveOut)}
          </Action>
        )}
        {space.allowsLabels && (
          <Action icon={renameSVG} onClick={() => setForm({ entry: item })}>
            {intl.formatMessage(messages.rename)}
          </Action>
        )}
        <Action
          icon={removeSVG}
          onClick={() => move(item, `${root}/${EXCLUDED}`)}
        >
          {intl.formatMessage(messages.remove)}
        </Action>
      </>
    );
  };

  const onDragEnd = ({ active, over }) => {
    const from = inMenu.findIndex((item) => item.path === active.id);
    const to = inMenu.findIndex((item) => item.path === over?.id);
    if (to === -1 || from === to) return;
    setEntries(
      [...dndKitSortable.arrayMove(inMenu, from, to), bucket].filter(Boolean),
    );
    change('content.order', { path: active.id, delta: to - from });
  };

  return (
    <SpaceScreen
      busy={busy}
      trail={[
        { title: space.title, url: spaceUrl(space) },
        ...above.map((item) => ({
          title: item.title,
          url: spaceUrl(space, within(item)),
        })),
      ]}
      actions={
        !outside && (
          <Menu secondary attached className="top-menu">
            <Menu.Item onClick={addPage}>
              <Icon name={addDocumentSVG} color="#007eb1" size="24px" />
              {intl.formatMessage(messages.addPage)}
            </Menu.Item>
            {space.allowsLinks && (
              <Menu.Item onClick={() => setForm({ entry: null })}>
                <Icon name={linkSVG} color="#007eb1" size="24px" />
                {intl.formatMessage(messages.addLink)}
              </Menu.Item>
            )}
          </Menu>
        )
      }
    >
      {error && <Message negative role="alert" content={error.message} />}
      {entries && (
        <dndKitCore.DndContext
          collisionDetection={dndKitCore.closestCenter}
          modifiers={[dndKitModifiers.restrictToVerticalAxis]}
          onDragEnd={onDragEnd}
        >
          <Table compact attached>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell />
                <Table.HeaderCell>
                  {intl.formatMessage(messages.label)}
                </Table.HeaderCell>
                <Table.HeaderCell>
                  {intl.formatMessage(messages.goesTo)}
                </Table.HeaderCell>
                <Table.HeaderCell />
              </Table.Row>
            </Table.Header>
            <Table.Body>
              <dndKitSortable.SortableContext
                items={inMenu.map((item) => item.path)}
                strategy={dndKitSortable.verticalListSortingStrategy}
              >
                {inMenu.map((item, index) => (
                  <Row
                    key={item.path}
                    entry={item}
                    url={spaceUrl(space, within(item))}
                    actions={actionsFor(item, index)}
                    dndKitSortable={dndKitSortable}
                    dndKitUtilities={dndKitUtilities}
                  />
                ))}
              </dndKitSortable.SortableContext>
              {inMenu.length === 0 && (
                <Table.Row>
                  <Table.Cell colSpan="4">
                    {intl.formatMessage(messages.empty)}
                  </Table.Cell>
                </Table.Row>
              )}
              {bucket && (
                <Table.Row>
                  <Table.Cell />
                  <Table.Cell colSpan="3">
                    <Link to={spaceUrl(space, EXCLUDED)}>{bucket.title}</Link>
                  </Table.Cell>
                </Table.Row>
              )}
            </Table.Body>
          </Table>
        </dndKitCore.DndContext>
      )}
      {form && (
        <EntryForm
          heading={intl.formatMessage(
            form.entry ? messages.rename : messages.addLink,
          )}
          fields={[
            {
              name: 'title',
              label: intl.formatMessage(messages.label),
              required: true,
            },
            ...(form.entry
              ? []
              : [
                  {
                    name: 'url',
                    label: intl.formatMessage(messages.address),
                    type: 'url',
                    required: true,
                  },
                ]),
          ]}
          values={{ title: form.entry?.title }}
          onCancel={() => setForm(null)}
          onSubmit={(data) => {
            setForm(null);
            if (form.entry) {
              change('content.update', { path: form.entry.path, data });
            } else {
              change('content.create', { parentPath: here, data });
            }
          }}
        />
      )}
    </SpaceScreen>
  );
};

export default compose(
  injectLazyLibs([
    'dndKitCore',
    'dndKitModifiers',
    'dndKitSortable',
    'dndKitUtilities',
  ]),
  withObjectBrowser,
)(MenuContents);
