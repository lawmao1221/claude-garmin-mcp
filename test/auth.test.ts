import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import { ensureSchema } from "../src/journal/schema";
import { createSessionValue, SESSION_COOKIE } from "../src/journal/session";

const E = env as unknown as Env;
const ORIGIN = "https://example.com";
const SECRET = "test-session-secret-that-is-at-least-32-chars";

const cookieFor = async (login: string, secret = SECRET, now = Date.now()) => `${SESSION_COOKIE}=${await createSessionValue(secret, login, now)}`;

beforeEach(async () => {
  await ensureSchema(E.DB);
});

describe("unauthorised access is refused", () => {
  it("API without a session -> 401, and returns no data", async () => {
    const res = await SELF.fetch(`${ORIGIN}/api/today`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Sign in first" });
  });

  it("forged, wrong-key, expired and wrong-account cookies -> 401", async () => {
    const forged = `${SESSION_COOKIE}=eyJsIjoidGVzdC1vd25lciIsImUiOjk5OTk5OTk5OTl9.AAAA`;
    const wrongKey = await cookieFor("test-owner", "another-secret-that-is-also-32-chars-long");
    const expired = await cookieFor("test-owner", SECRET, Date.now() - 8 * 24 * 3600_000);
    const otherUser = await cookieFor("someone-else");
    for (const cookie of [forged, wrongKey, expired, otherUser]) {
      const res = await SELF.fetch(`${ORIGIN}/api/system`, { headers: { Cookie: cookie } });
      expect(res.status, cookie).toBe(401);
    }
  });

  it("export is behind sign-in too", async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/export?format=json`)).status).toBe(401);
  });

  it("dashboard page redirects to sign-in", async () => {
    const res = await SELF.fetch(`${ORIGIN}/app/`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`${ORIGIN}/login`);
  });

  it("writes need the dashboard's own Origin", async () => {
    const cookie = await cookieFor("test-owner");
    const body = JSON.stringify({ fatigue: 3 });
    const none = await SELF.fetch(`${ORIGIN}/api/checkin`, { method: "PUT", headers: { Cookie: cookie, "Content-Type": "application/json" }, body });
    expect(none.status).toBe(403);
    const evil = await SELF.fetch(`${ORIGIN}/api/checkin`, { method: "PUT", headers: { Cookie: cookie, "Content-Type": "application/json", Origin: "https://evil.example" }, body });
    expect(evil.status).toBe(403);
  });

  it("the existing MCP endpoint still requires its OAuth token", async () => {
    const res = await SELF.fetch(`${ORIGIN}/mcp`, { method: "POST" });
    expect(res.status).toBe(401);
  });
});

describe("signed-in owner", () => {
  it("reads data and saves a check-in", async () => {
    const cookie = await cookieFor("test-owner");
    const today = await SELF.fetch(`${ORIGIN}/api/today`, { headers: { Cookie: cookie } });
    expect(today.status).toBe(200);
    expect(today.headers.get("Cache-Control")).toBe("no-store");
    const put = await SELF.fetch(`${ORIGIN}/api/checkin`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ local_date: "2026-12-19", fatigue: 2, soreness: 3, pain: 1, pain_location: "left shin" }),
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ local_date: "2026-12-19", fatigue: 2, pain: 1 });
    // Saving again for the same day updates it rather than adding a second check-in.
    await SELF.fetch(`${ORIGIN}/api/checkin`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ local_date: "2026-12-19", fatigue: 4 }),
    });
    const n = await E.DB.prepare("SELECT COUNT(*) n, MAX(fatigue) f FROM checkin WHERE local_date = '2026-12-19'").first();
    expect(n).toEqual({ n: 1, f: 4 });
  });

  it("rejects out-of-range input", async () => {
    const cookie = await cookieFor("test-owner");
    const res = await SELF.fetch(`${ORIGIN}/api/checkin`, {
      method: "PUT",
      headers: { Cookie: cookie, "Content-Type": "application/json", Origin: ORIGIN },
      body: JSON.stringify({ fatigue: 9 }),
    });
    expect(res.status).toBe(400);
  });
});

describe("dashboard sign-in shares the registered /callback URL", () => {
  it("sends GitHub the same /callback URL as the MCP sign-in, with a tj_ state", async () => {
    const page = await SELF.fetch(`${ORIGIN}/login`);
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
    const cookie = (page.headers.get("Set-Cookie") ?? "").split(";")[0];
    const res = await SELF.fetch(`${ORIGIN}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: `csrf=${encodeURIComponent(csrf)}`,
    });
    expect(res.status).toBe(302);
    const gh = new URL(res.headers.get("Location") ?? "");
    expect(gh.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/callback`);
    expect(gh.searchParams.get("state")).toMatch(/^tj_/);
  });

  it("a tj_ return without the matching cookie is refused", async () => {
    const res = await SELF.fetch(`${ORIGIN}/callback?code=x&state=tj_forged`, { redirect: "manual" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Sign-in failed");
  });

  it("any other /callback goes to the original MCP sign-in handler", async () => {
    const res = await SELF.fetch(`${ORIGIN}/callback?code=x&state=mcp-state`, { redirect: "manual" });
    expect(await res.text()).not.toContain("Training Journal");
  });
});
