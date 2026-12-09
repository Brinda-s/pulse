import type { Severity, Status } from "./types.js";

/**
 * Ember's mood is a glanceable summary of the whole on-call picture, and of one room.
 * It is derived, never stored, so it can't drift from the real state.
 */
export type Mood = "calm" | "alert" | "focused" | "relieved" | "celebrating" | "thinking";

export interface MoodInput {
  status: Status;
  severity: Severity;
}

export function roomMood(incident: MoodInput, emberBusy = false): Mood {
  if (emberBusy) return "thinking";
  switch (incident.status) {
    case "triggered":
      return "alert";
    case "acknowledged":
      return "focused";
    case "mitigated":
      return "relieved";
    case "resolved":
      return "celebrating";
  }
}

export function globalMood(open: MoodInput[]): Mood {
  if (open.length === 0) return "calm";
  if (open.some((i) => i.status === "triggered" && (i.severity === "SEV1" || i.severity === "SEV2"))) {
    return "alert";
  }
  if (open.every((i) => i.status === "mitigated")) return "relieved";
  return "focused";
}

export const MOOD_LINES: Record<Mood, string> = {
  calm: "All quiet. I'm keeping an eye on things.",
  alert: "Something's burning. Let's get eyes on it.",
  focused: "We're on it. I'll keep digging alongside you.",
  relieved: "Bleeding has stopped. Let's confirm the fix holds.",
  celebrating: "Resolved! Want me to draft the postmortem?",
  thinking: "Give me a moment, I'm pulling context.",
};
