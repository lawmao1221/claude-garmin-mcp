import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { authHandler } from "./auth";
import type { Env } from "./env";
import { publicOrigin } from "./env";
import { mcpHandler } from "./mcp";
import { handleApi, json } from "./journal/api";
import { handleDashboardAuth, SECURITY_HEADERS } from "./journal/dashboard-auth";
import { currentUser } from "./journal/session";
import { runSync } from "./journal/sync";
import { ensureSchema } from "./journal/schema";

// The provider advertises the Worker's own address in its OAuth metadata. That address is the one
// the request came in on (or PUBLIC_URL, if set), so one provider is built per address and reused.
// A Worker only receives requests for its own routes, so this is a short, fixed list.
const providers = new Map<string, OAuthProvider<Env>>();

function getProvider(origin: string): OAuthProvider<Env> {
  let provider = providers.get(origin);
  if (!provider) {
    // /mcp requires a valid OAuth access token; everything else (login pages, OAuth endpoints) is public.
    provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpHandler as never,
      defaultHandler: authHandler as never,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      accessTokenTTL: 60 * 60,
      resourceMetadata: {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        resource_name: "Garmin MCP",
      },
    });
    providers.set(origin, provider);
  }
  return provider;
}

// Training Journal dashboard. Served only to the signed-in owner, including its JavaScript.
const APP_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

async function serveApp(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!(await currentUser(request, env))) return Response.redirect(new URL("/login", url).href, 302);
  if (url.pathname === "/app") return Response.redirect(new URL("/app/", url).href, 302);
  if (!env.ASSETS) return new Response("Dashboard not built. Run `npm run build:web`.", { status: 503 });
  // The app uses hash routes (/app/#/training), so any non-file path gets the app's index page.
  // Ask the asset server for "/app/", not "/app/index.html": it redirects the latter to "/app/",
  // which would bring the browser straight back here in a loop.
  const isFile = /\.[a-z0-9]+$/i.test(url.pathname);
  const assetUrl = new URL(isFile ? url.pathname : "/app/", url);
  const res = await env.ASSETS.fetch(new Request(assetUrl, request));
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  headers.set("Content-Security-Policy", APP_CSP);
  // Hashed asset files can be cached privately in your browser; index.html must not be.
  headers.set("Cache-Control", isFile && url.pathname.startsWith("/app/assets/") ? "private, max-age=31536000, immutable" : "no-store");
  return new Response(res.body, { status: res.status, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) {
      if (!env.DB) return json({ error: "D1 database binding DB is missing" }, 503);
      await ensureSchema(env.DB);
      return handleApi(request, env);
    }
    if (pathname === "/app" || pathname.startsWith("/app/")) return serveApp(request, env);
    const auth = await handleDashboardAuth(request, env);
    if (auth) return auth;
    // Everything else, including /mcp and its OAuth flow, is exactly as before.
    return getProvider(publicOrigin(request, env)).fetch(request, env, ctx);
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (!env.DB) return;
    ctx.waitUntil(
      ensureSchema(env.DB).then(() => runSync(env, { trigger: "cron" })).then((s) => {
        console.log(`sync ${s.status}: ${s.garminRequests} Garmin requests, ${s.inserted} new, ${s.corrected} corrected${s.reason ? ` (${s.reason})` : ""}`);
      }),
    );
  },
} satisfies ExportedHandler<Env>;
