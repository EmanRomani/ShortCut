import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const executorSource = stripTypeScriptTypes(await readFile(new URL('../src/executor.ts', import.meta.url), 'utf8'), { mode: 'transform' });
let source = stripTypeScriptTypes(await readFile(new URL('../src/run-do.ts', import.meta.url), 'utf8'), { mode: 'transform' });
// The combined branch imports the browser runner; failure tests must never start it.
source = source.replace('from "./executor"', `from "${moduleUrl(executorSource)}"`)
  .replace('from "./runner/slow"', `from "${moduleUrl('export async function runJob() { throw new Error("Unexpected browser run in failure test"); }')}"`);
const { RunDurableObject } = await import(moduleUrl(source));
const schema = await readFile(new URL('../migrations/0001_schema.sql', import.meta.url), 'utf8');

function harness(t) {
  const local = new DatabaseSync(':memory:');
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  t.after(() => { local.close(); db.close(); });
  const messages = [];
  const objects = new Map();
  const ctx = {
    blockConcurrencyWhile: fn => fn(),
    storage: { sql: { exec(query, ...args) {
      const rows = local.prepare(query).all(...args);
      return { toArray: () => rows };
    } } },
    getWebSockets: () => [{ send: payload => messages.push(JSON.parse(payload)) }],
  };
  const env = {
    DB: { prepare: query => ({ bind: (...args) => ({ run: async () => db.prepare(query).run(...args) }) }) },
    SHOTS: { put: async (key, value) => objects.set(key, value) },
  };
  const run = new RunDurableObject(ctx, env);
  const post = (path, body) => run.fetch(new Request('https://run.internal' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));
  const start = async path => {
    db.prepare("INSERT INTO runs (id, instruction, status, created_at) VALUES ('r_test', 'Track a package', 'queued', 0)").run();
    assert.equal((await post('/start?runId=r_test', { instruction: 'Track a package', path })).status, 200);
  };
  return { run, db, local, messages, objects, post, start };
}

test('failed runs broadcast and persist the dashboard error event', async t => {
  const h = harness(t);
  await h.start('fast');
  const response = await h.post('/fail', { reason: 'No matching verified tool', path: 'fast' });
  assert.deepEqual(await response.json(), { ok: true, status: 'failed' });
  const [event] = h.messages;
  assert.equal(event.type, 'error');
  assert.equal(event.runId, 'r_test');
  assert.deepEqual(event.data, { stage: 'fast', message: 'No matching verified tool' });
  const trace = await (await h.run.fetch(new Request('https://run.internal/trace'))).json();
  assert.equal(trace.status, 'failed');
  assert.equal(trace.failureReason, event.data.message);
  assert.deepEqual(trace.events.at(-1), event);
  const replay = h.local.prepare('SELECT payload FROM events ORDER BY seq').all();
  assert.deepEqual(JSON.parse(replay.at(-1).payload), event);
  assert.deepEqual(JSON.parse(h.objects.get('runs/r_test/trace.json')).events.at(-1), event);
  assert.equal(h.db.prepare("SELECT status FROM runs WHERE id = 'r_test'").get().status, 'failed');
  assert.equal(h.db.prepare("SELECT outcome FROM metrics WHERE run_id = 'r_test'").get().outcome, 'failed');
});

test('failures have a readable stage and message even without optional details', async t => {
  const h = harness(t);
  await h.start();
  assert.equal((await h.post('/fail', {})).status, 200);
  assert.equal(h.messages[0].type, 'error');
  assert.deepEqual(h.messages[0].data, { stage: 'run', message: 'run failed' });
});

test('failing an unknown run returns 404 without broadcasting an error', async t => {
  const h = harness(t);
  assert.equal((await h.post('/fail', { reason: 'Missing URL' })).status, 404);
  assert.deepEqual(h.messages, []);
});
