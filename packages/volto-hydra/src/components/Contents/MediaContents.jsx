import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Input,
  List,
  Loader,
  Menu,
  Message,
  Modal,
  Segment,
  Table,
} from 'semantic-ui-react';
import { defineMessages, useIntl } from 'react-intl';
import Icon from '@plone/volto/components/theme/Icon/Icon';
import FormattedDate from '@plone/volto/components/theme/FormattedDate/FormattedDate';
import attachmentSVG from '@plone/volto/icons/attachment.svg';
import deleteSVG from '@plone/volto/icons/delete.svg';
import renameSVG from '@plone/volto/icons/rename.svg';
import uploadSVG from '@plone/volto/icons/upload.svg';
import EntryForm from './EntryForm';
import SpaceScreen from './SpaceScreen';
import { request } from './request';
import { spaceUrl } from './spaces';

const messages = defineMessages({
  added: { id: 'Added', defaultMessage: 'Added' },
  alt: {
    id: 'What it shows, for people who cannot see it',
    defaultMessage: 'What it shows, for people who cannot see it',
  },
  cancel: { id: 'Cancel', defaultMessage: 'Cancel' },
  count: {
    id: '{shown} of {total} files',
    defaultMessage: '{shown} of {total} files',
  },
  delete: { id: 'Delete', defaultMessage: 'Delete' },
  deleteItem: { id: 'Delete {title}', defaultMessage: 'Delete {title}' },
  deleteForGood: {
    id: 'The file is deleted for good.',
    defaultMessage: 'The file is deleted for good.',
  },
  edit: { id: 'Edit details', defaultMessage: 'Edit details' },
  editItem: {
    id: 'Edit details of {title}',
    defaultMessage: 'Edit details of {title}',
  },
  file: { id: 'File', defaultMessage: 'File' },
  more: { id: 'Show more', defaultMessage: 'Show more' },
  name: { id: 'Name', defaultMessage: 'Name' },
  search: { id: 'Search files', defaultMessage: 'Search files' },
  type: { id: 'Type', defaultMessage: 'Type' },
  upload: { id: 'Upload', defaultMessage: 'Upload' },
  usedOn: {
    id: 'These pages use it, and would be left without it:',
    defaultMessage: 'These pages use it, and would be left without it:',
  },
});

const PAGE = 50;

const base64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Asks first, and says which pages would lose it. */
const DeleteFile = ({ item, onConfirm, onCancel }) => {
  const intl = useIntl();
  const [pages, setPages] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    request('reference.dependents', { path: item.path }).then(
      ({ references }) => setPages(references),
      setError,
    );
  }, [item.path]);
  return (
    <Modal open onClose={onCancel} size="tiny">
      <Modal.Header>
        {intl.formatMessage(messages.deleteItem, { title: item.title })}
      </Modal.Header>
      <Modal.Content>
        {error && <Message negative role="alert" content={error.message} />}
        {!pages && !error && <Loader active inline="centered" />}
        {pages?.length > 0 && (
          <Message warning>
            {intl.formatMessage(messages.usedOn)}
            <List bulleted items={pages.map((page) => page.title)} />
          </Message>
        )}
        <p>{intl.formatMessage(messages.deleteForGood)}</p>
      </Modal.Content>
      <Modal.Actions>
        <Button basic onClick={onCancel}>
          {intl.formatMessage(messages.cancel)}
        </Button>
        <Button negative disabled={!pages} onClick={onConfirm}>
          {intl.formatMessage(messages.delete)}
        </Button>
      </Modal.Actions>
    </Modal>
  );
};

