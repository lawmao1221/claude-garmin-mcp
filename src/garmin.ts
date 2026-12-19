import type { Env } from "./env";

// Garmin Connect Personal API (official, read-only).
// Reference: https://github.com/garmin/connect-personal-api-python
const BASE_URL = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const TOKEN_CACHE_KEY = "garmin:bearer";
const REFRESH_WINDOW_S = 60 * 60; // refresh when less than an hour is left, like Garmin's client

export class GarminError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function jwtExpiry(token: string): number {
  const part = token.split(".")[1];
  if (!part) throw new GarminError(502, "Garmin token endpoint did not return a JWT");
  const json = atob(part.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (part.length % 4)) % 4));
  const exp = Number(JSON.parse(json).exp);
  if (!Number.isFinite(exp)) throw new GarminError(502, "Garmin token has no exp claim");
  return exp;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function bearerToken(env: Env, forceRefresh = false): Promise<string> {
  if (!env.GARMIN_API_KEY) throw new GarminError(500, "GARMIN_API_KEY secret is not set");
  // The cache entry is tied to the key, so rotating the key invalidates it.
  const fingerprint = await sha256(env.GARMIN_API_KEY);
  const now = Date.now() / 1000;

  if (!forceRefresh) {
    const cached = await env.OAUTH_KV.get<{ token: string; exp: number; fp: string }>(TOKEN_CACHE_KEY, "json");
    if (cached && cached.fp === fingerprint && cached.exp - now > REFRESH_WINDOW_S) return cached.token;
  }

  const res = await fetch(BASE_URL + TOKEN_PATH, {
    method: "POST",
    headers: { Accept: "*/*", Authorization: `ApiKey ${env.GARMIN_API_KEY}` },
  });
  if (!res.ok) {
    throw new GarminError(res.status, `Garmin token exchange failed (${res.status}). Check that the API key is valid and not expired.`);
  }
  const token = (await res.text()).trim();
  const exp = jwtExpiry(token);
  const ttl = Math.max(60, Math.floor(exp - now));
  await env.OAUTH_KV.put(TOKEN_CACHE_KEY, JSON.stringify({ token, exp, fp: fingerprint }), { expirationTtl: ttl });
  return token;
}

export type Query = Record<string, string | number | undefined>;

/** Caps how many Garmin requests one run may make (the Free plan allows 50 subrequests per run). */
export class RequestBudget {
  used = 0;
  constructor(public readonly max: number) {}
  take(): void {
    if (this.used >= this.max) throw new BudgetExhausted();
    this.used++;
  }
  get left(): number {
    return this.max - this.used;
  }
}
export class BudgetExhausted extends Error {
  constructor() {
    super("Request budget for this run is used up; the next run continues.");
  }
}

export interface GetOptions {
  budget?: RequestBudget;
  /** Total attempts for 429 / 5xx / network errors. Default 1 (MCP calls fail fast); the sync uses 3. */
  attempts?: number;
  /** Injected for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const MAX_WAIT_MS = 10_000;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How long to wait before the next attempt: Retry-After if Garmin sends it, else 1 s, 2 s, 4 s. */
export function retryDelayMs(res: Response | null, attempt: number): number {
  const header = res?.headers.get("Retry-After");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.min(MAX_WAIT_MS, Math.max(0, seconds * 1000));
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.min(MAX_WAIT_MS, Math.max(0, at - Date.now()));
  }
  return Math.min(MAX_WAIT_MS, 1000 * 2 ** attempt);
}

/** GET a Personal API path and return parsed JSON (null for an empty body). */
export async function garminGet(env: Env, path: string, query: Query = {}, opts: GetOptions = {}): Promise<unknown> {
  const url = new URL(BASE_URL + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  const attempts = Math.max(1, opts.attempts ?? 1);
  const sleep = opts.sleep ?? defaultSleep;

  let token = await bearerToken(env);
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    opts.budget?.take();
    let res: Response | null = null;
    try {
      res = await fetch(url, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
    } catch (err) {
      if (attempt + 1 >= attempts) throw new GarminError(503, `Network error calling Garmin for ${url.pathname}: ${(err as Error).message}`);
      await sleep(retryDelayMs(null, attempt));
      continue;
    }
    if (res.status === 401 && !refreshed) {
      // Token revoked or expired early: get a fresh one and retry once (doesn't count as an attempt).
      refreshed = true;
      token = await bearerToken(env, true);
      attempt--;
      continue;
    }
    if (RETRYABLE.has(res.status) && attempt + 1 < attempts) {
      await sleep(retryDelayMs(res, attempt));
      continue;
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      throw new GarminError(res.status, `Garmin API ${res.status} for ${url.pathname}: ${body}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}
