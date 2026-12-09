/**
 * Fires alerts at the webhook like a monitoring system would.
 *   npm run simulate                      -> one random scenario
 *   npm run simulate -- payments-5xx      -> a named scenario
 *   npm run simulate -- storm 25          -> 25 duplicate alerts in parallel (tests de-duplication)
 */
import { SCENARIOS, type ScenarioName } from "../src/domain/scenarios.js";

const base = process.env.PULSE_API ?? `http://localhost:${process.env.PORT ?? 4000}`;
const token = process.env.WEBHOOK_TOKEN ?? "dev-webhook-token";
const names = Object.keys(SCENARIOS) as ScenarioName[];

async function fire(name: ScenarioName) {
  const res = await fetch(`${base}/api/alerts`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pulse-webhook-token": token },
    body: JSON.stringify({ alerts: [SCENARIOS[name].alert] }),
  });
  return { status: res.status, body: await res.json() };
}

const [arg, countArg] = process.argv.slice(2);
if (arg === "storm") {
  const n = Number(countArg ?? 20);
  const results = await Promise.all(Array.from({ length: n }, () => fire("payments-5xx")));
  const ids = new Set(results.flatMap((r) => r.body.results.map((x: { incidentId: number }) => x.incidentId)));
  console.log(`${n} alerts fired concurrently -> ${ids.size} incident(s): ${[...ids].join(", ")}`);
} else {
  const name = (arg as ScenarioName) ?? names[Math.floor(Math.random() * names.length)];
  if (!SCENARIOS[name]) throw new Error(`Unknown scenario. Pick one of: ${names.join(", ")}`);
  console.log(name, await fire(name));
}
