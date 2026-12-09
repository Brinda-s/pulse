import type { Alert } from "./alerts.js";

/** Canned failure scenarios for demos, the UI's "simulate" button, and load tests. */
export const SCENARIOS = {
  "checkout-latency": {
    label: "Checkout p99 latency spike",
    deploy: { service: "checkout-api", version: "v2.14.1", author: "dana", summary: "Enable new pricing engine client with retries" },
    alert: {
      status: "firing",
      labels: { alertname: "HighLatencyP99", service: "checkout-api", severity: "warning" },
      annotations: { summary: "Checkout p99 latency above 2s", description: "p99 latency 2.8s (SLO 800ms) on POST /checkout for 5m" },
    },
  },
  "payments-5xx": {
    label: "Payments 5xx error burst",
    deploy: null,
    alert: {
      status: "firing",
      labels: { alertname: "PaymentsErrorRate", service: "payments", severity: "critical" },
      annotations: { summary: "Payments error rate above 5%", description: "upstream card processor timeouts; 7.2% of authorizations failing" },
    },
  },
  "search-memory": {
    label: "Search pods OOM-killed",
    deploy: { service: "search", version: "v5.3.0", author: "li", summary: "Bump index cache size to 4GB" },
    alert: {
      status: "firing",
      labels: { alertname: "PodOOMKilled", service: "search", severity: "warning" },
      annotations: { summary: "Search pods restarting (OOMKilled)", description: "6 restarts in 10m across search-7f9c pods; memory limit 3Gi" },
    },
  },
  "auth-certs": {
    label: "Auth gateway TLS cert expiring",
    deploy: null,
    alert: {
      status: "firing",
      labels: { alertname: "CertExpiringSoon", service: "auth-gateway", severity: "info" },
      annotations: { summary: "TLS certificate for auth.internal expires in 48h", description: "cert-manager renewal failing: ACME challenge 403" },
    },
  },
} satisfies Record<string, { label: string; deploy: null | { service: string; version: string; author: string; summary: string }; alert: Alert }>;

export type ScenarioName = keyof typeof SCENARIOS;
