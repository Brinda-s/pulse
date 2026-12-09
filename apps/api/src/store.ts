import type { Bus } from "./bus.js";
import type { Db } from "./db/pool.js";
import { adjustForTier, fingerprintOf, severityOf, titleOf, type Alert } from "./domain/alerts.js";
import { canTransition, timestampsFor } from "./domain/lifecycle.js";
import type { EventKind, Incident, IncidentEvent, Severity, Status } from "./domain/types.js";

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** Repeats of an open incident's alert write at most one timeline line per window. */
export const REPEAT_WINDOW_MINUTES = 5;

const INCIDENT_SELECT = `
  SELECT i.*, s.slug AS service_slug, s.name AS service_name
  FROM incidents i LEFT JOIN services s ON s.id = i.service_id`;

export interface Service {
  id: number;
  slug: string;
  name: string;
  tier: number;
  owner_team: string;
  runbook: string;
}

export interface Deploy {
  id: number;
  service_slug: string;
  version: string;
  author: string;
  summary: string;
  deployed_at: string;
}

export interface Metrics {
  open: number;
  openBySeverity: Record<Severity, number>;
  last30d: number;
  mttaMinutes: number | null;
  mttrMinutes: number | null;
  daily: Array<{ day: string; count: number }>;
}

export class Store {
  constructor(
    readonly db: Db,
    readonly bus: Bus,
  ) {}

  // ---------- reads ----------

  async listServices(): Promise<Service[]> {
    const { rows } = await this.db.query<Service>("SELECT * FROM services ORDER BY tier, name");
    return rows;
  }

  async serviceBySlug(slug: string): Promise<Service | null> {
    const { rows } = await this.db.query<Service>("SELECT * FROM services WHERE slug = $1", [slug]);
    return rows[0] ?? null;
  }

  async listIncidents(filter: "open" | "resolved" | "all" = "all", limit = 50): Promise<Incident[]> {
    const where =
      filter === "open" ? "WHERE i.status <> 'resolved'" : filter === "resolved" ? "WHERE i.status = 'resolved'" : "";
    const { rows } = await this.db.query<Incident>(
      `${INCIDENT_SELECT} ${where}
       ORDER BY (i.status = 'resolved'), i.severity, i.created_at DESC LIMIT $1`,
      [limit],
    );
    return rows;
  }

  async getIncident(id: number): Promise<Incident> {
    const { rows } = await this.db.query<Incident>(`${INCIDENT_SELECT} WHERE i.id = $1`, [id]);
    if (!rows[0]) throw new HttpError(404, `Incident ${id} not found`);
    return rows[0];
  }

  async getEvents(incidentId: number, afterId = 0): Promise<IncidentEvent[]> {
    const { rows } = await this.db.query<IncidentEvent>(
      "SELECT * FROM incident_events WHERE incident_id = $1 AND id > $2 ORDER BY id LIMIT 500",
      [incidentId, afterId],
    );
    return rows;
  }

  /** Trigram similarity over title, summary and resolution of past resolved incidents. */
  async similarIncidents(query: string, excludeId?: number, limit = 3) {
    const { rows } = await this.db.query<
      Pick<Incident, "id" | "title" | "severity" | "resolution" | "service_slug" | "created_at"> & {
        score: number;
      }
    >(
      `SELECT i.id, i.title, i.severity, i.resolution, s.slug AS service_slug, i.created_at,
              round(similarity(i.title || ' ' || i.summary || ' ' || coalesce(i.resolution, ''), $1)::numeric, 3)::float AS score
       FROM incidents i LEFT JOIN services s ON s.id = i.service_id
       WHERE i.status = 'resolved' AND i.id <> coalesce($2, -1)
       ORDER BY score DESC, i.created_at DESC -- equal scores: the most recent precedent wins
       LIMIT $3`,
      [query, excludeId ?? null, limit],
    );
    return rows.filter((r) => r.score > 0.05);
  }

