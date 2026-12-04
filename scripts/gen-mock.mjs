// Writes dashboard/mock/events.json: scripted runs that cover every event type.
// Each event's t is ms from the start of its scenario; the mock player rebases it to now.
// Run: node scripts/gen-mock.mjs
import { writeFileSync, mkdirSync } from "node:fs";

const EV = "https://events-demo.shortcut-tech-league.workers.dev";
const TR = "https://tracker-demo.shortcut-tech-league.workers.dev";

const shots = {};

function script(runId) {
  const events = [];
  let llm = 0;
  let n = 0;
  const at = (t, type, data) => events.push({ type, runId, t, data });
  return {
    events,
    step(t, action, url, shot, extra = {}) {
      n += 1;
      llm += 1;
      const screenshotKey = `runs/${runId}/${n}.png`;
      shots[screenshotKey] = shot;
      at(t, "step", { n, action, url, screenshotKey, ms: t, llmCalls: llm, ...extra });
    },
    req(t, id, method, url, status, kind, extra = {}) {
      at(t, "request", { id, method, url, status, kind, ...extra });
    },
    at,
    get llm() { return llm; },
    get steps() { return n; },
  };
}

const rsvpTool = (version, path) => ({
  id: "events_rsvp",
  version,
  domain: "events-demo.shortcut-tech-league.workers.dev",
  description: "RSVP a person to an event by event id",
  prereqs: [{ method: "GET", url: "/api/csrf", extract: { csrf: "$.token" } }],
  method: "POST",
  urlTemplate: `${EV}${path}`,
  headersTemplate: { "content-type": "application/json", "x-csrf-token": "{{csrf}}" },
  bodyTemplate: { eventId: "{{eventId}}", name: "{{name}}", email: "{{email}}" },
  inputSchema: {
    type: "object",
    required: ["eventId", "name", "email"],
    properties: {
      eventId: { type: "string", description: "Event slug, e.g. cs-social" },
      name: { type: "string" },
      email: { type: "string", format: "email" },
    },
  },
  outputPath: "$.confirmationCode",
  inferred: version === 1 ? "two-run" : "single-run",
});

const trackTool = {
  id: "tracker_status",
  version: 1,
  domain: "tracker-demo.shortcut-tech-league.workers.dev",
  description: "Get the delivery status of a package by tracking number",
  prereqs: [],
  method: "GET",
  urlTemplate: `${TR}/api/track?id={{trackingNo}}`,
  headersTemplate: {},
  inputSchema: {
    type: "object",
    required: ["trackingNo"],
    properties: { trackingNo: { type: "string", description: "UPS-style tracking number, e.g. 1Z999AA10123456784" } },
  },
  outputPath: "$.status",
  inferred: "two-run",
};

