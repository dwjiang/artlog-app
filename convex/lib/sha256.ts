/** SHA-256 as lowercase hex, the form stored for files, sign-in secrets and museum identities. Text hashes as UTF-8. */
export async function sha256Hex(input: string | BufferSource): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
