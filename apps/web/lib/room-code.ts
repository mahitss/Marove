export const ROOM_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

// Excludes visually ambiguous characters (0/O, 1/I).
const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function isValidRoomCode(value: string): boolean {
  return ROOM_CODE_PATTERN.test(value);
}

/** Trims whitespace and normalizes user-entered codes to uppercase. */
export function normalizeRoomCode(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * Generates a readable, server-valid room code in the form ABCD-EFGH.
 * The alphabet has 32 characters, so `byte % 32` is unbiased.
 */
export function generateRoomCode(
  randomBytes: (bytes: Uint8Array) => Uint8Array = (bytes) =>
    crypto.getRandomValues(bytes),
): string {
  const bytes = randomBytes(new Uint8Array(8));
  let raw = "";
  for (let index = 0; index < 8; index += 1) {
    raw += ROOM_CODE_ALPHABET[bytes[index] % ROOM_CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}
