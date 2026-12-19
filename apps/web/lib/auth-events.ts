/**
 * Lightweight same-page auth change notifications.
 *
 * The session lives in an HttpOnly cookie, so the room hook cannot read it
 * directly. AuthButton polls /api/auth/session and announces definitive
 * sign-in/sign-out changes; useSyncRoom reacts by minting a fresh ticket and
 * reconnecting with the new identity.
 */

export const AUTH_CHANGED_EVENT = "marove:auth-changed";

export type AuthChangedDetail = {
  authenticated: boolean;
  userId: string | null;
};

export function notifyAuthChanged(detail: AuthChangedDetail): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<AuthChangedDetail>(AUTH_CHANGED_EVENT, { detail }),
  );
}

export function subscribeAuthChanged(
  listener: (detail: AuthChangedDetail) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<AuthChangedDetail>).detail;
    if (
      detail &&
      typeof detail.authenticated === "boolean" &&
      (detail.userId === null || typeof detail.userId === "string")
    ) {
      listener(detail);
    }
  };
  window.addEventListener(AUTH_CHANGED_EVENT, handler);
  return () => window.removeEventListener(AUTH_CHANGED_EVENT, handler);
}
