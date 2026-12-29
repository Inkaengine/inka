/**
 * Mineral (Paper 9.1, 9.2): Volto's error page, the one drawn when the
 * request for a route's data fails (a writer opening Site Setup gets
 * "Unauthorized" here). As Inka's View does for a page's own error, it keeps
 * the toolbar, so the rail is there to leave by, and writes the status on
 * #view for the theme's number. Shadows @plone/volto/components/theme/Error/
 * Error; which view is shown is Volto's choice, unchanged.
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSelector } from 'react-redux';
import config from '@plone/volto/registry';
import Toolbar from '@plone/volto/components/manage/Toolbar/Toolbar';

/**
 * Error function.
 * @function Error
 * @returns {string} Markup of the error page.
 */
const Error = (props) => {
  const { views } = config;
  const { error } = props;
  const token = useSelector((state) => state.userSession?.token);
  const pathname = useSelector((state) => state.router?.location?.pathname);
  const [isClient, setIsClient] = useState(false);
  useEffect(() => setIsClient(true), []);

  let FoundView;
  if (error.status === undefined) {
    // For some reason, while development and if CORS is in place and the
    // requested resource is 404, it returns undefined as status, then the
    // next statement will fail
    FoundView = views.errorViews.corsError;
  } else {
    FoundView = views.errorViews[error.status.toString()];
  }
  if (!FoundView) {
    FoundView = views.errorViews['404']; // default to 404
  }
  return (
    <div
      id="view"
      className="mineral-nothing-here"
      data-status={error.status || undefined}
    >
      <FoundView {...props} />
      {isClient &&
        token &&
        document.getElementById('toolbar') &&
        createPortal(
          <Toolbar pathname={pathname} inner={<span />} />,
          document.getElementById('toolbar'),
        )}
    </div>
  );
};

export default Error;
