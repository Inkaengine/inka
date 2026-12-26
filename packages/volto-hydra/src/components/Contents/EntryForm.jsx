import React, { useState } from 'react';
import { Button, Form, Modal } from 'semantic-ui-react';
import { defineMessages, useIntl } from 'react-intl';

const messages = defineMessages({
  save: { id: 'Save', defaultMessage: 'Save' },
  cancel: { id: 'Cancel', defaultMessage: 'Cancel' },
});

/**
 * A few things to fill in. `fields` are `{ name, label, type, required }`, and
 * `values` what they hold to begin with.
 */
const EntryForm = ({ heading, fields, values = {}, onSubmit, onCancel }) => {
  const intl = useIntl();
  const [data, setData] = useState(() =>
    Object.fromEntries(fields.map(({ name }) => [name, values[name] ?? ''])),
  );
  return (
    <Modal open onClose={onCancel} size="tiny">
      <Modal.Header>{heading}</Modal.Header>
      <Modal.Content>
        <Form id="space-entry" onSubmit={() => onSubmit(data)}>
          {fields.map(({ name, label, type = 'text', required = false }) => (
            <Form.Input
              key={name}
              id={`space-entry-${name}`}
              type={type}
              label={label}
              required={required}
              value={data[name]}
              onChange={(e, { value }) => setData({ ...data, [name]: value })}
            />
          ))}
        </Form>
      </Modal.Content>
      <Modal.Actions>
        <Button basic onClick={onCancel}>
          {intl.formatMessage(messages.cancel)}
        </Button>
        <Button primary type="submit" form="space-entry">
          {intl.formatMessage(messages.save)}
        </Button>
      </Modal.Actions>
    </Modal>
  );
};

export default EntryForm;
