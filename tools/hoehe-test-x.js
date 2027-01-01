// Test (nur Testzweig): aktueller Messwert bei fehlender Prüfrechnung. Live-Seite gegen ausgecheckten Stand, je mit gesperrter Prüfrechnung und normal.
const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path');
const ROOT = path.join(__dirname, '..');
const PLACES = (process.env.ONLY || '').split(',').map(x => x.split(':')).map(([n, a, o]) => [n, +a, +o]);
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if(p.endsWith('/')) p += 'index.html';
  fs.readFile(path.join(ROOT, p), (e, d) => { if(e){ r.writeHead(404); return r.end(); }
    r.writeHead(200, {'content-type': p.endsWith('.js') ? 'text/javascript' : p.endsWith('.html') ? 'text/html' : p.endsWith('.css') ? 'text/css' : p.endsWith('.json') ? 'application/json' : 'application/octet-stream'}); r.end(d); }); }).listen(8765);
(async () => {
  const b = await chromium.launch();
  for(const [name, lat, lon] of PLACES) for(const [site, url] of [['live', 'https://aussichten.app/'], ['neu', 'http://localhost:8765/index.html']]) for(const mode of ['ohnePruefung', 'normal']){
    if(site === 'live' && mode === 'normal') continue;
    const ctx = await b.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, deviceScaleFactor:2, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
    if(mode === 'ohnePruefung') await ctx.route(/previous-runs-api\.open-meteo\.com/, r => r.abort());
    const pg = await ctx.newPage(), errs = [];
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    await pg.addInitScript(([n,a,o]) => { localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})); localStorage.setItem('wx:view', '"s"'); }, [name, lat, lon]);
    await pg.goto(url + '?' + Date.now());
    for(let k=0;k<40;k++){ await pg.waitForTimeout(1500); if(await pg.evaluate(() => typeof state !== 'undefined' && state.res && state.res.hourly && (state.res.ST || null) !== undefined && document.querySelector('.days'))) break; }
    await pg.waitForTimeout(mode === 'normal' ? 25000 : 8000);
    await pg.screenshot({path: `out/${name}_${site}_${mode}.png`});
    const info = await pg.evaluate(() => { const R = state.res; return !R ? {nores: true} : {build: BUILD, ST: !!R.ST, stElev: R.ST && R.ST.elev, fcElev: state.data && state.data.fc && state.data.fc.elevation,
      head: (document.querySelector('#hero') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 90), hours: [...document.querySelectorAll('.hours .h, .hr')].slice(0, 6).map(e => e.innerText.replace(/\s+/g, ' ')).join(' | ').slice(0, 160),
      now: (document.body.innerText.match(/(gemessen[^\n]{0,80})/) || [])[1] || null}; });
    console.log(JSON.stringify({name, site, mode, errs, ...info}));
    await ctx.close(); await new Promise(r => setTimeout(r, 3000));
  }
  await b.close(); srv.close();
})();
