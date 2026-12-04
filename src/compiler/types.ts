// Compiled tool format (shared contract with the fast-path executor and the dashboard).

import type { KeyRequestResult } from "../capture";
import type { ToolSpec as ExecutorToolSpec } from "../executor";
import type { Lookup } from "./lookup";

/**
 * Template rules for the executor:
 * - `{{name}}` refers to an input argument (inputSchema) or a prereq variable (prereqs[].extract).
 * - urlTemplate: substitute encodeURIComponent(String(value)).
 * - headersTemplate: plain string substitution.
 * - bodyTemplate: a string that is exactly "{{name}}" is replaced by the value itself
 *   (keeps numbers and booleans); placeholders inside longer strings are substituted as text.
 *   Absent means no body.
 * - Prereqs run first, in order. Relative prereq URLs resolve against urlTemplate's origin.
 *   Each extract entry is varName -> JSONPath into the prereq's JSON response.
 * This is src/executor.ts's ToolSpec with the compiler's fields made required.
 */
export interface ToolSpec extends ExecutorToolSpec {
  id: string;
  domain: string;
  description: string;
  prereqs: ToolPrereq[];
  method: string;
  urlTemplate: string;
  headersTemplate: Record<string, string>;
  bodyTemplate?: unknown;
  inputSchema: InputSchema;
  outputPath: string;
  inferred: "two-run" | "single-run";
}

export interface ToolPrereq {
  method: string;
  url: string;
  extract: Record<string, string>;
}

export interface InputSchema {
  type: "object";
  required: string[];
  properties: Record<string, InputProperty>;
}

export interface InputProperty {
  type: "string" | "number" | "boolean";
  description?: string;
  format?: "email";
  examples?: (string | number | boolean)[];
  /** Where to find this value when a task only names it (an event id from the site's event list). */
  lookup?: Lookup;
}

export type FieldRole = "param" | "constant" | "derived";

/** One row of the `compiling` event's diff table. */
export interface DiffRow {
  field: string;
  run1: unknown;
  run2: unknown;
  role: FieldRole;
}

/** One slow run, after findKeyRequest (or chooseKeyRequest) returned status "found". */
export interface CompileRun {
  task: string;
  answer: string | null;
  /** Texts the agent typed into fields. */
  typedValues?: string[];
  keyResult: KeyRequestResult;
}

export interface CompileResult {
  tool: ToolSpec;
  /** `data.diff` for the `compiling` event. */
  diff: DiffRow[];
  /** Things the UI or logs should show: fallbacks taken, fields dropped. */
  warnings: string[];
  /** Tool arguments each run used: [run1] or [run1, run2]. The verifier replays these. */
  runArgs: Record<string, unknown>[];
}