// The slow RSVP path through the Events site. Shared by the first run, the race and self-heal.
function rsvpPass(s, t0, { pass, event, title, name, email, rsvpPath = "/api/rsvp", code, idp }) {
  const q = title.split(" ")[0];
  s.step(t0, { action: "goto", url: `${EV}/` }, `${EV}/`, "events-home", { pass });
  s.req(t0 + 900, `${idp}1`, "GET", `${EV}/api/events?q=`, 200, "captured", { pass });
  s.req(t0 + 1000, `${idp}2`, "GET", `${EV}/favicon.ico`, 200, "dropped", { pass, reason: "not xhr or fetch" });
  s.req(t0 + 1300, `${idp}3`, "POST", "https://plausible.io/api/event", 202, "dropped", { pass, reason: "another domain" });
  s.step(t0 + 4200, { action: "type", ref: 2, text: q }, `${EV}/`, "events-search", { pass, label: 'textbox "Search events"' });
  s.req(t0 + 4700, `${idp}4`, "GET", `${EV}/api/events?q=${q}`, 200, "captured", { pass });
  s.step(t0 + 8600, { action: "click", ref: 4 }, `${EV}/event/${event}`, "events-detail", { pass, label: `link "${title}"` });
  s.req(t0 + 9100, `${idp}5`, "GET", `${EV}/api/events/${event}`, 200, "captured", { pass });
  s.req(t0 + 9200, `${idp}6`, "GET", `${EV}/api/csrf`, 200, "captured", { pass });
  s.step(t0 + 12900, { action: "type", ref: 6, text: name }, `${EV}/event/${event}`, "events-name", { pass, label: 'textbox "Name"' });
  s.step(t0 + 16800, { action: "type", ref: 7, text: email }, `${EV}/event/${event}`, "events-email", { pass, label: 'textbox "Email"' });
  s.step(t0 + 20700, { action: "click", ref: 8 }, `${EV}/event/${event}`, "events-confirmed", { pass, label: 'button "RSVP"' });
  s.req(t0 + 21000, `${idp}7`, "POST", `${EV}${rsvpPath}`, 200, "captured", { pass });
  s.step(t0 + 24800, { action: "done", answer: `Confirmed, code ${code}` }, `${EV}/event/${event}`, "events-confirmed", { pass });
  s.req(t0 + 25100, `${idp}7`, "POST", `${EV}${rsvpPath}`, 200, "key", {
    pass,
    reason: "response has the answer, POST on an action task, body has values from the task",
  });
  s.req(t0 + 25200, `${idp}6`, "GET", `${EV}/api/csrf`, 200, "prereq", { pass, reason: "token is sent as X-CSRF-Token" });
  return t0 + 25200;
}

function firstRun() {
  const s = script("r_8f2");
  const end1 = rsvpPass(s, 0, {
    pass: 1, event: "cs-social", title: "ColorStack Social", name: "Amani", email: "amani@example.com", code: "CS-4821", idp: "q1",
  });
  s.at(end1 + 200, "done", { answer: "Confirmed, code CS-4821", ms: end1 + 200, llmCalls: s.llm, steps: s.steps });
  const end2 = rsvpPass(s, end1 + 1500, {
    pass: 2, event: "gsu-ai-night", title: "GSU AI Night", name: "Jordan", email: "jordan@example.com", code: "GA-1307", idp: "q2",
  });
  s.at(end2 + 800, "compiling", {
    diff: [
      { field: "method", run1: "POST", run2: "POST", role: "constant" },
      { field: "path", run1: "/api/rsvp", run2: "/api/rsvp", role: "constant" },
      { field: "body.eventId", run1: "cs-social", run2: "gsu-ai-night", role: "param" },
      { field: "body.name", run1: "Amani", run2: "Jordan", role: "param" },
      { field: "body.email", run1: "amani@example.com", run2: "jordan@example.com", role: "param" },
      { field: "header.content-type", run1: "application/json", run2: "application/json", role: "constant" },
      { field: "header.x-csrf-token", run1: "a91f…e07c", run2: "7c03…b2d1", role: "derived" },
    ],
  });
  s.at(end2 + 4300, "compiled", { tool: rsvpTool(1, "/api/rsvp") });
  s.at(end2 + 4700, "verified", {
    toolId: "events_rsvp",
    checks: [{ name: "Replay", pass: true, ms: 212 }, { name: "New input", pass: true, ms: 188 }],
  });
  return { task: "RSVP Amani (amani@example.com) to the ColorStack Social", runs: { main: "r_8f2" }, events: s.events };
}

function fastRun(runId, toolId, answer, requests) {
  const s = script(runId);
  requests.forEach(([t, id, method, url, kind]) => s.req(t, id, method, url, 200, kind));
  s.at(310, "fast_done", { toolId, answer, ms: 310, llmCalls: 2 });
  return s.events;
}

