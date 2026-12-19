# Training Journal: deploy and run

The Training Journal adds a private dashboard to this Worker. Your Claude connector at `/mcp` keeps
working exactly as before; the dashboard lives at `/app` on the same Worker address.

## What it adds

| Part | Where | What it does |
|---|---|---|
| Scheduled sync | `src/journal/sync.ts`, cron `0 * * * *` | Wakes hourly, fetches Garmin every 2 h (setting), re-reads the last 7 days once a night after 03:00 local, and backfills 90 days in small resumable batches. |
| Storage | D1 database `training-journal` | One row per day / night / activity, upserted by Garmin's own IDs and dates. Corrections bump a revision and are logged. |
| Dashboard API | `src/journal/api.ts`, `/api/*` | Read views, check-in, session RPE, goals, settings, export. Every route needs your dashboard session. |
| Dashboard sign-in | `src/journal/dashboard-auth.ts` | GitHub sign-in through your existing OAuth app, only for `ALLOWED_GITHUB_LOGIN`. Signed, HttpOnly cookie for 7 days. |
| Dashboard | `web/` (React, TypeScript, Recharts) | Today, Training, Recovery, Goals, System. Built into `web/dist` and served by the Worker after the session check. |

Garmin credentials stay in Worker secrets. The browser never sees the Garmin key or calls Garmin; it only
calls `/api/*` on your own Worker.

## Deploy (needs your accounts)

1. **Merge the branch.** On GitHub, open
   `https://github.com/<you>/claude-garmin-mcp/compare/main...training-journal`, create the pull request and
   merge it. If your Worker was set up with the Deploy button, Cloudflare Workers Builds deploys `main`
   automatically. Otherwise run `npm install && npx wrangler deploy` from the repo.
   *(GitHub account.)*
2. **Watch the build** in Cloudflare → Workers & Pages → your Worker → Deployments. The build runs
   `npm run build:web` and then `wrangler deploy`. Because `wrangler.jsonc` lists the D1 database without an
   id, Wrangler creates `training-journal` on the first deploy (automatic provisioning, Wrangler 4.45+).
   *(Cloudflare account.)*
3. **Add one secret**, `SESSION_SECRET`: Worker → Settings → Variables and Secrets → Add → Secret. Use a
   random value of at least 32 characters, for example the output of `openssl rand -base64 48`. Without it
   the dashboard refuses every sign-in (it fails closed). *(Cloudflare account.)*
4. **Nothing to change in GitHub.** The dashboard returns to the same `/callback` URL already registered on
   your OAuth app; the Worker tells the two sign-ins apart by their state value.
5. **Open `https://<your-worker>/app`**, sign in with GitHub. Tables are created on first use. The first
   sync runs at the next full hour; press **Sync now** on the System page to start sooner. The 90-day
   backfill finishes over about 8 runs (a few hours), so older weeks fill in gradually.
6. **Set your time zone and goals.** Either use the Goals page, or load the prepared seed file
   `seed/lawrence.local.sql` (kept out of git) once:
   `npx wrangler d1 execute training-journal --remote --file seed/lawrence.local.sql`,
   or paste it into Cloudflare → D1 → training-journal → Console. It sets `Asia/Taipei`, your availability,
   four goals, and the Phase 1 plan (21 Dec to 17 Jan). Re-running it does not duplicate anything.

### Check it's locked
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://YOUR-WORKER/api/today     # 401
curl -s -o /dev/null -w '%{http_code}\n' https://YOUR-WORKER/app           # 302 (to /login)
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://YOUR-WORKER/mcp   # 401, connector unchanged
```

## What is automatic, what you enter

Automatic: daily summaries (resting HR, stress, Body Battery, steps, respiration, intensity minutes),
sleep, HRV, activities with details (and strength sets when Garmin has them), VO2max, weight; nightly
corrections; catch-up after missed runs; freshness and per-metric coverage on the System page.

You enter (all optional, each a few taps): daily fatigue, soreness and pain; session RPE; sessions the watch
missed; goals and availability. The training plan is loaded from the seed file; there is no plan editor yet.

Not available from Garmin's Personal API, so not shown: readiness, training load/status, calendar. SpO2
and hydration return empty for your account. Sleep and HRV appear only for nights you wore the watch.

## Costs and limits

Expected cost **$0** on the Workers Free plan (checked Dec 2026): about 24 cron runs plus your own visits a
day against 100,000 requests; each sync stays under 50 subrequests (tested); D1 use is a few thousand rows a
day against 5 M reads and 100 k writes. No paid AI calls; charts are computed from stored data.

Watch for: the Garmin Personal API key expires on the date you chose; the System page will show the sync
failing with an auth error. Create a new key and update `GARMIN_API_KEY`.

## Develop

```bash
npm test                 # 23 tests: sync, duplicates, corrections, gaps, rate limits, auth
npm run typecheck
npm run preview:web      # dashboard with labelled sample data, http://localhost:5173/app/
```
