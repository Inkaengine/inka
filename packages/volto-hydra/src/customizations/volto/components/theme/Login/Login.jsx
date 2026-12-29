import { useEffect, useState } from 'react';
import { useDispatch, useSelector, shallowEqual } from 'react-redux';
import { Link, useHistory, useLocation } from 'react-router-dom';
import { Button, Form, Input } from 'semantic-ui-react';
import { FormattedMessage, defineMessages, useIntl } from 'react-intl';
import qs from 'query-string';

import Helmet from '@plone/volto/helpers/Helmet/Helmet';
import { useClient } from '@plone/volto/hooks/client/useClient';
import config from '@plone/volto/registry';
import {
  login,
  resetLoginRequest,
} from '@plone/volto/actions/userSession/userSession';
import { toast } from 'react-toastify';
import AuthAside from '../../../../../components/Auth/AuthAside';
import { LOGIN } from '@plone/volto/constants/ActionTypes';

const messages = defineMessages({
  login: {
    id: 'Log in',
    defaultMessage: 'Log in',
  },
  loginName: {
    id: 'Login Name',
    defaultMessage: 'Login Name',
  },
  Login: {
    id: 'Login',
    defaultMessage: 'Login',
  },
  password: {
    id: 'Password',
    defaultMessage: 'Password',
  },
  cancel: {
    id: 'Cancel',
    defaultMessage: 'Cancel',
  },
  error: {
    id: 'Error',
    defaultMessage: 'Error',
  },
  loginFailed: {
    id: 'Login Failed',
    defaultMessage: 'Login Failed',
  },
  loginFailedContent: {
    id: 'Both email address and password are case sensitive, check that caps lock is not enabled.',
    defaultMessage:
      'Both email address and password are case sensitive, check that caps lock is not enabled.',
  },
  register: {
    id: 'Register',
    defaultMessage: 'Register',
  },
  forgotPassword: {
    id: 'box_forgot_password_option',
    defaultMessage: 'Forgot your password?',
  },
});

