import Fastify from "fastify";
import cors from "@fastify/cors";
import jwt from "@fastify/jwt";
import rateLimit from "@fastify/rate-limit";
import websocket from "@fastify/websocket";
import type { Config } from "./config.js";
import type { Bus } from "./bus.js";
import type { Db } from "./db/pool.js";
import { Store, HttpError } from "./store.js";
import { Ember } from "./ember/ember.js";
import { apiRoutes } from "./routes/api.js";
import { registerWs } from "./ws.js";
import { withRedaction } from "./logging.js";

export async function buildApp(deps: { config: Config; db: Db; bus: Bus; logger?: boolean | object }) {
  const { config, db, bus } = deps;
  const app = Fastify({
    logger: withRedaction(deps.logger, config.LOG_LEVEL),
    genReqId: () => crypto.randomUUID(),
  });

  await app.register(cors, { origin: config.CORS_ORIGIN.split(","), credentials: true });
  await app.register(jwt, { secret: config.JWT_SECRET });
  await app.register(rateLimit, { global: false });
  await app.register(websocket);

  app.setErrorHandler((err, req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : ((err as { statusCode?: number }).statusCode ?? 500);
    if (status >= 500) req.log.error({ err }, "request failed");
    reply.code(status).send({ error: status >= 500 ? "Internal error" : (err as Error).message });
  });

  const store = new Store(db, bus);
  const ember = new Ember(store, config, app.log);
  app.addHook("onClose", async () => ember.drain());

  app.get("/healthz", async () => ({ ok: true }));
  // Each dependency check gets its own deadline so a dead dependency reads as "not ready", not a hang.
  const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
    Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
  app.get("/readyz", async (_req, reply) => {
    const [dbOk, busOk] = await Promise.all([
      within(db.query("SELECT 1").then(() => true, () => false), 2_000, false),
      within(bus.ping(), 2_000, false),
    ]);
    return reply.code(dbOk && busOk ? 200 : 503).send({ db: dbOk, bus: busOk ? bus.kind : false, ember: ember.mode });
  });

  await app.register(apiRoutes, { store, ember, webhookToken: config.WEBHOOK_TOKEN });
  const ws = registerWs(app, bus);
  app.decorate("pulse", { store, ember, ws });
  return app;
}
