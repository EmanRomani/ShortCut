# Emmanuel's backend handoff

## Deployed services

| Service | URL |
| --- | --- |
| App API and dashboard placeholder | https://shortcut-app.shortcut-tech-league.workers.dev |
| Events demo | https://events-demo.shortcut-tech-league.workers.dev |
| Tracker demo | https://tracker-demo.shortcut-tech-league.workers.dev |

All three Workers were deployed successfully on December 4, 2026. D1 `shortcut-db`, R2 `shortcut-shots`, and Vectorize `shortcut-tools` have been created. The configured bindings are `DB`, `SHOTS`, and `TOOLS_INDEX`; do not create duplicate resources or bindings. The app allowlist contains the two deployed demo origins.

Production read checks passed in a browser: `/health` returned `{"ok":true,"service":"shortcut-app"}`, `/api/tools` returned `[]`, Events `/api/events` returned five events through its Durable Object, and Tracker `/api/track?id=1Z999AA10123456784` returned `Out for delivery`.

The app homepage is still a placeholder. A full task/race demo requires Austin's runner/router/compiler/verifier and Amani's dashboard to be integrated as described below.

## Local startup

Use Node 22.14 or newer. In the repository root:

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run typecheck
```

Run these in separate terminals:

```powershell
npm.cmd run dev
npm.cmd run dev:events
npm.cmd run dev:tracker
```

App: `http://localhost:8787`; Events: `http://localhost:8791`; Tracker: `http://localhost:8792`.
The original flight/product demo remains available with `npx.cmd wrangler dev --config demos/site/wrangler.jsonc --port 8790`.

The committed app configuration now allows the deployed demo URLs and uses remote D1 (`remote: true`, as selected during account setup). For tasks against local demos, override `ALLOWED_ORIGINS` in a local `.dev.vars` file to include `http://localhost:8791,http://localhost:8792`. For an isolated local database, also set the D1 binding's `remote` option to `false` and apply the schema with `npx.cmd wrangler d1 migrations apply shortcut-db --local`. Do not commit local-only overrides when deploying.

## Austin: agent and compiler integration

The slow path is **not implemented** here. `/api/task` creates a queued run; connect your runner after the `/start` call in `src/index.ts`. Do not leave production runs queued indefinitely. The runner owns browser concurrency, timeouts, routing, recording, compiling, verifying, and fallback.

Import `emit` from `src/events.ts` and await `emit(env, runId, type, data)`. The helper uses the internal Durable Object endpoint; it is not exposed publicly. Emit `status` with `{status:"running"}` when the browser starts. Emit `llm_call` for each model request. Steps and requests persist in individual SQLite tables and in the trace.

Step data: `{n, action, url, ms, screenshotBase64?}`. A base64 screenshot is stored in R2 as `runs/{runId}/{n}.png`, removed from the event, and replaced with `screenshotKey`. Emit `done` with `{answer,llmCalls,toolId?}`. Emit `error` with `{stage,message}` for run failure. Compile errors emitted after completion do not overwrite the successful answer. The backend measures run time, stores the summary/metrics in D1, and archives the trace in R2. Metric insertion failure is recorded in the trace as `metricsError`.

Use the `ToolSpec` type in `src/executor.ts` for compiler output. After both verifier checks pass, call `saveVerifiedTool(env,spec,{runId,task,version})` from `src/tools.ts`. **Only the verifier should call this function.** There is no public endpoint that can mark tools verified. The existing database gives each version a unique row ID: use a distinct spec ID such as `events_rsvp_v2` for subsequent versions, and mark the previous row superseded. Migrating to a composite `(id,version)` key can be coordinated later.

`executeTool(spec,args,origins)` is reusable by your verifier. It runs prerequisites, fills JSON and URL templates, validates the supported schema fields, reads property/index output paths, and returns `{answer,ms}`. Only public demo tools are supported; tools requiring secret resolution are rejected by the public API. Fresh CSRF tokens are derived during each call and are never copied into saved templates. Supported schema validation: object, array, primitive types, required fields, enums, email format, and additionalProperties. Unsupported JSON Schema keywords are not enforced.

## Amani: app API

