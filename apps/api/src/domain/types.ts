export const SEVERITIES = ["SEV1", "SEV2", "SEV3", "SEV4"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const STATUSES = ["triggered", "acknowledged", "mitigated", "resolved"] as const;
export type Status = (typeof STATUSES)[number];

export type EventKind =
  | "alert"
  | "status"
  | "note"
  | "ember"
  | "ember_tool"
  | "postmortem"
  | "system";

export interface Incident {
  id: number;
  title: string;
  severity: Severity;
  status: Status;
  service_id: number | null;
  service_slug: string | null;
  service_name: string | null;
  fingerprint: string | null;
  summary: string;
  resolution: string | null;
  commander: string | null;
  alert_count: number;
  created_at: string;
  acknowledged_at: string | null;
  mitigated_at: string | null;
  resolved_at: string | null;
}

export interface IncidentEvent {
  id: number;
  incident_id: number;
  kind: EventKind;
  author: string;
  body: string;
  meta: Record<string, unknown>;
  created_at: string;
}
