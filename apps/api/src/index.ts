import { loadConfig } from "./config.js";
import { createBus } from "./bus.js";
import { createPool, migrate } from "./db/pool.js";
import { buildApp } from "./app.js";
import { seedIfEmpty } from "./db/seed.js";

const config = loadConfig();
const db = createPool(config.DATABASE_URL, (err) => console.error(`postgres connection lost (${err.message}); will reconnect on next query`));
const bus = createBus(config.REDIS_URL);

const applied = await migrate(db);
const app = await buildApp({
  config,
  db,
  bus,
  logger: config.NODE_ENV === "production" ? { level: config.LOG_LEVEL } : { level: config.LOG_LEVEL, transport: { target: "pino-pretty" } },
});
if (applied.length) app.log.info({ applied }, "migrations applied");
if (await seedIfEmpty(db)) app.log.info("seeded demo services and incident history");

app.log.info({ bus: bus.kind, ember: config.emberLive ? "live" : "offline" }, "starting Pulse API");
await app.listen({ port: config.PORT, host: config.HOST });

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down");
  await app.close();
  await bus.close();
  await db.end();
  process.exit(0);
};
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
