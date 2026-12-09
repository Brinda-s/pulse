import { fileURLToPath } from "node:url";
import type { Db } from "./pool.js";

const SERVICES = [
  {
    slug: "checkout-api", name: "Checkout API", tier: 1, owner_team: "Commerce",
    runbook: `Checkout API runbook
1. Check the checkout dashboard for p99 latency and 5xx by endpoint.
2. If a deploy went out in the last hour, roll back with \`deployctl rollback checkout-api\`.
3. Check pricing-engine and payments dependencies; open their dashboards.
4. If DB connections are saturated, scale read replicas and shed non-critical traffic with the \`checkout.degraded\` flag.`,
  },
  {
    slug: "payments", name: "Payments", tier: 1, owner_team: "Payments Platform",
    runbook: `Payments runbook
1. Check the processor status pages and our authorization success rate.
2. If one processor is timing out, fail over with \`payctl route --primary=backup\`.
3. Never retry captures blindly; idempotency keys must be preserved.
4. Page the Payments Platform secondary for any SEV1.`,
  },
  {
    slug: "search", name: "Search", tier: 2, owner_team: "Discovery",
    runbook: `Search runbook
1. Check pod restarts and memory usage on the search dashboard.
2. If pods are OOMKilled after a config change, revert the cache size setting.
3. Search can serve stale results from the CDN; enable \`search.serve_stale\` to protect users.`,
  },
  {
    slug: "auth-gateway", name: "Auth Gateway", tier: 1, owner_team: "Identity",
    runbook: `Auth Gateway runbook
1. Check login success rate and token issuance latency.
2. For certificate problems, check cert-manager logs and ACME challenge reachability.
3. Manual cert renewal: \`certctl renew auth.internal --force\`.`,
  },
  {
    slug: "notifications", name: "Notifications", tier: 3, owner_team: "Engagement",
    runbook: `Notifications runbook
1. Check queue depth on the notifications consumer.
2. If the email provider is throttling, pause marketing sends with \`notif.pause_bulk\`.
3. Transactional messages (receipts, OTPs) must keep flowing.`,
  },
];

// [service, title, severity, summary, resolution, daysAgo, minutesToAck, minutesToResolve]
const HISTORY: Array<[string, string, string, string, string, number, number, number]> = [
  ["checkout-api", "Checkout p99 latency above 2s", "SEV2", "Latency spike on POST /checkout after deploy", "Rolled back v2.11.0; new pricing client retried without backoff and saturated the connection pool", 27, 4, 38],
  ["payments", "Payments error rate above 5%", "SEV1", "Card processor timeouts", "Failed over to backup processor; primary had a regional outage", 25, 2, 51],
  ["search", "Search pods restarting (OOMKilled)", "SEV3", "Memory pressure on search pods", "Reverted index cache size from 4GB to 2GB; limit was 3Gi", 24, 9, 44],
  ["notifications", "Email delivery delayed", "SEV3", "Queue backlog on notifications consumer", "Paused bulk marketing sends; provider throttling lifted after 30m", 23, 12, 95],
  ["auth-gateway", "Login success rate dropped", "SEV2", "Token issuance slow", "Redis cache eviction storm; raised maxmemory and warmed cache", 21, 5, 63],
  ["checkout-api", "Checkout 5xx on cart service", "SEV2", "Cart dependency returning 503", "Cart service autoscaler misconfigured; raised min replicas to 6", 20, 6, 41],
  ["payments", "Refunds stuck in pending", "SEV3", "Refund worker not consuming", "Worker deadlocked on DB advisory lock; restarted and added lock timeout", 18, 15, 120],
  ["search", "Search latency degraded", "SEV3", "Slow queries after reindex", "Reindex job ran during peak; moved to off-peak window", 17, 8, 52],
  ["checkout-api", "Checkout DB connections saturated", "SEV2", "Connection pool exhausted", "Long-running analytics query on primary; moved to replica and added statement timeout", 15, 3, 34],
  ["auth-gateway", "TLS certificate for auth.internal expires in 24h", "SEV3", "cert-manager renewal failing", "ACME HTTP-01 challenge blocked by new WAF rule; allowed /.well-known path and renewed", 14, 20, 75],
  ["notifications", "SMS OTP delivery failing", "SEV2", "OTP provider 429s", "Shifted OTP traffic to secondary SMS provider", 12, 4, 29],
  ["payments", "Payments latency high", "SEV3", "Fraud check slow", "Fraud model service cold start after deploy; added warm-up probe", 11, 10, 48],
  ["checkout-api", "Checkout p99 latency above 2s", "SEV2", "Latency regression", "Rolled back v2.12.3; N+1 query in promotions lookup", 9, 5, 33],
  ["search", "Search returning empty results", "SEV2", "Index alias pointed at empty index", "Repointed alias to previous index; added alias swap check to pipeline", 8, 3, 22],
  ["auth-gateway", "SSO login loop", "SEV2", "Cookie domain misconfigured", "Reverted cookie SameSite change", 7, 6, 40],
  ["notifications", "Push notifications duplicated", "SEV4", "Consumer retried without idempotency", "Added idempotency key on push send", 6, 30, 180],
  ["payments", "Payments error rate above 5%", "SEV1", "3DS challenge failures", "Issuer-side ACS outage; enabled frictionless fallback for low-risk transactions", 5, 2, 46],
  ["checkout-api", "Checkout feature flag service unreachable", "SEV3", "Flag SDK timeouts", "Flag service DNS TTL issue; SDK now falls back to cached defaults", 4, 7, 31],
  ["search", "Search pods OOMKilled during reindex", "SEV3", "Reindex memory spike", "Lowered reindex batch size and raised memory limit to 4Gi", 3, 11, 58],
  ["auth-gateway", "Elevated 401s from mobile app", "SEV3", "Clock skew on token validation", "Increased allowed clock skew to 60s; NTP fixed on two nodes", 2, 9, 37],
  ["checkout-api", "Checkout tax calculation errors", "SEV3", "Tax provider schema change", "Pinned tax provider API version", 1, 6, 27],
];

