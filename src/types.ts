export interface Env {
  ALLOWED_ORIGINS: string;
  ANALYTICS_HOSTS: string;
  BROWSER: unknown;
  AI: Ai;
  TOOLS_INDEX: VectorizeIndex;
  RUN: DurableObjectNamespace;
  DB: D1Database;
  SHOTS: R2Bucket;
  ASSETS: Fetcher;
}

export interface RunEvent<T = unknown> {
  type: string;
  runId: string;
  t: number;
  data: T;
}

export interface RunTrace {
  runId: string;
  instruction: string;
  startingUrl?: string;
  forcedMode?: "slow" | "fast";
  path?: "slow" | "fast";
  steps: unknown[];
  requests: unknown[];
  events: RunEvent[];
  answer?: string;
  failureReason?: string;
  llmCalls: number;
  embeddingCalls: number;
  createdAt: number;
  ms?: number;
  toolId?: string;
  metricsError?: string;
  status: "queued" | "running" | "completed" | "failed";
}
