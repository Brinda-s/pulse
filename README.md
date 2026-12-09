<div align="center">

<img src="docs/ember.png" width="110" alt="Ember, Pulse's AI on-call teammate" />

# Pulse

**The incident war room where an AI teammate triages every outage before the first human arrives.**

[![CI](https://github.com/Brinda-s/pulse/actions/workflows/ci.yml/badge.svg)](https://github.com/Brinda-s/pulse/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61dafb?logo=react&logoColor=black)
![Node 22](https://img.shields.io/badge/Node-22-5fa04e?logo=node.js&logoColor=white)
![Postgres 16](https://img.shields.io/badge/Postgres-16-4169e1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-pub%2Fsub-dc382d?logo=redis&logoColor=white)
![Claude](https://img.shields.io/badge/AI-Claude%20tool%20use-d97757)

[Quick start](#quick-start) · [How it works](#architecture) · [Engineering highlights](#engineering-highlights) · [Bugs testing caught](#bugs-the-tests-caught)

</div>

<br />

![Ember spotting that a bad deploy which was already rolled back is live again](docs/war-room.png)

<p align="center"><sub>Ember triaging a checkout latency alert. It checked deploys, the runbook and incident history, then noticed the suspect version was already rolled back once before.</sub></p>

## Why Pulse

Every company that runs software has the same 3 a.m. ritual: alerts fire, people pile into a channel, someone hunts for the last deploy, someone else digs through old postmortems, and the fix takes longer than it should.

Pulse turns that into **one real-time war room**, staffed by **Ember**, a small, calm flame who:

- **triages every new incident in seconds:** reads the timeline, checks recent deploys, opens the runbook and searches past incidents;
- **shows its work:** every lookup appears in the timeline, so responders can check the evidence instead of trusting a black box;
- **remembers history:** it noticed that version `v2.14.1` had been rolled back in incident #22 and was now live again (screenshot above);
- **writes the postmortem** from the timeline in one click;
- **wears its mood on its face,** so you can read the state of production at a glance.

| Mood | When |
|---|---|
| 😊 calm | Nothing open |
| 😮 alert | A new SEV1/SEV2 nobody has acknowledged |
| 😤 focused | The team is working it |
| 😌 relieved | Impact is mitigated |
| 🥳 celebrating | Resolved |
| 🤔 thinking | Ember is gathering evidence |

## What you get

![Pulse dashboard with live incidents, MTTA, MTTR and a 14-day trend](docs/dashboard.png)

- **Alerts in, incidents out:** an Alertmanager-compatible webhook. 25 copies of the same alert at once become **one** incident.
- **Live war room:** the timeline, status changes, notes and who's online stream to everyone over WebSockets.
- **A real incident lifecycle:** triggered → acknowledged → mitigated → resolved, enforced on the server.
- **Reliability metrics:** MTTA, MTTR and a 14-day trend, computed in SQL.
- **Ask Ember anything:** "any recent deploys?", "has this happened before?", "who owns this?"

## Architecture

```mermaid
flowchart LR
  M[Monitoring<br/>Alertmanager / Grafana] -- webhook --> N
  B[Browsers] -- HTTPS + WebSocket --> N[nginx]
  N --> A1[API replica 1]
  N --> A2[API replica 2]
  A1 & A2 --> PG[(Postgres 16<br/>pg_trgm)]
  A1 & A2 <--> R[(Redis<br/>pub/sub · presence · locks)]
  A1 & A2 -- tool use --> C[Claude<br/>Ember]
```

| Layer | Choice | Why |
|---|---|---|
| Frontend | React 19, Vite, TypeScript, TanStack Query, Tailwind v4 | Server state is cached and patched live from socket events, not refetched |
| API | Node 22, Fastify 5, Zod, JWT, rate limiting | Typed validation at every boundary; structured logs with request IDs |
| Real time | WebSockets with Redis pub/sub fan-out | Any replica can serve any user, with no sticky sessions |
| Data | Postgres 16: partial unique index, `pg_trgm`, advisory locks | Correctness enforced by the database, not by hope |
| AI | Claude through the Anthropic SDK tool runner, with 4 read-only tools | Grounded answers with visible evidence and bounded cost |
| Ops | Docker Compose (2 API replicas + nginx), health/readiness probes, GitHub Actions | The same topology locally and in CI |

## Engineering highlights

**Alert de-duplication that holds under concurrency.** A partial unique index (`UNIQUE (fingerprint) WHERE status <> 'resolved'`) plus `INSERT … ON CONFLICT DO NOTHING` makes "open an incident unless one is open" atomic. A test fires 15 identical alerts in parallel and asserts exactly one incident.

**Storms don't bury the room.** Every repeat is counted, but at most one "fired again" line is written per incident every 5 minutes. The count update takes the row lock, so concurrent repeats line up behind it and exactly one line is written. The UI also folds runs of repeats into a single "×N" row.

**WebSockets that scale horizontally.** Each replica tracks only its own sockets, and every write is published to Redis and relayed to every replica's room members. Verified with two replicas: a note written through replica 1 reached a browser connected to replica 2. Presence is a Redis sorted set scored by heartbeat time, so users on a crashed replica drop off within 45 seconds.

**It survives its own database going away.** Idle connection errors are handled instead of crashing the process. Connections and queries have timeouts, and `/readyz` bounds each check, so when Postgres is down it answers **503 in about 14 ms** instead of hanging. When Postgres returns, the API recovers without a restart, and the dashboard shows a clear error banner in the meantime.

**An AI teammate that's safe to put in production:**
- **Read-only tools:** Ember advises and humans change state.
- **Untrusted input stays data:** alert payloads and notes are marked as data in the system prompt, as a prompt-injection defence.
- **One run per incident:** a cluster-wide Redis lock prevents duplicate runs, and per-user rate limits cap token spend.
- **Fallbacks:** server-side refusal fallbacks are enabled, and runs that stop early are reported as incomplete instead of being posted as answers.
- **Right-sized effort:** `low` for quick questions, `medium` for triage and postmortems.
- **Works without an API key:** deterministic heuristics run over the same data and write the same timeline traces, so the demo and CI need no secrets.

**Evidence-first triage.** Past incidents whose fix names a version that is deployed now rank first, and exact version matching (`v2.14.1` ≠ `v2.14.10`) lets Ember flag a re-deployed bad release with high confidence.

**Secrets stay out of logs.** The WebSocket's `?token=` and auth, webhook and cookie headers are redacted in request logs. A test sends a token and asserts it never appears in the log output.

## Bugs the tests caught

Building this with real tests surfaced bugs worth talking about:

| Bug | Symptom | Fix |
|---|---|---|
| Shutdown race | In-flight Ember runs wrote to a closed database pool | Graceful shutdown drains Ember's work first |
| Seeding race | Two replicas booting together both tried to seed | Seeding runs under a Postgres advisory lock |
| Unhandled pool error | A Postgres restart **crashed the API process** | A pool `error` handler, plus timeouts |
| Token in logs | Every WebSocket connect logged a valid session token | URL and header redaction, plus a test |
| Alert storm noise | 25 alerts wrote 24 identical timeline rows | A throttle under the row lock, plus a grouped UI |
| Half-finished AI answer | When the tool loop hit its step limit, Claude's unfinished sentence was posted as the answer | Treat any stop other than `end_turn` as incomplete |
| React effect cleanup | The war room went blank after re-running triage (`scrollIntoView` returns a Promise in new Chrome) | Never return a value from an effect |

## Quick start

**Prerequisites:** Node 22+ and Docker.

```bash
git clone https://github.com/Brinda-s/pulse && cd pulse
cp .env.example .env
npm install
npm run infra:up        # Postgres + Redis in Docker
npm run dev             # API :4000 · web :5173
```

Open **http://localhost:5173**, sign in with any name, and click **Simulate an alert**. Or fire alerts the way a monitoring system would:

```bash
npm run simulate -- checkout-latency   # a bad deploy Ember will blame
npm run simulate -- storm 25           # 25 concurrent alerts → 1 incident
```

**Production-like stack** (2 API replicas behind nginx):

```bash
docker compose up --build              # http://localhost:8080
```

**Use Claude for Ember.** Set `ANTHROPIC_API_KEY` in `.env`, or sign in with `ant auth login` and set `EMBER_MODE=live`. Without either, Ember runs its offline heuristics. The model is set by `EMBER_MODEL` (default `claude-opus-5-5`).

## Tests

```bash
TEST_DATABASE_URL=postgres://pulse:pulse@localhost:5432/postgres npm test --workspace apps/api
```

There are 24 tests. Each integration run creates and drops its own Postgres database. They cover:
- auth;
- concurrent alert de-duplication and storm throttling;
- the incident lifecycle;
- Ember's offline triage, including re-deploy detection;
- the one-run-per-incident lock;
- metrics;
- log redaction;
- **Ember's live Claude path, end to end.**

The live-path test runs against a local stand-in for the Messages API (with message-thread support). It checks the request shape, that parallel tool calls run against Postgres and return together, the thread continuation and the posted answer, and the step-limit guard. No tokens are spent. CI runs typecheck, all tests against Postgres, both builds and both Docker images.

## Project layout

```
apps/
  api/            Fastify API, WebSocket gateway, Ember
    src/domain/   pure logic: lifecycle, alert parsing, moods, scenarios
    src/ember/    tools, prompts, live agent, offline heuristics
    src/db/       pool, migrations, seed data
    test/         unit + integration tests
  web/            React app: dashboard, war room, Ember character
scripts/          README screenshot capture
docker-compose.yml, nginx config, CI workflow
```

<details>
<summary><b>API reference</b></summary>

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/alerts` | Alertmanager-style webhook (`X-Pulse-Webhook-Token`) |
| POST | `/api/auth/login` | Demo sign-in (name only, returns a JWT) |
| GET | `/api/overview` | Metrics, Ember's mood, scenarios |
| GET/POST | `/api/incidents` | List / declare |
| GET | `/api/incidents/:id` | Incident, timeline, allowed transitions, presence |
| POST | `/api/incidents/:id/status` | Transition (409 if not allowed) |
| POST | `/api/incidents/:id/notes` | Post a note |
| POST | `/api/incidents/:id/ember` | Ask Ember (202; the answer arrives over the socket) |
| POST | `/api/incidents/:id/triage` · `/postmortem` | Ember tasks |
| WS | `/ws?token=` | `join` / `leave` / `heartbeat`; receives `event`, `incident`, `presence`, `ember_status` |
| GET | `/healthz` · `/readyz` | Liveness / readiness (DB, bus) |

</details>

## Roadmap

- SSO (OIDC) in place of the demo name-only sign-in
- Slack bridge, so the war room mirrors into a channel
- pgvector embeddings alongside trigram search for similar incidents
- An eval set scoring Ember's triage against resolved incidents
- OpenTelemetry traces across the API, Redis and Claude calls

<sub>Screenshots are captured from a running instance with `node scripts/screenshots.mjs <incidentId>`.</sub>