function race() {
  const s = script("r_slow");
  const end = rsvpPass(s, 0, {
    pass: 1, event: "gsu-ai-night", title: "GSU AI Night", name: "Jordan", email: "jordan@example.com", code: "GA-2290", idp: "s",
  });
  s.at(end + 200, "done", { answer: "Confirmed, code GA-2290", ms: end + 200, llmCalls: s.llm, steps: s.steps });
  const fast = fastRun("r_fast", "events_rsvp", "Confirmed, code GA-5512", [
    [120, "f1", "GET", `${EV}/api/csrf`, "prereq"],
    [290, "f2", "POST", `${EV}/api/rsvp`, "key"],
  ]);
  return {
    task: "RSVP Jordan (jordan@example.com) to GSU AI Night",
    runs: { slow: "r_slow", fast: "r_fast" },
    events: [...s.events, ...fast].sort((a, b) => a.t - b.t),
  };
}

function fastOnly() {
  return {
    task: "RSVP Priya (priya@example.com) to the Hackathon Mixer",
    runs: { main: "r_c41" },
    events: fastRun("r_c41", "events_rsvp", "Confirmed, code HM-0954", [
      [120, "c1", "GET", `${EV}/api/csrf`, "prereq"],
      [290, "c2", "POST", `${EV}/api/rsvp`, "key"],
    ]),
  };
}

function heal() {
  const s = script("r_h07");
  s.req(110, "h0", "GET", `${EV}/api/csrf`, 200, "prereq");
  s.req(140, "h00", "POST", `${EV}/api/rsvp`, 404, "key");
  s.at(160, "fast_failed", { toolId: "events_rsvp", status: 404, body: '{"error":"Not found. RSVPs moved to /api/v2/rsvp"}' });
  const end = rsvpPass(s, 900, {
    pass: 1, event: "cf-workshop", title: "Cloudflare Workshop", name: "Sam", email: "sam@example.com",
    rsvpPath: "/api/v2/rsvp", code: "CF-3376", idp: "h",
  });
  s.at(end + 200, "done", { answer: "Confirmed, code CF-3376", ms: end + 200, llmCalls: s.llm, steps: s.steps });
  s.at(end + 900, "compiling", {
    diff: [
      { field: "method", run1: "POST", run2: "POST", role: "constant" },
      { field: "path", run1: "/api/rsvp", run2: "/api/v2/rsvp", role: "constant" },
      { field: "body.eventId", run1: "{{eventId}}", run2: "cf-workshop", role: "param" },
      { field: "body.name", run1: "{{name}}", run2: "Sam", role: "param" },
      { field: "body.email", run1: "{{email}}", run2: "sam@example.com", role: "param" },
      { field: "header.x-csrf-token", run1: "{{csrf}}", run2: "e4d2…91aa", role: "derived" },
    ],
  });
  s.at(end + 3400, "compiled", { tool: rsvpTool(2, "/api/v2/rsvp") });
  s.at(end + 3800, "verified", {
    toolId: "events_rsvp",
    checks: [{ name: "Replay", pass: true, ms: 204 }, { name: "New input", pass: true, ms: 197 }],
  });
  return { task: "RSVP Sam (sam@example.com) to the Cloudflare Workshop", runs: { main: "r_h07" }, events: s.events };
}

