import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { matchesCapturedCompany } from "./capturedCompany";

describe("captured company expectations", () => {
  it.each(["get", "patch"] as const)("rejects a stale %s before reading or writing settings", async method => {
    const app = express();
    let reached = false;
    app[method]("/settings", (req, res) => {
      if (!matchesCapturedCompany(req, res, "active-company")) return;
      reached = true; res.json({ ok: true });
    });
    expect((await request(app)[method]("/settings").set("X-Company-Id", "old-company")).status).toBe(409);
    expect(reached).toBe(false);
    expect((await request(app)[method]("/settings").set("X-Company-Id", "active-company")).status).toBe(200);
    expect((await request(app)[method]("/settings")).status).toBe(200);
  });
});
