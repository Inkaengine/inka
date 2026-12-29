/**
 * Mineral (Paper 1.5): Volto's profile form. Opened as a page
 * (/personal-information) it now has the rail beside it, its title
 * ("Personal Information", Volto's own words) and its Cancel and Save in
 * words, which Volto's Form offers (textButtons); the theme lays it out on
 * the sheet. Inside the toolbar's menu (closeMenu) it is Volto's, as it was.
 * Shadows @plone/volto/components/manage/Preferences/PersonalInformation;
 * what it loads and saves is Volto's, unchanged.
 */
import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { createPortal } from 'react-dom';
import { useDispatch, useSelector } from 'react-redux';
import { defineMessages, useIntl } from 'react-intl';
import { useHistory, useLocation } from 'react-router-dom';
import jwtDecode from 'jwt-decode';
import { toast } from 'react-toastify';
import { messages } from '@plone/volto/helpers/MessageLabels/MessageLabels';
import Toast from '@plone/volto/components/manage/Toast/Toast';
import Toolbar from '@plone/volto/components/manage/Toolbar/Toolbar';
import { Form } from '@plone/volto/components/manage/Form';
import { getUser, updateUser } from '@plone/volto/actions/users/users';
import { getUserSchema } from '@plone/volto/actions/userschema/userschema';

const own = defineMessages({
  personalInformation: {
    id: 'Personal Information',
    defaultMessage: 'Personal Information',
  },
});

const PersonalInformation = (props) => {
  const intl = useIntl();
  const dispatch = useDispatch();
  const history = useHistory();
  const { pathname } = useLocation();
  const user = useSelector((state) => state.users.user);
  const userId = useSelector((state) =>
    state.userSession.token ? jwtDecode(state.userSession.token).sub : '',
  );
  const loading = useSelector((state) => state.users.update.loading);
  const userschema = useSelector((state) => state.userschema);
  const [isClient, setIsClient] = useState(false);
  const asPage = !props.closeMenu;

  useEffect(() => {
    dispatch(getUser(userId));
    dispatch(getUserSchema());
  }, [dispatch, userId]);

  useEffect(() => setIsClient(true), []);

  const onSubmit = (data) => {
    delete data.id;
    delete data.username;
    delete data.roles;
    dispatch(updateUser(userId, data)).then(() =>
      toast.success(
        <Toast
          success
          title={intl.formatMessage(messages.success)}
          content={intl.formatMessage(messages.saved)}
        />,
      ),
    );
    if (props.closeMenu) props.closeMenu();
  };

  const onCancel = () => {
    if (props.closeMenu) props.closeMenu();
    else history.goBack();
  };

  const form = userschema?.loaded && (
    <Form
      formData={user}
      schema={userschema.userschema}
      onSubmit={onSubmit}
      onCancel={onCancel}
      loading={loading}
      {...(asPage
        ? {
            title: intl.formatMessage(own.personalInformation),
            textButtons: true,
          }
        : {})}
    />
  );

  if (!asPage) return form;
  return (
    <div id="page-personal-information">
      {form}
      {isClient &&
        document.getElementById('toolbar') &&
        createPortal(
          <Toolbar pathname={pathname} inner={<span />} />,
          document.getElementById('toolbar'),
        )}
    </div>
  );
};

PersonalInformation.propTypes = {
  closeMenu: PropTypes.func,
};

export default PersonalInformation;