export async function seedIfEmpty(db: Db): Promise<boolean> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Replicas booting together against a fresh database: only one seeds.
    await client.query("SELECT pg_advisory_xact_lock(424243)");
    const { rows } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM services");
    if (rows[0]!.n > 0) {
      await client.query("ROLLBACK");
      return false;
    }
    const ids: Record<string, number> = {};
    for (const s of SERVICES) {
      const r = await client.query<{ id: number }>(
        "INSERT INTO services (slug, name, tier, owner_team, runbook) VALUES ($1,$2,$3,$4,$5) RETURNING id",
        [s.slug, s.name, s.tier, s.owner_team, s.runbook],
      );
      ids[s.slug] = r.rows[0]!.id;
    }
    const deploys: Array<[string, string, string, string, number]> = [
      ["checkout-api", "v2.13.0", "sam", "Promotions cache warmup", 72],
      ["payments", "v8.4.2", "ana", "Upgrade processor SDK", 40],
      ["search", "v5.2.9", "li", "Ranking tweak for new arrivals", 30],
      ["notifications", "v3.0.1", "ravi", "Template engine bump", 5],
    ];
    for (const [svc, version, author, summary, hoursAgo] of deploys) {
      await client.query(
        "INSERT INTO deploys (service_id, version, author, summary, deployed_at) VALUES ($1,$2,$3,$4, now() - make_interval(hours => $5))",
        [ids[svc], version, author, summary, hoursAgo],
      );
    }
    for (const [svc, title, sev, summary, resolution, daysAgo, ack, res] of HISTORY) {
      const r = await client.query<{ id: number }>(
        `INSERT INTO incidents (title, severity, status, service_id, summary, resolution, commander, alert_count,
                                created_at, acknowledged_at, mitigated_at, resolved_at)
         VALUES ($1,$2,'resolved',$3,$4,$5,'oncall',1,
                 now() - make_interval(days => $6),
                 now() - make_interval(days => $6) + make_interval(mins => $7),
                 now() - make_interval(days => $6) + make_interval(mins => $8 - 5),
                 now() - make_interval(days => $6) + make_interval(mins => $8))
         RETURNING id, created_at`,
        [title, sev, ids[svc], summary, resolution, daysAgo, ack, res],
      );
      await client.query(
        "INSERT INTO incident_events (incident_id, kind, author, body, created_at) SELECT $1, 'status', 'oncall', $2, resolved_at FROM incidents WHERE id = $1",
        [r.rows[0]!.id, `oncall resolved the incident: ${resolution}`],
      );
    }
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// `npm run seed` entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { createPool, migrate } = await import("./pool.js");
  const db = createPool(process.env.DATABASE_URL ?? "postgres://pulse:pulse@localhost:5432/pulse");
  await migrate(db);
  console.log((await seedIfEmpty(db)) ? "Seeded." : "Already seeded.");
  await db.end();
}
