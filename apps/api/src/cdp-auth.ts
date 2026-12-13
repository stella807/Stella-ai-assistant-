import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * Signing in to Coinbase's x402 facilitator (CDP). Payments it settles are listed in Circle/Coinbase's x402 Bazaar,
 * the catalog automated buyers scan. CDP asks for a short-lived JWT per request, signed with the API key and bound
 * to one method and path (the "uris" claim), in the format of Coinbase's own SDK (@coinbase/cdp-sdk generateJwt).
 * Written with Node's own crypto, so no package is trusted with the secret, which is used only to sign and never sent.
 *
 * Two key types are issued: Ed25519 (64 bytes, base64: seed then public key) and EC P-256 (PEM).
 */

export const CDP_FACILITATOR = "https://api.cdp.coinbase.com/platform/v2/x402";
const HOST = "api.cdp.coinbase.com";
const ROUTE = "/platform/v2/x402";
const LIFETIME_S = 120;

const b64 = (data: string | Buffer) => Buffer.from(data).toString("base64url");

function readKey(secret: string): { alg: "EdDSA" | "ES256"; key: KeyObject } {
  const s = secret.trim().replace(/\\n/g, "\n");
  try {
    if (s.includes("BEGIN")) return { alg: "ES256", key: createPrivateKey(s) };
    const raw = Buffer.from(s, "base64");
    if (raw.length === 64) {
      return { alg: "EdDSA", key: createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64(raw.subarray(0, 32)), x: b64(raw.subarray(32)) }, format: "jwk" }) };
    }
  } catch { /* fall through: the message below never includes the secret */ }
  throw new Error("The CDP secret could not be read: expected the base64 Ed25519 key or the PEM EC key Coinbase issued.");
}

/** One token for one request ("POST /verify"), valid two minutes. */
export function cdpToken(keyId: string, secret: string, method: string, path: string, now: Date): string {
  const { alg, key } = readKey(secret);
  const t = Math.floor(now.getTime() / 1000);
  const head = b64(JSON.stringify({ alg, kid: keyId, typ: "JWT", nonce: randomBytes(16).toString("hex") }));
  const body = b64(JSON.stringify({ sub: keyId, iss: "cdp", uris: [`${method} ${HOST}${path}`], iat: t, nbf: t, exp: t + LIFETIME_S }));
  const data = Buffer.from(`${head}.${body}`);
  const sig = alg === "EdDSA" ? sign(null, data, key) : sign("sha256", data, { key, dsaEncoding: "ieee-p1363" });
  return `${head}.${body}.${b64(sig)}`;
}

/** Headers for the facilitator client. Each token is bound to its own path, so verify, settle and supported each get one. */
export function cdpAuthHeaders(keyId: string, secret: string) {
  readKey(secret); // fail at start-up, not on a buyer's payment
  const correlation = "sdk_version=1.29.0,sdk_language=typescript,source=x402,source_version=2.1.0";
  const h = (method: string, path: string, now: Date) => ({ Authorization: `Bearer ${cdpToken(keyId, secret, method, `${ROUTE}${path}`, now)}`, "Correlation-Context": correlation });
  return (now: Date = new Date()) => ({ verify: h("POST", "/verify", now), settle: h("POST", "/settle", now), supported: h("GET", "/supported", now) });
}
