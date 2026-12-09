export type Severity = "SEV1" | "SEV2" | "SEV3" | "SEV4";
export type Status = "triggered" | "acknowledged" | "mitigated" | "resolved";
export type Mood = "calm" | "alert" | "focused" | "relieved" | "celebrating" | "thinking";

export interface Incident {
  id: number;
  title: string;
  severity: Severity;
  status: Status;
  service_slug: string | null;
  service_name: string | null;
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
  kind: "alert" | "status" | "note" | "ember" | "ember_tool" | "postmortem" | "system";
  author: string;
  body: string;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface Overview {
  metrics: {
    open: number;
    openBySeverity: Record<Severity, number>;
    last30d: number;
    mttaMinutes: number | null;
    mttrMinutes: number | null;
    daily: Array<{ day: string; count: number }>;
  };
  mood: Mood;
  moodLine: string;
  emberMode: "live" | "offline";
  scenarios: Array<{ id: string; label: string }>;
}

export interface Service {
  slug: string;
  name: string;
  tier: number;
  owner_team: string;
}

export interface IncidentDetail {
  incident: Incident;
  events: IncidentEvent[];
  allowedNext: Status[];
  presence: string[];
}

export type ServerMessage =
  | { type: "hello"; connId: string; name: string }
  | { type: "event"; room: string; event: IncidentEvent }
  | { type: "incident"; room: string; incident: Incident }
  | { type: "presence"; room: string; users: string[] }
  | { type: "ember_status"; room: string; state: "thinking" | "idle"; task: string | null }
  | { type: "incidents_changed"; room: string; id: number };
