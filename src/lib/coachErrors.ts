export interface CoachErrorView {
  message: string;
  showSignIn: boolean;
}

/** Map known Coach API error codes to the copy the panel shows. */
export function coachErrorView(
  status: number,
  error: unknown
): CoachErrorView | null {
  const code = typeof error === 'string' ? error : '';

  if (code === 'user_budget_exceeded') {
    return {
      message: "You've reached your AI Coach limit for this month.",
      showSignIn: false,
    };
  }
  if (code === 'guest_pool_exhausted') {
    return {
      message: 'AI Coach is paused. Sign in to continue.',
      showSignIn: true,
    };
  }
  if (code === 'ip_rate_limited' || code === 'uid_rate_limited') {
    return {
      message: 'Too many Coach requests. Try again later.',
      showSignIn: false,
    };
  }
  if (status === 403 && code === 'anonymous_not_allowed') {
    return {
      message: 'AI Coach is unavailable right now.',
      showSignIn: true,
    };
  }
  return null;
}
