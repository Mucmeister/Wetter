// Fehlt eine Vorhersage? Lädt die veröffentlichte Seite als iPhone (WebKit) an verschiedenen Koordinaten eines Ortes, auch beim zweiten Öffnen,
// und meldet, welche Vorhersage fehlt und welche Abfragen scheiterten. Über „Rückblick analysieren“, script=modellzahl.js; only=Ortsname oder Ortsname,lokal
const { webkit, devices } = require('playwright'); const { execSync } = require('child_process');
const NAME = (process.env.ONLY || '').split(',').filter(Boolean)[0] || 'Düsseldorf';
(async () => {
  execSync('npx -y playwright install --with-deps webkit', {stdio: 'ignore'});
  const g = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(NAME)}&count=3&language=de&format=json`)).json();
  const hit = g.results[0], r2 = v => Math.round(v*100)/100, la = r2(hit.latitude), lo = r2(hit.longitude);
  console.log(JSON.stringify({suche: [hit.name, hit.latitude, hit.longitude, hit.elevation]}));
  const PTS = [[la, lo]]; for(const a of [-0.03, 0, 0.03]) for(const o of [-0.04, 0, 0.04]) if(a || o) PTS.push([r2(la + a), r2(lo + o)]);
  // 1. MOSMIX-Stationen je Koordinate: Was liefern die drei nächsten?
  const from = new Date().toISOString().slice(0,10), to = new Date(Date.now() + 11*864e5).toISOString().slice(0,10), done = {};
  for(const [a, o] of PTS){
    const s = await (await fetch(`https://api.brightsky.dev/sources?lat=${a}&lon=${o}&max_dist=30000`)).json();
    const c = s.sources.filter(x => x.observation_type === 'forecast' && Date.parse(x.last_record) >= Date.now()).sort((x,y) => x.distance - y.distance).slice(0, 3), out = [];
    for(const x of c){ if(!done[x.id]){ const r = await fetch(`https://api.brightsky.dev/weather?source_id=${x.id}&date=${from}&last_date=${to}&tz=Etc/UTC`); const j = r.ok ? await r.json() : {}; done[x.id] = [r.status, (j.weather || []).filter(w => w.temperature != null).length]; }
      out.push([x.station_name, x.distance, x.height, ...done[x.id]]); }
    console.log(JSON.stringify({punkt: [a, o], stationen: out}));
  }
  // 2. Seite als iPhone, veröffentlicht und (only=…,lokal) der ausgecheckte Zweig, auch mit gestörten Abfragen
  const b = await webkit.launch(), bases = ['https://aussichten.app/'];
  if((process.env.ONLY || '').includes('lokal')){ bases.push('http://localhost:8766/'); const http = require('http'), fs = require('fs'), path = require('path');
    const TYPE = {'.js':'text/javascript', '.html':'text/html', '.json':'application/json', '.css':'text/css', '.png':'image/png'};
    http.createServer((q, r) => { const f = decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'); fs.readFile(path.join(__dirname, '..', path.normalize(f)), (e, d) => {
      r.writeHead(e ? 404 : 200, {'content-type': TYPE[path.extname(f)] || 'application/octet-stream'}); r.end(d); }); }).listen(8766); }
  const mem = new Map();                             // gleiche Abfrage nur einmal an die Dienste stellen (Limits je IP-Adresse)
  const get = async r => { const u = r.request().url(); if(!mem.has(u)){ for(let k = 0; k < 4; k++){ const x = await fetch(u); if(x.status !== 429 || k === 3){ mem.set(u, {status: x.status, contentType: x.headers.get('content-type') || '', body: Buffer.from(await x.arrayBuffer()), headers: {'access-control-allow-origin': '*'}}); break; } await new Promise(z => setTimeout(z, 35e3)); } } return mem.get(u); };
  for(const u of [`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&hourly=temperature_2m&forecast_days=1`]) console.log(JSON.stringify({openMeteo: (await fetch(u)).status}));
  const ENS = /ensemble-api/, MOSW = /brightsky\.dev\/weather\?source_id/;
  // Störung je Öffnen: [Muster, Art]; Öffnen 2 nach 3 Sekunden, Öffnen 3 mit 40 Min. alten Werten
  const F = {normal: [null, null, null], 'Ensemble spät und gescheitert': [[ENS, 'spaetfehler'], null, null], 'Ensemble scheitert später': [null, null, [ENS, 'fehler']],
    'MOSMIX 503': [[MOSW, '503'], null, null], 'MOSMIX langsam bei altem Stand': [null, null, [MOSW, 'langsam']]};
  await Promise.all(bases.flatMap(base => Object.entries(F).map(async ([fall, plan]) => {
    const ctx = await b.newContext({...devices['iPhone 13'], locale: 'de-DE', timezoneId: 'Europe/Berlin', serviceWorkers: 'block'}), pg = await ctx.newPage(), errs = []; let f = null;
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    await ctx.route(/open-meteo\.com|brightsky\.dev/, async r => { try{ const u = r.request().url();
      if(f && f[0].test(u)){ if(f[1] === '503') return await r.fulfill({status: 503, body: '{}', headers: {'access-control-allow-origin': '*'}}); if(f[1] === 'langsam') await new Promise(z => setTimeout(z, 9000)); else { if(f[1] === 'spaetfehler') await new Promise(z => setTimeout(z, 6000)); return await r.abort(); } }
      await r.fulfill(await get(r)); }catch(e){} });
    await pg.addInitScript(([n, a, o]) => localStorage.setItem('wx:place', JSON.stringify({name: n, lat: a, lon: o})), [NAME, la, lo]);
    const res = [];
    for(let k = 0; k < 3; k++){ f = plan[k];
      if(k === 2) await pg.evaluate(() => { for(const q of Object.keys(localStorage)) if(/^wxm?:\d/.test(q)){ const v = JSON.parse(localStorage[q]); v.t -= 40*60e3; localStorage[q] = JSON.stringify(v); } });
      await pg.goto(base + '?' + k); const t0 = Date.now(), seen = []; let last = '';
      while(Date.now() - t0 < 25000){ await pg.waitForTimeout(250);
        if(f && Date.now() - t0 > 12000) f = null;       // Störung endet nach 12 s
        const s = await pg.evaluate(() => typeof state !== 'undefined' && state.res ? JSON.stringify([(document.querySelector('#usp') || {}).innerText?.match(/\d+/)?.[0], ALL_MODELS.filter(m => !state.res.avail.includes(m)).map(m => m.id).join(), state.warn ? 'Hinweis' : '']) : '').catch(() => '');
        if(s && s !== last){ seen.push([+((Date.now() - t0)/1000).toFixed(1), ...JSON.parse(s)].join(' ')); last = s; } }
      res.push(seen); }
    console.log(JSON.stringify({seite: base.includes('localhost') ? 'Zweig' : 'live', fall, build: await pg.evaluate(() => BUILD), öffnen1: res[0], öffnen2: res[1], öffnen3: res[2], errs}));
    await ctx.close();
  })));
  await b.close(); process.exit(0);
})().catch(e => { console.log(String(e).slice(0, 500)); process.exit(0); });
