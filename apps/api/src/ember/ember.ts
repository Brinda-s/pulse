import Anthropic from "@anthropic-ai/sdk";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import { HttpError, type Store } from "../store.js";
import { emberTools } from "./tools.js";
import { EMBER_SYSTEM, POSTMORTEM_TASK, TRIAGE_TASK, askTask } from "./prompts.js";
import { runOffline } from "./offline.js";

export type EmberTask =
  | { kind: "triage" }
  | { kind: "ask"; question: string; askedBy: string }
  | { kind: "postmortem" };

const LOCK_TTL_MS = 3 * 60_000;
const MAX_TOOL_ROUNDS = 8;

/** Claude's loop ended before a final answer (hit the step limit or the output cap). */
export class EmberIncomplete extends Error {
  constructor(readonly stopReason: string) {
    super(`Ember stopped before finishing (${stopReason})`);
  }
}

export class Ember {
  private client: Anthropic | null;
  private inflight = new Set<Promise<void>>();

  constructor(
    private store: Store,
    private config: Config,
    private log: FastifyBaseLogger,
  ) {
    this.client = config.emberLive ? new Anthropic({ maxRetries: 2, timeout: 120_000 }) : null;
  }

  get mode(): "live" | "offline" {
    return this.client ? "live" : "offline";
  }

  /**
   * Starts a task in the background. Returns false if Ember is already working on
   * this incident: the cluster-wide lock bounds cost and keeps answers from interleaving.
   */
  async start(incidentId: number, task: EmberTask): Promise<boolean> {
    const lock = `ember:${incidentId}`;
    if (!(await this.store.bus.tryLock(lock, LOCK_TTL_MS))) return false;
    const job = this.run(incidentId, task)
      .catch((err) => this.log.error({ err, incidentId }, "ember run crashed"))
      .finally(() => {
        this.inflight.delete(job);
        return this.store.bus.unlock(lock).catch(() => {});
      });
    this.inflight.add(job);
    return true;
  }

  /** Graceful shutdown: let in-flight runs finish writing their results. */
  async drain() {
    await Promise.allSettled([...this.inflight]);
  }

  private async status(incidentId: number, state: "thinking" | "idle", task?: EmberTask["kind"]) {
    await this.store.bus.publish({
      room: `incident:${incidentId}`,
      payload: { type: "ember_status", state, task: task ?? null },
    });
  }

  private async run(incidentId: number, task: EmberTask) {
    const started = Date.now();
    await this.status(incidentId, "thinking", task.kind);
    try {
      let text: string;
      let meta: Record<string, unknown> = { task: task.kind, mode: this.mode };
      if (this.client) {
        const result = await this.runLive(incidentId, task);
        text = result.text;
        meta = { ...meta, ...result.meta };
      } else {
        text = await runOffline(this.store, incidentId, task);
      }
      meta.ms = Date.now() - started;
      if (task.kind === "ask") meta.question = task.question;
      await this.store.addEvent(incidentId, task.kind === "postmortem" ? "postmortem" : "ember", "Ember", text, meta);
    } catch (err) {
      this.log.error({ err, incidentId, task: task.kind }, "ember run failed");
      const reason =
        err instanceof EmberIncomplete
          ? err.stopReason === "tool_use"
            ? `I used all ${MAX_TOOL_ROUNDS} lookup rounds without reaching an answer. Try a narrower question.`
            : "My answer got cut off before I finished. Try again."
          : err instanceof Anthropic.AuthenticationError
          ? "I couldn't authenticate with Claude. Check the API key."
          : err instanceof Anthropic.RateLimitError
            ? "I'm being rate limited. Try again in a minute."
            : err instanceof Anthropic.APIError
              ? `Claude returned an error (${err.status ?? "network"}).`
              : "Something went wrong on my side.";
      await this.store.addEvent(incidentId, "system", "Ember", `🔥 Ember hit a snag: ${reason}`, { error: true });
    } finally {
      await this.status(incidentId, "idle");
    }
  }

  private async runLive(incidentId: number, task: EmberTask) {
    const incident = await this.store.getIncident(incidentId);
    const header = `Incident #${incident.id}: ${incident.title}\nService: ${incident.service_slug ?? "unknown"} | Severity: ${incident.severity} | Status: ${incident.status}`;
    const instructions =
      task.kind === "triage" ? TRIAGE_TASK : task.kind === "postmortem" ? POSTMORTEM_TASK : askTask(task.question, task.askedBy);

    const final = await this.client!.beta.messages.toolRunner({
      model: this.config.EMBER_MODEL,
      max_tokens: 16000,
      system: EMBER_SYSTEM,
      tools: emberTools(this.store, incidentId),
      messages: [{ role: "user", content: `${header}\n\n${instructions}` }],
      // Quick questions stay snappy; triage and postmortems get more reasoning.
      output_config: { effort: task.kind === "ask" ? "low" : "medium" },
      // On a policy decline, let the API retry on its default fallback model in the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      max_iterations: MAX_TOOL_ROUNDS,
    });

    if (final.stop_reason === "refusal") {
      throw new HttpError(422, "Claude declined this request");
    }
    // The runner returns the last message even when it stops early (step limit, length cap).
    // Posting that would show a half-finished thought as Ember's answer.
    if (final.stop_reason !== "end_turn" && final.stop_reason !== "stop_sequence") {
      throw new EmberIncomplete(final.stop_reason ?? "unknown");
    }
    const text = final.content
      .flatMap((b) => (b.type === "text" ? [b.text] : []))
      .join("\n")
      .trim();
    return {
      text: text || "I looked, but I don't have anything useful to add yet.",
      meta: {
        model: final.model,
        stop_reason: final.stop_reason,
        usage: { input: final.usage.input_tokens, output: final.usage.output_tokens },
      },
    };
  }
}
