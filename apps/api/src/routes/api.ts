import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { AlertWebhook } from "../domain/alerts.js";
import { allowedNext } from "../domain/lifecycle.js";
import { MOOD_LINES, globalMood } from "../domain/mood.js";
import { SCENARIOS, type ScenarioName } from "../domain/scenarios.js";
import { SEVERITIES, STATUSES } from "../domain/types.js";
import type { Ember } from "../ember/ember.js";
import { HttpError, type Store } from "../store.js";

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  return r.data;
}

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const user = (req: FastifyRequest) => (req.user as { name: string }).name;

export async function apiRoutes(
  app: FastifyInstance,
  opts: { store: Store; ember: Ember; webhookToken: string },
) {
  const { store, ember } = opts;

  app.post("/api/auth/login", async (req) => {
    const { name } = parse(z.object({ name: z.string().trim().min(2).max(40) }), req.body);
    return { token: app.jwt.sign({ name }, { expiresIn: "12h" }), name };
  });

  // Webhook for Alertmanager / Grafana / Datadog-style senders. Uses a shared secret, not a user token.
  app.post("/api/alerts", async (req, reply) => {
    if (req.headers["x-pulse-webhook-token"] !== opts.webhookToken) throw new HttpError(401, "Bad webhook token");
    const body = parse(AlertWebhook, req.body);
    const results = [];
    for (const alert of body.alerts) {
      const { incident, created } = await store.ingestAlert(alert);
      if (created && incident) await ember.start(incident.id, { kind: "triage" });
      results.push({ incidentId: incident?.id ?? null, created });
    }
    return reply.code(202).send({ results });
  });

  // Everything below needs a signed-in responder.
  app.register(async (authed) => {
    authed.addHook("onRequest", async (req) => {
      try {
        await req.jwtVerify();
      } catch {
        throw new HttpError(401, "Sign in first");
      }
    });

    authed.get("/api/me", async (req) => ({ name: user(req) }));

    authed.get("/api/overview", async () => {
      const [metrics, open] = await Promise.all([store.metrics(), store.listIncidents("open", 200)]);
      const mood = globalMood(open);
      return { metrics, mood, moodLine: MOOD_LINES[mood], emberMode: ember.mode, scenarios: Object.entries(SCENARIOS).map(([id, s]) => ({ id, label: s.label })) };
    });

    authed.get("/api/services", async () => store.listServices());

    authed.get("/api/incidents", async (req) => {
      const { filter } = parse(z.object({ filter: z.enum(["open", "resolved", "all"]).default("all") }), req.query);
      return store.listIncidents(filter);
    });

    authed.post("/api/incidents", async (req, reply) => {
      const body = parse(
        z.object({
          title: z.string().trim().min(4).max(200),
          severity: z.enum(SEVERITIES),
          service: z.string().optional(),
          summary: z.string().max(2000).optional(),
        }),
        req.body,
      );
      const incident = await store.createIncident({ ...body, serviceSlug: body.service, author: user(req) });
      await ember.start(incident.id, { kind: "triage" });
      return reply.code(201).send(incident);
    });

    authed.get("/api/incidents/:id", async (req) => {
      const { id } = parse(IdParams, req.params);
      const [incident, events, presence] = await Promise.all([
        store.getIncident(id),
        store.getEvents(id),
        store.bus.presenceList(`incident:${id}`),
      ]);
      return { incident, events, allowedNext: allowedNext(incident.status), presence };
    });

    authed.get("/api/incidents/:id/events", async (req) => {
      const { id } = parse(IdParams, req.params);
      const { after } = parse(z.object({ after: z.coerce.number().int().min(0).default(0) }), req.query);
      return store.getEvents(id, after);
    });

    authed.post("/api/incidents/:id/status", async (req) => {
      const { id } = parse(IdParams, req.params);
      const { status, note } = parse(z.object({ status: z.enum(STATUSES), note: z.string().max(1000).optional() }), req.body);
      const incident = await store.transition(id, status, user(req), note);
      return { incident, allowedNext: allowedNext(incident.status) };
    });

    authed.post("/api/incidents/:id/notes", async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      const { body } = parse(z.object({ body: z.string().trim().min(1).max(4000) }), req.body);
      await store.getIncident(id);
      return reply.code(201).send(await store.addEvent(id, "note", user(req), body));
    });

    // Ember endpoints are rate limited per user: each call can cost real tokens.
    const emberLimit = { rateLimit: { max: 10, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => `ember:${user(r)}` } };

    authed.post("/api/incidents/:id/ember", { config: emberLimit }, async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      const { question } = parse(z.object({ question: z.string().trim().min(2).max(1000) }), req.body);
      await store.getIncident(id);
      await store.addEvent(id, "note", user(req), `@Ember ${question}`, { toEmber: true });
      if (!(await ember.start(id, { kind: "ask", question, askedBy: user(req) }))) throw new HttpError(429, "Ember is still working on the last request for this incident");
      return reply.code(202).send({ accepted: true });
    });

    authed.post("/api/incidents/:id/triage", { config: emberLimit }, async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      await store.getIncident(id);
      if (!(await ember.start(id, { kind: "triage" }))) throw new HttpError(429, "Ember is busy on this incident");
      return reply.code(202).send({ accepted: true });
    });

    authed.post("/api/incidents/:id/postmortem", { config: emberLimit }, async (req, reply) => {
      const { id } = parse(IdParams, req.params);
      const incident = await store.getIncident(id);
      if (incident.status !== "resolved" && incident.status !== "mitigated") throw new HttpError(409, "Mitigate or resolve the incident before drafting a postmortem");
      if (!(await ember.start(id, { kind: "postmortem" }))) throw new HttpError(429, "Ember is busy on this incident");
      return reply.code(202).send({ accepted: true });
    });

    // Demo chaos button: records a matching deploy (when the scenario has one) and fires the alert.
    authed.post("/api/simulate", async (req, reply) => {
      const { scenario } = parse(z.object({ scenario: z.enum(Object.keys(SCENARIOS) as [ScenarioName, ...ScenarioName[]]) }), req.body);
      const s = SCENARIOS[scenario];
      if (s.deploy) {
        await store.db.query(
          `INSERT INTO deploys (service_id, version, author, summary, deployed_at)
           SELECT id, $2, $3, $4, now() - interval '9 minutes' FROM services WHERE slug = $1`,
          [s.deploy.service, s.deploy.version, s.deploy.author, s.deploy.summary],
        );
      }
      const { incident, created } = await store.ingestAlert(s.alert);
      if (created && incident) await ember.start(incident.id, { kind: "triage" });
      return reply.code(202).send({ incidentId: incident?.id, created });
    });
  });
}
