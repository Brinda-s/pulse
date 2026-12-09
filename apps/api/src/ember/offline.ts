import type { Deploy, Service, Store } from "../store.js";
import type { Incident, IncidentEvent } from "../domain/types.js";
import type { EmberTask } from "./ember.js";

/**
 * Deterministic Ember used when no Claude credentials are configured (and in tests).
 * It reads the same data the live agent's tools read and writes the same timeline
 * traces, so the product works end to end without an API key.
 */
type Similar = Awaited<ReturnType<Store["similarIncidents"]>>;

const ago = (iso: string) => {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  return mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
};

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True if a resolution note names this exact version ("v2.14.1" must not match "v2.14.10"). */
export function mentionsVersion(text: string | null | undefined, version: string): boolean {
  if (!text) return false;
  return new RegExp(`(?<![\\w.])${escapeRe(version)}(?!\\.?\\d|\\w)`, "i").test(text);
}

/**
 * Put precedents whose fix names a currently deployed version first: they are the
 * strongest evidence there is. Returns the reordered list and, if found, the regression:
 * a past incident fixed by rolling back the very version that is live again now.
 */
export function rankPrecedents<T extends { resolution: string | null }>(similar: T[], deploys: Pick<Deploy, "version">[]) {
  const names = (s: T) => deploys.some((d) => mentionsVersion(s.resolution, d.version));
  const ranked = [...similar.filter(names), ...similar.filter((s) => !names(s))];
  const latest = deploys[0];
  const regression = latest ? similar.find((s) => mentionsVersion(s.resolution, latest.version)) : undefined;
  return { ranked, regression };
}

async function gather(store: Store, incident: Incident) {
  const trace = (body: string, tool: string) => store.addEvent(incident.id, "ember_tool", "Ember", body, { tool });
  await trace("Read the incident timeline", "get_incident_timeline");
  const events = await store.getEvents(incident.id);
  let deploys: Deploy[] = [];
  let service: Service | null = null;
  if (incident.service_slug) {
    deploys = await store.recentDeploys(incident.service_slug, 24);
    await trace(`Checked deploys to ${incident.service_slug} in the last 24h (${deploys.length} found)`, "get_recent_deploys");
    service = await store.serviceBySlug(incident.service_slug);
    await trace(`Opened the ${incident.service_slug} runbook`, "get_service_runbook");
  }
  const query = `${incident.title} ${incident.service_slug ?? ""}`;
  const { ranked, regression } = rankPrecedents(await store.similarIncidents(query, incident.id, 6), deploys);
  const similar = ranked.slice(0, 3);
  await trace(`Searched past incidents for “${query.trim()}” (${similar.length} match${similar.length === 1 ? "" : "es"})`, "search_similar_incidents");
  return { events, deploys, service, similar, regression };
}

function runbookSteps(service: Service | null): string[] {
  if (!service?.runbook) return [];
  return service.runbook
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^(\d+\.|-)/.test(l))
    .map((l) => l.replace(/^(\d+\.|-)\s*/, ""))
    .slice(0, 3);
}

function seenBefore(similar: Similar): string {
  if (!similar.length) return "No close matches in past incidents.";
  return similar
    .map((s) => `- #${s.id} ${s.title}${s.resolution ? ` → fixed by: ${s.resolution}` : ""}`)
    .join("\n");
}

function triage(incident: Incident, d: Awaited<ReturnType<typeof gather>>): string {
  const deploy = d.deploys[0];
  const firstEvent = d.events[0];
  const reg = d.regression;
  const cause =
    deploy && reg
      ? `deploy **${deploy.version}** to ${deploy.service_slug} (${ago(deploy.deployed_at)}: “${deploy.summary}”). **This exact version was already rolled back in #${reg.id}** (“${reg.resolution}”), so it looks like it was redeployed. Confidence: high.`
      : deploy
        ? `deploy **${deploy.version}** to ${deploy.service_slug} (${ago(deploy.deployed_at)}: “${deploy.summary}”) is the prime suspect. Confidence: medium.`
        : d.similar[0]
          ? `this looks like a repeat of #${d.similar[0].id} (“${d.similar[0].title}”). Confidence: low.`
          : "not clear yet; no recent deploys and no close historical match. Confidence: low.";
  const top = d.similar[0];
  const steps = [
    ...(deploy && reg
      ? [`Roll back ${deploy.version} again, then block it from redeploying until the fix from #${reg.id} ships.`, `Find out how ${deploy.version} got redeployed (pipeline retry? stale branch?).`]
      : deploy
        ? [`Compare error rates before/after ${deploy.version}; if they line up, roll back.`]
        : []),
    ...runbookSteps(d.service),
    ...(top?.resolution && top.id !== reg?.id ? [`Try what fixed #${top.id}: ${top.resolution}`] : []),
    "Post a status update to stakeholders within 15 minutes.",
  ].slice(0, 5);
  // Markdown blocks separated by blank lines so each section renders on its own.
  return [
    `**Likely cause:** ${cause}`,
    [
      `**Evidence**`,
      `- ${incident.alert_count || 1} alert(s) on ${incident.service_name ?? "an unknown service"}${firstEvent ? `, first ${ago(firstEvent.created_at)}` : ""}`,
      deploy ? `- ${d.deploys.length} deploy(s) to ${deploy.service_slug} in the last 24h, latest by ${deploy.author}` : `- No deploys to this service in the last 24h`,
      d.service ? `- ${d.service.name} is tier ${d.service.tier}, owned by ${d.service.owner_team}` : `- Service has no runbook on file`,
    ].join("\n"),
    [`**Next steps**`, ...steps.map((s, i) => `${i + 1}. ${s}`)].join("\n"),
    `**Severity check:** ${incident.severity} ${d.service?.tier === 1 ? "fits a tier-1 service." : "looks right for now; raise it if customers report impact."}`,
    [`**Seen before?**`, seenBefore(d.similar)].join("\n"),
  ].join("\n\n");
}

