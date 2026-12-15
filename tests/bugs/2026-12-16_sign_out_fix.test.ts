/**
 * Bug fix test, 2026-12-16: a signed-in visitor (Google, Firebase or Solana
 * wallet) had no way to sign out. The fix adds POST /logout (GET too), which
 * clears the session cookie, and a "Sign out" button next to the handle.
 */

import { describe, expect, it } from "vitest";
import request from "supertest";

import { makeHarness } from "../helpers/harness.js";

describe("sign out", () => {
  it("shows a Sign out button to a signed-in visitor", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    const page = await request(h.app).get("/").set("Cookie", h.cookie(trust));
    expect(page.status).toBe(200);
    expect(page.text).toContain('action="/logout"');
    expect(page.text).toContain("Sign out");
  });

  it("POST /logout clears the cookie and the next page is signed out", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    const out = await request(h.app).post("/logout").set("Cookie", h.cookie(trust));
    expect(out.status).toBe(303);
    expect(out.headers.location).toBe("/");
    const setCookie = String(out.headers["set-cookie"]);
    expect(setCookie).toContain("cwt_tid=;");
    expect(setCookie).toContain("Max-Age=0");
    expect(setCookie).toContain("HttpOnly");

    // A browser drops the cookie: the next request has none, so it shows Sign in.
    const after = await request(h.app).get("/");
    expect(after.text).toContain('href="/join"');
    expect(after.text).not.toContain('action="/logout"');
  });

  it("GET /logout also signs out", async () => {
    const h = await makeHarness();
    const trust = await h.makeTrust("alice");
    const out = await request(h.app).get("/logout").set("Cookie", h.cookie(trust));
    expect(out.status).toBe(303);
    expect(String(out.headers["set-cookie"])).toContain("Max-Age=0");
  });
});
