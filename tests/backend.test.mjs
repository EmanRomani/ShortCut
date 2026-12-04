import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';

async function load(path) {
  const source=await readFile(new URL(path,import.meta.url),'utf8');
  return import('data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(source,{mode:'transform'})).toString('base64'));
}
const {executeTool,parseOrigins,readPath}=await load('../src/executor.ts');
const {default:demo,EventsState}=await load('../demos/events/index.ts');
const spec={id:'track',method:'GET',urlTemplate:'https://demo.test/api/track?id={{id}}',inputSchema:{type:'object',required:['id'],properties:{id:{type:'string'}}},outputPath:'$.status'};

test('executor validates before fetching and encodes query values',async()=>{
  let calls=0;
  const fetcher=async url=>{calls++;assert.equal(new URL(url).searchParams.get('id'),'a&b #');return Response.json({status:'Delivered'});};
  await assert.rejects(executeTool(spec,{},['https://demo.test'],fetcher),/args.id is required/);
  assert.equal(calls,0);
  assert.equal((await executeTool(spec,{id:'a&b #'},['https://demo.test'],fetcher)).answer,'Delivered');
});
test('executor resolves a fresh CSRF prerequisite and preserves JSON values',async()=>{
  const calls=[];
  const tool={...spec,method:'POST',urlTemplate:'https://demo.test/api/rsvp',prereqs:[{method:'GET',url:'/api/csrf',extract:{csrf:'$.token'}}],headersTemplate:{'x-csrf-token':'{{csrf}}'},bodyTemplate:{name:'{{id}}'},outputPath:'$.confirmationCode'};
  const fetcher=async(url,init)=>{calls.push(url);if(url.endsWith('csrf'))return Response.json({token:'fresh'});assert.equal(init.headers['x-csrf-token'],'fresh');assert.deepEqual(JSON.parse(init.body),{name:'"Emanuel"'});return Response.json({confirmationCode:'SC-123'});};
  assert.equal((await executeTool(tool,{id:'"Emanuel"'},['https://demo.test'],fetcher)).answer,'SC-123');
  assert.equal(calls.length,2);
});
test('origin checks block destinations and redirects',async()=>{
  let calls=0;
  await assert.rejects(executeTool(spec,{id:'x'},['https://other.test'],async()=>{calls++;}),/origin not allowed/);
  assert.equal(calls,0);
  await assert.rejects(executeTool(spec,{id:'x'},['https://demo.test'],async()=>{calls++;return new Response(null,{status:302,headers:{location:'https://blocked.test/'}});}),/origin not allowed/);
  assert.equal(calls,1);
  assert.throws(()=>parseOrigins('https://demo.test/path'),/misconfigured/);
});
test('upstream errors and missing output fail rather than returning success',async()=>{
  await assert.rejects(executeTool(spec,{id:'x'},['https://demo.test'],async()=>new Response('bad',{status:500})),/HTTP 500/);
  await assert.rejects(executeTool(spec,{id:'x'},['https://demo.test'],async()=>Response.json({})),/empty value/);
  assert.equal(readPath({events:[{status:'ok'}]},'$.events[0].status'),'ok');
  assert.throws(()=>readPath({},'$..secret'),/Unsupported/);
});

function demoEnv(kind='events') {
  const values=new Map();
  const storage={get:async key=>values.get(key),put:async(key,value)=>{values.set(key,value);},delete:async key=>values.delete(key),setAlarm:async()=>{},list:async({prefix})=>new Map([...values].filter(([key])=>key.startsWith(prefix))),transaction:async fn=>fn(storage)};
  const state=new EventsState({storage});
  return {SITE_KIND:kind,STATE:{idFromName:x=>x,get:()=>({fetch:(input,init)=>state.fetch(input instanceof Request?input:new Request(input,init))})}};
}
const req=(path,init)=>new Request('https://demo.test'+path,init);
test('Events API supports search, detail, valid CSRF, and idempotent RSVP',async()=>{
  const env=demoEnv();
  const results=await (await demo.fetch(req('/api/events?q=ColorStack'),env)).json();
  assert.equal(results[0].id,'cs-social');
  assert.equal((await demo.fetch(req('/api/events/cs-social'),env)).status,200);
  const args={eventId:'cs-social',name:'Emanuel',email:'emanuel@example.com'};
  const post=token=>demo.fetch(req('/api/rsvp',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token},body:JSON.stringify(args)}),env);
  assert.equal((await post('invalid')).status,403);
  const {token}=await (await demo.fetch(req('/api/csrf'),env)).json();
  const first=await (await post(token)).json(),second=await (await post(token)).json();
  assert.equal(first.confirmed,true);
  assert.equal(first.confirmationCode,second.confirmationCode);
  const event=await (await demo.fetch(req('/api/events/cs-social'),env)).json();
  assert.equal(event.spots_left,39);
});
test('persistent API-change toggle breaks the old endpoint and enables v2',async()=>{
  const env=demoEnv();
  await demo.fetch(req('/api/settings',{method:'POST',body:JSON.stringify({breaking:true})}),env);
  assert.equal((await demo.fetch(req('/api/rsvp',{method:'POST'}),env)).status,410);
  assert.equal((await demo.fetch(req('/api/v2/rsvp',{method:'POST',body:'{}'}),env)).status,400);
  assert.equal((await (await demo.fetch(req('/api/settings'),env)).json()).breaking,true);
});
test('tracker samples are deterministic and unknown ids return 404',async()=>{
  const env=demoEnv('tracker');
  const response=await demo.fetch(req('/api/track?id=1Z999AA10123456784'),env);
  assert.equal((await response.json()).status,'Out for delivery');
  assert.equal((await demo.fetch(req('/api/track?id=unknown'),env)).status,404);
});
