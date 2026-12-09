import { Redis } from "ioredis";

/**
 * The bus decouples "something happened" from "which sockets care".
 * Every API replica publishes to it and every replica forwards matching messages
 * to its own sockets, so rooms work behind a load balancer with no sticky sessions.
 */
export interface BusMessage {
  room: string; // "global" or "incident:<id>"
  payload: Record<string, unknown>;
}

export interface Bus {
  readonly kind: "redis" | "memory";
  publish(msg: BusMessage): Promise<void>;
  onMessage(handler: (msg: BusMessage) => void): void;
  /** Mark a connection present in a room; entries expire unless refreshed. */
  presenceTouch(room: string, connId: string, name: string): Promise<void>;
  presenceRemove(room: string, connId: string): Promise<void>;
  presenceList(room: string): Promise<string[]>;
  /** Cluster-wide mutex with TTL, e.g. one Ember run per incident at a time. */
  tryLock(key: string, ttlMs: number): Promise<boolean>;
  unlock(key: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export const PRESENCE_TTL_MS = 45_000;
const CHANNEL = "pulse:events";

function uniqueNames(members: string[]): string[] {
  const names = new Set<string>();
  for (const m of members) {
    try {
      names.add((JSON.parse(m) as { name: string }).name);
    } catch {
      /* ignore malformed */
    }
  }
  return [...names].sort();
}

export class RedisBus implements Bus {
  readonly kind = "redis" as const;
  private pub: Redis;
  private sub: Redis;
  private handlers: Array<(msg: BusMessage) => void> = [];

  constructor(url: string) {
    this.pub = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 3 });
    this.sub = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 3 });
    // ioredis reconnects on its own; log once per outage instead of an unhandled-error flood.
    let down = false;
    for (const conn of [this.pub, this.sub]) {
      conn.on("error", (err: Error) => {
        if (!down) console.error(`redis unavailable (${err.message || "connection refused"}); retrying`);
        down = true;
      });
      conn.on("ready", () => {
        if (down) console.error("redis reconnected");
        down = false;
      });
    }
    void this.sub.subscribe(CHANNEL);
    this.sub.on("message", (_channel: string, raw: string) => {
      const msg = JSON.parse(raw) as BusMessage;
      for (const h of this.handlers) h(msg);
    });
  }

  async publish(msg: BusMessage) {
    await this.pub.publish(CHANNEL, JSON.stringify(msg));
  }
  onMessage(handler: (msg: BusMessage) => void) {
    this.handlers.push(handler);
  }
  private key(room: string) {
    return `pulse:presence:${room}`;
  }
  async presenceTouch(room: string, connId: string, name: string) {
    const member = JSON.stringify({ connId, name });
    await this.pub
      .multi()
      .zadd(this.key(room), Date.now(), member)
      .pexpire(this.key(room), PRESENCE_TTL_MS * 2)
      .exec();
  }
  async presenceRemove(room: string, connId: string) {
    const members = await this.pub.zrange(this.key(room), 0, -1);
    const mine = members.filter((m) => m.includes(`"connId":"${connId}"`));
    if (mine.length) await this.pub.zrem(this.key(room), ...mine);
  }
  async presenceList(room: string) {
    const cutoff = Date.now() - PRESENCE_TTL_MS;
    await this.pub.zremrangebyscore(this.key(room), 0, cutoff);
    return uniqueNames(await this.pub.zrange(this.key(room), 0, -1));
  }
  async tryLock(key: string, ttlMs: number) {
    return (await this.pub.set(`pulse:lock:${key}`, "1", "PX", ttlMs, "NX")) === "OK";
  }
  async unlock(key: string) {
    await this.pub.del(`pulse:lock:${key}`);
  }
  async ping() {
    try {
      return (await this.pub.ping()) === "PONG";
    } catch {
      return false;
    }
  }
  async close() {
    this.sub.disconnect();
    this.pub.disconnect();
  }
}

/** Single-process stand-in with the same semantics, for tests and Redis-less dev. */
export class MemoryBus implements Bus {
  readonly kind = "memory" as const;
  private handlers: Array<(msg: BusMessage) => void> = [];
  private presence = new Map<string, Map<string, { name: string; at: number }>>();
  private locks = new Map<string, number>();

  async publish(msg: BusMessage) {
    const copy = JSON.parse(JSON.stringify(msg)) as BusMessage;
    queueMicrotask(() => this.handlers.forEach((h) => h(copy)));
  }
  onMessage(handler: (msg: BusMessage) => void) {
    this.handlers.push(handler);
  }
  async presenceTouch(room: string, connId: string, name: string) {
    if (!this.presence.has(room)) this.presence.set(room, new Map());
    this.presence.get(room)!.set(connId, { name, at: Date.now() });
  }
  async presenceRemove(room: string, connId: string) {
    this.presence.get(room)?.delete(connId);
  }
  async presenceList(room: string) {
    const cutoff = Date.now() - PRESENCE_TTL_MS;
    const entries = [...(this.presence.get(room)?.values() ?? [])].filter((e) => e.at > cutoff);
    return [...new Set(entries.map((e) => e.name))].sort();
  }
  async tryLock(key: string, ttlMs: number) {
    const until = this.locks.get(key);
    if (until && until > Date.now()) return false;
    this.locks.set(key, Date.now() + ttlMs);
    return true;
  }
  async unlock(key: string) {
    this.locks.delete(key);
  }
  async ping() {
    return true;
  }
  async close() {}
}

export function createBus(redisUrl: string | undefined): Bus {
  return redisUrl ? new RedisBus(redisUrl) : new MemoryBus();
}
