# Shortcut

Shortcut is a Cloudflare browser-agent starter: the first run follows a website in a real browser, captures its API traffic, and aims to turn useful requests into reusable tools.

## Current framework

- `src/index.ts`: task API, run lookup, tools API, allowlist validation, and static asset fallback.
- `src/run-do.ts`: one SQLite-backed Durable Object per run, with state snapshots and WebSocket event replay.
- `migrations/0001_schema.sql`: D1 tables for runs, verified tools, and metrics.
- `demos/site`: deterministic flight search and product price APIs, HTML pages, noise requests, and a persistent API-change toggle.
- `public`: temporary landing page until the dashboard is connected.

## Run locally

1. Install Node.js and run `npm install` at the repository root.
2. In one terminal, run `npx wrangler dev` from the repository root for the app.
3. In another terminal, run `npx wrangler dev --config wrangler.jsonc --port 8790` from `demos/site`.
4. Open `http://localhost:8790` and try the flight search, product lookup, and API change toggle. The app allowlist already includes this local origin.

Before using the app API, create its D1 database, replace `REPLACE_WITH_D1_DATABASE_ID` in the root `wrangler.jsonc`, create the `shortcut-shots` R2 bucket and the `shortcut-tools` Vectorize index, then apply the D1 migration with `npx wrangler d1 migrations apply shortcut-db --local`.

## Integration status

Emmanuel's backend additions and exact integration instructions are in [BACKEND_HANDOFF.md](BACKEND_HANDOFF.md). Events and Tracker demos now have separate Worker configurations. Direct calls of verified tools are implemented, including prerequisite extraction and template filling. `npm test` checks the executor and demo handlers without installed dependencies.

The task endpoint validates instructions, modes, starting URLs, and allowed origins. The Run Durable Object stores trace state and streams events. The slow-path browser agent, request recorder, compiler, verifier, tool matcher, self-healing controller, MCP server, dashboard, and metrics summaries still need integration. Explicit fast runs can execute a supplied verified tool ID and arguments; a slow run remains queued for the browser-agent handoff. A race can submit both runs when supplied a verified tool ID, arguments, and starting URL.

The default `ALLOWED_ORIGINS` value is for local demo work. Set it to the exact deployed demo origin before deploying Shortcut.
