/**
 * No page opens until the frontend's adapter has said who is signed in.
 *
 * Volto takes "no token" for "nobody is signed in" and goes to its login form.
 * Plone's token is in a cookie, there from the start. An adapter that keeps the
 * CMS's session itself (adapterSession.js) says who is signed in only once its
 * page has loaded and its CMS has answered, so a page that opened first sent
 * someone who was signed in to a form that cannot sign them in.
 */
import React, { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { useHistory } from 'react-router-dom';
import { Button, Container } from 'semantic-ui-react';
import { frontendServesAdapter } from './adapterSetting';
import { getAdapterInfo, whenAdapterReady } from './client';
import useAdapterInfo from './useAdapterInfo';

function Notice({ children }) {
  return (
    <Container textAlign="center" style={{ padding: '3em 0' }}>
      {children}
    </Container>
  );
}

function Gate({ children, reload }) {
  const adapter = useAdapterInfo();
  const token = useSelector((state) => state.userSession.token);
  const history = useHistory();
  const [answered, setAnswered] = useState(() => Boolean(getAdapterInfo()));
  useEffect(() => {
    whenAdapterReady().then(() => setAnswered(true));
  }, []);

  if (!adapter) {
    return (
      <Notice>
        {answered ? (
          <p role="alert">
            The site this editor is for did not answer, so nobody can be signed
            in. Reload the page to try again.
          </p>
        ) : (
          <p>Opening the editor…</p>
        )}
      </Notice>
    );
  }

  // Volto's login form is this adapter's too.
  if (!adapter.capabilities.includes('adapter-sign-in')) return children;

  // The adapter's own frame is asking them to sign in (AdapterHost.jsx), and
  // the admin starts over once they have.
  if (!adapter.user) return <Notice />;

  if (!token) {
    return (
      <Notice>
        <p>You are signed out of the editor.</p>
        <Button
          type="button"
          primary
          // From the start, so the adapter comes up with whatever sign-in it
          // has kept, and asks for one if it has none.
          onClick={() => {
            const { pathname } = history.location;
            history.replace(pathname.replace(/\/log(in|out)\/?$/, '') || '/');
            reload();
          }}
        >
          Sign in
        </Button>
      </Notice>
    );
  }
  return children;
}

export default function AdapterGate({
  children,
  reload = () => window.location.reload(),
}) {
  return frontendServesAdapter() ? (
    <Gate reload={reload}>{children}</Gate>
  ) : (
    children
  );
}