function tracker() {
  const s = script("r_t19");
  s.step(0, { action: "goto", url: `${TR}/` }, `${TR}/`, "tracker-home", { pass: 1 });
  s.step(3900, { action: "type", ref: 1, text: "1Z999AA10123456784" }, `${TR}/`, "tracker-typed", { pass: 1, label: 'textbox "Tracking number"' });
  s.step(7600, { action: "click", ref: 2 }, `${TR}/`, "tracker-result", { pass: 1, label: 'button "Track"' });
  s.req(7900, "t1", "GET", `${TR}/api/track?id=1Z999AA10123456784`, 200, "captured", { pass: 1 });
  s.step(11300, { action: "done", answer: "Out for delivery" }, `${TR}/`, "tracker-result", { pass: 1 });
  s.req(11500, "t1", "GET", `${TR}/api/track?id=1Z999AA10123456784`, 200, "key", {
    pass: 1, reason: "response has the answer, query has the tracking number from the task",
  });
  s.at(11700, "done", { answer: "Out for delivery", ms: 11700, llmCalls: s.llm, steps: s.steps });
  s.step(12900, { action: "goto", url: `${TR}/` }, `${TR}/`, "tracker-home", { pass: 2 });
  s.step(15800, { action: "type", ref: 1, text: "1Z999AA10123456785" }, `${TR}/`, "tracker-typed", { pass: 2, label: 'textbox "Tracking number"' });
  s.step(18900, { action: "click", ref: 2 }, `${TR}/`, "tracker-result", { pass: 2, label: 'button "Track"' });
  s.req(19200, "t2", "GET", `${TR}/api/track?id=1Z999AA10123456785`, 200, "key", { pass: 2 });
  s.at(19900, "compiling", {
    diff: [
      { field: "method", run1: "GET", run2: "GET", role: "constant" },
      { field: "path", run1: "/api/track", run2: "/api/track", role: "constant" },
      { field: "query.id", run1: "1Z999AA10123456784", run2: "1Z999AA10123456785", role: "param" },
    ],
  });
  s.at(22400, "compiled", { tool: trackTool });
  s.at(22700, "verified", {
    toolId: "tracker_status",
    checks: [{ name: "Replay", pass: true, ms: 96 }, { name: "New input", pass: true, ms: 91 }],
  });
  return { task: "Track package 1Z999AA10123456784", runs: { main: "r_t19" }, events: s.events };
}

function failedCompile() {
  const s = script("r_e55");
  s.step(0, { action: "goto", url: `${EV}/` }, `${EV}/`, "events-home", { pass: 1 });
  s.req(900, "e1", "GET", `${EV}/api/events?q=`, 200, "captured", { pass: 1 });
  s.step(4100, { action: "type", ref: 2, text: "career" }, `${EV}/`, "events-search", { pass: 1, label: 'textbox "Search events"' });
  s.req(4600, "e2", "GET", `${EV}/api/events?q=career`, 200, "key", { pass: 1, reason: "query has a value from the task" });
  s.step(8200, { action: "done", answer: "Spring Career Fair, 41 spots left" }, `${EV}/`, "events-search", { pass: 1 });
  s.at(8400, "done", { answer: "Spring Career Fair, 41 spots left", ms: 8400, llmCalls: s.llm, steps: s.steps });
  s.at(9200, "compiled", {
    tool: {
      id: "events_spots_left",
      version: 1,
      domain: "events-demo.shortcut-tech-league.workers.dev",
      description: "Count spots left for an event by name",
      prereqs: [],
      method: "GET",
      urlTemplate: `${EV}/api/events?q={{query}}`,
      headersTemplate: {},
      inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string" } } },
      outputPath: "$.spots_left",
      inferred: "single-run",
    },
  });
  s.at(9700, "verified", {
    toolId: "events_spots_left",
    checks: [{ name: "Replay", pass: false, ms: 104 }, { name: "New input", pass: false, ms: 99 }],
  });
  s.at(9750, "error", { stage: "verify", message: "outputPath $.spots_left is missing: the response is a list, try $[0].spots_left" });
  return { task: "How many spots are left at the career fair?", runs: { main: "r_e55" }, events: s.events };
}

const out = {
  scenarios: {
    first: firstRun(),
    tracker: tracker(),
    fast: fastOnly(),
    race: race(),
    heal: heal(),
    failed: failedCompile(),
  },
  shots,
};

mkdirSync(new URL("../dashboard/mock/", import.meta.url), { recursive: true });
writeFileSync(new URL("../dashboard/mock/events.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
const count = Object.values(out.scenarios).reduce((a, s) => a + s.events.length, 0);
console.log(`wrote ${count} events across ${Object.keys(out.scenarios).length} scenarios`);
