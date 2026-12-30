import crypto from "node:crypto";

export function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) {
    crypto.timingSafeEqual(aBuf, Buffer.alloc(aBuf.length));
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function verifySignedToken<T extends Record<string, unknown>>(
  token: string | null | undefined,
  secret: string
): T | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const payloadStr = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);

  try {
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(payloadStr)
      .digest();
    const providedSig = Buffer.from(sigStr, "base64url");
    if (expectedSig.length !== providedSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, providedSig)) return null;

    const decoded = JSON.parse(
      Buffer.from(payloadStr, "base64url").toString("utf8")
    ) as T;

    if (typeof decoded.exp === "number" && Date.now() > decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function generateSlug(length = 8): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

export function sanitizeFilename(raw: string): string {
  const base = raw.replace(/[/\\]/g, "_").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!base || base === "." || base === "..") return "file.bin";
  return base.slice(0, 200);
}
