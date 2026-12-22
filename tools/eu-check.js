// Prüft Österreich und Italien mit dem echten App-Code (über den Workflow „Rückblick analysieren“, script=eu-check.js): Vergleichsstation, Messwert „Jetzt“,
// Warnungen, Kurzfristvorhersage, Browser-Fehler – und ob ein zusätzliches Regionalmodell die Vorhersage verbessert (Varianten, Trefferbilanz 30 Tage).
const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..'), APP = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const AUD = fs.readFileSync(path.join(__dirname, 'audit.js'), 'utf8');
const AT = [['Wien',48.21,16.37],['Linz',48.30,14.29],['Salzburg',47.80,13.04],['Innsbruck',47.27,11.39],['Graz',47.07,15.44],['Klagenfurt',46.62,14.31],['Bregenz',47.50,9.75],['Kitzbühel',47.45,12.39]];
const IT = [['Bozen',46.50,11.35],['Verona',45.44,10.99],['Mailand',45.46,9.19],['Venedig',45.44,12.33],['Bologna',44.49,11.34],['Florenz',43.77,11.25],['Rom',41.90,12.50],['Neapel',40.85,14.27],['Palermo',38.12,13.36]];
const CH = [['Burgdorf',47.057,7.627],['Bern',46.948,7.447],['Zürich',47.377,8.540],['Basel',47.558,7.588],['Luzern',47.050,8.309],['St. Gallen',47.424,9.377],
  ['Genf',46.204,6.143],['Lausanne',46.520,6.633],['Neuenburg',46.990,6.931],['Lugano',46.004,8.951],['Chur',46.850,9.532],['Sitten',46.233,7.360],['Schaffhausen',47.696,8.635],['Winterthur',47.500,8.724]];
const DE = [['Garmisch',47.492,11.096],['Hilden',51.168,6.939],['München',48.15,11.57]];
// Varianten: aktueller Stand (mit Regionalmodell für Tag 0–1) und ohne Regionalmodell
const ANK = "const REGION_MODELS = [\n", OFF = [[ANK, ANK + "];\nconst REGION_OFF = [\n"]];
// Schweiz: Variante mit ICON-CH2 (MeteoSchweiz, 2,1 km) als Regionalmodell für Tag 0–1 (ICON-CH1 hat bei Open-Meteo keine früheren Läufe)
const SWISS = "const SWISS = [[5.96,46.13],[6.12,46.14],[6.23,46.31],[6.80,46.40],[6.80,46.13],[7.00,45.92],[7.86,45.92],[8.44,46.46],[8.90,45.95],[9.03,45.83],[9.29,46.50],[9.90,46.35],[10.05,46.45],[10.05,46.62],[10.47,46.55],[10.47,46.86],[10.10,46.85],[9.87,47.00],[9.60,47.06],[9.53,47.27],[9.56,47.54],[9.18,47.66],[8.87,47.70],[8.57,47.81],[8.40,47.62],[7.59,47.59],[7.20,47.45],[7.00,47.50],[6.85,47.35],[6.75,47.06],[6.43,46.92],[6.37,46.71],[6.10,46.45]];\nconst isSwitzerland = (lat, lon) => inPoly(lat, lon, SWISS);\n";
const ICH2 = [[ANK, SWISS + ANK + "  {id:'meteoswiss_icon_ch2', name:'ICON-CH2', by:'Schweiz · MeteoSchweiz', ki:false, prior:0.90, only:'d1', area:(a, o) => isSwitzerland(a, o)},\n"]];
const VAR = {AT: {base: [], ohne: OFF}, IT: {base: [], ohne: OFF}, CH: {base: [], ich2: ICH2}, DE: {base: []}};
if(!APP.includes(ANK)){ console.error('Anker fehlt'); process.exit(1); }
const only = (process.env.ONLY || '').split(',').filter(Boolean);
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if(p.endsWith('/')) p += 'index.html';
  fs.readFile(path.join(ROOT, p), (e, d) => { if(e){ r.writeHead(404); return r.end(); }
    r.writeHead(200, {'content-type': p.endsWith('.js') ? 'text/javascript' : p.endsWith('.html') ? 'text/html' : p.endsWith('.json') ? 'application/json' : 'application/octet-stream'}); r.end(d); }); }).listen(8099);
