import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Store } from "../store.js";

/**
 * Ember's tools are deliberately read-only. Ember advises; humans change state.
 * Each call is also written to the timeline so the room can see what Ember looked at.
 */
export function emberTools(store: Store, incidentId: number) {
  const trace = (body: string, meta: Record<string, unknown>) =>
    store.addEvent(incidentId, "ember_tool", "Ember", body, meta);

  return [
    betaZodTool({
      name: "get_incident_timeline",
      description:
        "Returns this incident's details and its most recent timeline events (alerts, status changes, responder notes). Call this first to ground yourself.",
      inputSchema: z.object({}),
      run: async () => {
        const [incident, events] = await Promise.all([
          store.getIncident(incidentId),
          store.getEvents(incidentId),
        ]);
        await trace("Read the incident timeline", { tool: "get_incident_timeline" });
        const timeline = events
          .filter((e) => e.kind !== "ember_tool")
          .slice(-40)
          .map((e) => `[${e.created_at}] (${e.kind}) ${e.author}: ${e.body.slice(0, 600)}`);
        return JSON.stringify({ incident, timeline });
      },
    }),
    betaZodTool({
      name: "search_similar_incidents",
      description:
        "Full-text similarity search over past RESOLVED incidents, including how each was resolved. Use it to find likely causes and proven fixes.",
      inputSchema: z.object({
        query: z.string().min(2).max(300).describe("Symptoms, error names, or service names to search for"),
      }),
      run: async ({ query }) => {
        const hits = await store.similarIncidents(query, incidentId, 4);
        await trace(`Searched past incidents for “${query}” (${hits.length} match${hits.length === 1 ? "" : "es"})`, {
          tool: "search_similar_incidents",
          ids: hits.map((h) => h.id),
        });
        return JSON.stringify(hits);
      },
    }),
    betaZodTool({
      name: "get_recent_deploys",
      description:
        "Lists deploys to a service within the last N hours. Recent deploys are the most common cause of incidents.",
      inputSchema: z.object({
        service: z.string().describe("Service slug, e.g. checkout-api"),
        hours: z.number().int().min(1).max(168).default(24),
      }),
      run: async ({ service, hours }) => {
        const deploys = await store.recentDeploys(service, hours);
        await trace(`Checked deploys to ${service} in the last ${hours}h (${deploys.length} found)`, {
          tool: "get_recent_deploys",
        });
        return JSON.stringify(deploys);
      },
    }),
    betaZodTool({
      name: "get_service_runbook",
      description: "Returns the owning team, tier and runbook for a service.",
      inputSchema: z.object({ service: z.string().describe("Service slug") }),
      run: async ({ service }) => {
        const svc = await store.serviceBySlug(service);
        await trace(`Opened the ${service} runbook`, { tool: "get_service_runbook" });
        return svc ? JSON.stringify(svc) : `No service named ${service}. Known services: ${(await store.listServices()).map((s) => s.slug).join(", ")}`;
      },
    }),
  ];
}
