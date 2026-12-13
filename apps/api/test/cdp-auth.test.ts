import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { CDP_FACILITATOR, cdpAuthHeaders, cdpToken } from "../src/cdp-auth.ts";
import { x402Config } from "../src/x402-sales.ts";

const NOW = new Date("2026-12-13T12:00:00Z");
const parts = (t: string) => t.split(".").map((p, i) => (i < 2 ? JSON.parse(Buffer.from(p, "base64url").toString()) : p));

function ed25519Secret() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string };
  // Coinbase issues Ed25519 keys as base64 of the 32-byte seed followed by the 32-byte public key.
  return { secret: Buffer.concat([Buffer.from(jwk.d, "base64url"), Buffer.from(jwk.x, "base64url")]).toString("base64"), publicKey: createPublicKey(privateKey) };
}

describe("signing in to Coinbase's x402 facilitator", () => {
  it("signs an Ed25519 token bound to one request, in the claims Coinbase's SDK uses", () => {
    const { secret, publicKey } = ed25519Secret();
    const t = cdpToken("key-id", secret, "POST", "/platform/v2/x402/settle", NOW);
    const [head, body, sig] = parts(t);
    expect(head).toMatchObject({ alg: "EdDSA", kid: "key-id", typ: "JWT" });
    expect(head.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(body).toEqual({ sub: "key-id", iss: "cdp", uris: ["POST api.cdp.coinbase.com/platform/v2/x402/settle"], iat: 1797163200, nbf: 1797163200, exp: 1797163320 });
    const [h, b] = t.split(".");
    expect(verify(null, Buffer.from(`${h}.${b}`), publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("signs an ES256 token from a PEM key, with a raw 64-byte signature", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ format: "pem", type: "sec1" }).toString();
    const t = cdpToken("k", pem, "GET", "/platform/v2/x402/supported", NOW);
    const [head, , sig] = parts(t);
    expect(head.alg).toBe("ES256");
    const [h, b] = t.split(".");
    expect(Buffer.from(sig, "base64url")).toHaveLength(64);
    expect(verify("sha256", Buffer.from(`${h}.${b}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("gives verify, settle and supported each their own token, and never puts the secret in a header", () => {
    const { secret } = ed25519Secret();
    const all = cdpAuthHeaders("k", secret)(NOW);
    expect(parts(all.verify.Authorization.slice(7))[1].uris).toEqual(["POST api.cdp.coinbase.com/platform/v2/x402/verify"]);
    expect(parts(all.supported.Authorization.slice(7))[1].uris).toEqual(["GET api.cdp.coinbase.com/platform/v2/x402/supported"]);
    expect(JSON.stringify(all)).not.toContain(secret);
  });

  it("refuses an unreadable secret at start-up without echoing it", () => {
    expect(() => cdpAuthHeaders("k", "not-a-key-secretvalue")).toThrow(/could not be read/);
    try { cdpAuthHeaders("k", "not-a-key-secretvalue"); } catch (e) { expect(String(e)).not.toContain("secretvalue"); }
  });
});

describe("choosing Coinbase's facilitator", () => {
  const keys = ["X402_ENABLED", "X402_PAY_TO", "X402_NETWORK", "X402_ALLOW_MAINNET", "X402_FACILITATOR", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"];
  afterEach(() => { for (const k of keys) delete process.env[k]; });

  it("uses CDP for real money when named, and refuses it without a key", () => {
    Object.assign(process.env, { X402_ENABLED: "true", X402_PAY_TO: "0x1D228F36B66029537E84965145Bb980B4E40F92E", X402_NETWORK: "eip155:8453", X402_ALLOW_MAINNET: "yes", X402_FACILITATOR: "cdp" });
    expect(x402Config()).toMatchObject({ error: expect.stringMatching(/CDP_API_KEY_ID/) });
    Object.assign(process.env, { CDP_API_KEY_ID: "k", CDP_API_KEY_SECRET: ed25519Secret().secret });
    expect(x402Config()).toMatchObject({ live: true, facilitator: CDP_FACILITATOR, facilitatorName: "Coinbase CDP" });
  });
});
