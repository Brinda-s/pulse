/**
 * End-to-end API tests against a real, throwaway Postgres database.
 * Skipped unless TEST_DATABASE_URL (an admin connection, e.g. postgres://pulse:pulse@localhost:5432/postgres) is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { MemoryBus } from "../src/bus.js";
import { loadConfig } from "../src/config.js";
import { createPool, migrate, type Db } from "../src/db/pool.js";
import { seedIfEmpty } from "../src/db/seed.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const dbName = `pulse_test_${process.pid}_${Date.now()}`;

describe.skipIf(!adminUrl)("Pulse API (integration)", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let db: Db;
  let token: string;
  const auth = () => ({ authorization: `Bearer ${token}` });
  const webhook = { "x-pulse-webhook-token": "test-hook" };

  async function waitForEvent(id: number, kind: string, timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const res = await app.inject({ url: `/api/incidents/${id}/events`, headers: auth() });
      const hit = res.json().find((e: { kind: string }) => e.kind === kind);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no ${kind} event on incident ${id}`);
  }

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    db = createPool(url.toString());
    await migrate(db);
    await seedIfEmpty(db);
    const config = loadConfig({ EMBER_MODE: "offline", WEBHOOK_TOKEN: "test-hook", JWT_SECRET: "test" });
    app = await buildApp({ config, db, bus: new MemoryBus(), logger: false });
    token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { name: "Riley" } })).json().token;
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it("rejects unauthenticated requests and bad webhook tokens", async () => {
    expect((await app.inject({ url: "/api/incidents" })).statusCode).toBe(401);
    const res = await app.inject({ method: "POST", url: "/api/alerts", payload: { alerts: [] }, headers: { "x-pulse-webhook-token": "nope" } });
    expect(res.statusCode).toBe(401);
  });

  it("collapses a concurrent alert storm into exactly one incident", async () => {
    const payload = { alerts: [{ labels: { alertname: "Storm", service: "payments", severity: "critical" }, annotations: { summary: "Storm test" } }] };
    const results = await Promise.all(
      Array.from({ length: 15 }, () => app.inject({ method: "POST", url: "/api/alerts", payload, headers: webhook })),
    );
    const ids = new Set(results.map((r) => r.json().results[0].incidentId));
    expect(ids.size).toBe(1);
    const [id] = [...ids];
    const detail = (await app.inject({ url: `/api/incidents/${id}`, headers: auth() })).json();
    expect(detail.incident.alert_count).toBe(15);
    expect(detail.incident.severity).toBe("SEV1");
    // Every alert is counted, but the timeline gets the opening alert plus one repeat line, not 15.
    const alertEvents = detail.events.filter((e: { kind: string }) => e.kind === "alert");
    expect(alertEvents).toHaveLength(2);
    expect(alertEvents[1].body).toContain("fired again");
  });

  it("auto-triages new incidents with Ember using deploys, runbook and history", async () => {
    const sim = await app.inject({ method: "POST", url: "/api/simulate", payload: { scenario: "checkout-latency" }, headers: auth() });
    const { incidentId } = sim.json();
    const triage = await waitForEvent(incidentId, "ember");
    expect(triage.body).toContain("v2.14.1"); // the suspicious deploy
    expect(triage.body).toMatch(/#\d+/); // links a similar past incident
    expect(triage.meta.mode).toBe("offline");
    const events = (await app.inject({ url: `/api/incidents/${incidentId}/events`, headers: auth() })).json();
    expect(events.filter((e: { kind: string }) => e.kind === "ember_tool").length).toBeGreaterThanOrEqual(3);
  });

  it("recognises a bad deploy that was rolled back before and is live again", async () => {
    const first = (await app.inject({ method: "POST", url: "/api/simulate", payload: { scenario: "search-memory" }, headers: auth() })).json();
    await waitForEvent(first.incidentId, "ember");
    await app.inject({ method: "POST", url: `/api/incidents/${first.incidentId}/status`, headers: auth(), payload: { status: "resolved", note: "Rolled back v5.3.0; cache size exceeded the memory limit" } });

    const again = (await app.inject({ method: "POST", url: "/api/simulate", payload: { scenario: "search-memory" }, headers: auth() })).json();
    expect(again.created).toBe(true);
    const triage = await waitForEvent(again.incidentId, "ember");
    expect(triage.body).toContain(`already rolled back in #${first.incidentId}`);
    expect(triage.body).toContain("Confidence: high");
    expect(triage.body).toMatch(/Roll back v5\.3\.0 again/);
  });

  it("enforces the lifecycle and stamps timestamps", async () => {
    const created = await app.inject({ method: "POST", url: "/api/incidents", headers: auth(), payload: { title: "Manual test incident", severity: "SEV3", service: "search" } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const resolved = await app.inject({ method: "POST", url: `/api/incidents/${id}/status`, headers: auth(), payload: { status: "resolved", note: "config reverted" } });
    expect(resolved.json().incident.acknowledged_at).not.toBeNull();
    expect(resolved.json().incident.resolution).toBe("config reverted");
    const again = await app.inject({ method: "POST", url: `/api/incidents/${id}/status`, headers: auth(), payload: { status: "acknowledged" } });
    expect(again.statusCode).toBe(409);
  });

  it("answers questions and drafts postmortems, one Ember run per incident at a time", async () => {
    const created = (await app.inject({ method: "POST", url: "/api/incidents", headers: auth(), payload: { title: "Notifications backlog", severity: "SEV4", service: "notifications" } })).json();
    await waitForEvent(created.id, "ember"); // triage finishes first
    const early = await app.inject({ method: "POST", url: `/api/incidents/${created.id}/postmortem`, headers: auth() });
    expect(early.statusCode).toBe(409);
    await app.inject({ method: "POST", url: `/api/incidents/${created.id}/status`, headers: auth(), payload: { status: "mitigated" } });
    const ask = await app.inject({ method: "POST", url: `/api/incidents/${created.id}/ember`, headers: auth(), payload: { question: "who owns this?" } });
    expect(ask.statusCode).toBe(202);
    const busy = await app.inject({ method: "POST", url: `/api/incidents/${created.id}/postmortem`, headers: auth() });
    expect(busy.statusCode).toBe(429);
  });

  it("reports metrics from history", async () => {
    const res = (await app.inject({ url: "/api/overview", headers: auth() })).json();
    expect(res.metrics.last30d).toBeGreaterThan(20);
    expect(res.metrics.mttrMinutes).toBeGreaterThan(0);
    expect(res.metrics.daily).toHaveLength(14);
    expect(["alert", "focused", "relieved", "calm"]).toContain(res.mood);
  });
});
