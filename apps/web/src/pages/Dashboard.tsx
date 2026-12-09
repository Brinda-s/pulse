import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { useSocketMessages } from "../lib/socket";
import type { Incident, Overview, Service, Severity } from "../lib/types";
import { Ember } from "../components/Ember";
import { Button, Card, SevBadge, StatusPill, since } from "../components/ui";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-zinc-500">{hint}</div>}
    </Card>
  );
}

function Trend({ daily }: { daily: Overview["metrics"]["daily"] }) {
  const max = Math.max(1, ...daily.map((d) => d.count));
  return (
    <Card className="p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">Incidents · last 14 days</div>
      <div className="mt-3 flex h-16 items-end gap-1" role="img" aria-label={`Daily incidents: ${daily.map((d) => d.count).join(", ")}`}>
        {daily.map((d) => (
          <div key={d.day} className="group relative flex-1">
            <div
              className="rounded-sm bg-orange-400/70 transition group-hover:bg-orange-300"
              style={{ height: `${Math.max(4, (d.count / max) * 64)}px`, opacity: d.count ? 1 : 0.25 }}
            />
            <div className="pointer-events-none absolute -top-7 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] group-hover:block">
              {d.day.slice(5)}: {d.count}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function DeclareForm({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const services = useQuery({ queryKey: ["services"], queryFn: () => api<Service[]>("/api/services") });
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<Severity>("SEV3");
  const [service, setService] = useState("");
  const create = useMutation({
    mutationFn: () => api<Incident>("/api/incidents", { body: { title, severity, service: service || undefined } }),
    onSuccess: (inc) => {
      onDone();
      navigate(`/incidents/${inc.id}`);
    },
  });
  return (
    <Card className="p-4">
      <form
        className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <input
          autoFocus
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="What's broken? e.g. Users can't log in on Android"
          className="rounded-md bg-zinc-950 px-3 py-2 text-sm ring-1 ring-zinc-700 outline-none focus:ring-orange-400"
        />
        <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)} className="rounded-md bg-zinc-950 px-2 text-sm ring-1 ring-zinc-700">
          {["SEV1", "SEV2", "SEV3", "SEV4"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <select value={service} onChange={(e) => setService(e.target.value)} className="rounded-md bg-zinc-950 px-2 text-sm ring-1 ring-zinc-700">
          <option value="">Service…</option>
          {services.data?.map((s) => (
            <option key={s.slug} value={s.slug}>
              {s.name}
            </option>
          ))}
        </select>
        <Button variant="primary" disabled={title.trim().length < 4 || create.isPending}>
          Declare
        </Button>
      </form>
      {create.error && <p className="mt-2 text-sm text-red-400">{(create.error as Error).message}</p>}
    </Card>
  );
}

export function Dashboard() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<"open" | "resolved" | "all">("open");
  const [declaring, setDeclaring] = useState(false);
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => api<Overview>("/api/overview") });
  const incidents = useQuery({ queryKey: ["incidents", filter], queryFn: () => api<Incident[]>(`/api/incidents?filter=${filter}`) });
  const simulate = useMutation({ mutationFn: (scenario: string) => api("/api/simulate", { body: { scenario } }) });

  useSocketMessages((m) => {
    if (m.type === "incidents_changed") {
      void qc.invalidateQueries({ queryKey: ["overview"] });
      void qc.invalidateQueries({ queryKey: ["incidents"] });
    }
  });

  const o = overview.data;
  const loadError = (overview.error ?? incidents.error) as Error | null;
  return (
    <div className="space-y-6">
      {loadError && (
        <div role="alert" className="flex items-center gap-3 rounded-lg bg-red-500/10 px-4 py-3 text-sm text-red-200 ring-1 ring-red-500/30">
          <span>
            Can't load data from the Pulse API ({loadError.message}). Is Postgres running? Try <code className="font-mono">npm run infra:up</code>.
          </span>
          <Button className="ml-auto" onClick={() => void qc.invalidateQueries()}>
            Retry
          </Button>
        </div>
      )}
      <section className="flex flex-col gap-6 rounded-2xl bg-gradient-to-br from-zinc-900 to-zinc-950 p-6 ring-1 ring-zinc-800 md:flex-row md:items-center">
        <Ember mood={loadError ? "alert" : (o?.mood ?? "calm")} size={104} />
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold">Ember</h1>
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-400 ring-1 ring-zinc-700">
              {o ? (o.emberMode === "live" ? "Claude · live" : "offline heuristics") : "connecting…"}
            </span>
          </div>
          <p className="mt-1 text-lg text-zinc-300">{loadError ? "I can't reach the API right now." : (o?.moodLine ?? "Warming up…")}</p>
          <p className="mt-1 text-sm text-zinc-500">Ember triages every new incident, digs through deploys, runbooks and history, and drafts your postmortem.</p>
        </div>
        <div className="flex flex-col gap-2">
          <Button variant="ember" onClick={() => setDeclaring((d) => !d)}>
            {declaring ? "Cancel" : "Declare incident"}
          </Button>
          <details className="group relative">
            <summary className="cursor-pointer list-none rounded-md px-3 py-1.5 text-center text-sm text-zinc-400 ring-1 ring-zinc-800 hover:text-zinc-100">
              Simulate an alert ▾
            </summary>
            <div className="absolute right-0 z-20 mt-1 w-64 rounded-lg bg-zinc-900 p-1 ring-1 ring-zinc-700">
              {o?.scenarios.map((s) => (
                <button
                  key={s.id}
                  className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-zinc-800"
                  onClick={(e) => {
                    simulate.mutate(s.id);
                    (e.currentTarget.closest("details") as HTMLDetailsElement).open = false;
                  }}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </details>
        </div>
      </section>

      {declaring && <DeclareForm onDone={() => setDeclaring(false)} />}

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Open now" value={String(o?.metrics.open ?? "–")} hint={o ? `${o.metrics.openBySeverity.SEV1} SEV1 · ${o.metrics.openBySeverity.SEV2} SEV2` : undefined} />
        <Stat label="MTTA (30d)" value={o?.metrics.mttaMinutes != null ? `${o.metrics.mttaMinutes}m` : "–"} hint="mean time to acknowledge" />
        <Stat label="MTTR (30d)" value={o?.metrics.mttrMinutes != null ? `${o.metrics.mttrMinutes}m` : "–"} hint="mean time to resolve" />
        <Stat label="Incidents (30d)" value={String(o?.metrics.last30d ?? "–")} />
        {o ? <Trend daily={o.metrics.daily} /> : <Card className="p-4" />}
      </section>

      <section>
        <div className="mb-3 flex items-center gap-2">
          <h2 className="text-sm font-semibold text-zinc-300">Incidents</h2>
          <div className="ml-auto flex rounded-md bg-zinc-900 p-0.5 ring-1 ring-zinc-800">
            {(["open", "resolved", "all"] as const).map((f) => (
              <button key={f} onClick={() => setFilter(f)} className={`rounded px-3 py-1 text-xs capitalize ${filter === f ? "bg-zinc-700 text-white" : "text-zinc-400"}`}>
                {f}
              </button>
            ))}
          </div>
        </div>
        <Card className="divide-y divide-zinc-800/80 overflow-hidden">
          {incidents.data?.length === 0 && (
            <div className="flex items-center gap-4 p-8 text-zinc-400">
              <Ember mood="calm" size={48} />
              Nothing {filter === "open" ? "open" : "here"}. Try “Simulate an alert” to see Pulse in action.
            </div>
          )}
          {incidents.data?.map((i) => (
            <Link key={i.id} to={`/incidents/${i.id}`} className="flex items-center gap-3 px-4 py-3 transition hover:bg-zinc-800/40">
              <SevBadge sev={i.severity} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">
                  <span className="mr-2 font-mono text-zinc-500">#{i.id}</span>
                  {i.title}
                </div>
                <div className="text-xs text-zinc-500">
                  {i.service_name ?? "no service"} · {i.alert_count} alert{i.alert_count === 1 ? "" : "s"} · {i.commander ? `IC ${i.commander}` : "no commander"}
                </div>
              </div>
              <StatusPill status={i.status} />
              <span className="w-16 text-right font-mono text-xs text-zinc-500">{since(i.created_at, i.resolved_at)}</span>
            </Link>
          ))}
        </Card>
      </section>
    </div>
  );
}
