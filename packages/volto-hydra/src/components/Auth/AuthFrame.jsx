import React from 'react';
import AuthAside from './AuthAside';

/**
 * Paper "1.3 Password reset": Volto's own reset pages (/passwordreset and
 * /passwordreset/<token>) keep their form and behaviour; this puts the
 * sign-in screen's left half beside them, and login.css lays the form out
 * on the raised sheet on the right. Registered as an appExtra for those
 * paths only.
 */
const AuthFrame = () => (
  <div className="mineral-auth-frame">
    <AuthAside />
  </div>
);

export default AuthFrame;
