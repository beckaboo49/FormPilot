export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    try {
      const digest = await crypto.subtle.digest("SHA-256", bytes.slice(0));
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
      );
    } catch {
      // Use the local fingerprint below when Web Crypto is not available.
    }
  }
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  const view = new Uint8Array(bytes);
  for (let index = 0; index < view.length; index += 1) {
    first = Math.imul(first ^ view[index], 0x01000193) >>> 0;
    second = Math.imul(second + view[index] + index, 0x85ebca6b) >>> 0;
  }
  return `local-${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}
