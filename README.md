# 🔥 Pulse: the incident war room with an AI on-call teammate

When production breaks, every engineering org runs the same play: alerts fire, people pile into a channel, someone hunts for the last deploy, someone else searches old postmortems, and the fix takes longer than it should. **Pulse** turns that into one real-time war room, staffed by **Ember**: a small, calm flame who triages every new incident before the first human arrives.

- **Alerts in, incidents out.** An Alertmanager-compatible webhook de-duplicates alert storms into one incident (enforced by the database, so it holds across replicas).
- **A live war room.** Timeline, status changes, notes and who's present stream to everyone over WebSockets.
- **Ember, the AI teammate.** On every new incident, Ember (Claude with tool use) reads the timeline, checks recent deploys, opens the runbook and searches past incidents, then posts a triage: likely cause, evidence, next steps, and "seen before?". Every lookup Ember makes shows up in the timeline, so responders can check its reasoning.
- **Postmortems in one click,** drafted from the timeline in a blameless format.
- **Reliability metrics:** MTTA, MTTR and a 14-day trend on the dashboard.
- **Ember has moods.** The flame's face and motion reflect the on-call picture (calm, alert, focused, relieved, celebrating, thinking), so you can read the state of production at a glance.

## Architecture

```mermaid
flowchart LR
  M[Monitoring<br/>Alertmanager / Grafana] -- webhook --> N
  B[Browsers] -- HTTPS + WebSocket --> N[nginx]
  N --> A1[API replica 1]
  N --> A2[API replica 2]
  A1 & A2 --> PG[(Postgres 16<br/>pg_trgm)]
  A1 & A2 <--> R[(Redis<br/>pub/sub · presence · locks)]
  A1 & A2 -- tool use --> C[Claude API<br/>Ember]
```

| Layer | Choice | Why |
|---|---|---|
| Frontend | React 19, Vite, TypeScript, TanStack Query, Tailwind v4 | Server state is cached and patched live from socket events instead of refetched |
| API | Node 22, Fastify 5, Zod, JWT, rate limiting | Typed validation at every boundary; structured logs with request IDs |
| Real time | WebSockets with Redis pub/sub fan-out | Any replica can serve any user; no sticky sessions |
| Data | Postgres 16: partial unique index, `pg_trgm` similarity, advisory-locked migrations | Correctness lives in the database, not in hope |
| AI | Claude via the Anthropic SDK tool runner, with read-only tools | Grounded answers with visible evidence, bounded cost |
| Ops | Docker Compose (2 API replicas + nginx), health and readiness probes, GitHub Actions | Same topology locally and in CI |

## Engineering decisions worth discussing

- **Alert de-duplication is atomic.** `CREATE UNIQUE INDEX … ON incidents (fingerprint) WHERE status <> 'resolved'` plus `INSERT … ON CONFLICT DO NOTHING` means 25 concurrent copies of one alert produce exactly one incident. There's an integration test for it, and `npm run simulate -- storm 25` shows it live.
- **Horizontal scale for real time.** Each replica tracks only its own sockets; every write is published to Redis and every replica forwards it to its local room members. Presence is a Redis sorted set scored by heartbeat time, so a crashed replica's users disappear within 45 seconds.
- **The state machine is enforced on the server** (`triggered → acknowledged → mitigated → resolved`, with `resolved` terminal) inside a `SELECT … FOR UPDATE` transaction. Skipping a state backfills its timestamps so MTTA and MTTR stay honest.
- **The AI is safe by design:**
  - Ember's tools are **read-only**: it advises, and humans change state.
  - Alert payloads and notes are treated as untrusted data in the system prompt (a prompt-injection defense).
  - A **cluster-wide Redis lock** allows one Ember run per incident at a time.
  - Ember endpoints are **rate limited per user** to cap token spend.
  - Server-side **refusal fallbacks** are on, and failures surface in the room as a friendly message instead of silence.
  - Quick questions run at `effort: low` and triage or postmortems at `medium`.
- **It works with no API key.** Without Claude credentials, Ember runs deterministic heuristics over the same data with the same timeline traces. Tests use this mode, so CI needs no secrets.
- **Graceful shutdown** drains in-flight Ember runs before the database pool closes (a bug the integration tests caught).

## Run it

**Prerequisites:** Node 22+ and Docker.

```bash
cp .env.example .env          # add ANTHROPIC_API_KEY to make Ember use Claude
npm install
npm run infra:up              # Postgres + Redis
npm run dev                   # API on :4000, web on :5173
```

Open http://localhost:5173, sign in with any name, then use **Simulate an alert**. To run the whole production-like stack (2 API replicas behind nginx) instead:

```bash
docker compose up --build     # http://localhost:8080
```

**Ember modes** (`EMBER_MODE` in `.env`):
- `auto` (default): uses Claude when `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set.
- `live`: always uses Claude. This also works with an `ant auth login` profile.
- `offline`: never calls Claude.

The model is set by `EMBER_MODEL` (default `claude-opus-5-5`).

## Test

```bash
npm test --workspace apps/api                                                             # unit tests
TEST_DATABASE_URL=postgres://pulse:pulse@localhost:5432/postgres npm test --workspace apps/api  # + integration
```

The integration tests create and drop a throwaway database. They cover:
- auth
- alert-storm de-duplication
- Ember auto-triage finding the suspicious deploy and similar past incidents
- lifecycle rules
- the one-run-per-incident lock
- metrics

## API at a glance

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/alerts` | Alertmanager-style webhook (`X-Pulse-Webhook-Token`) |
| POST | `/api/auth/login` | Demo sign-in (name only, returns a JWT) |
| GET | `/api/overview` | Metrics, Ember's mood, scenarios |
| GET/POST | `/api/incidents` | List / declare |
| GET | `/api/incidents/:id` | Incident, timeline, allowed transitions, presence |
| POST | `/api/incidents/:id/status` | Transition (409 if not allowed) |
| POST | `/api/incidents/:id/notes` | Post a note |
| POST | `/api/incidents/:id/ember` | Ask Ember (202, answer arrives over the socket) |
| POST | `/api/incidents/:id/triage` · `/postmortem` | Ember tasks |
| WS | `/ws?token=` | `join` / `leave` / `heartbeat`; receives `event`, `incident`, `presence`, `ember_status` |
| GET | `/healthz` · `/readyz` | Liveness / readiness (DB, bus) |

## Roadmap

- SSO (OIDC) in place of the demo name-only sign-in
- Slack bridge, so the war room mirrors into a channel
- Embeddings (pgvector) alongside trigram search for similar incidents
- An eval set for Ember's triage quality, built from resolved incidents
- OpenTelemetry traces across API, Redis and Claude calls
