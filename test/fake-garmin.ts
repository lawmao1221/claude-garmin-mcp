// A fake Garmin Personal API for tests. All data here is SYNTHETIC: shaped like real Garmin
// responses, but invented. Never put real health data in this repository (it is public).

import { vi } from "vitest";

export interface FakeDay {
  restingHr?: number | null;
  stressAvg?: number; // -1 = Garmin's "no data"
  bbMin?: number | null;
  bbMax?: number | null;
  steps?: number | null;
  windowMs?: number;
  uncategorized?: number;
  sleepS?: number | null; // null -> Garmin's placeholder row
  hrv?: number | null; // null -> row with lastNightAvg null; undefined -> day not returned
}

export interface FakeActivity {
  id: number;
  type: string;
  startGmt: string; // "2026-12-17 23:16:45"
  startLocal: string; // "2026-12-18 07:16:45"
  distance: number;
  duration: number;
  rpe?: number; // 10-100
}

const iso = (d: string) => `${d}T00:00:00.0`;

export class FakeGarmin {
  days = new Map<string, FakeDay>();
  activities: FakeActivity[] = [];
  calls: string[] = [];
  /** Respond 429 to data requests while > 0 (counts down per request). */
  rateLimitNext = 0;
  /** Respond 500 to this path prefix. */
  failPath: string | null = null;

  day(date: string, d: FakeDay) {
    this.days.set(date, { ...this.days.get(date), ...d });
    return this;
  }

  private inRange(start: string, end: string) {
    return [...this.days.entries()].filter(([d]) => d >= start && d <= end).sort(([a], [b]) => (a < b ? -1 : 1));
  }

  handle(url: URL): Response {
    const p = url.pathname;
    const q = url.searchParams;
    if (p.endsWith("/personal-api-key/token")) {
      const payload = btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 86400 })).replace(/=+$/, "");
      return new Response(`x.${payload}.y`);
    }
    this.calls.push(p + url.search);
    if (this.rateLimitNext > 0) {
      this.rateLimitNext--;
      return new Response("slow down", { status: 429, headers: { "Retry-After": "1" } });
    }
    if (this.failPath && p.startsWith(this.failPath)) return new Response("boom", { status: 500 });

    if (p === "/usersummary-service/v2/dailysummaries") {
      const data = this.inRange(q.get("startDate")!, q.get("endDate")!).map(([date, d]) => ({
        calendarDate: date,
        includesActivityData: false,
        wellnessChronology: { startTimestampGmt: iso(date), totalDurationInMillis: d.windowMs ?? 86_400_000 },
        movement: { steps: { value: d.steps ?? 8000 } },
        heartRate: { restingValue: d.restingHr === undefined ? 55 : d.restingHr, minValue: 50, maxValue: 150 },
        stress: { avgLevel: d.stressAvg ?? 30, maxLevel: 80, uncategorizedProportion: d.uncategorized ?? 0.4 },
        bodyBattery: { minValue: d.bbMin === undefined ? 20 : d.bbMin, maxValue: d.bbMax === undefined ? 80 : d.bbMax, chargedValue: 50, drainedValue: 55, latestValue: 40 },
        respiration: { avgValue: 14 },
        calories: { burnedActive: 500, burnedTotal: 2500 },
        intensityMinutes: { moderate: 10, vigorous: 20 },
      }));
      return Response.json({ data });
    }
    if (p === "/sleep-service/sleep/dailySleepSummariesByDate") {
      return Response.json(
        this.inRange(q.get("startDate")!, q.get("endDate")!).map(([date, d]) =>
          d.sleepS === null
            ? { id: null, calendarDate: null, sleepTimeSeconds: null, sleepNeed: { calendarDate: date } }
            : {
                id: 1,
                calendarDate: date,
                sleepTimeSeconds: d.sleepS ?? 27000,
                deepSleepSeconds: 5000,
                lightSleepSeconds: 15000,
                remSleepSeconds: 5000,
                awakeSleepSeconds: 600,
                sleepStartTimestampGMT: Date.parse(`${date}T15:00:00Z`) - 86_400_000,
                sleepEndTimestampGMT: Date.parse(`${date}T22:30:00Z`) - 86_400_000,
                sleepScores: { overall: { value: 80, qualifierKey: "GOOD" } },
                avgHeartRate: 52,
                sleepNeed: { calendarDate: date },
              },
        ),
      );
    }
    const hrv = p.match(/^\/hrv-service\/hrv\/daily\/(.+)\/(.+)$/);
    if (hrv) {
      return Response.json({
        hrvSummaries: this.inRange(hrv[1], hrv[2])
          .filter(([, d]) => d.hrv !== undefined)
          .map(([date, d]) => ({ calendarDate: date, lastNightAvg: d.hrv, weeklyAvg: 50, status: "NONE", feedbackPhrase: "ONBOARDING_1", baseline: null })),
      });
    }
    if (p === "/activitylist-service/activities/search/activities") {
      const start = q.get("startDate")!;
      const end = q.get("endDate")!;
      const offset = Number(q.get("start") ?? 0);
      const limit = Number(q.get("limit") ?? 20);
      const list = this.activities
        .filter((a) => a.startLocal.slice(0, 10) >= start && a.startLocal.slice(0, 10) <= end)
        .sort((a, b) => (a.startGmt < b.startGmt ? 1 : -1))
        .slice(offset, offset + limit)
        .map((a) => ({
          activityId: a.id,
          activityName: `Synthetic ${a.type}`,
          activityType: { typeKey: a.type, parentTypeId: 17 },
          startTimeGMT: a.startGmt,
          startTimeLocal: a.startLocal,
          distance: a.distance,
          duration: a.duration,
          averageHR: 140,
          maxHR: 160,
          ownerFullName: "Should Be Scrubbed",
          startLatitude: 1.23,
          startLongitude: 4.56,
        }));
      return Response.json(list);
    }
    const act = p.match(/^\/activity-service\/activity\/(\d+)(\/workouts)?$/);
    if (act) {
      const a = this.activities.find((x) => x.id === Number(act[1]));
      if (!a) return new Response("not found", { status: 404 });
      if (act[2]) return Response.json(a.type === "strength_training" ? [{ exerciseSets: [{ reps: 5, weight: 60000 }] }] : []);
      return Response.json({
        activityId: a.id,
        metadataDTO: { lapCount: 3, userInfoDto: { fullname: "Should Be Scrubbed" } },
        summaryDTO: { directWorkoutRpe: a.rpe ?? null, directWorkoutFeel: 50 },
        splitSummaries: [],
      });
    }
    if (p.startsWith("/metrics-service/metrics/maxmet/daily/")) return Response.json([]);
    if (p.startsWith("/weight-service/weight/range/")) return Response.json({ dailyWeightSummaries: [] });
    return new Response(`unhandled ${p}`, { status: 404 });
  }

  install() {
    const real = globalThis.fetch;
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "personal.connectapi.garmin.com") return this.handle(url);
      return real(input, init);
    });
  }
}

export const noSleep = async () => {};
