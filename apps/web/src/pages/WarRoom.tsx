import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Markdown from "react-markdown";
import { api } from "../lib/api";
import { useSocket, useSocketMessages } from "../lib/socket";
import type { IncidentDetail, IncidentEvent, Mood, Status } from "../lib/types";
import { Ember } from "../components/Ember";
import { Avatar, Button, Card, SevBadge, StatusPill, clock, since } from "../components/ui";

const NEXT: Record<Status, Status[]> = {
  triggered: ["acknowledged", "mitigated", "resolved"],
  acknowledged: ["mitigated", "resolved"],
  mitigated: ["acknowledged", "resolved"],
  resolved: [],
};
const ACTION_LABEL: Record<Status, string> = {
  triggered: "Trigger",
  acknowledged: "Acknowledge",
  mitigated: "Mark mitigated",
  resolved: "Resolve",
};

function roomMood(status: Status, thinking: boolean): Mood {
  if (thinking) return "thinking";
  return ({ triggered: "alert", acknowledged: "focused", mitigated: "relieved", resolved: "celebrating" } as const)[status];
}

const isRepeat = (e: IncidentEvent) =>
  e.kind === "alert" && (e.meta.repeat === true || e.body.startsWith("🔁 Alert fired again"));

type TimelineEntry = { type: "event"; e: IncidentEvent } | { type: "repeats"; first: IncidentEvent; last: IncidentEvent; count: number };

/** Collapse back-to-back repeat alerts into one row so a storm can't bury the room's notes. */
function groupTimeline(events: IncidentEvent[]): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const e of events) {
    const prev = out[out.length - 1];
    if (isRepeat(e) && prev?.type === "repeats") {
      prev.last = e;
      prev.count += 1;
    } else if (isRepeat(e)) {
      out.push({ type: "repeats", first: e, last: e, count: 1 });
    } else {
      out.push({ type: "event", e });
    }
  }
  return out;
}

function RepeatRow({ entry }: { entry: Extract<TimelineEntry, { type: "repeats" }> }) {
  const total = typeof entry.last.meta.count === "number" ? entry.last.meta.count : null;
  const span = clock(entry.first.created_at) === clock(entry.last.created_at) ? clock(entry.first.created_at) : `${clock(entry.first.created_at)} – ${clock(entry.last.created_at)}`;
  return (
    <div className="flex items-center gap-3 text-sm text-red-200/80">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-800">🔁</span>
      <span>
        Alert fired again{entry.count > 1 ? <span className="ml-1 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-xs text-red-200">×{entry.count}</span> : null}
        {total ? <span className="ml-2 text-xs text-zinc-500">{total} alerts total</span> : null}
      </span>
      <span className="ml-auto font-mono text-[10px] text-zinc-600">{span}</span>
    </div>
  );
}

function TimelineItem({ e }: { e: IncidentEvent }) {
  const [copied, setCopied] = useState(false);
  if (e.kind === "ember_tool") {
    return (
      <div className="flex items-center gap-2 pl-11 text-xs text-zinc-500">
        <span className="text-orange-400/70">↳</span> {e.body}
        <span className="ml-auto font-mono text-[10px] text-zinc-600">{clock(e.created_at)}</span>
      </div>
    );
  }
  if (e.kind === "ember" || e.kind === "postmortem") {
    return (
      <div className="flex gap-3">
        <Ember mood={e.kind === "postmortem" ? "celebrating" : "calm"} size={32} />
        <div className="min-w-0 flex-1 rounded-lg bg-gradient-to-br from-orange-500/10 to-transparent p-3 ring-1 ring-orange-400/20">
          <div className="mb-1 flex items-center gap-2 text-xs">
            <span className="font-semibold text-orange-300">Ember</span>
            <span className="text-zinc-500">
              {e.kind === "postmortem" ? "drafted a postmortem" : e.meta.task === "triage" ? "triaged the incident" : "answered"}
              {e.meta.mode === "offline" ? " · offline" : e.meta.model ? ` · ${String(e.meta.model)}` : ""}
              {typeof e.meta.ms === "number" ? ` · ${(e.meta.ms / 1000).toFixed(1)}s` : ""}
            </span>
            {e.kind === "postmortem" && (
              <button
                className="ml-auto text-zinc-400 hover:text-white"
                onClick={() => {
                  void navigator.clipboard.writeText(e.body);
                  setCopied(true);
                }}
              >
                {copied ? "Copied ✓" : "Copy markdown"}
              </button>
            )}
            <span className={`${e.kind === "postmortem" ? "" : "ml-auto"} font-mono text-[10px] text-zinc-600`}>{clock(e.created_at)}</span>
          </div>
          <div className="prose-ember">
            <Markdown>{e.body}</Markdown>
          </div>
        </div>
      </div>
    );
  }
  const tone =
    e.kind === "alert" ? "text-red-200" : e.kind === "status" ? "text-sky-200" : e.kind === "system" ? (e.meta.error ? "text-red-300" : "text-zinc-400") : "text-zinc-100";
  return (
    <div className="flex gap-3">
      {e.kind === "note" ? (
        <Avatar name={e.author} size={32} />
      ) : (
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-sm">
          {e.kind === "alert" ? "🔔" : e.kind === "status" ? "⇢" : "•"}
        </span>
      )}
      <div className="min-w-0 flex-1 pt-1">
        <div className="flex items-baseline gap-2">
          <span className="text-xs font-semibold text-zinc-300">{e.author}</span>
          <span className="ml-auto font-mono text-[10px] text-zinc-600">{clock(e.created_at)}</span>
        </div>
        <p className={`text-sm whitespace-pre-wrap ${tone} ${e.meta.toEmber ? "italic" : ""}`}>{e.body}</p>
      </div>
    </div>
  );
}

