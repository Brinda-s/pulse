import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Bus } from "./bus.js";

const ClientMsg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("join"), incidentId: z.number().int().positive() }),
  z.object({ type: z.literal("leave") }),
  z.object({ type: z.literal("heartbeat") }),
]);

interface Conn {
  id: string;
  name: string;
  socket: WebSocket;
  room: string | null;
}

/**
 * Real-time gateway. Sockets on this replica are tracked locally; fan-out comes from the bus,
 * so a note posted via replica A reaches a browser connected to replica B.
 */
export function registerWs(app: FastifyInstance, bus: Bus) {
  const conns = new Map<string, Conn>();

  bus.onMessage((msg) => {
    const data = JSON.stringify({ room: msg.room, ...msg.payload });
    for (const c of conns.values()) {
      if ((msg.room === "global" || msg.room === c.room) && c.socket.readyState === c.socket.OPEN) c.socket.send(data);
    }
  });

  const broadcastPresence = async (room: string) => {
    await bus.publish({ room, payload: { type: "presence", users: await bus.presenceList(room) } });
  };

  const leave = async (c: Conn) => {
    if (!c.room) return;
    const room = c.room;
    c.room = null;
    await bus.presenceRemove(room, c.id);
    await broadcastPresence(room);
  };

  app.get("/ws", { websocket: true }, (socket, req) => {
    const token = (req.query as { token?: string }).token ?? "";
    let name: string;
    try {
      name = (app.jwt.verify(token) as { name: string }).name;
    } catch {
      socket.close(4401, "unauthorized");
      return;
    }
    const conn: Conn = { id: randomUUID(), name, socket, room: null };
    conns.set(conn.id, conn);
    socket.send(JSON.stringify({ type: "hello", connId: conn.id, name }));

    socket.on("message", async (raw) => {
      let msg: z.infer<typeof ClientMsg>;
      try {
        msg = ClientMsg.parse(JSON.parse(raw.toString()));
      } catch {
        socket.send(JSON.stringify({ type: "error", message: "bad message" }));
        return;
      }
      try {
        if (msg.type === "join") {
          await leave(conn);
          conn.room = `incident:${msg.incidentId}`;
          await bus.presenceTouch(conn.room, conn.id, conn.name);
          await broadcastPresence(conn.room);
        } else if (msg.type === "leave") {
          await leave(conn);
        } else if (conn.room) {
          await bus.presenceTouch(conn.room, conn.id, conn.name);
        }
      } catch (err) {
        req.log.error({ err }, "ws message failed");
      }
    });

    socket.on("close", () => {
      conns.delete(conn.id);
      void leave(conn);
    });
  });

  return { connectionCount: () => conns.size };
}