(async () => {
  const b = await chromium.launch(), cache = new Map();
  for(const [reg, L] of [['AT', AT], ['IT', IT], ['CH', CH], ['DE', DE]]) for(const [name, lat, lon] of L.filter(p => !only.length || only.includes(p[0]) || only.includes(reg))) for(const [vk, reps] of Object.entries(VAR[reg])){
    const ctx = await b.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
    let src = APP; for(const [a, c] of reps) src = src.replace(a, () => c);
    await ctx.route('**/app.js*', r => r.fulfill({status:200, contentType:'text/javascript', body: src}));
    await ctx.route(/open-meteo\.com/, async r => { const u = r.request().url();
      if(!cache.has(u)){ try{ const x = await r.fetch({timeout: 60000}); cache.set(u, {status: x.status(), body: await x.body(), ct: x.headers()['content-type']}); }catch(e){ return r.abort(); } }
      const c = cache.get(u); r.fulfill({status: c.status, body: c.body, contentType: c.ct, headers: {'access-control-allow-origin': '*'}}); });
    const pg = await ctx.newPage(), errs = [], net = [];
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    pg.on('console', m => { if(m.type() === 'error' && /CORS|Content Security/.test(m.text())) net.push(m.text().slice(0, 220)); });
    pg.on('response', x => { if(/geosphere|zamg|\/wetter\/at\//.test(x.url())) net.push(x.status() + ' ' + x.url().slice(8, 90)); });
    await pg.addInitScript(([n,a,o]) => localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})), [name, lat, lon]);
    await pg.goto('http://localhost:8099/index.html');
    let ok = false; for(let k = 0; k < 45; k++){ await pg.waitForTimeout(2000); if(await pg.evaluate(() => typeof state !== 'undefined' && !!(state.res && state.res.ST && state.res.ST.track))){ ok = true; break; } }
    await pg.waitForTimeout(2500);
    if(!ok) await pg.waitForTimeout(20000);   // Open-Meteo-Minutenlimit abklingen lassen
    for(const x of await pg.$$('.days .row')){ try{ await x.click({timeout:1500}); await pg.waitForTimeout(80); }catch(e){} }
    const r = await pg.evaluate(() => { const R = state.res, S = R && R.ST; if(!R) return {}; const W = R.W && R.W.d1 || {};
      const tw = Object.entries(W).map(([id, w]) => [id, w.tw ? (w.tw[0]+w.tw[1])/2 : w.t]), sum = tw.reduce((a, x) => a + x[1], 0);
      return {n: R.avail.length, station: S && S.station && [S.station.name, +S.station.dist.toFixed(1)], leads: S && S.track && S.track.leads.map(l => [l.lead, +l.ours.toFixed(3), +l.avg.toFixed(3)]), rain: S && S.track && S.track.rain && [S.track.rain.ours, S.track.rain.days],
        days: S && S.track && S.track.days, d1: Object.fromEntries(tw.map(([id, v]) => [id.slice(0, 14), Math.round(v/sum*100)])), hero: (document.querySelector('#hero')||{}).innerText?.replace(/\s+/g, ' ').slice(0, 150),
        cur: R.curObs && [R.curObs.name, R.curObs.t, Math.round(R.curObs.age)], warn: [...document.querySelectorAll('.warn')].map(x => x.innerText.replace(/\s+/g, ' ').slice(0, 90)), nc: R.NC && [R.NC.frames.length, R.NC.rateNow, new Date(R.NC.frames[0].ms).toISOString(), new Date(R.NC.last).toISOString()]}; });
    let issues = null; try{ issues = await pg.evaluate(AUD); }catch(e){}
    console.log(JSON.stringify({name, v: vk, ok, errs, issues, ...r, ...(vk === 'base' ? {net: [...new Set(net)].slice(0, 8)} : {})}));
    await ctx.close();
  }
  await b.close(); srv.close();
})();
