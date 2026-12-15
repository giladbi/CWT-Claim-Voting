/**
 * Framing policy: refused by default, opened only for hosts named in
 * FRAME_ANCESTORS, so an embedding site can be allowed without opening the app
 * to every frame on the web.
 */

import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { makeHarness } from "../helpers/harness.js";

const original = process.env.FRAME_ANCESTORS;

afterEach(() => {
  if (original === undefined) delete process.env.FRAME_ANCESTORS;
  else process.env.FRAME_ANCESTORS = original;
});

describe("frame ancestors", () => {
  it("refuses framing by default", async () => {
    delete process.env.FRAME_ANCESTORS;
    const h = await makeHarness();
    const res = await request(h.app).get("/");
    expect(res.status).toBe(200);
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
  });

  it("allows the hosts named in FRAME_ANCESTORS", async () => {
    process.env.FRAME_ANCESTORS = "https://crowdwisdom.tech, https://www.crowdwisdom.tech";
    const h = await makeHarness();
    const res = await request(h.app).get("/");
    expect(res.status).toBe(200);
    expect(res.headers["x-frame-options"]).toBeUndefined();
    expect(res.headers["content-security-policy"]).toBe(
      "frame-ancestors 'self' https://crowdwisdom.tech https://www.crowdwisdom.tech",
    );
  });
});
