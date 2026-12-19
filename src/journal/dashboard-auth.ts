// Sign-in for the dashboard. It reuses the GitHub OAuth app you already made for the MCP server:
// it returns to the same /callback URL the app already has registered, so nothing changes on GitHub.
// Dashboard sign-ins are told apart from the MCP flow by a "tj_" prefix on the OAuth state; any other
// /callback request falls through to the original handler. Only ALLOWED_GITHUB_LOGIN gets a session.

import type { Env } from "../env";
import { allowedLogin, publicOrigin } from "../env";
import { createSessionValue, currentUser, readCookie, sessionCookie, sessionSecret, SESSION_COOKIE } from "./session";

const STATE_TTL_S = 600;
const STATE_COOKIE = "__Host-tj_state";
const CSRF_COOKIE = "__Host-tj_csrf";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const randomId = () => {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const shortCookie = (name: string, value: string, maxAge = STATE_TTL_S) => `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function page(title: string, body: string, status = 200, headers: HeadersInit = {}): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{margin:0;background:#f7f3ea;color:#24221f;font:16px/1.55 ui-sans-serif,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
main{max-width:420px;width:100%;border-top:1px solid #d9d2c3;padding-top:28px}
h1{font:500 1.9rem/1.2 ui-serif,Georgia,serif;margin:0 0 6px;letter-spacing:-.01em}.sub{color:#6b665d;margin:0 0 28px}
button{font:inherit;background:#4d5a3a;color:#fbf8f1;border:0;border-radius:6px;padding:11px 18px;cursor:pointer}
button:focus-visible{outline:2px solid #24221f;outline-offset:2px}p{color:#4a463f}
</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'", ...SECURITY_HEADERS, ...headers },
  });
}

async function loginPage(request: Request, env: Env): Promise<Response> {
  if (await currentUser(request, env)) return Response.redirect(new URL("/app/", request.url).href, 302);
  if (!allowedLogin(env) || !sessionSecret(env)) {
    return page(
      "Not set up",
      `<h1>Training Journal</h1><p>Sign-in is switched off until the <code>ALLOWED_GITHUB_LOGIN</code> and <code>SESSION_SECRET</code> secrets are set (the secret needs at least 32 characters).</p>`,
      503,
    );
  }
  const csrf = randomId();
  return page(
    "Sign in",
    `<h1>Lawrence / Training Journal</h1><p class="sub">Private. Sign in with the GitHub account that owns this server.</p>
     <form method="post" action="/login"><input type="hidden" name="csrf" value="${esc(csrf)}"><button type="submit">Sign in with GitHub</button></form>`,
    200,
    { "Set-Cookie": shortCookie(CSRF_COOKIE, csrf) },
  );
}

const DASH_STATE_PREFIX = "tj_";
/** Same expression the MCP sign-in uses (src/auth.ts), so both send GitHub the registered callback URL. */
const callbackUrl = (request: Request) => new URL("/callback", request.url).href;

async function startLogin(request: Request, env: Env): Promise<Response> {
  if (!allowedLogin(env) || !sessionSecret(env)) return page("Not set up", "<p>Sign-in is switched off.</p>", 503);
  const form = await request.formData();
  const csrf = String(form.get("csrf") ?? "");
  if (!csrf || csrf !== readCookie(request, CSRF_COOKIE)) return page("Expired", '<p>That page expired. <a href="/login">Try again</a>.</p>', 400);
  const state = `${DASH_STATE_PREFIX}${randomId()}`;
  await env.OAUTH_KV.put(`dash:${state}`, "1", { expirationTtl: STATE_TTL_S });
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  gh.searchParams.set("redirect_uri", callbackUrl(request));
  gh.searchParams.set("scope", "read:user");
  gh.searchParams.set("state", state);
  gh.searchParams.set("allow_signup", "false");
  const headers = new Headers({ Location: gh.href, ...SECURITY_HEADERS });
  headers.append("Set-Cookie", shortCookie(STATE_COOKIE, state));
  headers.append("Set-Cookie", shortCookie(CSRF_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

async function finishLogin(request: Request, env: Env): Promise<Response> {
  const secret = sessionSecret(env);
  const allowed = allowedLogin(env);
  if (!secret || !allowed) return page("Not set up", "<p>Sign-in is switched off.</p>", 503);
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  if (!state || state !== readCookie(request, STATE_COOKIE)) return page("Sign-in failed", '<p><a href="/login">Start again</a>.</p>', 400);
  const stored = await env.OAUTH_KV.get(`dash:${state}`);
  await env.OAUTH_KV.delete(`dash:${state}`);
  if (!stored || !code) return page("Sign-in failed", '<p>The request expired. <a href="/login">Start again</a>.</p>', 400);

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callbackUrl(request),
    }),
  });
  const tokenJson = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
  if (!tokenJson.access_token) return page("Sign-in failed", "<p>GitHub didn't return a token.</p>", 502);
  const userRes = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}`, Accept: "application/vnd.github+json", "User-Agent": "garmin-mcp" },
  });
  const user = (await userRes.json().catch(() => ({}))) as { login?: string };
  if (!user.login || user.login.toLowerCase() !== allowed) return page("Not allowed", "<p>This journal only accepts its owner's GitHub account.</p>", 403);

  const headers = new Headers({ Location: "/app/", ...SECURITY_HEADERS });
  headers.append("Set-Cookie", sessionCookie(await createSessionValue(secret, user.login)));
  headers.append("Set-Cookie", shortCookie(STATE_COOKIE, "", 0));
  return new Response(null, { status: 302, headers });
}

function logout(request: Request, env: Env): Response {
  if (request.headers.get("Origin") !== publicOrigin(request, env)) return new Response("Forbidden", { status: 403 });
  const headers = new Headers({ Location: "/login", ...SECURITY_HEADERS });
  headers.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`);
  return new Response(null, { status: 303, headers });
}

/** Handles /login, /logout and dashboard returns to /callback; returns null for anything else. */
export async function handleDashboardAuth(request: Request, env: Env): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  try {
    if (pathname === "/login" && request.method === "GET") return await loginPage(request, env);
    if (pathname === "/login" && request.method === "POST") return await startLogin(request, env);
    if (pathname === "/callback" && request.method === "GET" && (new URL(request.url).searchParams.get("state") ?? "").startsWith(DASH_STATE_PREFIX))
      return await finishLogin(request, env);
    if (pathname === "/logout" && request.method === "POST") return logout(request, env);
  } catch (err) {
    console.error("dashboard auth error", err);
    return page("Something went wrong", '<p><a href="/login">Start again</a>.</p>', 400);
  }
  return null;
}
