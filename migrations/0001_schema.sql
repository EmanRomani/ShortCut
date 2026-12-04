CREATE TABLE IF NOT EXISTS tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  input_schema TEXT NOT NULL,
  output_schema TEXT NOT NULL,
  request_template TEXT NOT NULL,
  required_secrets TEXT NOT NULL DEFAULT '[]',
  source_origin TEXT NOT NULL,
  source_run_id TEXT NOT NULL,
  source_task TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified', 'broken', 'superseded')),
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS tools_status_created ON tools(status, created_at DESC);
CREATE INDEX IF NOT EXISTS tools_name_origin_version ON tools(name, source_origin, version DESC);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  instruction TEXT NOT NULL,
  starting_url TEXT,
  forced_mode TEXT CHECK (forced_mode IS NULL OR forced_mode IN ('slow', 'fast')),
  path TEXT CHECK (path IS NULL OR path IN ('slow', 'fast')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  failure_reason TEXT,
  answer TEXT,
  tool_id TEXT,
  linked_run_id TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  elapsed_ms INTEGER,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  embedding_calls INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  metrics_error TEXT
);

CREATE INDEX IF NOT EXISTS runs_created ON runs(created_at DESC);

CREATE TABLE IF NOT EXISTS metrics (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  path TEXT NOT NULL,
  tool_id TEXT,
  elapsed_ms INTEGER NOT NULL,
  llm_calls INTEGER NOT NULL DEFAULT 0,
  embedding_calls INTEGER NOT NULL DEFAULT 0,
  steps INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  failure_reason TEXT,
  linked_run_id TEXT
);
