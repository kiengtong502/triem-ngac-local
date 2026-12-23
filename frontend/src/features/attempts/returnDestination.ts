export function returnDestination(state: unknown): string | null {
  if (!state || typeof state !== 'object' || !('returnTo' in state) || typeof state.returnTo !== 'string') return null;
  // Navigation state supplies convenience only, never creator permissions.
  return /^\/s\/[A-Za-z0-9_%~-]+$/.test(state.returnTo) || state.returnTo === '/my-attempts' ? state.returnTo : null;
}
