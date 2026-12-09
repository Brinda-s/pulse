import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { session } from "./api";
import type { ServerMessage } from "./types";

type Listener = (msg: ServerMessage) => void;

interface SocketApi {
  connected: boolean;
  subscribe(fn: Listener): () => void;
  join(incidentId: number | null): void;
}

const Ctx = createContext<SocketApi | null>(null);

/**
 * One WebSocket per tab. Reconnects with capped exponential backoff and re-joins
 * the current room, so a deploy or network blip doesn't strand a responder.
 */
export function SocketProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const listeners = useRef(new Set<Listener>());
  const room = useRef<number | null>(null);
  const ws = useRef<WebSocket | null>(null);

  useEffect(() => {
    let closed = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout>;
    const heartbeat = setInterval(() => send({ type: "heartbeat" }), 20_000);

    function send(msg: object) {
      if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
    }

    function connect() {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const socket = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(session.token ?? "")}`);
      ws.current = socket;
      socket.onopen = () => {
        attempt = 0;
        setConnected(true);
        if (room.current) send({ type: "join", incidentId: room.current });
        // Anything we missed while disconnected: tell pages to refetch.
        listeners.current.forEach((l) => l({ type: "incidents_changed", room: "global", id: 0 }));
      };
      socket.onmessage = (e) => {
        const msg = JSON.parse(e.data) as ServerMessage;
        listeners.current.forEach((l) => l(msg));
      };
      socket.onclose = (e) => {
        setConnected(false);
        if (closed || e.code === 4401) return;
        retry = setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt++));
      };
    }

    connect();
    return () => {
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(retry);
      ws.current?.close();
    };
  }, []);

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);
  const join = useCallback((incidentId: number | null) => {
    room.current = incidentId;
    const msg = incidentId ? { type: "join", incidentId } : { type: "leave" };
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
  }, []);
  const value = useMemo<SocketApi>(() => ({ connected, subscribe, join }), [connected, subscribe, join]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSocket() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSocket outside SocketProvider");
  return ctx;
}

export function useSocketMessages(fn: Listener) {
  const { subscribe } = useSocket();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => subscribe((m) => ref.current(m)), [subscribe]);
}
