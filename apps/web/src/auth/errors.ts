/** Firebase Auth error codes, worded for people. Unknown codes get a generic message. */
const MESSAGES: Readonly<Record<string, string>> = {
  'auth/invalid-credential': 'The email or password is not correct.',
  'auth/wrong-password': 'The email or password is not correct.',
  'auth/user-not-found': 'The email or password is not correct.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/missing-password': 'Enter your password.',
  'auth/email-already-in-use':
    'An account with this email already exists. Log in, or reset your password.',
  'auth/weak-password': 'Choose a stronger password (at least 8 characters).',
  'auth/password-does-not-meet-requirements':
    'The password does not meet the requirements. Use at least 8 characters.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
  'auth/network-request-failed': 'Could not reach the sign-in service. Check your connection.',
  'auth/popup-closed-by-user': 'The Google sign-in window was closed before finishing.',
  'auth/cancelled-popup-request': 'The Google sign-in window was closed before finishing.',
  'auth/popup-blocked': 'Your browser blocked the Google sign-in window. Allow pop-ups and retry.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/requires-recent-login': 'For your security, confirm your identity again.',
  'auth/user-mismatch': 'That is a different account. Confirm with the account you are using.',
  'auth/account-exists-with-different-credential':
    'This email already has an account with a different sign-in method. Use that method.',
  'auth/operation-not-allowed': 'This sign-in method is not enabled.',
  'auth/unauthorized-domain': 'Sign-in is not enabled for this web address.',
};

/** Closing the Google window is the user's choice, not an error worth a red box. */
export const isCancelled = (error: unknown) =>
  ['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(codeOf(error) ?? '');

export function codeOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

export function authErrorMessage(error: unknown): string {
  return MESSAGES[codeOf(error) ?? ''] ?? 'Something went wrong. Try again.';
}
