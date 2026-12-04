interface Env {
  SETTINGS: DurableObjectNamespace;
}

export class DemoSettings {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method === "POST") {
      const body = await request.json().catch(() => ({})) as { apiChange?: boolean };
      await this.ctx.storage.put("apiChange", body.apiChange === true);
      return Response.json({ apiChange: body.apiChange === true });
    }
    return Response.json({ apiChange: (await this.ctx.storage.get<boolean>("apiChange")) ?? false });
  }
}

type Flight = { airline: string; flightNumber: string; departureTime: string; arrivalTime: string; priceUsd: number };

function flightResults(origin: string, destination: string, date: string): Flight[] {
  // Stable hash makes the demo repeatable without storing per-request state.
  const key = `${origin}|${destination}|${date}`;
  let hash = 2166136261;
  for (const char of key) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  if (hash % 11 === 0) return [];
  const airlines = ["Shortcut Air", "Cloud Nine", "Peach State Airways"];
  const count = 2 + (hash % 2);
  return Array.from({ length: count }, (_, index) => {
    const depart = 7 * 60 + ((hash >>> (index * 3)) % 600);
    const duration = 90 + ((hash >>> (index * 5 + 2)) % 240);
    const arrive = depart + duration;
    const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    return {
      airline: airlines[(hash + index) % airlines.length],
      flightNumber: `SC${100 + ((hash + index * 37) % 900)}`,
      departureTime: `${date}T${hhmm(depart)}:00`,
      arrivalTime: `${date}T${hhmm(arrive)}:00`,
      priceUsd: Number((89 + ((hash >>> (index + 4)) % 700) + index * 17.25).toFixed(2)),
    };
  });
}

