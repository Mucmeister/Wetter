// Gewichtungs-Varianten mit dem echten App-Code prüfen (läuft z. B. über den Workflow „Rückblick analysieren“, script=weight-test.js): Seite lokal ausliefern, app.js je Variante
// per Textersetzung ändern, API-Antworten zwischenspeichern und die ehrliche Trefferbilanz (state.res.ST.track) auslesen.
const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const PLACES = [['Hilden',51.168,6.939],['München',48.150,11.570],['Hamburg',53.551,9.993],['Berlin',52.520,13.405],['Garmisch',47.492,11.096],['Freiburg',47.999,7.842],['Rostock',54.092,12.099],['Nürnberg',49.452,11.077],['Bremen',53.076,8.807],['Kreuth',47.641,11.745],['Lenggries',47.683,11.575],['Düsseldorf',51.223,6.779],['Frankfurt',50.116,8.684],['Greven',52.094,7.594],['Bodenheim',49.935,8.320],['Guntersblum',49.798,8.346],['Magdeburg',52.131,11.632],['Köln',50.933,6.950],['Braunschweig',52.266,10.527],['Starnberg',48.002,11.344],['Lichtenhaag',48.493,12.374],['Schöllnach',48.754,13.178],['Leipzig',51.340,12.371],['Zürich',47.377,8.540],['Lissabon',38.722,-9.140]];
const FT = "const fT = clamp(Math.pow(mT/Math.max(s.maeT,0.15), 2), 0.35, 2.5);";
const FP = "clamp(Math.pow(Math.max(mP,0.3)/Math.max(s.maeP,0.3), 2), 0.35, 2.5)";
const FL = "Wl[m.id] = m.prior * clamp(Math.pow(md/Math.max(e,0.15), 2), 0.35, 2.5);";
const SA = "const STACK_A = 0.75;";
const TD = ["const TRACK_DAYS = 30;", "const TRACK_DAYS = 30;"];   // Bilanzlänge für Varianten (hier: wie in der App)
const C3 = [[FT, "const fT = clamp(Math.pow(mT/Math.max(s.maeT,0.15), 3), 0.05, 20);"], [FL, "Wl[m.id] = m.prior * clamp(Math.pow(md/Math.max(e,0.15), 3), 0.05, 20);"]];
const S1 = [[SA, "const STACK_A = 1;"]];
const A0 = [["const bestAlpha = (recs, key) => { if(recs.length < 7) return 1;", "const bestAlpha = (recs, key) => { return 0;"]];
// Varianten: Name → Liste von Textersetzungen in app.js. Beispiele (Rückrechnung 20.12.2026): schärfere Gewichte
// [[FT, …Math.pow(…, 3), 0.05, 20)], [FL, …]], reine optimale Mischung [[SA, 'const STACK_A = 1;']], ohne Ortskorrektur (bestAlpha → 0).
// Ohne Ersetzung (base) prüft das Skript den aktuellen Stand mit echten Daten: JS-Fehler, Trefferbilanz und Anteile je Ort.
const V = { base: [TD] };
const only = (process.env.VARIANTS || '').split(',').filter(Boolean);
for(const [k, reps] of Object.entries(V)) for(const [a] of reps) if(!APP.includes(a)) { console.error('Ersetzung fehlt', k, a.slice(0, 60)); process.exit(1); }
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if(p.endsWith('/')) p += 'index.html';
  fs.readFile(path.join(ROOT, p), (e, d) => { if(e){ r.writeHead(404); return r.end(); }
    r.writeHead(200, {'content-type': p.endsWith('.js') ? 'text/javascript' : p.endsWith('.html') ? 'text/html' : p.endsWith('.json') ? 'application/json' : 'application/octet-stream'}); r.end(d); }); }).listen(8099);
(async () => {
  const b = await chromium.launch(); const cache = new Map();
  for(const [name, lat, lon] of PLACES.filter(p => !process.env.ONLY || process.env.ONLY.split(',').includes(p[0]))){
    for(const [vk, reps] of Object.entries(V)){
      if(only.length && !only.includes(vk)) continue;
      const ctx = await b.newContext({viewport:{width:390,height:844}, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
      let src = APP; for(const [a, c] of reps) src = src.replace(a, c);
      await ctx.route('**/app.js*', r => r.fulfill({status:200, contentType:'text/javascript', body: src}));
      await ctx.route(/open-meteo\.com|brightsky\.dev/, async r => { const u = r.request().url().replace(/date=[^&]*|last_date=[^&]*/g, '');
        if(!cache.has(u)){ try{ const res = await r.fetch({timeout: 60000}); cache.set(u, {status: res.status(), body: await res.body(), ct: res.headers()['content-type']}); }catch(e){ return r.abort(); } }
        const c = cache.get(u); r.fulfill({status: c.status, body: c.body, contentType: c.ct, headers: {'access-control-allow-origin': '*'}}); });
      const pg = await ctx.newPage(); const errs = []; pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
      await pg.addInitScript(([n,a,o]) => localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})), [name, lat, lon]);
      await pg.goto('http://localhost:8099/index.html');
      let ok = false; for(let k=0;k<45;k++){ await pg.waitForTimeout(2000); if(await pg.evaluate(() => typeof state !== 'undefined' && !!(state.res && state.res.ST && state.res.ST.track))){ ok = true; break; } }
      const r = ok ? await pg.evaluate(() => { const S = state.res.ST, t = S.track, W = state.res.W;
        const sh = k => { const w = W[k], ids = Object.keys(w), tt = ids.reduce((a, id) => a + (w[id].tw ? (w[id].tw[0]+w[id].tw[1])/2 : w[id].t), 0), pp = ids.reduce((a, id) => a + w[id].p, 0);
          return Object.fromEntries(ids.map(id => [id, [Math.round((w[id].tw ? (w[id].tw[0]+w[id].tw[1])/2 : w[id].t)/tt*100), Math.round(w[id].p/pp*100)]])); };
        return {leads: t.leads, rain: t.rain, days: t.days, useStack: S.useStack, alpha: S.alpha, d1: sh('d1'), station: S.station && S.station.name}; }) : null;
      console.log(JSON.stringify({name, v: vk, ok, errs: errs.slice(0, 2), ...r}));
      await ctx.close();
    }
  }
  await b.close(); srv.close();
})();