  async recentDeploys(serviceSlug: string, hours = 24): Promise<Deploy[]> {
    const { rows } = await this.db.query<Deploy>(
      `SELECT d.id, s.slug AS service_slug, d.version, d.author, d.summary, d.deployed_at
       FROM deploys d JOIN services s ON s.id = d.service_id
       WHERE s.slug = $1 AND d.deployed_at > now() - make_interval(hours => $2)
       ORDER BY d.deployed_at DESC LIMIT 10`,
      [serviceSlug, hours],
    );
    return rows;
  }

  async metrics(): Promise<Metrics> {
    const [open, window, daily] = await Promise.all([
      this.db.query<{ severity: Severity; n: number }>(
        "SELECT severity, count(*)::int AS n FROM incidents WHERE status <> 'resolved' GROUP BY severity",
      ),
      this.db.query<{ total: number; mtta: number | null; mttr: number | null }>(
        `SELECT count(*)::int AS total,
                avg(extract(epoch FROM acknowledged_at - created_at) / 60)::float AS mtta,
                avg(extract(epoch FROM resolved_at - created_at) / 60)
                  FILTER (WHERE resolved_at IS NOT NULL)::float AS mttr
         FROM incidents WHERE created_at > now() - interval '30 days'`,
      ),
      this.db.query<{ day: string; count: number }>(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day, count(i.id)::int AS count
         FROM generate_series(current_date - 13, current_date, interval '1 day') d
         LEFT JOIN incidents i ON i.created_at::date = d::date
         GROUP BY d ORDER BY d`,
      ),
    ]);
    const openBySeverity: Record<Severity, number> = { SEV1: 0, SEV2: 0, SEV3: 0, SEV4: 0 };
    for (const r of open.rows) openBySeverity[r.severity] = r.n;
    const w = window.rows[0];
    const round = (v: number | null | undefined) => (v == null ? null : Math.round(v * 10) / 10);
    return {
      open: Object.values(openBySeverity).reduce((a, b) => a + b, 0),
      openBySeverity,
      last30d: w?.total ?? 0,
      mttaMinutes: round(w?.mtta),
      mttrMinutes: round(w?.mttr),
      daily: daily.rows,
    };
  }

  // ---------- writes (each publishes to the bus after commit) ----------

  async addEvent(
    incidentId: number,
    kind: EventKind,
    author: string,
    body: string,
    meta: Record<string, unknown> = {},
  ): Promise<IncidentEvent> {
    const { rows } = await this.db.query<IncidentEvent>(
      `INSERT INTO incident_events (incident_id, kind, author, body, meta)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [incidentId, kind, author, body, JSON.stringify(meta)],
    );
    const event = rows[0]!;
    await this.bus.publish({ room: `incident:${incidentId}`, payload: { type: "event", event } });
    return event;
  }

  async createIncident(input: {
    title: string;
    severity: Severity;
    serviceSlug?: string;
    summary?: string;
    author: string;
  }): Promise<Incident> {
    const service = input.serviceSlug ? await this.serviceBySlug(input.serviceSlug) : null;
    if (input.serviceSlug && !service) throw new HttpError(400, `Unknown service ${input.serviceSlug}`);
    const { rows } = await this.db.query<{ id: number }>(
      `INSERT INTO incidents (title, severity, service_id, summary, commander)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.title, input.severity, service?.id ?? null, input.summary ?? "", input.author],
    );
    const id = rows[0]!.id;
    await this.addEvent(id, "system", input.author, `${input.author} declared the incident (${input.severity}).`);
    await this.announce(id);
    return this.getIncident(id);
  }

  /**
   * Alert ingest with de-duplication. The partial unique index makes
   * "open a new incident unless one is already open for this fingerprint" atomic.
   */
  async ingestAlert(alert: Alert): Promise<{ incident: Incident | null; created: boolean }> {
    const fingerprint = fingerprintOf(alert);
    const service = await this.serviceBySlug(alert.labels.service);
    const severity = adjustForTier(severityOf(alert), service?.tier);

    if (alert.status === "firing") {
      const inserted = await this.db.query<{ id: number }>(
        `INSERT INTO incidents (title, severity, service_id, fingerprint, summary, alert_count)
         VALUES ($1, $2, $3, $4, $5, 1)
         ON CONFLICT (fingerprint) WHERE status <> 'resolved' AND fingerprint IS NOT NULL DO NOTHING
         RETURNING id`,
        [titleOf(alert), severity, service?.id ?? null, fingerprint, alert.annotations.description ?? ""],
      );
      if (inserted.rows[0]) {
        const id = inserted.rows[0].id;
        await this.addEvent(id, "alert", "alertmanager", `🔔 ${titleOf(alert)}`, {
          labels: alert.labels,
          annotations: alert.annotations,
        });
        await this.announce(id);
        return { incident: await this.getIncident(id), created: true };
      }
    }

    const existing = await this.db.query<{ id: number }>(
      "SELECT id FROM incidents WHERE fingerprint = $1 AND status <> 'resolved'",
      [fingerprint],
    );
    const id = existing.rows[0]?.id;
    if (!id) return { incident: null, created: false }; // "resolved" for an incident already closed
    if (alert.status === "firing") {
      await this.recordRepeat(id, titleOf(alert));
    } else {
      await this.addEvent(id, "alert", "alertmanager", `✅ Alert cleared: ${titleOf(alert)}`);
    }
    await this.announce(id);
    return { incident: await this.getIncident(id), created: false };
  }

  /**
   * Count every repeat, but write at most one "fired again" line per incident per window.
   * An alert storm shouldn't bury the humans' notes. The UPDATE takes the incident's row
   * lock, so concurrent repeats queue up and only the first in a window inserts.
   */
  private async recordRepeat(id: number, title: string) {
    const client = await this.db.connect();
    let event: IncidentEvent | undefined;
    try {
      await client.query("BEGIN");
      const counted = await client.query<{ alert_count: number }>(
        "UPDATE incidents SET alert_count = alert_count + 1 WHERE id = $1 RETURNING alert_count",
        [id],
      );
      const total = counted.rows[0]!.alert_count;
      const inserted = await client.query<IncidentEvent>(
        `INSERT INTO incident_events (incident_id, kind, author, body, meta)
         SELECT $1, 'alert', 'alertmanager', $2, $3
         WHERE NOT EXISTS (
           SELECT 1 FROM incident_events
           WHERE incident_id = $1 AND kind = 'alert' AND meta->>'repeat' = 'true'
             AND created_at > now() - make_interval(mins => $4))
         RETURNING *`,
        [id, `🔁 Alert fired again: ${title} (${total} total)`, JSON.stringify({ repeat: true, count: total }), REPEAT_WINDOW_MINUTES],
      );
      event = inserted.rows[0];
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    if (event) await this.bus.publish({ room: `incident:${id}`, payload: { type: "event", event } });
  }

  async transition(id: number, to: Status, actor: string, note?: string): Promise<Incident> {
    const client = await this.db.connect();
    let from: Status;
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ status: Status }>(
        "SELECT status FROM incidents WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!rows[0]) throw new HttpError(404, `Incident ${id} not found`);
      from = rows[0].status;
      if (!canTransition(from, to)) throw new HttpError(409, `Cannot move incident from ${from} to ${to}`);
      const stamps = timestampsFor(to)
        .map((c) => `${c} = coalesce(${c}, now())`)
        .join(", ");
      await client.query(
        `UPDATE incidents SET status = $2 ${stamps ? ", " + stamps : ""},
           commander = coalesce(commander, $3),
           resolution = CASE WHEN $2 = 'resolved' THEN coalesce($4, resolution) ELSE resolution END
         WHERE id = $1`,
        [id, to, actor, note ?? null],
      );
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    await this.addEvent(id, "status", actor, `${actor} moved the incident ${from} → ${to}${note ? `: ${note}` : ""}`, {
      from,
      to,
    });
    await this.announce(id);
    return this.getIncident(id);
  }

  /** Tell the room (and the dashboard) that the incident row changed. */
  async announce(id: number) {
    const incident = await this.getIncident(id);
    await this.bus.publish({ room: `incident:${id}`, payload: { type: "incident", incident } });
    await this.bus.publish({ room: "global", payload: { type: "incidents_changed", id } });
  }
}
