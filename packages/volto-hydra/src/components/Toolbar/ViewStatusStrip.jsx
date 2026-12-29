import React from 'react';
import { useSelector } from 'react-redux';
import { useLocation } from 'react-router-dom';
import { defineMessages, useIntl } from 'react-intl';
import { flattenToAppURL } from '@plone/volto/helpers/Url/Url';
import { stateLabel } from './ActionDock';

const messages = defineMessages({
  changed: { id: 'Changed {date}', defaultMessage: 'Changed {date}' },
  pageStatus: { id: 'Page status', defaultMessage: 'Page status' },
});

/**
 * The page's status in view mode (Paper "2.1 View mode"): a small strip at
 * the bottom left of the site's sheet saying the page's workflow state,
 * when it was last changed, and its address. It only reads what the page
 * already carries (review_state, modified, @id); it does nothing on click.
 * Shown to a signed-in editor on the page's own view, not on its tools
 * (/contents, /history, …) or while editing.
 */
const ViewStatusStrip = () => {
  const intl = useIntl();
  const { pathname } = useLocation();
  const token = useSelector((state) => state.userSession?.token);
  const content = useSelector((state) => state.content?.data);

  if (!token || !content?.['@id']) return null;
  const path = flattenToAppURL(content['@id']).replace(/\/$/, '') || '/';
  const here = pathname.replace(/\/$/, '') || '/';
  if (path !== here) return null;

  const reviewState = content.review_state;
  const modified = content.modified ? new Date(content.modified) : null;
  const date =
    modified && !isNaN(modified)
      ? `${intl.formatDate(modified, {
          day: 'numeric',
          month: 'short',
        })}, ${intl.formatTime(modified, {
          hour: '2-digit',
          minute: '2-digit',
        })}`
      : null;

  return (
    <div
      className="mineral-view-status"
      role="status"
      aria-label={intl.formatMessage(messages.pageStatus)}
    >
      {reviewState ? (
        <>
          <span
            className="mineral-view-status-dot"
            data-state={reviewState}
            aria-hidden="true"
          />
          <span className="mineral-view-status-state">
            {stateLabel(reviewState)}
          </span>
        </>
      ) : null}
      {date ? (
        <span className="mineral-view-status-changed">
          {intl.formatMessage(messages.changed, { date })}
        </span>
      ) : null}
      {reviewState || date ? (
        <span className="mineral-view-status-rule" aria-hidden="true" />
      ) : null}
      <span className="mineral-view-status-path">{path}</span>
    </div>
  );
};

export default ViewStatusStrip;
