import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { MemoryBus } from "../src/bus.js";
import { loadConfig } from "../src/config.js";
import { createPool } from "../src/db/pool.js";
import { redactUrl } from "../src/logging.js";

describe("log redaction", () => {
  it("scrubs credential query parameters and keeps the rest", () => {
    expect(redactUrl("/ws?token=eyJabc.def.ghi")).toBe("/ws?token=[REDACTED]");
    expect(redactUrl("/x?a=1&access_token=s3cret&b=2")).toBe("/x?a=1&access_token=[REDACTED]&b=2");
    expect(redactUrl("/api/incidents?filter=open")).toBe("/api/incidents?filter=open");
  });

  it("never writes a request's token or auth header to the logs", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const config = loadConfig({ EMBER_MODE: "offline", JWT_SECRET: "test" });
    const db = createPool("postgres://nobody@127.0.0.1:1/none", () => {});
    const app = await buildApp({ config, db, bus: new MemoryBus(), logger: { level: "info", stream } });
    await app.inject({ url: "/ws?token=super-secret-jwt" });
    await app.inject({ url: "/healthz", headers: { authorization: "Bearer super-secret-jwt" } });
    await app.close();
    await db.end();

    const log = lines.join("");
    expect(log).toContain("/ws?token=[REDACTED]");
    expect(log).not.toContain("super-secret-jwt");
  });
});
