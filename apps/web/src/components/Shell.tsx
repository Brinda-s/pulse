import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { session } from "../lib/api";
import { useSocket } from "../lib/socket";
import { Avatar, Button } from "./ui";

export function Shell({ children }: { children: ReactNode }) {
  const { connected } = useSocket();
  const navigate = useNavigate();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-zinc-800/80 bg-zinc-950/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-4 px-4">
          <Link to="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <img src="/ember.svg" className="h-6 w-6" alt="" />
            Pulse
          </Link>
          <span className={`flex items-center gap-1.5 text-xs ${connected ? "text-emerald-400" : "text-amber-400"}`}>
            <span className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-400" : "animate-pulse bg-amber-400"}`} />
            {connected ? "Live" : "Reconnecting…"}
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Avatar name={session.name ?? "?"} />
            <span className="hidden text-sm text-zinc-300 sm:inline">{session.name}</span>
            <Button
              variant="ghost"
              onClick={() => {
                session.clear();
                navigate("/login");
              }}
            >
              Sign out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  );
}
