/**
 * Captures the README screenshots from a running Pulse (npm run dev) using your installed Chrome.
 *   node scripts/screenshots.mjs <warRoomIncidentId>
 * Writes docs/dashboard.png, docs/war-room.png and docs/ember.png.
 */
import { chromium } from "playwright-core";

const WEB = process.env.PULSE_WEB ?? "http://localhost:5173";
const incidentId = process.argv[2];
if (!incidentId) throw new Error("usage: node scripts/screenshots.mjs <warRoomIncidentId>");

const { token } = await (
  await fetch(`${WEB}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Riley" }),
  })
).json();

const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark", reducedMotion: "reduce" });
await context.addInitScript(([t]) => {
  localStorage.setItem("pulse.token", t);
  localStorage.setItem("pulse.name", "Riley");
}, [token]);
const page = await context.newPage();

// Dashboard
await page.goto(WEB);
await page.getByText("Live", { exact: true }).waitFor();
await page.getByText(/#\d+/).first().waitFor();
await page.waitForTimeout(500);
await page.screenshot({ path: "docs/dashboard.png", clip: { x: 0, y: 0, width: 1440, height: 610 } });

// War room, scrolled so Ember's triage is in view
await page.goto(`${WEB}/incidents/${incidentId}`);
await page.getByText("triaged the incident").last().waitFor();
await page.waitForTimeout(800); // let the auto-scroll settle
await page.evaluate(() => {
  const cards = [...document.querySelectorAll("div")].filter((d) => d.textContent?.startsWith("Embertriaged the incident"));
  cards.at(-1)?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(400);
await page.screenshot({ path: "docs/war-room.png" });

// Ember on its own, from the sign-in page
const login = await browser.newPage({ deviceScaleFactor: 3, colorScheme: "dark", reducedMotion: "reduce" });
await login.goto(`${WEB}/login`);
await login.getByRole("img", { name: /Ember is/ }).screenshot({ path: "docs/ember.png", omitBackground: true });

await browser.close();
console.log("wrote docs/dashboard.png, docs/war-room.png, docs/ember.png");
