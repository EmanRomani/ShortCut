# Shortcut

**Browser agents that get faster with use.**

Shortcut learns a web task by completing it in a real browser and recording the page's network traffic. It identifies the API request that did the work, turns it into a parameterized tool, and verifies that tool before reuse. Later tasks can use direct HTTP requests instead of repeating the browser steps.

Built for the **Tech League Championship Round — Best Use of Cloudflare**.

## Demo services

| Service | Link |
| --- | --- |
| App | [shortcut-app.shortcut-tech-league.workers.dev](https://shortcut-app.shortcut-tech-league.workers.dev) |
| Events demo | [events-demo.shortcut-tech-league.workers.dev](https://events-demo.shortcut-tech-league.workers.dev) |
| Package tracker demo | [tracker-demo.shortcut-tech-league.workers.dev](https://tracker-demo.shortcut-tech-league.workers.dev) |

The Events and Tracker sites provide controlled tasks for learning, replay, and API-change demonstrations.

## How it works

1. **Learn:** a browser agent follows the task while recording actions, screenshots, and network requests.
2. **Find the request:** rank captured traffic to separate useful API requests and prerequisites from background noise.
3. **Compile:** compare runs with different inputs to infer parameters, constants, and values such as fresh CSRF tokens.
4. **Verify:** replay the tool and check it with different arguments before making it available for reuse.
5. **Reuse:** match another task to a verified tool and execute its HTTP requests directly.
6. **Recover:** when an upstream change breaks a tool, the integrated runner can return to the browser and build a replacement version.

Direct tool execution makes no model calls. Natural-language routing and argument extraction can still use Workers AI.

## Why Cloudflare

Shortcut's loop is browse, learn, compile, verify, then serve. Each step needs a different kind of infrastructure: a real browser, a model, live state for each run, a database, object storage, vector search, and a fast place to run the finished API. On Cloudflare all of these are bindings on one Worker. The whole app is one `wrangler.jsonc` and one `wrangler deploy`, with no browser servers or model API keys to manage.

The platform also shapes the product:

- Browser Rendering lets the agent see the site's network requests, not just the page. Those requests are what the compiler turns into a tool.
- A compiled tool is a single `fetch` from a Worker. On the live app the tool call itself takes about 100 ms, with no browser and no model.
- Each run is a Durable Object. It owns the run's trace and streams every step to the dashboard over a WebSocket, so the race shows both paths live.
- Vectorize matches a new task to a verified tool by meaning, so "RSVP Priya to the Hackathon Mixer" finds the tool that a different RSVP task created.
- D1 keeps tool versions. When a site changes its API, the old version is marked superseded and the new one takes over.

## Cloudflare architecture

| Product | Role |
| --- | --- |
| Workers | Task API, tool execution, routing, and app hosting |
| Workers AI | Browser action selection, request interpretation, compilation, argument extraction, and embeddings |
| Browser Rendering | Real browser sessions through Cloudflare Puppeteer |
| Durable Objects | Per-run state, background runner coordination, and live WebSocket events; persistent demo state |
| D1 | Runs, versioned tools, verification status, and performance records |
| Vectorize | Similarity matching against verified tools |
| R2 | Screenshots and archived run traces |
| Workers Static Assets | Dashboard and landing-page assets |

## Integration status

The hackathon code is currently split across branches:

| Branch | Contents |
| --- | --- |
| `emans-branch` | Backend API, demo Workers, deployment workflow, dashboard-compatible tool responses, and failed-run error events |
| [amani-code](https://github.com/EmanRomani/Tech-League---Championship-Round-Cloudflare-/tree/amani-code) | Dashboard and landing page, plus Austin's integrated browser agent, recorder, compiler, router, verifier, and self-healing runner |
| `main` | Shared merge target and automatic production deployment branch |

The complete live demo requires the combined app code and backend fixes to be merged and deployed. This backend checkout still serves the starter page from `public/`; slow runs wait for the runner integration. The combined app configuration serves `dashboard/`.

MCP serving and a metrics-summary API remain follow-on work. Use real run timings for performance comparisons and submission results.

## Demo walkthrough

On the integrated app, use these tasks to compare learning and reuse:

| Task | What to check |
| --- | --- |
| `Track package 1Z999AA10123456784` | First browser run, captured requests, compiled tool, and verification |
| `Track package 1Z999AA10123456785` | Reuse the verified tool with a different tracking number |
| `RSVP Emanuel to ColorStack Social using emanuel@example.com` | Search, event selection, CSRF prerequisite, and RSVP confirmation |

After a tool is verified, use the dashboard's race view to compare browser and tool execution. Compare elapsed time, model calls, and answers.

For the self-healing demonstration, enable **API change** on the Events site. This moves RSVP from `/api/rsvp` to `/api/v2/rsvp` and makes the old endpoint return HTTP 410. Repeat an RSVP task to exercise recovery, then turn the toggle off. Adding `?v=2` to an Events page also changes the form layout without changing the API.

RSVP retries for the same event and email return the existing confirmation without consuming another spot.

## Local development

Use **Node.js 22.14 or newer**, npm, and access to the team's Cloudflare account for bound cloud services.

```sh
npm ci
npm run typecheck
npm test
```

Authenticate with `npx wrangler login` if needed. Run the app and demos in separate terminals:

```sh
# Terminal 1: app
npm run dev
```

```sh
# Terminal 2: Events
npm run dev:events
```

```sh
# Terminal 3: Tracker
npm run dev:tracker
```

| Service | Local URL |
| --- | --- |
| App | [localhost:8787](http://localhost:8787) |
| Events | [localhost:8791](http://localhost:8791) |
| Tracker | [localhost:8792](http://localhost:8792) |

On Windows, use `npm.cmd` and `npx.cmd` if PowerShell blocks the `.ps1` commands.

The committed configuration uses **remote D1** and allows the two deployed demo origins. To target local demos, add this override to an untracked `.dev.vars` file:

```dotenv
ALLOWED_ORIGINS=http://localhost:8791,http://localhost:8792
```

For an isolated local database, set the D1 binding's `remote` option to `false` in your local configuration and run `npx wrangler d1 migrations apply shortcut-db --local`. Keep local-only overrides out of deployment commits. See [BACKEND_HANDOFF.md](BACKEND_HANDOFF.md) for the detailed setup and API contracts.

The combined branch also supports a dashboard preview using scripted data:

```sh
cd dashboard
python -m http.server 8787
# Open http://localhost:8787/?source=mock&speed=4
```

Use `?source=live` on the integrated app to explicitly select the backend during live testing.

## Backend API

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Worker health |
| `POST /api/task` | Submit a task in auto, slow, or fast mode |
| `POST /api/race` | Submit browser and tool runs for comparison |
| `GET /api/runs/:id` | Read the current run trace |
| `GET /api/runs/:id/ws` | Stream run events with replay |
| `GET /api/runs/:id/trace` | Read the archived trace |
| `GET /api/runs/:id/screenshots/:n` | Fetch a step screenshot |
| `GET /api/tools` | List tools as `{tool, version, verified, superseded, uses, lastUsedAt}` rows |
| `GET /api/tools/:id` | Read matching tool rows |
| `POST /api/tools/:id/call` | Call a verified tool with `{args}` |

The public executor supports tools on allowed demo origins and resolves CSRF prerequisites fresh for each call. Tools requiring secret resolution are not supported. Failed runs emit persisted `error` events with `{stage,message}`, allowing the dashboard to stop its running state and show the reason. `lastUsedAt` is currently `null` because it is not stored in D1.

## Checks and deployment

`npm test` covers executor validation, prerequisites, origin and redirect checks, demo behavior, dashboard tool responses, and failed-run persistence and events. `npm run typecheck` checks TypeScript. Use a live browser-to-tool run to validate the complete integration.

The [GitHub Actions workflow](.github/workflows/cloudflare.yml) checks pull requests targeting `main`. Successful pushes or merges to `main` apply pending D1 migrations and deploy Events, Tracker, and the app. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as repository secrets; see [DEPLOYMENT.md](DEPLOYMENT.md).

Manual deployment from the repository root:

```sh
npx wrangler d1 migrations apply shortcut-db --remote
npx wrangler deploy --config demos/events/wrangler.jsonc
npx wrangler deploy --config demos/tracker/wrangler.jsonc
npx wrangler deploy
```

The landing page is a separate Worker on the combined branch. Deploy it with `npx wrangler deploy --config landing/wrangler.jsonc`; the current CI workflow covers only the three Workers above.

The team's D1 database, R2 bucket, and Vectorize index are already provisioned. Reuse the existing bindings in `wrangler.jsonc`.

## Team

| Contributor | Focus |
| --- | --- |
| Emanuel | Backend API, demo services, Cloudflare setup, CI, and integration fixes |
| Austin | Browser agent, request capture, compiler, router, verifier, and runner |
| Amani | Dashboard, landing page, event contract, and demo presentation |

## Dashboard and landing page

A browser agent that compiles itself into an API. The first run clicks through a site in a real browser and records the network. Shortcut turns the request that did the work into a typed tool, so the next run is one direct call.

### Layout

| Path | What it is | Owner |
| --- | --- | --- |
| `contracts/events.ts` | Event envelope, tool, and REST shapes shared by the backend and the dashboard | everyone |
| `dashboard/` | The app UI, served as static assets by the App Worker | Amani |
| `dashboard/mock/events.json` | Scripted runs covering every event type, generated by `scripts/gen-mock.mjs` | Amani |
| `landing/` | Write-up page, deployed as its own static Worker | Amani |
| `landing/public/architecture.svg` | Architecture diagram, one box per Cloudflare product | Amani |

### Run the dashboard on mock data

```sh
cd dashboard && python3 -m http.server 8787
# open http://localhost:8787/?source=mock&speed=4
```

Without `?source=`, the dashboard calls `GET /api/tools`. It uses the live backend if that returns JSON and falls back to mocks otherwise. `speed` only affects mocks.

### What the dashboard expects from the App Worker

- Serve `dashboard/` as static assets: `"assets": { "directory": "./dashboard" }` in the App Worker's `wrangler.jsonc`.
- `POST /api/task`, `POST /api/race`, `GET /api/tools`, and `POST /api/tools/:id/call`, with the shapes in `contracts/events.ts`. `GET /api/tools` returns `ToolRow[]`.
- `GET /api/runs/:id/ws` streams `Envelope` events. On connect, send the run's stored events first, because the dashboard opens the socket after `POST /api/task` returns. Replays are safe: the dashboard upserts steps by `pass` and `n`, and requests by `id`.
- `GET /api/runs/:id/screenshots/:n` serves a step's R2 screenshot. The dashboard maps a `screenshotKey` like `runs/r_8f2/3.png` to that route.

Fields the dashboard uses on top of the spec, all optional:

- `step.llmCalls`: running total for the run, drives the live counter.
- `step.label`: the element acted on, like `button "RSVP"`.
- `step.pass` and `request.pass`: `2` for the "learning the shape" rerun with new inputs.
- `request.reason`: why a request was ranked key or prereq, or why it was dropped.
- A request can be sent again with the same `id` and a new `kind`. That's how the key request lights up after the run.

### Deploy the landing page

```sh
cd landing && CLOUDFLARE_ACCOUNT_ID=<team account id> npx wrangler deploy
```

The landing page is not part of the GitHub workflow. It is live at https://shortcut-landing.shortcut-tech-league.workers.dev. Before deploying, replace the remaining `REPLACE-` links (submission, LinkedIn).
