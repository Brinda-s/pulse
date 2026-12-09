import { describe, expect, it } from "vitest";
import { canTransition, timestampsFor } from "../src/domain/lifecycle.js";
import { adjustForTier, fingerprintOf, severityOf, titleOf, AlertWebhook } from "../src/domain/alerts.js";
import { globalMood, roomMood } from "../src/domain/mood.js";

const alert = (labels: Record<string, string>, annotations: Record<string, string> = {}) =>
  AlertWebhook.parse({ alerts: [{ labels, annotations }] }).alerts[0]!;

describe("incident lifecycle", () => {
  it("allows forward progress and regression from mitigated", () => {
    expect(canTransition("triggered", "acknowledged")).toBe(true);
    expect(canTransition("acknowledged", "resolved")).toBe(true);
    expect(canTransition("mitigated", "acknowledged")).toBe(true);
  });
  it("treats resolved as terminal", () => {
    expect(canTransition("resolved", "triggered")).toBe(false);
    expect(canTransition("resolved", "acknowledged")).toBe(false);
  });
  it("backfills earlier timestamps when skipping states", () => {
    expect(timestampsFor("resolved")).toEqual(["acknowledged_at", "mitigated_at", "resolved_at"]);
    expect(timestampsFor("triggered")).toEqual([]);
  });
});

describe("alert normalisation", () => {
  it("fingerprints by alert name and service, case-insensitively", () => {
    const a = alert({ alertname: "HighLatency", service: "checkout-api" });
    const b = alert({ alertname: "highlatency", service: "Checkout-API", pod: "x-1" });
    expect(fingerprintOf(a)).toBe(fingerprintOf(b));
    expect(fingerprintOf(a)).not.toBe(fingerprintOf(alert({ alertname: "HighLatency", service: "search" })));
  });
  it("respects a sender-supplied fingerprint", () => {
    const a = AlertWebhook.parse({ alerts: [{ labels: { alertname: "X", service: "y" }, fingerprint: "abc" }] }).alerts[0]!;
    expect(fingerprintOf(a)).toBe("abc");
  });
  it("maps severity aliases and defaults unknown ones to SEV3", () => {
    expect(severityOf(alert({ alertname: "a", service: "b", severity: "critical" }))).toBe("SEV1");
    expect(severityOf(alert({ alertname: "a", service: "b", severity: "P2" }))).toBe("SEV2");
    expect(severityOf(alert({ alertname: "a", service: "b", severity: "weird" }))).toBe("SEV3");
  });
  it("escalates one level for tier-1 services, never past SEV1", () => {
    expect(adjustForTier("SEV3", 1)).toBe("SEV2");
    expect(adjustForTier("SEV1", 1)).toBe("SEV1");
    expect(adjustForTier("SEV3", 2)).toBe("SEV3");
  });
  it("prefers the summary annotation for the title", () => {
    expect(titleOf(alert({ alertname: "A", service: "s" }, { summary: "Disk full" }))).toBe("Disk full");
    expect(titleOf(alert({ alertname: "A", service: "s" }))).toBe("A on s");
  });
  it("rejects payloads without required labels", () => {
    expect(AlertWebhook.safeParse({ alerts: [{ labels: { alertname: "x" } }] }).success).toBe(false);
  });
});

describe("Ember mood", () => {
  it("is calm with nothing open and alert for a fresh SEV1/2", () => {
    expect(globalMood([])).toBe("calm");
    expect(globalMood([{ status: "triggered", severity: "SEV2" }])).toBe("alert");
    expect(globalMood([{ status: "triggered", severity: "SEV4" }])).toBe("focused");
    expect(globalMood([{ status: "mitigated", severity: "SEV1" }])).toBe("relieved");
  });
  it("shows thinking while Ember works, otherwise follows the room status", () => {
    expect(roomMood({ status: "resolved", severity: "SEV1" })).toBe("celebrating");
    expect(roomMood({ status: "resolved", severity: "SEV1" }, true)).toBe("thinking");
  });
});

import { mentionsVersion, rankPrecedents } from "../src/ember/offline.js";

describe("Ember precedent ranking", () => {
  it("matches an exact version only", () => {
    expect(mentionsVersion("Rolled back v2.14.1; retries had no backoff", "v2.14.1")).toBe(true);
    expect(mentionsVersion("Rolled back v2.14.1.", "v2.14.1")).toBe(true);
    expect(mentionsVersion("Rolled back v2.14.10", "v2.14.1")).toBe(false);
    expect(mentionsVersion("Rolled back v12.14.1", "v2.14.1")).toBe(false);
    expect(mentionsVersion(null, "v2.14.1")).toBe(false);
  });

  it("puts the incident fixed by rolling back the live version first and flags the regression", () => {
    const similar = [
      { id: 13, resolution: "Rolled back v2.12.3; N+1 query" },
      { id: 22, resolution: "Rolled back v2.14.1; no backoff" },
      { id: 1, resolution: "Rolled back v2.11.0" },
    ];
    const { ranked, regression } = rankPrecedents(similar, [{ version: "v2.14.1" }]);
    expect(ranked.map((s) => s.id)).toEqual([22, 13, 1]);
    expect(regression?.id).toBe(22);
    expect(rankPrecedents(similar, [{ version: "v9.9.9" }]).regression).toBeUndefined();
  });
});