| Endpoint | Body / result |
| --- | --- |
| `POST /api/task` | `{task,startingUrl,mode:"auto"\|"slow"\|"fast",toolId?,args?}` → `{runId,path,status,toolId?}` |
| `GET /api/runs/:id` | Current trace, including queued/running/completed/failed state |
| `GET /api/runs/:id/ws` | WebSocket event stream; starts with `run_state`, followed by event history |
| `GET /api/runs/:id/trace` | R2 archive after terminal outcome |
| `GET /api/runs/:id/screenshots/:n` | PNG for a stored step |
| `GET /api/tools` | Array of dashboard rows: `{tool,version,verified,superseded,uses,lastUsedAt}` |
| `GET /api/tools/:id` | Array of matching dashboard rows (currently one per unique ID) |
| `POST /api/tools/:id/call` | `{args}` → `{answer,ms,llmCalls:0}` |
| `POST /api/race` | `{task,startingUrl,toolId,args}` → `{slowRunId,fastRunId}` |

The tools responses nest compiler fields under `tool`, including `tool.id` and parsed `tool.inputSchema`. Row metadata stays outside `tool`. `uses` counts successful calls, and `lastUsedAt` is `null` because the database does not currently store that timestamp. The list and detail endpoints use the same response shape.

`instruction` and `forcedMode` remain supported aliases. Auto mode currently queues slow runs until Austin's matcher is connected. Explicit fast/race calls need a verified `toolId` and arguments. A race submits both runs concurrently; its slow side waits for the runner integration. Without a supplied/matched tool, race returns 409 and starts neither run. Fast runs emit `fast_done`; direct tool-library calls return their result without creating a run. The executor rejects redirects instead of replaying them and checks redirect destinations against the allowlist.

WebSocket snapshots already contain historical events: render the snapshot or replay the backlog, rather than appending both copies. Live reconnect after hibernation uses `ctx.getWebSockets()`. Failures reported through the internal `/fail` endpoint persist and broadcast an `error` event with `{stage,message}`, so the dashboard settles the run and displays its failure reason. These errors are also included in the replay backlog and archived trace.

## Demo tasks

- Events: `RSVP Emanuel to ColorStack Social using emanuel@example.com`. API: `/api/events?q=ColorStack`, `/api/events/cs-social`, `/api/csrf`, `POST /api/rsvp`. The event page provides a CSRF meta tag and uses fetch for every API action.
- Tracker: `Track package 1Z999AA10123456784`. API: `/api/track?id=...`. Other sample suffixes: `785` (In transit) and `786` (Delivered).
- Add `?v=2` to an Events page to shuffle the form's layout.
- Toggle “API change” in Events to persistently switch RSVP to `/api/v2/rsvp` and make the old endpoint return 410. Switch off to restore it. `BREAKING=1` can also force this in Worker configuration.
- RSVP retries for the same event/email return the existing confirmation and do not consume another spot. RSVP data and API-change state live in a Durable Object.

## Redeployment

Resources are already provisioned and the database ID is configured. To publish subsequent changes from the repository root:

```powershell
npx.cmd wrangler deploy --config demos/events/wrangler.jsonc
npx.cmd wrangler deploy --config demos/tracker/wrangler.jsonc
npx.cmd wrangler deploy
```

Run `npx.cmd wrangler login` if authentication has expired. Apply any new D1 migration before publishing code that depends on it: `npx.cmd wrangler d1 migrations apply shortcut-db --remote`. A binding prompt should be declined when it would duplicate an existing configured binding.

The agent/router/dashboard integrations are still required for a complete live demo. MCP, automatic self-healing, tool rate limiting, and production browser queuing remain follow-on work.

## Verification

`npm test` runs dependency-free Node tests against the real executor and demo handlers with an in-memory Durable Object storage substitute. They cover parameter validation, URL encoding, prerequisites, origin/redirect blocking, failed upstream calls, missing output paths, RSVP/CSRF/idempotency, API changes, and tracking.

The backend and tools-response unit tests and `npm.cmd run typecheck` passed. Wrangler dry-run builds passed for all three deployed Workers. Local runtime checks returned 200 for the demo HTML and tracking API. Durable Object calls failed in the restricted development session, including a minimal unrelated test object; the user subsequently confirmed the Events API worked from their normal terminal, and the deployed Events API was verified directly in a browser. Production D1 reads also passed through `/api/tools`. Run completion, live WebSocket streaming, R2 writes, and an end-to-end fast/slow race still need runtime verification after the team integrations are connected.
