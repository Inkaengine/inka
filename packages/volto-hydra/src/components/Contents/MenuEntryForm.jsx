import React, { useState } from 'react';
import { Button, Form, Modal } from 'semantic-ui-react';
import { defineMessages, useIntl } from 'react-intl';

const messages = defineMessages({
  addLink: { id: 'Add a link', defaultMessage: 'Add a link' },
  rename: { id: 'Change the label', defaultMessage: 'Change the label' },
  label: { id: 'Label', defaultMessage: 'Label' },
  address: { id: 'Web address', defaultMessage: 'Web address' },
  save: { id: 'Save', defaultMessage: 'Save' },
  cancel: { id: 'Cancel', defaultMessage: 'Cancel' },
});

/** A link to add (`entry` null), or an entry to call something else. */
const MenuEntryForm = ({ entry, onSubmit, onCancel }) => {
  const intl = useIntl();
  const [title, setTitle] = useState(entry?.title ?? '');
  const [url, setUrl] = useState('');
  return (
    <Modal open onClose={onCancel} size="tiny">
      <Modal.Header>
        {intl.formatMessage(entry ? messages.rename : messages.addLink)}
      </Modal.Header>
      <Modal.Content>
        <Form
          id="menu-entry"
          onSubmit={() => onSubmit(entry ? { title } : { title, url })}
        >
          <Form.Input
            id="menu-entry-label"
            label={intl.formatMessage(messages.label)}
            required
            value={title}
            onChange={(e, { value }) => setTitle(value)}
          />
          {!entry && (
            <Form.Input
              id="menu-entry-url"
              type="url"
              label={intl.formatMessage(messages.address)}
              placeholder="https://"
              required
              value={url}
              onChange={(e, { value }) => setUrl(value)}
            />
          )}
        </Form>
      </Modal.Content>
      <Modal.Actions>
        <Button basic onClick={onCancel}>
          {intl.formatMessage(messages.cancel)}
        </Button>
        <Button primary type="submit" form="menu-entry">
          {intl.formatMessage(messages.save)}
        </Button>
      </Modal.Actions>
    </Modal>
  );
};

export default MenuEntryForm;
