import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

const maxSize = 32768;
const ttl = 300_000;
type Key = JsonWebKey & { kid?: string };

// Only the configured branch can supply keys. Cache one bounded key set,
// including misses, so an arbitrary kid cannot cause a request per attempt.
let cached: { url: string; until: number; keys: Promise<Key[]> } | undefined;
async function publicKeys(url: string) {
  if (!cached || cached.url !== url || cached.until <= Date.now()) {
    const keys = fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2500) })
      .then(async response => {
        if (!response.ok) return [];
        const set = await response.json();
        return Array.isArray(set.keys) ? set.keys as Key[] : [];
      }).catch(() => []);
    cached = { url, until: Date.now() + 60_000, keys };
  }
  return cached.keys;
}

export async function beforeCreate(request: Request, baseUrl: string, pending: (email: string) => Promise<boolean>) {
  const reply = (allowed: boolean, status = 200) => Response.json(allowed ? { allowed } : {
    allowed, error_code: "PRIVATE_SIGNUP", error_message: "현재 초대받은 분만 가입할 수 있어요.",
  }, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    const header = (suffix: string) => request.headers.get("neon-better-auth-" + suffix);
    const ts = header("timestamp") ?? "";
    const kid = header("signature-kid");
    const parts = (header("signature") ?? "").split(".");
    if (!kid || kid.length > 256 || parts.length !== 3 || parts[1] !== "" ||
        !/^\d{13}$/.test(ts) || Math.abs(Date.now() - Number(ts)) > ttl ||
        !request.body || Number(request.headers.get("content-length")) > maxSize) return reply(false, 401);
    const meta = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    if (meta.alg !== "EdDSA" || (meta.kid !== undefined && meta.kid !== kid) || meta.crit || meta.b64 === false) return reply(false, 401);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.length;
      if (length > maxSize) { await reader.cancel(); return reply(false, 413); }
      chunks.push(chunk.value);
    }
    const raw = Buffer.concat(chunks);
    const endpoint = new URL(baseUrl.replace(/\/$/, "") + "/.well-known/jwks.json");
    if (endpoint.protocol !== "https:" || endpoint.search || endpoint.hash) return reply(false, 401);
    const key = (await publicKeys(endpoint.href)).find(k => k.kid === kid && k.kty === "OKP" && k.crv === "Ed25519");
    const input = parts[0] + "." + Buffer.from(ts + "." + raw.toString("base64url")).toString("base64url");
    if (!key || !verify(null, Buffer.from(input), createPublicKey({ format: "jwk", key }),
      Buffer.from(parts[2], "base64url"))) return reply(false, 401);
    const event = JSON.parse(raw.toString("utf8"));
    // This is only a preflight. A credential registration may not yet
    // have verified the address. Never consume a grant here.
    return reply(event.event_type === "user.before_create" &&
      typeof event.user?.email === "string" && await pending(event.user.email));
  } catch {
    return reply(false, 403);
  }
}
