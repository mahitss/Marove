export interface ValidationResultOk {
  ok: true;
}
export interface ValidationResultErr {
  error:
    | "reason_required"
    | "reason_too_long"
    | "invalid_room_code"
    | "invalid_user_id";
}
export type ValidationResult<T> =
  | ({ ok: true } & T)
  | ValidationResultErr;

/**
 * Validates a moderation reason. Required, non-empty, and bounded so audit-log
 * metadata stays small and denial-of-service via huge payloads is prevented.
 */
export function validateModerationReason(
  reason: unknown,
): { ok: true; reason: string } | { error: "reason_required" | "reason_too_long" } {
  const value = typeof reason === "string" ? reason.trim() : "";
  if (!value) {
    return { error: "reason_required" };
  }
  if (value.length > 1000) {
    return { error: "reason_too_long" };
  }
  return { ok: true, reason: value };
}

/**
 * Validates a room code against the same contract as the sync server:
 * 1–64 characters, letters/digits/hyphens/underscores, starting alphanumeric.
 * Canonicalized to uppercase.
 */
export function validateRoomCode(
  code: unknown,
): { ok: true; code: string } | { error: "invalid_room_code" } {
  const value = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (!value || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value)) {
    return { error: "invalid_room_code" };
  }
  return { ok: true, code: value };
}

/**
 * Validates a target user ID. Must be a non-empty string (further format
 * constraints, e.g. UUID, are enforced by the Go server).
 */
export function validateUserId(
  id: unknown,
): { ok: true; id: string } | { error: "invalid_user_id" } {
  const value = typeof id === "string" ? id.trim() : "";
  if (!value) {
    return { error: "invalid_user_id" };
  }
  return { ok: true, id: value };
}
