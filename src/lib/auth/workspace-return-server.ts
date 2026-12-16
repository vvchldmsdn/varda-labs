import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { parseWorkspaceReturn, WORKSPACE_RETURN_SECONDS } from "./workspace-return";

const ttl = WORKSPACE_RETURN_SECONDS * 1000;

// Provider callbacks remain fixed. The tab carries only a short-lived sealed
// navigation hint, never a copy of the account identifiers or amounts in plain text.
function workspaceKey() {
  const secret = process.env.NEON_AUTH_COOKIE_SECRET?.trim();
  return secret && secret.length >= 32
    ? Buffer.from(hkdfSync("sha256", secret, "", "cairn:workspace-return:v1", 32))
    : null;
}

export function sealWorkspaceReturn(raw: unknown, now = Date.now()) {
  const target = parseWorkspaceReturn(raw);
  const key = target && workspaceKey();
  if (!target || !key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payload = cipher.update(JSON.stringify({ href: target.href, expiresAt: now + ttl }), "utf8");
  return Buffer.concat([iv, payload, cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

export function openWorkspaceReturn(token: unknown, now = Date.now()) {
  if (typeof token !== "string" || token.length > 24000 || !/^[\w-]+$/.test(token)) return null;
  const key = workspaceKey();
  if (!key) return null;
  try {
    const data = Buffer.from(token, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(-16));
    const payload = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
    const { href, expiresAt } = JSON.parse(payload.toString("utf8"));
    return expiresAt > now && expiresAt <= now + ttl ? parseWorkspaceReturn(href) : null;
  } catch { return null; }
}
