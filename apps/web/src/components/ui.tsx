import type { ReactNode } from "react";
import type { Severity, Status } from "../lib/types";

const SEV: Record<Severity, string> = {
  SEV1: "bg-red-500/15 text-red-300 ring-red-500/40",
  SEV2: "bg-orange-500/15 text-orange-300 ring-orange-500/40",
  SEV3: "bg-amber-400/10 text-amber-200 ring-amber-400/30",
  SEV4: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30",
};
const STATUS: Record<Status, string> = {
  triggered: "bg-red-500 text-white",
  acknowledged: "bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/40",
  mitigated: "bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-400/30",
  resolved: "bg-zinc-700/60 text-zinc-300",
};

export const SevBadge = ({ sev }: { sev: Severity }) => (
  <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ring-1 ${SEV[sev]}`}>{sev}</span>
);

export const StatusPill = ({ status }: { status: Status }) => (
  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${STATUS[status]} ${status === "triggered" ? "animate-pulse" : ""}`}>
    {status}
  </span>
);

export function Button({
  children,
  variant = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "ember" }) {
  const styles = {
    primary: "bg-zinc-100 text-zinc-900 hover:bg-white",
    secondary: "bg-zinc-800 text-zinc-100 ring-1 ring-zinc-700 hover:bg-zinc-700",
    ghost: "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60",
    ember: "bg-gradient-to-br from-orange-500 to-amber-500 text-zinc-950 hover:from-orange-400 hover:to-amber-400",
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}
    >
      {children}
    </button>
  );
}

export const Card = ({ children, className = "" }: { children?: ReactNode; className?: string }) => (
  <div className={`rounded-xl bg-zinc-900/70 ring-1 ring-zinc-800 ${className}`}>{children}</div>
);

export function Avatar({ name, size = 28 }: { name: string; size?: number }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return (
    <span
      title={name}
      className="inline-flex items-center justify-center rounded-full text-[11px] font-semibold text-zinc-950 ring-2 ring-zinc-950"
      style={{ width: size, height: size, background: `hsl(${h} 70% 70%)` }}
    >
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}

export function since(iso: string, end?: string | null) {
  const mins = Math.max(0, Math.round(((end ? new Date(end).getTime() : Date.now()) - new Date(iso).getTime()) / 60000));
  if (mins < 60) return `${mins}m`;
  if (mins < 60 * 48) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${Math.floor(mins / 1440)}d`;
}

export const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
