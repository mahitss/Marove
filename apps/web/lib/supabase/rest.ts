export interface SupabaseUser {
  id: string;
  email: string | null;
  raw_user_meta_data?: Record<string, unknown> | null;
}

export interface SupabaseProfile {
  platformRole?: "user" | "platform_admin";
  displayName?: string;
  status?: "active" | "suspended" | "banned";
}

/** Raw PostgREST row shape for `public.profiles` (snake_case columns). */
interface SupabaseProfileRow {
  platform_role?: unknown;
  display_name?: unknown;
  status?: unknown;
}

/**
 * Base URL of the Supabase project, without trailing slash.
 * NEXT_PUBLIC_SUPABASE_URL is client-visible by design and is not a secret.
 */
export function supabaseBaseUrl(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!raw) {
    return null;
  }
  return raw.replace(/\/$/, "");
}

/**
 * Supabase anon (publishable) key. Client-visible by design; RLS constrains
 * what browser-derived access can do. Never a secret.
 */
export function supabaseAnonKey(): string | null {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? null;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(supabaseBaseUrl() && supabaseAnonKey());
}

function authUserEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/auth/v1/user`;
}

function tokenEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/auth/v1/token`;
}

function signupEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/auth/v1/signup`;
}

function logoutEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/auth/v1/logout`;
}

function oauthAuthorizeEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/auth/v1/authorize`;
}

function profilesEndpoint(): string | null {
  const base = supabaseBaseUrl();
  if (!base) {
    return null;
  }
  return `${base}/rest/v1/profiles`;
}

function headers(accessToken: string): Record<string, string> {
  const key = supabaseAnonKey();
  const record: Record<string, string> = {
    apikey: key ?? "",
    Authorization: `Bearer ${accessToken}`,
  };
  if (!key) {
    delete record.apikey;
  }
  return record;
}

export function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function isConcurrentRefreshConflict(errorCode: string): boolean {
  return errorCode === "refresh_token_already_used";
}

export interface SupabaseAuthError {
  error: string;
  status?: number;
  transient?: boolean;
}

/**
 * Verifies a Supabase access JWT by calling Supabase's /auth/v1/user.
 * Returns the user record on success, or an error object indicating whether
 * the failure was transient (network/5xx/429) vs definitive (401/403).
 * The raw token is never logged or returned to the browser.
 */
export async function verifySupabaseUser(
  accessToken: string,
): Promise<{ user: SupabaseUser } | SupabaseAuthError> {
  const endpoint = authUserEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured", transient: true };
  }
  try {
    const response = await fetch(endpoint, {
      method: "GET",
      headers: headers(accessToken),
      cache: "no-store",
    });
    if (!response.ok) {
      return {
        error: `supabase_user_verification_failed:${response.status}`,
        status: response.status,
        transient: isTransientStatus(response.status),
      };
    }
    const user = (await response.json()) as SupabaseUser;
    if (!user || !user.id) {
      return { error: "supabase_user_verification_failed:no_user" };
    }
    return { user };
  } catch (error) {
    return {
      error: `supabase_user_verification_failed:${error instanceof Error ? error.message : String(error)}`,
      transient: true,
    };
  }
}

/**
 * Refreshes a Supabase Auth session using the stored refresh token via
 * POST /auth/v1/token?grant_type=refresh_token.
 * Distinguishes transient errors (network/5xx/429) from revoked/invalid tokens
 * so transient outages never force a sign-out.
 */
export async function refreshSupabaseSession(
  refreshToken: string,
): Promise<
  | { session: SupabaseSessionTokens; user?: SupabaseAuthUserSummary }
  | SupabaseAuthError
> {
  const endpoint = tokenEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured", transient: true };
  }
  if (!refreshToken) {
    return { error: "missing_refresh_token", transient: false };
  }
  try {
    const response = await fetch(`${endpoint}?grant_type=refresh_token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseAnonKey() ?? "",
      },
      body: JSON.stringify({ refresh_token: refreshToken }),
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      user?: { id?: string; email?: string | null };
      error?: string;
      error_code?: string;
      error_description?: string;
      msg?: string;
    };
    const accessToken = payload.access_token;
    const expiresInRaw = payload.expires_in;
    if (!response.ok || !accessToken) {
      const errorCode =
        payload.error_code ??
        payload.error ??
        payload.msg ??
        payload.error_description ??
        `supabase_refresh_failed:${response.status}`;
      return {
        error: errorCode,
        status: response.status,
        transient:
          isTransientStatus(response.status) ||
          isConcurrentRefreshConflict(errorCode),
      };
    }
    const user =
      payload.user && typeof payload.user.id === "string" && payload.user.id
        ? {
            id: payload.user.id,
            email:
              typeof payload.user.email === "string" ? payload.user.email : null,
          }
        : undefined;
    return {
      session: {
        accessToken,
        refreshToken:
          typeof payload.refresh_token === "string" &&
          payload.refresh_token.length > 0
            ? payload.refresh_token
            : refreshToken,
        expiresIn:
          typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw)
            ? expiresInRaw
            : 3600,
      },
      ...(user ? { user } : {}),
    };
  } catch (error) {
    return {
      error: `supabase_refresh_failed:${error instanceof Error ? error.message : String(error)}`,
      transient: true,
    };
  }
}

