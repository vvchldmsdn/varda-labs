import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { it } from "node:test";
import { beforeCreate } from "../src/lib/auth/signup-webhook.ts";

it("only a fresh Neon before-create signature can check admission, without consuming it", async t => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const base = "https://branch.test/auth";
  const email = "candidate@example.invalid";
  const kid = "fixture";
  const body = JSON.stringify({ event_type: "user.before_create", user: { email } }, null, 2);
  const encode = s => Buffer.from(s).toString("base64url");
  const fetchKeys = t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url, base + "/.well-known/jwks.json");
    return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid }] });
  });
  function request(age = 0, tamper = false, embedded = kid) {
    const header = encode(JSON.stringify({alg:"EdDSA",...(embedded ? {kid:embedded} : {})}));
    const ts = String(Date.now() - age);
    const sig = sign(null, Buffer.from(header + "." + encode(ts + "." + encode(body))), privateKey);
    return new Request("https://app.test/api/signup/before-create", {
      method: "POST", body: tamper ? body + " " : body, headers: {
        "neon-better-auth-signature": header + ".." + sig.toString("base64url"),
        "neon-better-auth-signature-kid": kid, "neon-better-auth-timestamp": ts,
      },
    });
  }
  const pending = t.mock.fn(async e => e === email);
  for (const r of [request(310000), request(-310000), request(0, true), request(0,false,"other")]) {
    assert.equal((await beforeCreate(r, base, pending)).status, 401);
  }
  assert.equal(pending.mock.callCount(), 0);
  assert.deepEqual(await (await beforeCreate(request(), base, pending)).json(), { allowed: true });
  assert.deepEqual(await (await beforeCreate(request(0,false,null), base, pending)).json(), { allowed: true });
  assert.equal((await (await beforeCreate(request(), base, async () => false)).json()).allowed, false);
  assert.equal((await (await beforeCreate(request(), base, async () => {throw Error();})).json()).allowed, false);
  assert.equal(fetchKeys.mock.callCount(), 1);
});
