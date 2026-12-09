import type { FastifyRequest } from "fastify";

/** Query parameters that carry credentials (the WebSocket sends its JWT as ?token=). */
const SECRET_PARAMS = /([?&](?:token|access_token|api_key|key)=)[^&#]*/gi;

export function redactUrl(url: string): string {
  return url.replace(SECRET_PARAMS, "$1[REDACTED]");
}

/**
 * Logger options with credentials scrubbed. Every request URL goes through redactUrl,
 * and auth headers are censored if anything ever logs them.
 */
export function withRedaction(logger: boolean | object | undefined, level: string): boolean | object {
  if (logger === false) return false;
  const base = typeof logger === "object" ? logger : { level };
  return {
    ...base,
    redact: {
      paths: ["req.headers.authorization", 'req.headers["x-pulse-webhook-token"]', "req.headers.cookie"],
      censor: "[REDACTED]",
    },
    serializers: {
      req(req: FastifyRequest) {
        return {
          method: req.method,
          url: redactUrl(req.url),
          host: req.host,
          remoteAddress: req.ip,
          remotePort: req.socket?.remotePort,
        };
      },
    },
  };
}
