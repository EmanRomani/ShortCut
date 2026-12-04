import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const source = await readFile(new URL('../src/compiler/lookup.ts', import.meta.url), 'utf8');
const { findLookup, pickFromList, listValues } = await import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source, { mode: 'transform' })).toString('base64'));

const ORIGIN = 'https://events-demo.shortcut-tech-league.workers.dev';
// The events demo's /api/events response.
const EVENTS = [
  { id: 'cs-social', title: 'ColorStack Social', date: '2027-01-15', venue: 'GSU Student Center', spots_left: 39 },
  { id: 'gsu-ai-night', title: 'GSU AI Night', date: '2027-01-22', venue: 'GSU Innovation Lab', spots_left: 60 },
  { id: 'hack-mixer', title: 'Hackathon Mixer', date: '2027-02-05', venue: 'Atlanta Tech Village', spots_left: 80 },
  { id: 'cf-workshop', title: 'Cloudflare Workshop', date: '2027-02-12', venue: 'GSU Library', spots_left: 30 },
  { id: 'career-fair', title: 'Spring Career Fair', date: '2027-03-05', venue: 'GSU Convocation Center', spots_left: 100 },
];
const run = [
  { seq: 1, method: 'GET', url: `${ORIGIN}/`, status: 200, response: '<html>' },
  { seq: 2, method: 'GET', url: `${ORIGIN}/api/events?q=ColorStack`, status: 200, response: [EVENTS[0]] },
  { seq: 3, method: 'GET', url: `${ORIGIN}/api/csrf`, status: 200, response: { token: 'abc' } },
  { seq: 4, method: 'POST', url: `${ORIGIN}/api/rsvp`, status: 200, response: { confirmationCode: 'CS-1' } },
];

test('compiler finds the search list that maps the event title to its id', () => {
  const lookup = findLookup('cs-social', 'RSVP Amani (amani@example.com) to the ColorStack Social', run, 4, ORIGIN);
  assert.deepEqual(lookup, { url: `${ORIGIN}/api/events`, path: '$', value: 'id', label: 'title' });
});

test('no lookup when the value never appeared in an earlier list, or only after the key request', () => {
  assert.equal(findLookup('Amani', 'RSVP Amani to the ColorStack Social', run, 4, ORIGIN), undefined);
  assert.equal(findLookup('cs-social', 'RSVP Amani to the ColorStack Social', run, 2, ORIGIN), undefined);
  assert.equal(findLookup('cs-social', 'RSVP Amani to the ColorStack Social', run, 4, 'https://other.example'), undefined);
});

test('router picks the id for every event a task can name', () => {
  const lookup = { url: `${ORIGIN}/api/events`, path: '$', value: 'id', label: 'title' };
  const cases = {
    'RSVP Priya (priya@example.com) to the Hackathon Mixer': 'hack-mixer',
    'RSVP Jordan (jordan@example.com) to GSU AI Night': 'gsu-ai-night',
    'RSVP Sam (sam@example.com) to the Cloudflare Workshop': 'cf-workshop',
    'rsvp kai to the spring career fair please': 'career-fair',
    'RSVP Amani to ColorStack Social': 'cs-social',
  };
  for (const [task, id] of Object.entries(cases)) assert.equal(pickFromList(task, EVENTS, lookup), id, task);
});

test('router picks nothing for an event that is not on the list', () => {
  const lookup = { url: `${ORIGIN}/api/events`, path: '$', value: 'id', label: 'title' };
  assert.equal(pickFromList('RSVP Lee to the Winter Gala', EVENTS, lookup), undefined);
  assert.deepEqual(listValues(EVENTS, lookup), ['cs-social', 'gsu-ai-night', 'hack-mixer', 'cf-workshop', 'career-fair']);
});

test('lists nested under a key are found and read', () => {
  const nested = [{ ...run[1], response: { events: [EVENTS[2]] } }];
  const lookup = findLookup('hack-mixer', 'RSVP Kai to the Hackathon Mixer', nested, 4, ORIGIN);
  assert.equal(lookup.path, '$.events');
  assert.equal(pickFromList('RSVP Lee to the Hackathon Mixer', { events: EVENTS }, lookup), 'hack-mixer');
});
