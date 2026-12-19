"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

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

  const fetchSession = useCallback(async () => {
    try {
      const response = await fetch(SESSION_URL, {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        setSession(null);
        return;
      }
      const data = (await response.json()) as Session;
      setSession(data);
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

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
    void router.refresh();
  }, [router]);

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
  );
}
