"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setError(null);
      setLoading(true);
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result.error || `login failed (HTTP ${response.status})`);
        }
        const next = typeof result.next === "string" ? result.next : "/";
        router.push(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "login failed");
      } finally {
        setLoading(false);
      }
    },
    [email, password, router],
  );

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex items-center justify-between gap-4 pt-8">
        <Link
          href="/"
          className="inline-flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
        >
          <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
            Marove
          </span>
        </Link>
        <span className="text-xs font-medium uppercase tracking-[0.18em] text-neutral-500">
          Sign in
        </span>
      </header>
      <main className="flex-1 flex-col justify-center py-16">
        <div className="max-w-md">
          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 mb-4">
              {error}
            </p>
          )}
          <form onSubmit={handleSubmit} className="space-y-3" noValidate>
            <div className="space-y-2">
              <label
                htmlFor="login-email"
                className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
              >
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                spellCheck={false}
                disabled={loading}
                className="h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
              />
            </div>
            <div className="space-y-2">
              <label
                htmlFor="login-password"
                className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
              >
                Password
              </label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="••••••••"
                autoComplete="current-password"
                spellCheck={false}
                disabled={loading}
                className="h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50"
              />
            </div>
            <Button
              type="submit"
              disabled={loading || !email || !password}
              className="h-10 w-full rounded-lg px-3 text-sm font-semibold"
            >
              {loading ? "Signing in…" : "Sign in"}
            </Button>
          </form>
          <p className="mt-5 text-xs text-neutral-500">
            Don&rsquo;t have an account? Contact your Platform Admin to be
            provisioned.
          </p>
          <p className="mt-1 text-xs text-neutral-500">
            Requires a configured Supabase Auth project; otherwise sign-in is
            unavailable and rooms remain read-only guest sessions.
          </p>
        </div>
      </main>
    </div>
  );
}
