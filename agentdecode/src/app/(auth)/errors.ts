/** Messages for ?error= codes from GitHub and Google sign-in: what happened and what to do. */
export const AUTH_ERRORS: Record<string, string> = {
  github_off: 'GitHub sign-in isn’t set up on this server. Use another way to sign in.',
  google_off: 'Google sign-in isn’t set up on this server. Use another way to sign in.',
  oauth_state: 'That sign-in attempt expired or came from another tab. Try again.',
  oauth_denied: 'Sign-in was cancelled.',
  oauth_failed: 'The sign-in didn’t complete. Try again in a moment.',
  github_email: 'Your GitHub account has no verified primary email. Verify one on GitHub, or sign up with email.',
  google_email: 'Google didn’t confirm this account’s email address, so we can’t use it to sign you in. Sign up with email instead.',
  verify_invalid: 'That confirmation link has already been used or has expired. Log in and send a new one from your account page.',
  signups_closed: 'This server only accepts invited users. Ask your admin for an invite.',
}

/** Messages for ?notice= codes: things that went right. */
export const AUTH_NOTICES: Record<string, string> = {
  email_confirmed: 'Your email address is confirmed. Log in to continue.',
}