export interface SupabaseSessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface SupabaseAuthUserSummary {
  id: string;
  email: string | null;
}

/**
 * Signs in with email + password via Supabase's password grant endpoint.
 * Returns session tokens on success; the caller is responsible for storing
 * them in an HttpOnly cookie (never exposed to browser JavaScript).
 */
export async function signInWithPassword(
  email: string,
  password: string,
): Promise<
  | { session: SupabaseSessionTokens; user?: SupabaseAuthUserSummary }
  | { error: string }
> {
  const endpoint = tokenEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured" };
  }
  try {
    const response = await fetch(`${endpoint}?grant_type=password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseAnonKey() ?? "",
      },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
    const payload = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      user?: { id?: string; email?: string | null };
      error?: string;
      error_code?: string;
      error_description?: string;
      msg?: string;
    };
    const accessToken = payload.access_token;
    const expiresInRaw = payload.expires_in;
    if (!accessToken) {
      return {
        error:
          payload.error_code ??
          payload.error ??
          payload.msg ??
          `supabase_sign_in_failed:${response.status}`,
      };
    }
    const user =
      payload.user && typeof payload.user.id === "string" && payload.user.id
        ? {
            id: payload.user.id,
            email:
              typeof payload.user.email === "string" ? payload.user.email : null,
          }
        : undefined;
    return {
      session: {
        accessToken,
        refreshToken: payload.refresh_token ?? "",
        expiresIn:
          typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw)
            ? expiresInRaw
            : 3600,
      },
      ...(user ? { user } : {}),
    };
  } catch (error) {
    return {
      error: `supabase_sign_in_failed:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Registers a new user via Supabase Auth's public /auth/v1/signup endpoint.
 * Stores displayName in user metadata (`display_name` and `full_name`).
 *
 * When email confirmation is disabled, Supabase returns an active session
 * (`access_token`); when confirmation is enabled, `session` is `null` and
 * the caller should prompt the user to confirm their email address.
 * Never exposes raw tokens to browser JavaScript.
 */
export async function signUpWithPassword({
  email,
  password,
  displayName,
}: {
  email: string;
  password: string;
  displayName: string;
}): Promise<
  | { session: SupabaseSessionTokens | null; user?: SupabaseAuthUserSummary }
  | { error: string }
> {
  const endpoint = signupEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured" };
  }
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseAnonKey() ?? "",
      },
      body: JSON.stringify({
        email,
        password,
        data: {
          display_name: displayName,
          full_name: displayName,
        },
      }),
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      id?: string;
      email?: string | null;
      user?: { id?: string; email?: string | null } | null;
      session?: {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      } | null;
      error?: string;
      error_code?: string;
      error_description?: string;
      msg?: string;
    };

    if (!response.ok) {
      return {
        error:
          payload.error_code ??
          payload.error ??
          payload.msg ??
          payload.error_description ??
          `supabase_sign_up_failed:${response.status}`,
      };
    }

    const sessionSource = payload.session ?? payload;
    const accessToken =
      typeof sessionSource?.access_token === "string" &&
      sessionSource.access_token.length > 0
        ? sessionSource.access_token
        : null;
    const expiresInRaw = sessionSource?.expires_in;

    const rawUser = payload.user ?? (payload.id ? payload : null);
    const user =
      rawUser && typeof rawUser.id === "string" && rawUser.id
        ? {
            id: rawUser.id,
            email: typeof rawUser.email === "string" ? rawUser.email : null,
          }
        : undefined;

    if (!accessToken) {
      return {
        session: null,
        ...(user ? { user } : {}),
      };
    }

    return {
      session: {
        accessToken,
        refreshToken:
          typeof sessionSource?.refresh_token === "string"
            ? sessionSource.refresh_token
            : "",
        expiresIn:
          typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw)
            ? expiresInRaw
            : 3600,
      },
      ...(user ? { user } : {}),
    };
  } catch (error) {
    return {
      error: `supabase_sign_up_failed:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Builds the Supabase Auth OAuth authorize URL for Google sign-in with PKCE.
 * Returns null if Supabase is not configured.
 */
export function buildGoogleOAuthUrl({
  redirectTo,
  codeChallenge,
}: {
  redirectTo: string;
  codeChallenge: string;
}): string | null {
  const endpoint = oauthAuthorizeEndpoint();
  if (!endpoint) {
    return null;
  }
  const url = new URL(endpoint);
  url.searchParams.set("provider", "google");
  url.searchParams.set("redirect_to", redirectTo);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "s256");
  return url.toString();
}

/**
 * Exchanges a Supabase OAuth PKCE authorization code and verifier for a
 * session via POST /auth/v1/token?grant_type=pkce.
 * Never exposes raw tokens to browser JavaScript.
 */
export async function exchangeOAuthCode({
  authCode,
  codeVerifier,
}: {
  authCode: string;
  codeVerifier: string;
}): Promise<
  | { session: SupabaseSessionTokens; user?: SupabaseAuthUserSummary }
  | { error: string }
> {
  const endpoint = tokenEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured" };
  }
  try {
    const response = await fetch(`${endpoint}?grant_type=pkce`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: supabaseAnonKey() ?? "",
      },
      body: JSON.stringify({
        auth_code: authCode,
        code_verifier: codeVerifier,
      }),
      cache: "no-store",
    });
    const payload = (await response.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      user?: { id?: string; email?: string | null };
      error?: string;
      error_code?: string;
      error_description?: string;
      msg?: string;
    };
    const accessToken = payload.access_token;
    const expiresInRaw = payload.expires_in;
    if (!response.ok || !accessToken) {
      return {
        error:
          payload.error_code ??
          payload.error ??
          payload.msg ??
          payload.error_description ??
          `supabase_oauth_exchange_failed:${response.status}`,
      };
    }
    const user =
      payload.user && typeof payload.user.id === "string" && payload.user.id
        ? {
            id: payload.user.id,
            email:
              typeof payload.user.email === "string" ? payload.user.email : null,
          }
        : undefined;
    return {
      session: {
        accessToken,
        refreshToken: payload.refresh_token ?? "",
        expiresIn:
          typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw)
            ? expiresInRaw
            : 3600,
      },
      ...(user ? { user } : {}),
    };
  } catch (error) {
    return {
      error: `supabase_oauth_exchange_failed:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Signs out the Supabase session for the given access token (best effort).
 */
export async function signOutSupabase(accessToken: string): Promise<void> {
  const endpoint = logoutEndpoint();
  if (!endpoint) {
    return;
  }
  try {
    await fetch(endpoint, {
      method: "POST",
      headers: headers(accessToken),
      cache: "no-store",
    });
  } catch {
    // Best effort; the local cookie is cleared regardless.
  }
}

/**
 * Reads the authenticated user's profile (platform_role, display_name, status)
 * via Supabase PostgREST. RLS ensures only the requesting user's own row is
 * readable; the userId is derived from the verified token, never from the
 * browser, so there is no IDOR surface.
 */
export async function getProfile({
  accessToken,
  userId,
}: {
  accessToken: string;
  userId: string;
}): Promise<SupabaseProfile | { error: string }> {
  const endpoint = profilesEndpoint();
  if (!endpoint) {
    return { error: "supabase_not_configured" };
  }
  try {
    const response = await fetch(
      `${endpoint}?select=platform_role,display_name,status&id=eq.${encodeURIComponent(userId)}`,
      {
        method: "GET",
        headers: headers(accessToken),
        cache: "no-store",
      },
    );
    if (!response.ok) {
      return { error: `supabase_profile_failed:${response.status}` };
    }
    const payload = (await response.json()) as unknown;
    const rowValue = Array.isArray(payload) ? payload[0] : undefined;
    if (!rowValue || typeof rowValue !== "object") {
      return { error: "supabase_profile_failed:no_row" };
    }
    const row = rowValue as SupabaseProfileRow;
    const status =
      row.status === "active" ||
      row.status === "suspended" ||
      row.status === "banned"
        ? row.status
        : undefined;
    const rawDisplayName =
      typeof row.display_name === "string" ? row.display_name : undefined;
    const trimmedDisplayName = rawDisplayName?.trim() ?? "";
    const hasValidDisplayName =
      trimmedDisplayName.length >= 1 && trimmedDisplayName.length <= 50;
    // Fail closed to non-admin unless every required profile field is present
    // and valid: platform_role=platform_admin, status=active, display_name valid.
    const platformRole =
      row.platform_role === "platform_admin" &&
      row.status === "active" &&
      hasValidDisplayName
        ? "platform_admin"
        : "user";
    return {
      platformRole,
      displayName: hasValidDisplayName ? rawDisplayName : undefined,
      status,
    };
  } catch (error) {
    return {
      error: `supabase_profile_failed:${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
