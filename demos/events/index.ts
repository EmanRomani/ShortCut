interface Env { STATE: DurableObjectNamespace; SITE_KIND?: string; BREAKING?: string }
const events = [
  {id:"cs-social",title:"ColorStack Social",date:"2027-01-15",venue:"GSU Student Center",spots_left:40},
  {id:"gsu-ai-night",title:"GSU AI Night",date:"2027-01-22",venue:"GSU Innovation Lab",spots_left:60},
  {id:"hack-mixer",title:"Hackathon Mixer",date:"2027-02-05",venue:"Atlanta Tech Village",spots_left:80},
  {id:"cf-workshop",title:"Cloudflare Workshop",date:"2027-02-12",venue:"GSU Library",spots_left:30},
  {id:"career-fair",title:"Spring Career Fair",date:"2027-03-05",venue:"GSU Convocation Center",spots_left:100},
];
const tracking = ["1Z999AA10123456784","1Z999AA10123456785","1Z999AA10123456786"];

/** Persistent settings and RSVP records survive isolates and redeploys. */
export class EventsState {
  constructor(private ctx: DurableObjectState) {}
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/settings") {
      if (request.method === "POST") {
        const body = await request.json() as {breaking?: unknown};
        if (typeof body.breaking !== "boolean") return Response.json({error:"breaking must be boolean"},{status:400});
        await this.ctx.storage.put("breaking",body.breaking);
      }
      return Response.json({breaking:await this.ctx.storage.get("breaking") ?? false});
    }
    if (path === "/csrf") {
      const token = crypto.randomUUID();
      await this.ctx.storage.put(`csrf:${token}`, Date.now()+300000);
      await this.ctx.storage.setAlarm(Date.now()+300000);
      return Response.json({token},{headers:{"cache-control":"no-store"}});
    }
    if (path === "/rsvp") {
      const body = await request.json() as {eventId:string;name:string;email:string};
      const token = request.headers.get("x-csrf-token") ?? "";
      return this.ctx.storage.transaction(async tx => {
        const expiry = await tx.get<number>(`csrf:${token}`);
        if (!expiry || expiry < Date.now()) return Response.json({error:"Invalid or expired X-CSRF-Token"},{status:403});
        const event = events.find(e=>e.id===body.eventId);
        if (!event) return Response.json({error:"eventId was not found"},{status:404});
        const key = `rsvp:${body.eventId}:${body.email.toLowerCase()}`;
        const existing = await tx.get<{confirmationCode:string}>(key);
        if (existing) return Response.json({confirmed:true,confirmationCode:existing.confirmationCode});
        const countKey = `count:${body.eventId}`;
        const count = await tx.get<number>(countKey) ?? 0;
        if (count >= event.spots_left) return Response.json({error:"Event is full"},{status:409});
        const confirmationCode = `SC-${crypto.randomUUID().slice(0,8).toUpperCase()}`;
        await tx.put(key,{...body,confirmationCode});
        await tx.put(countKey,count+1);
        return Response.json({confirmed:true,confirmationCode});
      });
    }
    if (path === "/events") {
      const result = await Promise.all(events.map(async event=>({...event,spots_left:event.spots_left-(await this.ctx.storage.get<number>(`count:${event.id}`)??0)})));
      return Response.json(result);
    }
    return new Response("Not found",{status:404});
  }
  async alarm(): Promise<void> {
    const tokens = await this.ctx.storage.list<number>({prefix:"csrf:"});
    let next = Infinity;
    for (const [key,expiry] of tokens) {
      if (expiry <= Date.now()) await this.ctx.storage.delete(key);
      else next = Math.min(next,expiry);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
}

function page(kind: string, shuffled: boolean): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="csrf" content=""><title>${kind === "tracker" ? "Parcel Tracker" : "Atlanta Events"}</title><style>body{font:17px system-ui;max-width:780px;margin:3rem auto;padding:0 1rem;background:#f4f7fb;color:#17212b}article,form{padding:1.3rem;margin:1rem 0;background:white;border-radius:12px}label{display:block;margin:.7rem 0}input,button{font:inherit;padding:.55rem}button{cursor:pointer}a{color:#1750ad}#rsvp-form{display:flex;flex-direction:${shuffled ? "column-reverse" : "column"}}#message{white-space:pre-wrap}</style></head><body><header><h1>${kind === "tracker" ? "Parcel Tracker" : "Atlanta Events"}</h1></header>
  <main id="events"><label><input id="breaking" type="checkbox"> API change (self-heal demo)</label><section id="list"><form id="search"><label>Search events <input name="q" placeholder="ColorStack Social"></label><button>Search</button></form><div id="results"></div></section><section id="detail" hidden><a href="/">All events</a><h2 id="title"></h2><p id="info"></p><form id="rsvp-form"><label>Name <input name="name" required></label><label>Email <input name="email" type="email" required></label><button id="rsvp">RSVP</button></form></section></main>
  <main id="tracker" hidden><form id="track-form"><label>Tracking number <input name="id" required value="1Z999AA10123456784"></label><button>Track</button></form></main><p id="message" role="status"></p><script>
  const kind=${JSON.stringify(kind)},$=s=>document.querySelector(s),message=$('#message');$('#events').hidden=kind==='tracker';$('#tracker').hidden=kind!=='tracker';
  async function api(url,options){const r=await fetch(url,options),d=await r.json();if(!r.ok)throw Error(d.error||'Request failed');return d;}
  async function run(fn){message.textContent='';try{await fn();}catch(e){message.textContent=e.message;}}
  function addEvent(event){const article=document.createElement('article'),link=document.createElement('a');link.href='/event/'+encodeURIComponent(event.id)+location.search;link.textContent=event.title;article.append(link,document.createElement('p'));article.lastChild.textContent=event.date+' | '+event.venue+' | '+event.spots_left+' spots left';$('#results').append(article);}
  async function search(){const q=new FormData($('#search')).get('q');const found=await api('/api/events?q='+encodeURIComponent(q));$('#results').replaceChildren();found.forEach(addEvent);if(!found.length)$('#results').textContent='No events found';}
  $('#search').onsubmit=e=>{e.preventDefault();run(search);};
  $('#breaking').onchange=()=>run(async()=>{await api('/api/settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({breaking:$('#breaking').checked})});});
  $('#track-form').onsubmit=e=>{e.preventDefault();run(async()=>{const d=await api('/api/track?id='+encodeURIComponent(new FormData(e.target).get('id')));message.textContent=d.status+' | '+d.location+' | ETA: '+d.eta;});};
  const eventId=location.pathname.startsWith('/event/')?decodeURIComponent(location.pathname.slice(7)):null;
  $('#rsvp-form').onsubmit=e=>{e.preventDefault();run(async()=>{const f=new FormData(e.target),settings=await api('/api/settings'),token=await api('/api/csrf');$('meta[name="csrf"]').content=token.token;const d=await api(settings.breaking?'/api/v2/rsvp':'/api/rsvp',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':token.token},body:JSON.stringify({eventId,name:f.get('name'),email:f.get('email')})});message.textContent='Confirmed, code '+d.confirmationCode;});};
  if(kind!=='tracker')run(async()=>{const settings=await api('/api/settings');$('#breaking').checked=settings.breaking;if(eventId){$('#list').hidden=true;$('#detail').hidden=false;const event=await api('/api/events/'+encodeURIComponent(eventId));$('#title').textContent=event.title;$('#info').textContent=event.date+' | '+event.venue+' | '+event.spots_left+' spots left';const token=await api('/api/csrf');$('meta[name="csrf"]').content=token.token;}else await search();});
  </script></body></html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const state = env.STATE.get(env.STATE.idFromName("events"));
    const forward = (path: string) => state.fetch(new Request(`https://state.internal${path}`,request));
    if(url.pathname==="/api/track" && request.method==="GET") {
      const id=url.searchParams.get("id")??"",i=tracking.indexOf(id);
      if(i<0)return Response.json({error:"Tracking id was not found",sampleIds:tracking},{status:404});
      const status=["Out for delivery","In transit","Delivered"][i],location=["Atlanta, GA","Memphis, TN","Atlanta, GA"][i];
      return Response.json({status,location,eta:"2026-12-04",events:[{status,location,timestamp:"2026-12-04T12:00:00Z"}]});
    }
    if(env.SITE_KIND!=="tracker") {
      if(url.pathname==="/api/settings") {
        if(env.BREAKING==="1" && request.method==="GET")return Response.json({breaking:true});
        if(["GET","POST"].includes(request.method))return forward("/settings");
      }
      if(url.pathname==="/api/csrf" && request.method==="GET")return forward("/csrf");
      if((url.pathname==="/api/events" || url.pathname.startsWith("/api/events/")) && request.method==="GET") {
        const data=await state.fetch("https://state.internal/events").then(r=>r.json()) as typeof events;
        if(url.pathname!=="/api/events") {
          const event=data.find(e=>e.id===decodeURIComponent(url.pathname.slice(12)));
          return Response.json(event??{error:"eventId was not found"},{status:event?200:404});
        }
        const query=(url.searchParams.get("q")??"").toLowerCase();
        return Response.json(data.filter(e=>e.title.toLowerCase().includes(query)));
      }
      if(["/api/rsvp","/api/v2/rsvp"].includes(url.pathname) && request.method==="POST") {
        const setting=await state.fetch("https://state.internal/settings").then(r=>r.json()) as {breaking:boolean};
        const breaking=env.BREAKING==="1" || setting.breaking;
        if(url.pathname!==(breaking?"/api/v2/rsvp":"/api/rsvp"))return Response.json({error:breaking?"RSVP API moved to /api/v2/rsvp":"API change is disabled"},{status:breaking?410:404});
        const body=await request.json().catch(()=>null) as {eventId?:unknown;name?:unknown;email?:unknown}|null;
        const errors=[];
        if(typeof body?.eventId!=="string" || !body.eventId)errors.push("eventId is required");
        if(typeof body?.name!=="string" || !body.name.trim())errors.push("name is required");
        if(typeof body?.email!=="string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email))errors.push("email must be valid");
        if(errors.length)return Response.json({error:errors.join('; ')},{status:400});
        return state.fetch("https://state.internal/rsvp",{method:"POST",headers:{"content-type":"application/json","x-csrf-token":request.headers.get("x-csrf-token")??""},body:JSON.stringify(body)});
      }
    }
    if(url.pathname.startsWith('/api/'))return Response.json({error:"Not found"},{status:404});
    if(request.method!=="GET")return new Response("Method not allowed",{status:405});
    if(url.pathname!=="/" && !url.pathname.startsWith("/event/"))return new Response("Not found",{status:404});
    return new Response(page(env.SITE_KIND??"events",url.searchParams.get("v")==="2"),{headers:{"content-type":"text/html; charset=utf-8"}});
  }
};