const Login = (props) => {
  const intl = useIntl();
  const history = useHistory();
  const location = useLocation();
  const dispatch = useDispatch();
  const token = useSelector((state) => state.userSession.token, shallowEqual);
  const error = useSelector((state) => state.userSession.login.error);
  const loading = useSelector((state) => state.userSession.login.loading);
  // Upstream 42883aba6: the submit button must not be clickable before
  // hydration, or the form posts unhandled and the server 404s.
  const isClient = useClient();
  const query = qs.parse(props.location?.search ?? location.search);
  // HYDRA: the site's own sign-in options beside the form (GET @login, from
  // the CMS's login providers). One is a demo editor, where the site has one
  // (plone.demoeditor): a button that signs in with no password. A demo
  // site's "try editing" link (/login?demo&return_url=…) presses it for the
  // visitor, who never sees this form.
  const demoRequested = 'demo' in query;
  const [signInOptions, setSignInOptions] = useState(null);
  const [optionsError, setOptionsError] = useState(null);
  useEffect(() => {
    dispatch({
      type: 'GET_SIGN_IN_OPTIONS',
      request: { op: 'get', path: '@login' },
    })
      .then((result) => setSignInOptions(result.options))
      .catch((failure) =>
        setOptionsError(failure?.message || String(failure?.status)),
      );
  }, [dispatch]);
  const demo =
    signInOptions?.find((option) => option.plugin === 'demo') ?? null;
  const signInAsDemo = () =>
    dispatch({ type: LOGIN, request: { op: 'post', path: '@login-demo' } });
  const returnUrl =
    query.return_url ||
    location.pathname.replace(/\/login\/?$/, '').replace(/\/logout\/?$/, '') ||
    '/';

  useEffect(() => {
    if (token && !(props.isLogout || location?.state?.isLogout)) {
      history.push(returnUrl || '/');
      if (toast.isActive('loggedOut')) {
        toast.dismiss('loggedOut');
      }
      if (toast.isActive('loginFailed')) {
        toast.dismiss('loginFailed');
      }
    }
    // Mineral (screen 1.2): a failed login is said in the form, in a banner
    // above the fields, not in a toast; leaving the page forgets it.
    if (error) {
      if (toast.isActive('loggedOut')) {
        toast.dismiss('loggedOut');
      }
    }
    return () => {
      if (error) {
        dispatch(resetLoginRequest());
      }
    };
  }, [
    dispatch,
    token,
    error,
    intl,
    history,
    returnUrl,
    props.isLogout,
    location?.state?.isLogout,
  ]);

  const demoOffered = !!demo;
  useEffect(() => {
    if (demoRequested && demoOffered && !token && !loading && !error) {
      dispatch({ type: LOGIN, request: { op: 'post', path: '@login-demo' } });
    }
  }, [demoRequested, demoOffered, token, loading, error, dispatch]);

  const onLogin = (event) => {
    dispatch(
      login(
        document.getElementsByName('login')[0].value,
        document.getElementsByName('password')[0].value,
      ),
    );
    event.preventDefault();
  };

  // Signing in with the demo account (or finding out whether the site has
  // one): say so instead of showing the form.
  if (
    demoRequested &&
    !error &&
    !optionsError &&
    (signInOptions === null || demo)
  ) {
    return (
      <div id="page-login" className="mineral-login">
        <div className="mineral-login-aside">
          <p className="mineral-login-opening">Opening the editor…</p>
        </div>
      </div>
    );
  }
  /**
   * Mineral (screen 1.1): the editor's name and what it is for on the left,
   * the form on a raised sheet on the right. Says the editor is Inka, which
   * sites it edits, and keeps every way in the CMS offers (password, demo
   * sign-in, register, forgotten password).
   */
  return (
    <div id="page-login" className="mineral-login">
      <Helmet title={intl.formatMessage(messages.Login)} />
      <AuthAside />
      <div className="mineral-login-sheet">
        <Form
          method="post"
          onSubmit={onLogin}
          className="mineral-login-form"
          error={!!error}
        >
          <div className="mineral-login-title">
            <h1>
              <FormattedMessage id="Log in" defaultMessage="Log in" />
            </h1>
            <p>
              <FormattedMessage
                id="Sign in to start session"
                defaultMessage="Sign in to start session"
              />
            </p>
          </div>
          {demoRequested && signInOptions && !demo ? (
            <p role="alert" className="mineral-login-error">
              This site offers no demo sign-in (no demo editor, such as
              plone.demoeditor, on the CMS).
            </p>
          ) : null}
          {optionsError ? (
            <p role="alert" className="mineral-login-error">
              Could not read the site's sign-in options: {optionsError}
            </p>
          ) : null}
          {error ? (
            <div role="alert" className="mineral-login-banner">
              <b>{intl.formatMessage(messages.loginFailed)}</b>
              <span>{intl.formatMessage(messages.loginFailedContent)}</span>
            </div>
          ) : null}
          <Form.Field>
            <label htmlFor="login">
              <FormattedMessage id="Login Name" defaultMessage="Login Name" />
            </label>
            {/* eslint-disable jsx-a11y/no-autofocus */}
            <Input
              id="login"
              name="login"
              autoComplete="username"
              placeholder={intl.formatMessage(messages.loginName)}
              autoFocus
            />
          </Form.Field>
          <Form.Field error={!!error}>
            <div className="mineral-login-label-row">
              <label htmlFor="password">
                <FormattedMessage id="Password" defaultMessage="Password" />
              </label>
              <Link to="/passwordreset" className="mineral-login-forgot">
                {intl.formatMessage(messages.forgotPassword)}
              </Link>
            </div>
            <Input
              type="password"
              id="password"
              autoComplete="current-password"
              name="password"
              placeholder={intl.formatMessage(messages.password)}
              tabIndex={0}
            />
          </Form.Field>
          <Button
            primary
            fluid
            size="large"
            type="submit"
            id="login-form-submit"
            aria-label={intl.formatMessage(messages.login)}
            title={intl.formatMessage(messages.login)}
            loading={loading}
            disabled={!isClient}
          >
            {intl.formatMessage(messages.login)}
          </Button>
          {demo ? (
            <Button
              type="button"
              basic
              fluid
              size="large"
              onClick={signInAsDemo}
              disabled={!isClient || loading}
            >
              {demo.title}
            </Button>
          ) : null}
          <div className="mineral-login-foot">
            {config.settings.showSelfRegistration && (
              <Link to="/register">
                {intl.formatMessage(messages.register)}
              </Link>
            )}
            <Link
              to="/"
              id="login-form-cancel"
              aria-label={intl.formatMessage(messages.cancel)}
              title={intl.formatMessage(messages.cancel)}
            >
              {intl.formatMessage(messages.cancel)}
            </Link>
          </div>
        </Form>
      </div>
    </div>
  );
};

export default Login;
