/**
 * A real signed-in account that may own a Patch.
 * Anonymous Firebase users are guests: they can talk to AI Coach, and nothing else.
 */
export function isDeviceAccount<T extends { isAnonymous?: boolean }>(
  user: T | null | undefined
): user is T {
  return user != null && !user.isAnonymous;
}
