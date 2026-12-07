/** Messages for ?error= codes from the GitHub sign-in flow: what happened and what to do. */
export const AUTH_ERRORS: Record<string, string> = {
  github_off: 'GitHub sign-in isn’t set up on this server. Use your email and password.',
  github_state: 'That sign-in attempt expired or came from another tab. Try again.',
  github_denied: 'GitHub sign-in was cancelled.',
  github_email: 'Your GitHub account has no verified primary email. Verify one on GitHub, or sign up with email.',
  github_failed: 'GitHub didn’t complete the sign-in. Try again in a moment.',
  signups_closed: 'This server only accepts invited users. Ask your admin for an invite.',
}
