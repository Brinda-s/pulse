/**
 * Exercises Ember's LIVE Claude path end to end without spending tokens: a local stand-in
 * for the Messages API scripts a realistic tool-use conversation, and we check that our
 * request is well formed, our tools really run against Postgres, their results flow back,
 * and the final answer lands in the timeline. (It cannot judge Claude's own writing.)
 * Skipped unless TEST_DATABASE_URL is set.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { MemoryBus } from "../src/bus.js";
import { loadConfig } from "../src/config.js";
import { createPool, migrate, type Db } from "../src/db/pool.js";
import { seedIfEmpty } from "../src/db/seed.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const dbName = `pulse_live_${process.pid}_${Date.now()}`;

type Recorded = { path: string; headers: IncomingMessage["headers"]; body: any };

const FINAL_TEXT = "**Likely cause:** deploy **v2.14.1** to checkout-api. Confidence: high.";

/**
 * Plays Claude: turn 1 calls two tools in parallel, turn 2 searches history, turn 3 answers.
 * Like the real API it supports message threads: the SDK's tool runner sends only the new
 * tool results plus `thread.previous_message_id`, and the server keeps the history.
 * With `stuck` set, it never stops calling tools (to test the step limit).
 */
function fakeClaude(recorded: Recorded[], opts: { stuck: boolean }): Server {
  return createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      recorded.push({ path: req.url ?? "", headers: req.headers, body });
      const prev = body.thread?.previous_message_id as string | undefined;
      const turn = prev ? Number(prev.split("_").pop()) + 1 : 1;
      const message = (content: unknown[], stop_reason: string) => ({
        id: `msg_fake_${turn}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content,
        stop_reason,
        stop_sequence: null,
        usage: { input_tokens: 100 * turn, output_tokens: 40 },
      });
      let reply;
      if (opts.stuck) {
        reply = message([{ type: "text", text: "Let me check one more thing." }, { type: "tool_use", id: `toolu_s${turn}`, name: "get_incident_timeline", input: {} }], "tool_use");
      } else if (turn === 1) {
        reply = message(
          [
            { type: "text", text: "Pulling context." },
            { type: "tool_use", id: "toolu_1", name: "get_incident_timeline", input: {} },
            { type: "tool_use", id: "toolu_2", name: "get_recent_deploys", input: { service: "checkout-api", hours: 24 } },
          ],
          "tool_use",
        );
      } else if (turn === 2) {
        reply = message([{ type: "tool_use", id: "toolu_3", name: "search_similar_incidents", input: { query: "checkout p99 latency" } }], "tool_use");
      } else {
        reply = message([{ type: "text", text: FINAL_TEXT }], "end_turn");
      }
      res.writeHead(200, { "content-type": "application/json", "request-id": `req_fake_${turn}` });
      res.end(JSON.stringify(reply));
    });
  });
}

describe.skipIf(!adminUrl)("Ember live mode against a stand-in Claude API", () => {
  const recorded: Recorded[] = [];
  const fake = { stuck: false };
  const saved = { ...process.env };
  let server: Server;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let db: Db;
  let token: string;

  beforeAll(async () => {
    server = fakeClaude(recorded, fake);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as { port: number };
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-real";

    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    db = createPool(url.toString());
    await migrate(db);
    await seedIfEmpty(db);
    const config = loadConfig({ EMBER_MODE: "live", JWT_SECRET: "test" });
    app = await buildApp({ config, db, bus: new MemoryBus(), logger: false });
    token = (await app.inject({ method: "POST", url: "/api/auth/login", payload: { name: "Riley" } })).json().token;
  });

  afterAll(async () => {
    process.env = saved;
    await app?.close();
    await db?.end();
    server?.close();
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  async function triageOutcome(incidentId: number) {
    const auth = { authorization: `Bearer ${token}` };
    let events: Array<{ kind: string; body: string; meta: Record<string, unknown> }> = [];
    for (let i = 0; i < 100 && !events.some((e) => e.kind === "ember" || e.meta.error); i++) {
      await new Promise((r) => setTimeout(r, 50));
      events = (await app.inject({ url: `/api/incidents/${incidentId}/events`, headers: auth })).json();
    }
    return events;
  }

  it("runs the full tool loop and posts Claude's answer", async () => {
    const auth = { authorization: `Bearer ${token}` };
    const overview = (await app.inject({ url: "/api/overview", headers: auth })).json();
    expect(overview.emberMode).toBe("live");

    const sim = (await app.inject({ method: "POST", url: "/api/simulate", payload: { scenario: "checkout-latency" }, headers: auth })).json();
    const events = await triageOutcome(sim.incidentId);

    // 1. The answer landed, attributed to live mode and the configured model.
    const answer = events.find((e) => e.kind === "ember");
    expect(events.find((e) => e.meta.error)?.body).toBeUndefined();
    expect(answer?.body).toBe(FINAL_TEXT);
    expect(answer?.meta).toMatchObject({ mode: "live", model: "claude-opus-5-5", task: "triage", stop_reason: "end_turn" });

    // 2. All three tool calls really ran and were shown to the room.
    const traces = events.filter((e) => e.kind === "ember_tool").map((e) => e.body);
    expect(traces).toEqual([
      "Read the incident timeline",
      "Checked deploys to checkout-api in the last 24h (1 found)",
      expect.stringContaining("Searched past incidents for “checkout p99 latency”"),
    ]);

    // 3. Our first request is well formed.
    expect(recorded).toHaveLength(3);
    const first = recorded[0]!;
    expect(first.path).toContain("/v1/messages");
    expect(first.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(first.body).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", output_config: { effort: "medium" } });
    expect(first.body.system).toContain("You are Ember");
    expect(first.body.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      "get_incident_timeline",
      "get_recent_deploys",
      "get_service_runbook",
      "search_similar_incidents",
    ]);

    // 4. Later turns continue the thread instead of resending history.
    expect(first.body.thread).toEqual({ type: "create" });
    expect(recorded[1]!.body.thread).toMatchObject({ type: "continue", previous_message_id: "msg_fake_1" });

    // 5. Both parallel tool results came back in ONE user message, carrying real database data.
    const second = recorded[1]!.body.messages;
    const results = second[second.length - 1].content;
    expect(results.map((b: { tool_use_id: string }) => b.tool_use_id)).toEqual(["toolu_1", "toolu_2"]);
    const deploysResult = JSON.stringify(results[1].content);
    expect(deploysResult).toContain("v2.14.1");
    expect(JSON.stringify(results[0].content)).toContain("Checkout p99 latency above 2s");
  });

  it("reports a stuck tool loop instead of posting a half-finished answer", async () => {
    fake.stuck = true;
    recorded.length = 0;
    const auth = { authorization: `Bearer ${token}` };
    const created = (await app.inject({ method: "POST", url: "/api/incidents", headers: auth, payload: { title: "Search is slow", severity: "SEV3", service: "search" } })).json();
    const events = await triageOutcome(created.id);
    fake.stuck = false;

    expect(recorded).toHaveLength(8); // the step limit held
    expect(events.some((e) => e.kind === "ember")).toBe(false);
    const snag = events.find((e) => e.meta.error);
    expect(snag?.body).toContain("used all 8 lookup rounds");
    expect(events.map((e) => e.body).join("\n")).not.toContain("Let me check one more thing.");
  });
});