/** A site's uploads, where its CMS keeps them apart from its pages. */
const MediaContents = ({ space }) => {
  const intl = useIntl();
  const path = `/${space.prefix}`;
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState(null);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const fileInput = useRef(null);
  // The latest question asked. An answer to an earlier one arrives too late.
  const asked = useRef(0);

  const load = useCallback(
    async (start = 0) => {
      asked.current += 1;
      const mine = asked.current;
      setBusy(true);
      try {
        const found = await request('search', {
          path,
          query,
          start,
          limit: PAGE,
        });
        if (mine !== asked.current) return;
        setItems((before) =>
          start ? [...before, ...found.items] : found.items,
        );
        setTotal(found.total);
      } catch (err) {
        if (mine === asked.current) setError(err);
      } finally {
        if (mine === asked.current) setBusy(false);
      }
    },
    [path, query],
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const change = async (intent, args) => {
    setError(null);
    setBusy(true);
    try {
      await request(intent, args);
    } catch (err) {
      setError(err);
    }
    await load();
  };

  const upload = async (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    for (const file of files) {
      await change('asset.upload', {
        parentPath: path,
        filename: file.name,
        contentType: file.type,
        data: await base64(file),
      });
    }
  };

  return (
    <SpaceScreen
      busy={busy}
      trail={[{ title: space.title, url: spaceUrl(space) }]}
      actions={
        <Menu secondary attached className="top-menu">
          <Menu.Item onClick={() => fileInput.current.click()}>
            <Icon name={uploadSVG} color="#007eb1" size="24px" />
            {intl.formatMessage(messages.upload)}
          </Menu.Item>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            aria-label={intl.formatMessage(messages.upload)}
            onChange={upload}
          />
          <Menu.Menu position="right" className="top-menu-searchbox">
            <Input
              type="search"
              transparent
              placeholder={intl.formatMessage(messages.search)}
              aria-label={intl.formatMessage(messages.search)}
              value={typed}
              onChange={(e, { value }) => setTyped(value)}
            />
          </Menu.Menu>
        </Menu>
      }
    >
      {error && <Message negative role="alert" content={error.message} />}
      {items && (
        <Table compact attached>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell />
              <Table.HeaderCell>
                {intl.formatMessage(messages.name)}
              </Table.HeaderCell>
              <Table.HeaderCell>
                {intl.formatMessage(messages.file)}
              </Table.HeaderCell>
              <Table.HeaderCell>
                {intl.formatMessage(messages.type)}
              </Table.HeaderCell>
              <Table.HeaderCell>
                {intl.formatMessage(messages.added)}
              </Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {items.map((item) => (
              <Table.Row key={item.path}>
                <Table.Cell collapsing>
                  {item.fields.preview ? (
                    <img
                      src={item.fields.preview}
                      alt=""
                      loading="lazy"
                      style={{ width: 64, height: 48, objectFit: 'contain' }}
                    />
                  ) : (
                    <Icon name={attachmentSVG} size="36px" color="#878f93" />
                  )}
                </Table.Cell>
                <Table.Cell>{item.title}</Table.Cell>
                <Table.Cell>
                  <a
                    href={item.fields.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {item.fields.filename}
                  </a>
                </Table.Cell>
                <Table.Cell>{item.fields.contentType}</Table.Cell>
                <Table.Cell>
                  <FormattedDate date={item.fields.created} />
                </Table.Cell>
                <Table.Cell collapsing textAlign="right">
                  <Button
                    icon
                    basic
                    aria-label={intl.formatMessage(messages.editItem, {
                      title: item.title,
                    })}
                    onClick={() => setEditing(item)}
                  >
                    <Icon name={renameSVG} size="24px" color="#007eb1" />
                  </Button>
                  <Button
                    icon
                    basic
                    aria-label={intl.formatMessage(messages.deleteItem, {
                      title: item.title,
                    })}
                    onClick={() => setDeleting(item)}
                  >
                    <Icon name={deleteSVG} size="24px" color="#e40166" />
                  </Button>
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      )}
      {items && (
        <Segment basic textAlign="center">
          <span role="status">
            {intl.formatMessage(messages.count, {
              shown: items.length,
              total,
            })}
          </span>{' '}
          {items.length < total && (
            <Button basic onClick={() => load(items.length)}>
              {intl.formatMessage(messages.more)}
            </Button>
          )}
        </Segment>
      )}
      {editing && (
        <EntryForm
          heading={intl.formatMessage(messages.edit)}
          fields={[
            {
              name: 'title',
              label: intl.formatMessage(messages.name),
              required: true,
            },
            // Only an image has something to see.
            ...(editing.fields.contentType.startsWith('image/')
              ? [{ name: 'alt', label: intl.formatMessage(messages.alt) }]
              : []),
          ]}
          values={{ title: editing.title, alt: editing.fields.alt }}
          onCancel={() => setEditing(null)}
          onSubmit={(data) => {
            setEditing(null);
            change('content.update', { path: editing.path, data });
          }}
        />
      )}
      {deleting && (
        <DeleteFile
          item={deleting}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            setDeleting(null);
            change('content.delete', { path: deleting.path });
          }}
        />
      )}
    </SpaceScreen>
  );
};

export default MediaContents;