function answer(question: string, incident: Incident, d: Awaited<ReturnType<typeof gather>>): string {
  const q = question.toLowerCase();
  if (/deploy|release|rollback|roll back|change/.test(q)) {
    return d.deploys.length
      ? `**Recent deploys to ${incident.service_slug}:**\n\n${d.deploys.map((x) => `- ${x.version} by ${x.author}, ${ago(x.deployed_at)}: ${x.summary}`).join("\n")}`
      : `**No deploys** to ${incident.service_slug ?? "this service"} in the last 24h, so a rollback is unlikely to help.`;
  }
  if (/before|similar|history|past|happen/.test(q)) return `**Past incidents that look similar:**\n\n${seenBefore(d.similar)}`;
  if (/runbook|step|what (should|do)|next/.test(q)) {
    const steps = runbookSteps(d.service);
    return steps.length ? `**From the ${incident.service_slug} runbook:**\n\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "There's no runbook for this service yet; that's a good postmortem action item.";
  }
  if (/who|owner|team|page/.test(q)) {
    return d.service ? `**${d.service.owner_team}** owns ${d.service.name} (tier ${d.service.tier}). Commander right now: ${incident.commander ?? "nobody yet, someone should take it"}.` : "I don't know the owner for this service.";
  }
  return `**Where we are:** ${incident.severity} on ${incident.service_name ?? "unknown service"}, status **${incident.status}**, ${incident.alert_count} alert(s), opened ${ago(incident.created_at)}.\n\n_I'm running in offline mode, so I can answer about deploys, history, runbooks and owners. Add Claude credentials for full answers._`;
}

function postmortem(incident: Incident, events: IncidentEvent[]): string {
  const key = events.filter((e) => ["alert", "status", "note", "system"].includes(e.kind)).slice(0, 12);
  const mins = (a: string | null, b: string | null) => (a && b ? Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000) : null);
  return [
    `## Summary`,
    `${incident.title} (${incident.severity}) affecting ${incident.service_name ?? "an unknown service"}.`,
    `## Impact`,
    `Open for ${mins(incident.created_at, incident.resolved_at ?? incident.mitigated_at) ?? "?"} minutes; acknowledged after ${mins(incident.created_at, incident.acknowledged_at) ?? "?"} minutes. Customer impact: _to be filled in by the commander._`,
    `## Timeline`,
    ...key.map((e) => `- ${new Date(e.created_at).toISOString().slice(11, 16)} UTC: ${e.body.replace(/\n/g, " ").slice(0, 140)}`),
    `## Root cause`,
    incident.resolution ? incident.resolution : `_To be confirmed._`,
    `## What went well`,
    `- Alerting caught the problem and de-duplicated ${incident.alert_count} alert(s) into one room`,
    `## What we can improve`,
    `- _Discuss in review._`,
    `## Action items`,
    `- [ ] Add a regression alert or test for this failure mode (owner: ${incident.service_slug ?? "service"} team)`,
    `- [ ] Update the runbook with the fix that worked (owner: ${incident.service_slug ?? "service"} team)`,
  ]
    .join("\n")
    .replace(/\n## /g, "\n\n## ");
}

export async function runOffline(store: Store, incidentId: number, task: EmberTask): Promise<string> {
  const incident = await store.getIncident(incidentId);
  const data = await gather(store, incident);
  switch (task.kind) {
    case "triage":
      return triage(incident, data);
    case "ask":
      return answer(task.question, incident, data);
    case "postmortem":
      return postmortem(incident, data.events);
  }
}
