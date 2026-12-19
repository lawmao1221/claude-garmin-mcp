// Dashboard sign-in session: a signed, HttpOnly cookie holding your GitHub login and an expiry.
// Signed with HMAC-SHA-256 using the SESSION_SECRET Worker secret. Without that secret nobody can
// sign in (fail closed).

import type { Env } from "../env";
import { allowedLogin } from "../env";

export const SESSION_COOKIE = "__Host-tj_session";
export const SESSION_TTL_S = 7 * 24 * 3600;

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export function sessionSecret(env: Env): string | null {
  const s = env.SESSION_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

export async function createSessionValue(secret: string, login: string, nowMs = Date.now()): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ l: login.toLowerCase(), e: Math.floor(nowMs / 1000) + SESSION_TTL_S })));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(payload)));
  return `${payload}.${b64url(sig)}`;
}

export async function verifySessionValue(secret: string, value: string, nowMs = Date.now()): Promise<string | null> {
  const [payload, sig] = value.split(".");
  if (!payload || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(payload));
  } catch {
    return null;
  }
  if (!ok) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as { l?: string; e?: number };
    if (typeof data.l !== "string" || typeof data.e !== "number" || data.e * 1000 < nowMs) return null;
    return data.l;
  } catch {
    return null;
  }
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return undefined;
}

/** The signed-in GitHub login, if the cookie is valid AND it is still the allowed account. */
export async function currentUser(request: Request, env: Env): Promise<string | null> {
  const secret = sessionSecret(env);
  const allowed = allowedLogin(env);
  const value = readCookie(request, SESSION_COOKIE);
  if (!secret || !allowed || !value) return null;
  const login = await verifySessionValue(secret, value);
  return login && login === allowed ? login : null;
}

export const sessionCookie = (value: string, maxAge = SESSION_TTL_S) =>
  `${SESSION_COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
