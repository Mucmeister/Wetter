// Test (nur Testzweig): echte Seite für beliebige Koordinaten, beide Ansichten, Bild + Kennzahlen. ONLY=Name:lat:lon,...
const { chromium } = require('playwright'); const fs = require('fs');
const PLACES = (process.env.ONLY || '').split(',').map(x => x.split(':')).map(([n, a, o]) => [n, +a, +o]);
(async () => {
  const b = await chromium.launch();
  for(const [name, lat, lon] of PLACES) for(const view of ['s', 'd']){
    const ctx = await b.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
    const pg = await ctx.newPage(), errs = [], net = [];
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    pg.on('response', r => { if(r.status() >= 400 && !/openstreetmap|eumetsat|brightsky\.dev\/(alerts|current_weather)/.test(r.url())) net.push(r.status() + ' ' + r.url().slice(0, 100)); });
    await pg.addInitScript(([n,a,o,v]) => { localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})); localStorage.setItem('wx:view', JSON.stringify(v)); }, [name, lat, lon, view]);
    await pg.goto('https://aussichten.app/?' + Date.now());
    for(let k=0;k<60;k++){ await pg.waitForTimeout(2000); if(await pg.evaluate(() => !!(typeof state !== 'undefined' && state.res && state.res.ST && state.res.ST.track && document.querySelector('.days')))) break; }
    await pg.waitForTimeout(3000);
    await pg.screenshot({path: `out/${name}_${view}.png`, fullPage: true});
    const info = await pg.evaluate(() => { const R = state.res, S = R && R.ST; return !R ? {nores: document.body.innerText.slice(0, 300)} : {elev: S && S.elev, station: S && S.station && [S.station.name, S.station.by, S.station.dist, S.station.elev], track: S && S.track && {ours: S.track.ours, avg: S.track.avg, leads: S.track.leads},
      mos: R.mos && R.mos.src, n: R.avail.length, text: document.body.innerText.slice(0, 4000)}; });
    console.log(JSON.stringify({name, view, errs, net: net.slice(0, 8), ...info}));
    await ctx.close(); await new Promise(r => setTimeout(r, 4000));
  }
  await b.close();
})();
