import type { SessionCookiePayload } from "../cookies.ts";
import {
  refreshSupabaseSession,
  verifySupabaseUser,
  type SupabaseUser,
} from "./rest.ts";

/** Refresh proactively when the access token expires within 60 seconds. */
export const TOKEN_REFRESH_LEEWAY_MS = 60_000;

/**
 * Coalesces concurrent refreshes for the same refresh token within a single
 * Node.js instance so parallel requests (e.g. GET /api/auth/session and
 * POST /api/auth/ws-ticket on wake-up) do not race and invalidate each other.
 */
const inFlightRefreshes = new Map<string, Promise<ResolveSessionResult>>();

export type ResolveSessionResult =
  | {
      ok: true;
      user: SupabaseUser;
      session: SessionCookiePayload;
      rotated: boolean;
    }
  | {
      ok: false;
      /** True for network/5xx/429 outages — callers must NOT clear cookies. */
      transient: boolean;
      error: string;
    };

export function isAccessTokenExpiring(
  session: SessionCookiePayload,
  nowMs: number = Date.now(),
): boolean {
  if (
    typeof session.expiresAt !== "number" ||
    !Number.isFinite(session.expiresAt)
  ) {
    return false;
  }
  return session.expiresAt - TOKEN_REFRESH_LEEWAY_MS <= nowMs;
}

/**
 * Verifies the current HttpOnly session cookie against Supabase Auth, rotating
 * the access/refresh tokens via `refresh_token` when expired or rejected with a
 * non-transient auth error.
 *
 * Transient errors (network failures, HTTP 5xx/429) return `transient: true`
 * so callers keep existing cookies untouched instead of forcing a sign-out.
 */
export async function resolveSupabaseSession(
  session: SessionCookiePayload,
  options?: {
    nowMs?: number;
    verifyUser?: typeof verifySupabaseUser;
    refreshSession?: typeof refreshSupabaseSession;
  },
): Promise<ResolveSessionResult> {
  const nowMs = options?.nowMs ?? Date.now();
  const verifyUser = options?.verifyUser ?? verifySupabaseUser;
  const refreshSession = options?.refreshSession ?? refreshSupabaseSession;

  const tryRefresh = async (): Promise<ResolveSessionResult> => {
    const refreshToken = session.refreshToken;
    if (!refreshToken) {
      return {
        ok: false,
        transient: false,
        error: "missing_refresh_token",
      };
    }

    const useCoalescing = !options?.refreshSession && !options?.verifyUser;
    if (useCoalescing) {
      const existing = inFlightRefreshes.get(refreshToken);
      if (existing) {
        return existing;
      }
    }

    const run = async (): Promise<ResolveSessionResult> => {
      const refreshed = await refreshSession(refreshToken);
      if ("error" in refreshed) {
        return {
          ok: false,
          transient: Boolean(refreshed.transient),
          error: refreshed.error,
        };
      }
      const nextSession: SessionCookiePayload = {
        accessToken: refreshed.session.accessToken,
        refreshToken: refreshed.session.refreshToken,
        expiresAt: nowMs + refreshed.session.expiresIn * 1000,
      };
      const verified = await verifyUser(nextSession.accessToken);
      if ("error" in verified) {
        return {
          ok: false,
          transient: Boolean(verified.transient),
          error: verified.error,
        };
      }
      return {
        ok: true,
        user: verified.user,
        session: nextSession,
        rotated: true,
      };
    };

    const promise = run();
    if (useCoalescing) {
      inFlightRefreshes.set(refreshToken, promise);
      promise.finally(() => {
        if (inFlightRefreshes.get(refreshToken) === promise) {
          inFlightRefreshes.delete(refreshToken);
        }
      });
    }
    return promise;
  };

  if (session.refreshToken && isAccessTokenExpiring(session, nowMs)) {
    return tryRefresh();
  }

  const verified = await verifyUser(session.accessToken);
  if (!("error" in verified)) {
    return {
      ok: true,
      user: verified.user,
      session,
      rotated: false,
    };
  }

  if (verified.transient) {
    return {
      ok: false,
      transient: true,
      error: verified.error,
    };
  }

  // Non-transient verify error (e.g. 401 expired token): attempt refresh once.
  if (session.refreshToken) {
    return tryRefresh();
  }

  return {
    ok: false,
    transient: false,
    error: verified.error,
  };
}
