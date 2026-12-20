"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { notifyAuthChanged, type AuthChangedDetail } from "@/lib/auth-events";

const SESSION_URL = "/api/auth/session";
const LOGOUT_URL = "/api/auth/logout";
const LOGIN_URL = "/login";
const POLL_INTERVAL_MS = 10_000;

type Session = {
  authenticated: boolean;
  userId?: string;
  displayName?: string;
  platformRole?: string;
  status?: string;
};

export function AuthButton() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const lastAuthRef = useRef<AuthChangedDetail | null>(null);

  const announceAuthChange = useCallback((detail: AuthChangedDetail) => {
    const previous = lastAuthRef.current;
    lastAuthRef.current = detail;
    if (
      previous &&
      previous.authenticated === detail.authenticated &&
      previous.userId === detail.userId
    ) {
      return;
    }
    // The first observed state is already handled by room mount fetching its
    // own ticket; only later sign-in/sign-out changes need to notify rooms.
    if (previous !== null) {
      notifyAuthChanged(detail);
    }
  }, []);

  const fetchSession = useCallback(async () => {
    try {
      const response = await fetch(SESSION_URL, {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        // Keep the current displayed session state on transient 5xx/redeploy
        // errors instead of flickering to "Sign in" or announcing sign-out.
        if (response.status < 500) {
          setSession(null);
        }
        return;
      }
      const data = (await response.json()) as Session;
      setSession(data);
      announceAuthChange({
        authenticated: Boolean(data.authenticated),
        userId:
          data.authenticated && typeof data.userId === "string"
            ? data.userId
            : null,
      });
    } catch {
      // Network error (e.g. waking from sleep or transient outage): keep the
      // existing session state rather than flashing "Sign in" or signing out.
    } finally {
      setLoading(false);
    }
  }, [announceAuthChange]);

  useEffect(() => {
    async function init() {
      await fetchSession();
    }
    init();

    const interval = setInterval(fetchSession, POLL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void fetchSession();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetchSession]);

  const handleSignOut = useCallback(async () => {
    try {
      await fetch(LOGOUT_URL, {
        method: "POST",
        cache: "no-store",
      });
    } catch {
      // Best effort; clear local state regardless.
    }
    setSession(null);
    setLoading(false);
    announceAuthChange({ authenticated: false, userId: null });
    void router.refresh();
  }, [announceAuthChange, router]);

  if (loading) {
    return null;
  }

  if (!session?.authenticated) {
    return (
      <Button
        type="button"
        size="sm"
        onClick={() => void router.push(LOGIN_URL)}
        title="Sign in"
        className="text-xs font-semibold"
      >
        Sign in
      </Button>
    );
  }

  const display =
    session.displayName ??
    session.userId?.slice(0, 8) ??
    "You";

  return (
    <div className="flex items-center gap-2">
      <Link
        href="/playlists"
        className="rounded-md px-2.5 py-1.5 text-xs font-semibold text-neutral-700 transition-colors hover:bg-neutral-100 hover:text-neutral-950"
      >
        Playlists
      </Link>
      <Button
        type="button"
        size="sm"
        onClick={handleSignOut}
        title="Sign out"
        variant="outline"
        className="text-xs font-semibold flex items-center gap-1.5"
      >
        <span className="hidden sm:inline">{display}</span>
        Sign out
      </Button>
    </div>
  );
}
