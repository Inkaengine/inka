import React from 'react';
import { getURlsFromEnv } from '../../utils/getSavedURLs';
import getDomainInitials from '../../utils/getDomainInitials';
import InkaMark from '../InkaMark';

/**
 * The left half of the sign-in screens (Paper "1.1 Login" to "1.4"): the
 * editor's name, the sites it edits, what it is for, and where it runs.
 * Shared by the login form and the password reset pages.
 */
const AuthAside = () => {
  const frontends = getURlsFromEnv();
  const siteNames = frontends
    .map(({ url, name }) => name || new URL(url.replace(/#.*$/, '')).hostname)
    .filter(Boolean);

  return (
    <div className="mineral-login-aside">
      <h2 className="mineral-login-brand">
        <span className="mineral-login-mark" aria-hidden="true">
          <InkaMark size={26} />
        </span>
        <a href="https://inka.sh">Inka</a>
        {siteNames.length > 0 && (
          <span className="mineral-login-for">
            for{' '}
            {frontends.map(({ url, name }, index) => {
              const displayUrl = url.replace(/#.*$/, '');
              return (
                <span key={url}>
                  {index > 0 ? ', ' : null}
                  <a
                    href={displayUrl}
                    target="_blank"
                    rel="noreferrer"
                    title={displayUrl}
                    data-initials={getDomainInitials(url)}
                  >
                    {name || new URL(displayUrl).hostname}
                  </a>
                </span>
              );
            })}
          </span>
        )}
      </h2>
      <div className="mineral-login-lede">
        <p className="mineral-login-headline">The editing room.</p>
        <p className="mineral-login-sub">
          Write on the page itself. What you see while editing is what readers
          get after you publish.
        </p>
      </div>
      <p className="mineral-login-meta">
        {typeof window !== 'undefined' ? window.location.host : null}
        <span>Headless Visual Editor</span>
      </p>
    </div>
  );
};

export default AuthAside;
