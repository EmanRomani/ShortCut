# Shortcut

Shortcut is a Cloudflare browser-agent starter: the first run follows a website in a real browser, captures its API traffic, and aims to turn useful requests into reusable tools.

## Deployed services

- [App backend](https://shortcut-app.shortcut-tech-league.workers.dev) (dashboard placeholder)
- [Events demo](https://events-demo.shortcut-tech-league.workers.dev)
- [Tracker demo](https://tracker-demo.shortcut-tech-league.workers.dev)

Health, D1 tool listing, Events listing, and package tracking were verified on the deployed services. See [BACKEND_HANDOFF.md](BACKEND_HANDOFF.md) for API contracts and the remaining agent/dashboard integrations.

## Current framework

- `src/index.ts`: task API, run lookup, tools API, allowlist validation, and static asset fallback.
- `src/run-do.ts`: one SQLite-backed Durable Object per run, with state snapshots and WebSocket event replay.
- `migrations/0001_schema.sql`: D1 tables for runs, verified tools, and metrics.
- `demos/site`: deterministic flight search and product price APIs, HTML pages, noise requests, and a persistent API-change toggle.
- `public`: temporary landing page until the dashboard is connected.

## Run locally

1. Use Node.js 22.14 or newer and run `npm.cmd ci` at the repository root.
2. Run `npm.cmd run dev` for the app.
3. In separate terminals, run `npm.cmd run dev:events` and `npm.cmd run dev:tracker`.
4. Open `http://localhost:8791` for Events and `http://localhost:8792` for Tracker.

The configured database and cloud resources already exist. The app currently uses remote D1 and permits only the deployed demo origins. See the handoff's local startup section for local origin/database overrides. On shells without PowerShell's script restriction, `npm` and `npx` work in place of `npm.cmd` and `npx.cmd`.

## Integration status

Emmanuel's backend additions and exact integration instructions are in [BACKEND_HANDOFF.md](BACKEND_HANDOFF.md). Events and Tracker demos now have separate Worker configurations. Direct calls of verified tools are implemented, including prerequisite extraction and template filling. `npm test` checks the executor and demo handlers without installed dependencies.

The task endpoint validates instructions, modes, starting URLs, and allowed origins. The Run Durable Object stores trace state and streams events. The slow-path browser agent, request recorder, compiler, verifier, tool matcher, self-healing controller, MCP server, dashboard, and metrics summaries still need integration. Explicit fast runs can execute a supplied verified tool ID and arguments; a slow run remains queued for the browser-agent handoff. A race can submit both runs when supplied a verified tool ID, arguments, and starting URL.

`ALLOWED_ORIGINS` is configured for the two deployed demo origins.

## Automatic deployment

The GitHub Actions workflow in `.github/workflows/cloudflare.yml` checks pull requests and deploys all three Workers after successful checks on `main`. Add the two Cloudflare repository secrets and merge the workflow to enable it; see [DEPLOYMENT.md](DEPLOYMENT.md) for setup and troubleshooting.
