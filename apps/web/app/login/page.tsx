"use client";

import Link from "next/link";
import { Suspense, useCallback, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { notifyAuthChanged } from "@/lib/auth-events";

type AuthMode = "signin" | "signup";

const MIN_PASSWORD_LENGTH = 8;
const MAX_DISPLAY_NAME_LENGTH = 50;

function sanitizeNextPath(raw: string | null): string {
  if (!raw) {
    return "/";
  }
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return "/";
  }
  return trimmed;
}

function formatAuthError(code: string | undefined, fallback: string): string {
  switch (code) {
    case "auth_service_not_configured":
    case "supabase_not_configured":
      return "Account sign-in is temporarily unavailable. You can still join rooms as a guest listener.";
    case "invalid_credentials":
    case "invalid_grant":
      return "Incorrect email or password. Please try again.";
    case "email_not_confirmed":
      return "Please confirm your email address before signing in.";
    case "user_already_exists":
    case "email_exists":
      return "An account with that email already exists. Try signing in instead.";
    case "weak_password":
      return `Choose a stronger password (at least ${MIN_PASSWORD_LENGTH} characters).`;
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "Too many attempts right now. Please wait a moment and try again.";
    case "invalid_email":
      return "Enter a valid email address.";
    case "email_and_password_required":
      return "Enter both your email address and password.";
    case "password_too_short":
      return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
    case "display_name_required":
      return "Enter a display name so friends can recognize you in rooms.";
    case "display_name_too_long":
      return `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`;
    case "signup_disabled":
      return "New account sign-ups are currently paused.";
    case "oauth_cancelled":
      return "Google sign-in was cancelled. You can try again anytime.";
    case "oauth_session_expired":
      return "Your sign-in session expired before completing. Please try Google sign-in again.";
    case "oauth_missing_code":
    case "oauth_exchange_failed":
      return "Could not complete Google sign-in. Please try again.";
    default:
      if (code && !code.startsWith("supabase_")) {
        return code;
      }
      return fallback;
  }
}

function AuthFormContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizeNextPath(searchParams.get("next"));

  const [mode, setMode] = useState<AuthMode>(() =>
    searchParams.get("mode") === "signup" ? "signup" : "signin",
  );
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const queryError = searchParams.get("error");
    return queryError
      ? formatAuthError(queryError, "Could not complete sign-in. Please try again.")
      : null;
  });
  const [confirmationEmail, setConfirmationEmail] = useState<string | null>(
    null,
  );

  const signinTabRef = useRef<HTMLButtonElement>(null);
  const signupTabRef = useRef<HTMLButtonElement>(null);

  const switchMode = useCallback((nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setShowPassword(false);
    if (nextMode === "signin") {
      setConfirmationEmail(null);
    }
  }, []);

  const handleTabKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "Home" ||
        event.key === "End"
      ) {
        event.preventDefault();
        const targetMode: AuthMode =
          event.key === "Home"
            ? "signin"
            : event.key === "End"
              ? "signup"
              : mode === "signin"
                ? "signup"
                : "signin";
        switchMode(targetMode);
        if (targetMode === "signin") {
          signinTabRef.current?.focus();
        } else {
          signupTabRef.current?.focus();
        }
      }
    },
    [mode, switchMode],
  );

  const handleSignIn = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedEmail = email.trim();
      if (!trimmedEmail || !password) {
        setError("Enter both your email address and password.");
        return;
      }

      setError(null);
      setConfirmationEmail(null);
      setLoading(true);
      try {
        const response = await fetch("/api/auth/login", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ email: trimmedEmail, password }),
        });
        const result = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          userId?: string | null;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(
            formatAuthError(
              result.error,
              `Could not sign in (HTTP ${response.status}).`,
            ),
          );
        }
        notifyAuthChanged({
          authenticated: true,
          userId: typeof result.userId === "string" ? result.userId : null,
        });
        router.push(nextPath);
        router.refresh();
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not sign in. Please try again.",
        );
      } finally {
        setLoading(false);
      }
    },
    [email, nextPath, password, router],
  );

  const handleSignUp = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedName = displayName.trim();
      const trimmedEmail = email.trim();

      if (!trimmedName) {
        setError("Enter a display name so friends can recognize you in rooms.");
        return;
      }
      if (trimmedName.length > MAX_DISPLAY_NAME_LENGTH) {
        setError(
          `Display name must be ${MAX_DISPLAY_NAME_LENGTH} characters or fewer.`,
        );
        return;
      }
      if (!trimmedEmail || !trimmedEmail.includes("@")) {
        setError("Enter a valid email address.");
        return;
      }
      if (password.length < MIN_PASSWORD_LENGTH) {
        setError(
          `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
        );
        return;
      }

      setError(null);
      setConfirmationEmail(null);
      setLoading(true);
      try {
        const response = await fetch("/api/auth/signup", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            email: trimmedEmail,
            password,
            displayName: trimmedName,
          }),
        });
        const result = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          authenticated?: boolean;
          needsEmailConfirmation?: boolean;
          userId?: string | null;
          error?: string;
        };
        if (!response.ok) {
          throw new Error(
            formatAuthError(
              result.error,
              `Could not create account (HTTP ${response.status}).`,
            ),
          );
        }

        if (result.needsEmailConfirmation || !result.authenticated) {
          setConfirmationEmail(trimmedEmail);
          setPassword("");
          setShowPassword(false);
          return;
        }

        notifyAuthChanged({
          authenticated: true,
          userId: typeof result.userId === "string" ? result.userId : null,
        });
        router.push(nextPath);
        router.refresh();
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Could not create account. Please try again.",
        );
      } finally {
        setLoading(false);
      }
    },
    [displayName, email, nextPath, password, router],
  );

  const handleGoogleSignIn = useCallback(() => {
    setError(null);
    setConfirmationEmail(null);
    setOauthLoading(true);
    const startUrl =
      nextPath !== "/"
        ? `/api/auth/oauth/google?next=${encodeURIComponent(nextPath)}`
        : "/api/auth/oauth/google";
    window.location.assign(startUrl);
  }, [nextPath]);

  const busy = loading || oauthLoading;
  const isSignUp = mode === "signup";
  const inputClassName =
    "h-10 w-full rounded-lg border border-neutral-300 bg-white px-3 text-sm text-neutral-950 outline-none placeholder:text-neutral-400 focus-visible:border-neutral-950 focus-visible:ring-2 focus-visible:ring-neutral-950/10 disabled:bg-neutral-50";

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
          {isSignUp ? "Create account" : "Sign in"}
        </span>
      </header>
      <main className="flex flex-1 flex-col justify-center py-12 sm:py-16">
        <div className="w-full max-w-md">
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-950">
            {isSignUp ? "Create your account" : "Sign in to Marove"}
          </h1>
          <p className="mt-1.5 text-sm text-neutral-600">
            {isSignUp
              ? "Listen together, add tracks to the queue, and vote in real time."
              : "Pick up where you left off and control rooms in real time."}
          </p>

          <div
            role="tablist"
            aria-label="Account access"
            onKeyDown={handleTabKeyDown}
            className="mt-6 flex border-b border-neutral-200"
          >
            <button
              ref={signinTabRef}
              type="button"
              role="tab"
              id="tab-signin"
              aria-selected={mode === "signin"}
              tabIndex={mode === "signin" ? 0 : -1}
              disabled={busy}
              onClick={() => switchMode("signin")}
              className="relative flex-1 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950 aria-selected:text-neutral-950 aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-neutral-950 not-aria-selected:text-neutral-500 hover:text-neutral-900 disabled:opacity-60"
            >
              Sign in
            </button>
            <button
              ref={signupTabRef}
              type="button"
              role="tab"
              id="tab-signup"
              aria-selected={mode === "signup"}
              tabIndex={mode === "signup" ? 0 : -1}
              disabled={busy}
              onClick={() => switchMode("signup")}
              className="relative flex-1 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950 aria-selected:text-neutral-950 aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:bottom-0 aria-selected:after:border-b-2 aria-selected:after:border-neutral-950 not-aria-selected:text-neutral-500 hover:text-neutral-900 disabled:opacity-60"
            >
              Create account
            </button>
          </div>

          {error && (
            <p
              role="alert"
              className="mt-5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
            >
              {error}
            </p>
          )}

          {confirmationEmail && (
            <div
              role="status"
              className="mt-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
            >
              <p className="font-semibold">
                Check your email to confirm your account
              </p>
              <p className="mt-1 text-xs leading-5 text-emerald-800">
                We sent a confirmation link to{" "}
                <span className="font-medium">{confirmationEmail}</span>. Once
                confirmed, return here and sign in.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => switchMode("signin")}
                className="mt-3 text-xs font-semibold"
              >
                Go to Sign in
              </Button>
            </div>
          )}

          <div className="mt-5">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={handleGoogleSignIn}
              className="h-10 w-full rounded-lg border-neutral-300 bg-white px-3 text-sm font-medium text-neutral-950 hover:bg-neutral-50 flex items-center justify-center gap-2.5"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="h-4 w-4 shrink-0"
              >
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                />
              </svg>
              {oauthLoading ? "Redirecting to Google…" : "Continue with Google"}
            </Button>

            <div className="my-5 flex items-center gap-3">
              <div className="h-px flex-1 bg-neutral-200" />
              <span className="text-xs font-medium uppercase tracking-[0.12em] text-neutral-400">
                or
              </span>
              <div className="h-px flex-1 bg-neutral-200" />
            </div>
          </div>

          <div
            role="tabpanel"
            aria-labelledby="tab-signin"
            hidden={mode !== "signin"}
          >
            <form onSubmit={handleSignIn} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="signin-email"
                  className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                >
                  Email address
                </label>
                <input
                  id="signin-email"
                  name="email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="username"
                  enterKeyHint="next"
                  spellCheck={false}
                  required
                  disabled={loading}
                  className={inputClassName}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="signin-password"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    aria-pressed={showPassword}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((current) => !current)}
                    className="text-xs font-medium text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  id="signin-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  enterKeyHint="done"
                  spellCheck={false}
                  required
                  disabled={loading}
                  className={inputClassName}
                />
              </div>
              <Button
                type="submit"
                disabled={busy || !email.trim() || !password}
                className="h-10 w-full rounded-lg px-3 text-sm font-semibold"
              >
                {loading ? "Signing in…" : "Sign in"}
              </Button>
            </form>
          </div>

          <div
            role="tabpanel"
            aria-labelledby="tab-signup"
            hidden={mode !== "signup"}
          >
            <form onSubmit={handleSignUp} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="signup-display-name"
                  className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                >
                  Display name
                </label>
                <input
                  id="signup-display-name"
                  name="displayName"
                  type="text"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Alex"
                  autoComplete="name"
                  enterKeyHint="next"
                  maxLength={MAX_DISPLAY_NAME_LENGTH}
                  required
                  disabled={loading}
                  className={inputClassName}
                />
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="signup-email"
                  className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                >
                  Email address
                </label>
                <input
                  id="signup-email"
                  name="email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@example.com"
                  autoComplete="username"
                  enterKeyHint="next"
                  spellCheck={false}
                  required
                  disabled={loading}
                  className={inputClassName}
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="signup-password"
                    className="block text-xs font-medium uppercase tracking-[0.12em] text-neutral-500"
                  >
                    Password
                  </label>
                  <button
                    type="button"
                    aria-pressed={showPassword}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((current) => !current)}
                    className="text-xs font-medium text-neutral-600 hover:text-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-950"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
                <input
                  id="signup-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  enterKeyHint="done"
                  spellCheck={false}
                  minLength={MIN_PASSWORD_LENGTH}
                  required
                  disabled={loading}
                  className={inputClassName}
                />
                <p className="text-xs text-neutral-500">
                  Minimum {MIN_PASSWORD_LENGTH} characters.
                </p>
              </div>
              <Button
                type="submit"
                disabled={
                  busy ||
                  !displayName.trim() ||
                  !email.trim() ||
                  password.length < MIN_PASSWORD_LENGTH
                }
                className="h-10 w-full rounded-lg px-3 text-sm font-semibold"
              >
                {loading ? "Creating account…" : "Create account"}
              </Button>
            </form>
          </div>

          <p className="mt-6 text-xs text-neutral-500">
            Just want to listen?{" "}
            <Link
              href={nextPath}
              className="font-medium text-neutral-900 underline decoration-neutral-300 underline-offset-4 hover:decoration-neutral-950"
            >
              Continue as a guest
            </Link>
            .
          </p>
        </div>
      </main>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex min-h-dvh w-full max-w-5xl items-center justify-center px-6 text-sm text-neutral-500">
          Loading…
        </div>
      }
    >
      <AuthFormContent />
    </Suspense>
  );
}
