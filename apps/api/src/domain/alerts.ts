import { createHash } from "node:crypto";
import { z } from "zod";
import type { Severity } from "./types.js";

/** Alertmanager-compatible webhook payload (the subset Pulse uses). */
export const AlertWebhook = z.object({
  alerts: z
    .array(
      z.object({
        status: z.enum(["firing", "resolved"]).default("firing"),
        labels: z
          .object({
            alertname: z.string().min(1).max(200),
            service: z.string().min(1).max(100),
            severity: z.string().optional(),
          })
          .catchall(z.string()),
        annotations: z.record(z.string(), z.string()).default({}),
        fingerprint: z.string().max(200).optional(),
      }),
    )
    .min(1)
    .max(100),
});
export type AlertWebhook = z.infer<typeof AlertWebhook>;
export type Alert = AlertWebhook["alerts"][number];

/** Stable identity for "the same problem": alert name + service, unless the sender supplies one. */
export function fingerprintOf(alert: Alert): string {
  if (alert.fingerprint) return alert.fingerprint;
  return createHash("sha256")
    .update(`${alert.labels.alertname.toLowerCase()}|${alert.labels.service.toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}

const SEVERITY_ALIASES: Record<string, Severity> = {
  critical: "SEV1",
  page: "SEV1",
  sev1: "SEV1",
  p1: "SEV1",
  high: "SEV2",
  major: "SEV2",
  sev2: "SEV2",
  p2: "SEV2",
  warning: "SEV3",
  medium: "SEV3",
  sev3: "SEV3",
  p3: "SEV3",
  info: "SEV4",
  low: "SEV4",
  sev4: "SEV4",
  p4: "SEV4",
};

export function severityOf(alert: Alert): Severity {
  const raw = (alert.labels.severity ?? "warning").toLowerCase();
  return SEVERITY_ALIASES[raw] ?? "SEV3";
}

export function titleOf(alert: Alert): string {
  const summary = alert.annotations.summary?.trim();
  return (summary || `${alert.labels.alertname} on ${alert.labels.service}`).slice(0, 200);
}

/** Bump severity for tier-1 services: a warning on checkout matters more than on an internal tool. */
export function adjustForTier(sev: Severity, tier: number | undefined): Severity {
  if (tier === 1 && sev !== "SEV1") {
    const order: Severity[] = ["SEV1", "SEV2", "SEV3", "SEV4"];
    return order[order.indexOf(sev) - 1] ?? sev;
  }
  return sev;
}
