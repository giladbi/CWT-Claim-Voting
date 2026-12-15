/**
 * Request limits from env vars, and the site-wide daily cap on AI claim
 * checks (CHECKS_PER_DAY_TOTAL) kept in the database.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness } from "../helpers/harness.js";
import { createApp } from "../../src/app.js";
import { DEFAULT_RATE_LIMITS, loadConfig, loadRateLimits } from "../../src/config.js";
import { readDailyCount } from "../../src/guard/dailyCounter.js";
import { AI_CHECKS_COUNTER } from "../../src/guard/siteCap.js";

describe("rate limit settings from env", () => {
  it("keeps the original numbers by default", () => {
    expect(loadRateLimits({})).toEqual({
      checksPerDayPerIp: 5,
      checksPerDayPerAgentKey: 60,
      checksPerDayTotal: 0,
      joinsPerDayPerIp: 10,
      votesPerMinutePerIp: 30,
      votesPerDayPerAgentKey: 600,
      signInPer15MinPerIp: 20,
    });
    expect(loadRateLimits({})).toEqual(DEFAULT_RATE_LIMITS);
  });

  it("reads every number and refuses bad values by name", () => {
    const limits = loadRateLimits({
      CHECKS_PER_DAY_PER_IP: "7",
      CHECKS_PER_DAY_PER_AGENT_KEY: "70",
      CHECKS_PER_DAY_TOTAL: "300",
      JOINS_PER_DAY_PER_IP: "3",
      VOTES_PER_MINUTE_PER_IP: "12",
      VOTES_PER_DAY_PER_AGENT_KEY: "99",
      SIGNIN_PER_15_MIN_PER_IP: "8",
    });
    expect(limits).toEqual({
      checksPerDayPerIp: 7,
      checksPerDayPerAgentKey: 70,
      checksPerDayTotal: 300,
      joinsPerDayPerIp: 3,
      votesPerMinutePerIp: 12,
      votesPerDayPerAgentKey: 99,
      signInPer15MinPerIp: 8,
    });
    expect(() => loadRateLimits({ CHECKS_PER_DAY_PER_IP: "0" })).toThrow(/CHECKS_PER_DAY_PER_IP/);
    expect(() => loadRateLimits({ CHECKS_PER_DAY_TOTAL: "-1" })).toThrow(/CHECKS_PER_DAY_TOTAL/);
    expect(() => loadRateLimits({ VOTES_PER_MINUTE_PER_IP: "ten" })).toThrow(/VOTES_PER_MINUTE_PER_IP/);
  });

  it("loads the Apify settings with their defaults", () => {
    const base = { SESSION_SECRET: "s", ADMIN_TOKEN: "a", MOCK_EXTERNAL: "1", DB_CLIENT: "sqlite" };
    const config = loadConfig(base);
    expect(config.apifyToken).toBe("");
    expect(config.apifyYtActor).toBe("L57jETyu9qT6J7bs5");
    expect(config.apifyYtDailyLimit).toBe(30);
    expect(config.apifyYtTimeoutSeconds).toBe(60);
    const custom = loadConfig({ ...base, APIFY_YT_ACTOR: "DbEvJZcuWFIZVIfVU", APIFY_YT_DAILY_LIMIT: "0" });
    expect(custom.apifyYtActor).toBe("DbEvJZcuWFIZVIfVU");
    expect(custom.apifyYtDailyLimit).toBe(0);
  });
});

describe("per IP limits use the configured numbers", () => {
  it("CHECKS_PER_DAY_PER_IP=2 refuses the third check from one address", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      config: { limits: { ...DEFAULT_RATE_LIMITS, checksPerDayPerIp: 2 } },
    });
    const trust = await h.makeTrust("alice");
    const send = () =>
      request(h.app)
        .post("/api/v1/claims/check")
        .set("Cookie", h.cookie(trust))
        .set("X-Forwarded-For", "203.0.113.5")
        .send({ mode: "own", text: "Solana above 300 at 14:00" });
    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const third = await send();
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("rate_limited");
  });

  it("JOINS_PER_DAY_PER_IP=1 refuses the second new handle", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      config: { limits: { ...DEFAULT_RATE_LIMITS, joinsPerDayPerIp: 1 } },
    });
    const first = await request(h.app).post("/join").set("X-Forwarded-For", "203.0.113.9").type("form").send({ handle: "one" });
    expect(first.status).toBe(302);
    const second = await request(h.app).post("/join").set("X-Forwarded-For", "203.0.113.9").type("form").send({ handle: "two" });
    expect(second.status).toBe(429);
  });
});

describe("site-wide daily cap on AI checks", () => {
  it("is shared by every address and survives a restart", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z", {
      config: { limits: { ...DEFAULT_RATE_LIMITS, checksPerDayTotal: 2 } },
    });
    const trust = await h.makeTrust("alice");
    const check = (app: typeof h.app, ip: string) =>
      request(app)
        .post("/api/v1/claims/check")
        .set("Cookie", h.cookie(trust))
        .set("X-Forwarded-For", ip)
        .send({ mode: "own", text: "Solana above 300 at 14:00" });

    expect((await check(h.app, "198.51.100.1")).status).toBe(201);
    expect((await check(h.app, "198.51.100.2")).status).toBe(201);
    const third = await check(h.app, "198.51.100.3");
    expect(third.status).toBe(429);
    expect(third.body.error.code).toBe("site_daily_limit");
    expect(third.body.error.message).toBe(
      "This site has reached its limit of 2 AI claim checks for today. Try again after midnight UTC.",
    );
    expect(await readDailyCount(h.db, AI_CHECKS_COUNTER, h.clock.now())).toBe(2);

    // A new app on the same database (a restart) still sees the cap.
    const restarted = createApp(h.deps);
    expect((await check(restarted, "198.51.100.4")).status).toBe(429);

    // The web form is capped by the same counter.
    const web = await request(restarted)
      .post("/submit/own")
      .set("Cookie", h.cookie(trust))
      .type("form")
      .send({ text: "Solana above 300 at 14:00" });
    expect(web.status).toBe(429);
    expect(web.text).toContain("limit of 2 AI claim checks");

    // The next UTC day starts again.
    h.clock.set(new Date("2026-12-16T00:05:00Z"));
    expect((await check(restarted, "198.51.100.5")).status).toBe(201);
  });

  it("is off by default: no counter is written", async () => {
    const h = await makeHarness("2026-12-15T12:00:00Z");
    const trust = await h.makeTrust("alice");
    const res = await request(h.app)
      .post("/api/v1/claims/check")
      .set("Cookie", h.cookie(trust))
      .send({ mode: "own", text: "Solana above 300 at 14:00" });
    expect(res.status).toBe(201);
    expect(await readDailyCount(h.db, AI_CHECKS_COUNTER, h.clock.now())).toBe(0);
  });
});