export function WarRoom() {
  const id = Number(useParams().id);
  const qc = useQueryClient();
  const { join } = useSocket();
  const key = ["incident", id];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api<IncidentDetail>(`/api/incidents/${id}`) });
  const [thinking, setThinking] = useState<string | null>(null);
  const [mode, setMode] = useState<"note" | "ember">("ember");
  const [text, setText] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolution, setResolution] = useState("");
  const [, tick] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    join(id);
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      join(null);
      clearInterval(t);
    };
  }, [id, join]);

  useSocketMessages((m) => {
    if ("room" in m && m.room !== `incident:${id}` && m.type !== "incidents_changed") return;
    if (m.type === "incidents_changed" && m.id === 0) void qc.invalidateQueries({ queryKey: key }); // reconnected
    qc.setQueryData<IncidentDetail>(key, (d) => {
      if (!d) return d;
      if (m.type === "event") return d.events.some((x) => x.id === m.event.id) ? d : { ...d, events: [...d.events, m.event] };
      if (m.type === "incident") return { ...d, incident: m.incident, allowedNext: NEXT[m.incident.status] };
      if (m.type === "presence") return { ...d, presence: m.users };
      return d;
    });
    if (m.type === "ember_status") setThinking(m.state === "thinking" ? m.task : null);
  });

  const eventCount = data?.events.length ?? 0;
  useEffect(() => {
    void bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [eventCount]);

  const send = useMutation({
    mutationFn: () =>
      mode === "ember"
        ? api(`/api/incidents/${id}/ember`, { body: { question: text } })
        : api(`/api/incidents/${id}/notes`, { body: { body: text } }),
    onSuccess: () => setText(""),
  });
  const transition = useMutation({
    mutationFn: (v: { status: Status; note?: string }) => api(`/api/incidents/${id}/status`, { body: v }),
    onSuccess: () => {
      setResolving(false);
      setResolution("");
    },
  });
  const emberAction = useMutation({ mutationFn: (path: "triage" | "postmortem") => api(`/api/incidents/${id}/${path}`, { method: "POST" }) });

  if (error) return <p className="text-red-400">{(error as Error).message}</p>;
  if (!data) return <p className="text-zinc-500">Loading war room…</p>;
  const { incident: inc, events, presence } = data;
  const mood = roomMood(inc.status, Boolean(thinking));
  const actionError = (transition.error ?? emberAction.error ?? send.error) as Error | null;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="min-w-0 space-y-4">
        <Link to="/" className="text-xs text-zinc-500 hover:text-zinc-300">
          ← All incidents
        </Link>
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <SevBadge sev={inc.severity} />
            <StatusPill status={inc.status} />
            <span className="font-mono text-xs text-zinc-500">#{inc.id}</span>
            <span className="ml-auto font-mono text-xs text-zinc-400">⏱ {since(inc.created_at, inc.resolved_at)}</span>
          </div>
          <h1 className="mt-2 text-xl font-semibold">{inc.title}</h1>
          <p className="mt-1 text-sm text-zinc-500">
            {inc.service_name ?? "Unknown service"} · {inc.alert_count} alert{inc.alert_count === 1 ? "" : "s"} · Incident commander: {inc.commander ?? "unassigned"}
          </p>
          {inc.resolution && <p className="mt-2 text-sm text-emerald-300">Resolution: {inc.resolution}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {data.allowedNext.map((s) =>
              s === "resolved" ? (
                <Button key={s} variant="primary" onClick={() => setResolving(true)}>
                  {ACTION_LABEL[s]}
                </Button>
              ) : (
                <Button key={s} onClick={() => transition.mutate({ status: s })} disabled={transition.isPending}>
                  {ACTION_LABEL[s]}
                </Button>
              ),
            )}
            <div className="ml-auto flex -space-x-2" aria-label="People in this room">
              {presence.map((p) => (
                <Avatar key={p} name={p} />
              ))}
              {presence.length > 0 && <span className="pl-3 text-xs text-zinc-500">{presence.length} here</span>}
            </div>
          </div>
          {resolving && (
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                transition.mutate({ status: "resolved", note: resolution || undefined });
              }}
            >
              <input
                autoFocus
                value={resolution}
                onChange={(e) => setResolution(e.target.value)}
                placeholder="What fixed it? (helps Ember next time)"
                className="flex-1 rounded-md bg-zinc-950 px-3 py-1.5 text-sm ring-1 ring-zinc-700 outline-none focus:ring-emerald-400"
              />
              <Button variant="primary">Resolve</Button>
              <Button type="button" variant="ghost" onClick={() => setResolving(false)}>
                Cancel
              </Button>
            </form>
          )}
          {actionError && <p className="mt-2 text-sm text-red-400">{actionError.message}</p>}
        </Card>

        <Card className="p-4">
          <div className="space-y-4">
            {groupTimeline(events).map((entry) =>
              entry.type === "repeats" ? <RepeatRow key={`r${entry.first.id}`} entry={entry} /> : <TimelineItem key={entry.e.id} e={entry.e} />,
            )}
            {thinking && (
              <div className="flex items-center gap-3 text-sm text-orange-300/80">
                <Ember mood="thinking" size={32} />
                Ember is {thinking === "postmortem" ? "drafting the postmortem" : thinking === "triage" ? "triaging" : "looking into it"}…
              </div>
            )}
            <div ref={bottom} />
          </div>
          <form
            className="sticky bottom-0 mt-4 rounded-lg bg-zinc-950 p-2 ring-1 ring-zinc-800"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) send.mutate();
            }}
          >
            <div className="mb-2 flex gap-1 text-xs">
              {(["ember", "note"] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  onClick={() => setMode(m)}
                  className={`rounded px-2 py-1 ${mode === m ? (m === "ember" ? "bg-orange-500/20 text-orange-200" : "bg-zinc-700 text-white") : "text-zinc-500"}`}
                >
                  {m === "ember" ? "🔥 Ask Ember" : "📝 Post note"}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={mode === "ember" ? "Any recent deploys? Has this happened before? Who owns this?" : "Share what you're seeing or doing…"}
                className="flex-1 bg-transparent px-2 text-sm outline-none"
              />
              <Button variant={mode === "ember" ? "ember" : "primary"} disabled={!text.trim() || send.isPending || (mode === "ember" && Boolean(thinking))}>
                Send
              </Button>
            </div>
          </form>
        </Card>
      </div>

      <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <Card className="flex flex-col items-center p-5 text-center">
          <Ember mood={mood} size={110} />
          <p className="mt-3 text-sm text-zinc-300">
            {
              {
                alert: "New and unacknowledged. Someone grab commander!",
                focused: "We're on it. Ask me anything about this service.",
                relieved: "Impact is contained. Watch the graphs for a bit.",
                celebrating: "Resolved. Great work, team!",
                thinking: "Pulling context from deploys, runbooks and history…",
                calm: "",
              }[mood]
            }
          </p>
          <div className="mt-4 grid w-full gap-2">
            <Button onClick={() => emberAction.mutate("triage")} disabled={Boolean(thinking)}>
              Re-run triage
            </Button>
            <Button
              variant="ember"
              onClick={() => emberAction.mutate("postmortem")}
              disabled={Boolean(thinking) || (inc.status !== "resolved" && inc.status !== "mitigated")}
              title={inc.status === "resolved" || inc.status === "mitigated" ? "" : "Available once mitigated"}
            >
              Draft postmortem
            </Button>
          </div>
        </Card>
        <Card className="p-4 text-xs text-zinc-500">
          <div className="mb-2 font-semibold uppercase tracking-wide text-zinc-400">How Ember works</div>
          Ember reads this timeline, recent deploys, the service runbook and similar past incidents, and shows each lookup above. It is
          read-only: people make the calls and change the status.
        </Card>
      </aside>
    </div>
  );
}
