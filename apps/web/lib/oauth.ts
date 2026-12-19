import { createHash, randomBytes } from "node:crypto";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

/**
 * Generates an RFC 7636 PKCE verifier/challenge pair using SHA-256 (S256).
 * Server-only helper for OAuth initiation in the Next.js BFF.
 */
export function createPkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  return { codeVerifier, codeChallenge };
}

/**
 * Restricts post-auth redirect targets to safe same-origin relative paths.
 * Rejects protocol-relative URLs, backslashes, and control characters.
 */
export function sanitizeNextPath(raw: string | null | undefined): string {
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
