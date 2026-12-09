import type { Status } from "./types.js";

/**
 * Incident state machine. `resolved` is terminal: a recurrence opens a new incident
 * (the partial unique index on fingerprint allows that) so MTTR stays honest.
 */
const TRANSITIONS: Record<Status, readonly Status[]> = {
  triggered: ["acknowledged", "mitigated", "resolved"],
  acknowledged: ["mitigated", "resolved"],
  mitigated: ["acknowledged", "resolved"],
  resolved: [],
};

export function canTransition(from: Status, to: Status): boolean {
  return TRANSITIONS[from].includes(to);
}

export function allowedNext(from: Status): readonly Status[] {
  return TRANSITIONS[from];
}

/** Timestamp columns a transition stamps (only if not already set). */
export function timestampsFor(to: Status): Array<"acknowledged_at" | "mitigated_at" | "resolved_at"> {
  switch (to) {
    case "acknowledged":
      return ["acknowledged_at"];
    case "mitigated":
      return ["acknowledged_at", "mitigated_at"];
    case "resolved":
      return ["acknowledged_at", "mitigated_at", "resolved_at"];
    default:
      return [];
  }
}
