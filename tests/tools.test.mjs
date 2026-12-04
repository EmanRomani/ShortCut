import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

// Load the real modules without building Workers or installing test dependencies.
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64');
const executorUrl = moduleUrl(await readFile(new URL('../src/executor.ts', import.meta.url), 'utf8'));
const toolsSource = await readFile(new URL('../src/tools.ts', import.meta.url), 'utf8');
const { publicTool } = await import(moduleUrl(toolsSource.replace('from "./executor"', `from "${executorUrl}"`)));

const compiled = {
  id: 'events_rsvp_v2',
  domain: 'events-demo.test',
  description: 'RSVP to an event',
  prereqs: [{ method: 'GET', url: '/api/csrf', extract: { csrf: '$.token' } }],
  method: 'POST',
  urlTemplate: 'https://events-demo.test/api/v2/rsvp',
  headersTemplate: { 'x-csrf-token': '{{csrf}}' },
  bodyTemplate: { eventId: '{{eventId}}', email: '{{email}}' },
  inputSchema: {
    type: 'object',
    required: ['eventId', 'email'],
    properties: { eventId: { type: 'string' }, email: { type: 'string', format: 'email' } },
  },
  outputSchema: { type: 'object' },
  outputPath: '$.confirmationCode',
  inferred: 'two-run',
};

const storedRow = {
  id: compiled.id,
  name: 'Events RSVP',
  description: compiled.description,
  input_schema: JSON.stringify(compiled.inputSchema),
  output_schema: JSON.stringify(compiled.outputSchema),
  request_template: JSON.stringify(compiled),
  required_secrets: '[]',
  source_origin: 'https://events-demo.test',
  source_run_id: 'r_source',
  source_task: 'RSVP Emanuel to the social',
  version: 2,
  status: 'verified',
  success_count: 3,
  failure_count: 1,
  created_at: 1000,
};

test('tools API rows expose the nested tool expected by the dashboard', () => {
  const [row] = JSON.parse(JSON.stringify([publicTool(storedRow)]));
  // The dashboard indexes rows by tool.id and version, then renders these fields.
  assert.equal(`${row.tool.id}@${row.version}`, 'events_rsvp_v2@2');
  assert.deepEqual(row.tool, { ...compiled, version: 2 });
  assert.equal(row.verified, true);
  assert.equal(row.superseded, false);
  assert.equal(row.uses, 3);
  assert.equal(row.lastUsedAt, null);
  assert.equal('request_template' in row, false);
  assert.equal('source_task' in row, false);
  assert.equal('required_secrets' in row, false);
});

test('legacy tool templates provide fields needed to render the dashboard', () => {
  const row = publicTool({
    ...storedRow,
    request_template: JSON.stringify({ url: compiled.urlTemplate, version: 99 }),
    input_schema: JSON.stringify({ type: 'object' }),
  });
  assert.equal(row.tool.id, storedRow.id);
  assert.equal(row.tool.version, storedRow.version);
  assert.equal(row.tool.domain, 'events-demo.test');
  assert.equal(row.tool.description, storedRow.description);
  assert.equal(row.tool.method, 'GET');
  assert.equal(row.tool.urlTemplate, compiled.urlTemplate);
  assert.deepEqual(row.tool.prereqs, []);
  assert.deepEqual(row.tool.headersTemplate, {});
  assert.deepEqual(row.tool.inputSchema, { type: 'object', required: [], properties: {} });
  assert.equal(row.tool.outputPath, '$');
});

test('broken and superseded tools cannot appear verified in the API response', () => {
  for (const status of ['broken', 'superseded']) {
    const row = publicTool({ ...storedRow, status });
    assert.equal(row.verified, false);
    assert.equal(row.superseded, status === 'superseded');
    assert.equal(row.uses, storedRow.success_count);
  }
});
