import React from 'react';
import { Modal } from 'semantic-ui-react';
import StateMenu from '../Toolbar/StateMenu';

/**
 * The state dialog for the pages selected in Contents.
 *
 * @param {{path: string, title: string}[]} pages
 * @param {(refused: string[]) => void} onDone - with the pages that refused
 */
const StateDialog = ({ pages, onDone, onCancel }) => (
  <Modal open size="tiny" className="state-dialog" onClose={onCancel} closeIcon>
    <Modal.Content scrolling>
      <StateMenu pages={pages} onDone={onDone} />
    </Modal.Content>
  </Modal>
);

export default StateDialog;
