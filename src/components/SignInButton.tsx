import React from 'react';

/** Shown next to the error of a network location that may need another user name. */
export const SignInButton: React.FC<{ onSignIn?: () => void }> = ({ onSignIn }) =>
  onSignIn ? (
    <button type="button" className="ghost-btn" onClick={onSignIn}>
      Sign In…
    </button>
  ) : null;
