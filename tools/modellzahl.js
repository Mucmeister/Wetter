// Fehlt eine Vorhersage? Lädt die veröffentlichte Seite als iPhone (WebKit) an verschiedenen Koordinaten eines Ortes, auch beim zweiten Öffnen,
// und meldet, welche Vorhersage fehlt und welche Abfragen scheiterten. Über „Rückblick analysieren“, script=modellzahl.js; only=Ortsname (Suche)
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
  // 2. Seite als iPhone
  const b = await webkit.launch();
  for(const [a, o] of PTS.slice(0, 5)){
    const ctx = await b.newContext({...devices['iPhone 13'], locale: 'de-DE', timezoneId: 'Europe/Berlin'}), pg = await ctx.newPage(), bad = [], errs = [];
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    pg.on('requestfailed', r => { if(/open-meteo|brightsky/.test(r.url())) bad.push('FAIL ' + r.url().slice(8, 120)); });
    pg.on('response', r => { if(r.status() >= 400 && /open-meteo|brightsky/.test(r.url())) bad.push(r.status() + ' ' + r.url().slice(8, 120)); });
    await pg.addInitScript(([n, a, o]) => localStorage.setItem('wx:place', JSON.stringify({name: n, lat: a, lon: o})), [NAME, a, o]);
    for(const lauf of ['neu', 'erneut geöffnet', 'gespeicherte Werte 40 Min. alt']){
      if(lauf.startsWith('gesp')) await pg.evaluate(() => { for(const k of Object.keys(localStorage)) if(/^wxm?:\d/.test(k)){ const v = JSON.parse(localStorage[k]); v.t -= 40*60e3; localStorage[k] = JSON.stringify(v); } });
      await pg.goto('https://aussichten.app/'); const t0 = Date.now(), seen = []; let last = '';
      while(Date.now() - t0 < 12000){ await pg.waitForTimeout(300);
        const s = await pg.evaluate(() => typeof state !== 'undefined' && state.res ? JSON.stringify([(document.querySelector('#usp') || {}).innerText, ALL_MODELS.filter(m => !state.res.avail.includes(m)).map(m => m.id)]) : '');
        if(s && s !== last){ seen.push([Date.now() - t0, ...JSON.parse(s)]); last = s; } }
      const x = await pg.evaluate(() => ({build: BUILD, keys: Object.keys(localStorage).map(k => k + ' ' + localStorage[k].length), hist: (document.body.innerText.match(/.{0,40}\b8 (Vorhersagen|Modelle).{0,30}/g) || [])}));
      console.log(JSON.stringify({punkt: [a, o], lauf, seen, bad: bad.splice(0), errs: errs.splice(0), ...x})); }
    await ctx.close();
  }
  await b.close();
})().catch(e => { console.log(String(e).slice(0, 500)); process.exit(0); });
