// Diagnose für einzelne Orte (über „Rückblick analysieren“, script=ort-diagnose.js; only = Orte mit Seitenaufruf, erster Teil)
// 1. Echte Seite: Welche Vorhersagen sind wann da, was steht in Trefferbilanz und Modelltabelle?
// 2. Prüfdaten (92 Tage Vorhersagen früherer Läufe und Messwerte der gewählten Station) je Ort als out/D_<Ort>.json für die Rückrechnung.
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path');
const src = fs.readFileSync(path.join(__dirname, 'backtest-fetch.py'), 'utf8');
const PLACES = Object.entries(JSON.parse(src.split('PLACES = ')[1].split('\ndef get')[0].replace(/'/g, '"').replace(/\(/g, '[').replace(/\)/g, ']')));
const ONLY = (process.env.ONLY || 'Düsseldorf,Hilden').split(',').filter(Boolean);
const URL0 = 'https://aussichten.app/';
(async () => {
  const b = await chromium.launch();
  for(const [name, [lat, lon]] of PLACES.filter(p => ONLY.includes(p[0]))){
    const ctx = await b.newContext({viewport:{width:390,height:844}, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
    const pg = await ctx.newPage(), net = [], t0 = Date.now(), seen = [];
    pg.on('response', r => { if(/open-meteo|brightsky/.test(r.url())) net.push([Date.now()-t0, r.status(), r.url().replace(/^https:\/\//, '').slice(0, 130)]); });
    pg.on('requestfailed', r => net.push([Date.now()-t0, 'FAIL', r.url().slice(0, 130)]));
    await pg.addInitScript(([n,a,o]) => { localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})); localStorage.setItem('wx:view', '"d"'); }, [name, lat, lon]);
    await pg.goto(URL0 + '?' + Date.now());
    let last = '';
    for(let k=0;k<90;k++){ await pg.waitForTimeout(1000);
      const s = await pg.evaluate(() => typeof state !== 'undefined' && state.res ? JSON.stringify([(document.querySelector('#usp')||{}).innerText, state.res.avail.map(m => m.id).join(), !!(state.res.ST && state.res.ST.track)]) : '');
      if(s && s !== last){ seen.push([Date.now()-t0, JSON.parse(s)]); last = s; } }
    const r = await pg.evaluate(async ([a, o]) => { const S = state.res && state.res.ST;
      const q = await getJSON(`https://api.brightsky.dev/sources?lat=${a}&lon=${o}&max_dist=30000`, 15000).catch(e => ({err: String(e)}));
      const t = document.querySelector('#howToggle'); if(t) t.click();
      return {build: BUILD, elev: S && S.elev, station: S && S.station, alpha: S && S.alpha, useStack: S && S.useStack, track: S && S.track, standing: S && S.hist && S.hist.standing, cityBias: S && S.cityBias,
        W: state.res.W, mos: state.res.mos && state.res.mos.src, text: (document.querySelector('.models')||{}).innerText,
        forecastSources: (q.sources || []).filter(s => s.observation_type === 'forecast').map(s => [s.station_name, s.distance, s.height, s.first_record, s.last_record]), qerr: q.err}; }, [lat, lon]);
    console.log(JSON.stringify({name, seen, net, ...r}));
    await ctx.close();
  }
  const ctx = await b.newContext({timezoneId:'Europe/Berlin', serviceWorkers:'block'});
  await ctx.route('**/app.js*', async r => { const res = await r.fetch(); r.fulfill({response: res, body: (await res.text()).replace('const PAST_DAYS = 50;', 'const PAST_DAYS = 92;')}); });
  const pg = await ctx.newPage(); await pg.goto(URL0 + '?' + Date.now() + '#demo'); await pg.waitForTimeout(3000);
  for(const [name, [lat, lon]] of PLACES){
    const d = await pg.evaluate(async ([lat, lon]) => { try{
      const u = urls(lat, lon), prev = await getJSONRetry(u.prev, 60000), el = await getJSONRetry(u.elev, 15000), e = el.elevation;
      const sd = Math.sqrt(mean(e.map(v => (v - mean(e))**2))), st = await loadObs(lat, lon, e[0]);
      const D = prepPrev(prev, st, tzLocal('Europe/Berlin', 3600));
      return {hilly: sd > 100, elev: e[0], past: PAST_DAYS, station: st && {name: st.name, dist: st.dist, elev: st.elev}, D};
    }catch(e){ return {err: String(e)}; } }, [lat, lon]);
    if(d.err || !d.D) console.log(JSON.stringify({name, dump: d.err || 'leer'})); else { fs.writeFileSync(`out/D_${name}.json`, JSON.stringify(d)); console.log(JSON.stringify({name, dump: 'ok', past: d.past, station: d.station, n: d.D.n, obs: d.D.obsT.filter(x => x != null).length})); }
    await pg.waitForTimeout(9000);   // Minutenlimit von Open-Meteo
  }
  await b.close();
})();