function productResult(sku: string, date: string) {
  let hash = 0;
  for (const char of `${sku}|${date}`) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  const names: Record<string, string> = { "CF-101": "Cloudflare Tee", "SC-220": "Shortcut Travel Mug", "ATL-007": "Peach State Backpack" };
  return { sku, product: names[sku] ?? "Demo Product", priceUsd: Number((12 + (hash % 18000) / 100).toFixed(2)), currency: "USD", checkedOn: date };
}

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Shortcut Travel & Shop Demo</title><link rel="stylesheet" href="/noise.css"><script defer src="/noise.js"></script></head><body><header><h1>Shortcut Travel & Shop</h1><p>Predictable demo APIs for browser-agent tasks.</p><label><input id="api-change" type="checkbox"> API change (self-heal demo)</label></header><nav><a href="/">Flights</a><a href="/products">Product prices</a></nav><main id="flight-page"><h2>Find a flight</h2><form id="flight-form"><label>From <input name="origin" value="ATL" required maxlength="3" pattern="[A-Za-z]{3}"></label><label>To <input name="destination" value="SFO" required maxlength="3" pattern="[A-Za-z]{3}"></label><label>Date <input name="date" type="date" value="2027-01-15" required></label><button>Search flights</button></form><p id="flight-error" role="alert"></p><section id="flight-results"></section></main><main id="product-page" hidden><h2>Look up a product price</h2><form id="product-form"><label>SKU <input name="sku" value="CF-101" required></label><label>Date <input name="date" type="date" value="2027-01-15" required></label><button>Check price</button></form><p id="product-error" role="alert"></p><section id="product-result"></section></main><img src="/noise/pixel.gif" width="1" height="1" alt=""><script>
const page=location.pathname==='/products'?'products':'flights';document.querySelector('#flight-page').hidden=page!=='flights';document.querySelector('#product-page').hidden=page!=='products';
const toggle=document.querySelector('#api-change');async function readSetting(){const s=await fetch('/api/settings').then(r=>r.json());toggle.checked=s.apiChange;}toggle.onchange=async()=>{await fetch('/api/settings',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({apiChange:toggle.checked})});if(page==='flights')searchFlights();else lookupProduct();};
async function searchFlights(){const f=new FormData(document.querySelector('#flight-form'));const origin=String(f.get('origin')).toUpperCase(),destination=String(f.get('destination')).toUpperCase(),date=String(f.get('date'));const url=toggle.checked?'/api/v2/flights?from='+encodeURIComponent(origin)+'&to='+encodeURIComponent(destination)+'&day='+encodeURIComponent(date):'/api/flights?origin='+encodeURIComponent(origin)+'&destination='+encodeURIComponent(destination)+'&date='+encodeURIComponent(date);const r=await fetch(url);const data=await r.json();if(!r.ok){document.querySelector('#flight-error').textContent=data.error;document.querySelector('#flight-results').replaceChildren();return;}document.querySelector('#flight-error').textContent='';document.querySelector('#flight-results').innerHTML=data.length?data.map(x=>'<article><b>'+x.airline+' '+x.flightNumber+'</b><p>'+x.departureTime+' → '+x.arrivalTime+' · $'+x.priceUsd.toFixed(2)+'</p></article>').join(''):'<p>No flights were found.</p>';}
async function lookupProduct(){const f=new FormData(document.querySelector('#product-form'));const sku=String(f.get('sku')),date=String(f.get('date'));const r=await fetch('/api/products/price?sku='+encodeURIComponent(sku)+'&date='+encodeURIComponent(date));const data=await r.json();if(!r.ok){document.querySelector('#product-error').textContent=data.error;return;}document.querySelector('#product-error').textContent='';document.querySelector('#product-result').innerHTML='<article><b>'+data.product+'</b><p>'+data.sku+' · $'+data.priceUsd.toFixed(2)+' '+data.currency+'</p></article>';}
document.querySelector('#flight-form').onsubmit=e=>{e.preventDefault();searchFlights();};document.querySelector('#product-form').onsubmit=e=>{e.preventDefault();lookupProduct();};
readSetting().then(()=>{if(page==='flights')searchFlights();else lookupProduct();});fetch('https://analytics.shortcut-demo.invalid/ping').catch(()=>{});
</script></body></html>`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const settings = env.SETTINGS.get(env.SETTINGS.idFromName("global"));
    if (url.pathname === "/api/settings" && request.method === "GET") return settings.fetch("https://settings.internal/");
    if (url.pathname === "/api/settings" && request.method === "POST") return settings.fetch(new Request("https://settings.internal/", { method: "POST", body: request.body, headers: { "Content-Type": "application/json" } }));

    const setting = await settings.fetch("https://settings.internal/").then((response) => response.json()) as { apiChange: boolean };
    if (url.pathname === "/api/flights" || url.pathname === "/api/v2/flights") {
      if (setting.apiChange && url.pathname === "/api/flights") return Response.json({ error: "Flight API moved to /api/v2/flights" }, { status: 410 });
      if (!setting.apiChange && url.pathname === "/api/v2/flights") return Response.json({ error: "API change is disabled" }, { status: 404 });
      const origin = (setting.apiChange ? url.searchParams.get("from") : url.searchParams.get("origin"))?.toUpperCase() ?? "";
      const destination = (setting.apiChange ? url.searchParams.get("to") : url.searchParams.get("destination"))?.toUpperCase() ?? "";
      const date = setting.apiChange ? url.searchParams.get("day") ?? "" : url.searchParams.get("date") ?? "";
      const errors: string[] = [];
      if (!/^[A-Z]{3}$/.test(origin)) errors.push("origin must be exactly 3 letters A-Z");
      if (!/^[A-Z]{3}$/.test(destination)) errors.push("destination must be exactly 3 letters A-Z");
      if (!isDate(date)) errors.push("date must use YYYY-MM-DD format");
      if (origin && origin === destination) errors.push("origin and destination must differ");
      if (errors.length) return Response.json({ error: errors.join("; "), invalidParameters: errors }, { status: 400 });
      return Response.json(flightResults(origin, destination, date));
    }
    if (url.pathname === "/api/products/price" && request.method === "GET") {
      const sku = url.searchParams.get("sku") ?? "";
      const date = url.searchParams.get("date") ?? "";
      if (!sku.trim() || !isDate(date)) return Response.json({ error: "sku and a valid YYYY-MM-DD date are required" }, { status: 400 });
      return Response.json(productResult(sku, date));
    }
    if (url.pathname === "/noise.css") return new Response("body{font-family:system-ui,sans-serif;max-width:800px;margin:3rem auto;padding:0 1rem;color:#17212b}header,article{padding:1rem;background:#f3f6fa;border-radius:12px}label{margin-right:1rem}nav{display:flex;gap:1rem;margin:1rem 0}", { headers: { "Content-Type": "text/css" } });
    if (url.pathname === "/noise.js") return new Response("window.shortcutDemoNoiseLoaded=true;", { headers: { "Content-Type": "text/javascript" } });
    if (url.pathname === "/noise/pixel.gif") return new Response(Uint8Array.from([71,73,70,56,57,97,1,0,1,0,128,0,0,0,0,0,255,255,255,33,249,4,1,0,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0,59]), { headers: { "Content-Type": "image/gif" } });
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
  },
};
