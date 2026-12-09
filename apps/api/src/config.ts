import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().default(4000),
  HOST: z.string().default("0.0.0.0"),
  DATABASE_URL: z.string().default("postgres://pulse:pulse@localhost:5432/pulse"),
  REDIS_URL: z.string().optional().transform((v) => (v ? v : undefined)),
  JWT_SECRET: z.string().default("dev-only-secret"),
  WEBHOOK_TOKEN: z.string().default("dev-webhook-token"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  EMBER_MODE: z.enum(["auto", "live", "offline"]).default("auto"),
  EMBER_MODEL: z.string().default("claude-opus-5-5"),
  LOG_LEVEL: z.string().default("info"),
  NODE_ENV: z.string().default("development"),
});

export type Config = z.infer<typeof Env> & { emberLive: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.parse(env);
  const hasCredentials = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
  const emberLive =
    parsed.EMBER_MODE === "live" || (parsed.EMBER_MODE === "auto" && hasCredentials);
  if (parsed.NODE_ENV === "production" && parsed.JWT_SECRET === "dev-only-secret") {
    throw new Error("JWT_SECRET must be set in production");
  }
  return { ...parsed, emberLive };
}
