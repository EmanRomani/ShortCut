// Shared contract between the Run Durable Object, the agent/compiler, and the dashboard.
// The scripted mock run in dashboard/mock/events.json uses exactly these shapes.

export type RunId = string;

export type Envelope<T extends EventType = EventType> = {
  type: T;
  runId: RunId;
  t: number; // ms since epoch, set server-side
  data: EventData[T];
};

export type EventType = keyof EventData;

export type Action =
  | { action: "goto"; url: string }
  | { action: "click"; ref: number }
  | { action: "type"; ref: number; text: string }
  | { action: "look" }
  | { action: "done"; answer: string };

// pass 2 is the "learning the shape" rerun with different inputs. Omit for single-run.
export type Pass = 1 | 2;

export type EventData = {
  step: {
    n: number;
    action: Action;
    url: string;
    screenshotKey: string; // R2 key, runs/{runId}/{n}.png
    ms: number; // ms since the run started
    llmCalls?: number; // running total for this run, drives the live counter
    pass?: Pass;
    label?: string; // human text of the element acted on, e.g. 'button "RSVP"'
  };
  request: {
    id: string;
    method: string;
    url: string;
    status: number;
    kind: "captured" | "key" | "prereq" | "dropped";
    pass?: Pass;
    reason?: string; // why it was ranked key, or why it was dropped
  };
  compiling: {
    diff: { field: string; run1: string; run2: string; role: "param" | "constant" | "derived" }[];
  };
  compiled: { tool: Tool };
  verified: { toolId: string; checks: { name: string; pass: boolean; ms: number }[] };
  fast_done: { toolId: string; answer: string; ms: number; llmCalls: number };
  fast_failed: { toolId: string; status: number; body: string };
  done: { answer: string; ms: number; llmCalls: number; steps: number };
  error: { stage: string; message: string };
};

export type Tool = {
  id: string;
  version?: number;
  domain: string;
  description: string;
  prereqs: { method: string; url: string; extract: Record<string, string> }[];
  method: string;
  urlTemplate: string;
  headersTemplate: Record<string, string>;
  bodyTemplate?: Record<string, unknown>;
  inputSchema: {
    type: "object";
    required: string[];
    properties: Record<string, { type: string; description?: string; format?: string }>;
  };
  outputPath: string;
  inferred: "two-run" | "single-run";
};

// GET /api/tools returns these rows.
export type ToolRow = {
  tool: Tool;
  version: number;
  verified: boolean;
  superseded: boolean;
  uses: number;
  lastUsedAt: number | null;
};

// POST /api/task
export type TaskRequest = { task: string; mode?: "auto" | "slow" | "fast" };
export type TaskResponse = { runId: RunId; path: "fast" | "slow" | "confirm"; toolId?: string };

// POST /api/race
export type RaceResponse = { slowRunId: RunId; fastRunId: RunId };
