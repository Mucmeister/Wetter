// Prüft den Stand des ausgecheckten Zweigs (nicht die Live-Seite) mit echten Daten; Bilder nach out/
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), T = {'.html':'text/html','.js':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.css':'text/css','.png':'image/png','.woff2':'font/woff2'};
http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, {'Content-Type': T[path.extname(f)] || 'text/plain'}); r.end(d); }); }).listen(8125);
const AUD = fs.readFileSync(__dirname + '/audit.js', 'utf8');
const P = [['München',48.14,11.58,393],['Rosenheim',47.86,12.12,360],['Weiden',49.68,12.16,360],['Starnberg',48.0,11.34,393],['Hilden',51.17,6.93,393]];
const _ = [['München',48.14,11.58,393],['Hilden',51.17,6.93,360],['Zürich',47.377,8.54,393],['Toronto',43.65,-79.38,393],['Garmisch-Partenkirchen',47.49,11.09,360]];
(async () => { const b = await chromium.launch();
  for(const [name, lat, lon, w] of P){
    const c = await b.newContext({viewport:{width:w,height:852}, deviceScaleFactor:2, isMobile:true, hasTouch:true, timezoneId:'Europe/Berlin', locale:'de-DE', serviceWorkers:'block'});
    const g = await c.newPage(), errs = [], net = [], t0 = Date.now(); g.on('requestfailed', r => { if(/open-meteo/.test(r.url())) net.push((Date.now()-t0) + 'ms ' + (r.failure()||{}).errorText + ' ' + r.url().slice(0,60) + ' … ' + (r.url().match(/models=[^&]*/)||[''])[0]); }); g.on('pageerror', e => errs.push(String(e).slice(0,200)));
    g.on('response', r => { if(r.status() >= 400) net.push((Date.now()-t0) + 'ms ' + r.status() + ' ' + r.url().slice(0,90)); });
    await g.addInitScript(() => { navigator.share = async d => { window.S = d; }; }); await g.addInitScript(([n,a,o]) => localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})), [name, lat, lon]);
    const shot = (t, full) => g.screenshot({path:`out/${P.findIndex(x=>x[0]===name)}-${t}.png`, fullPage:!!full});
    try{ await g.goto('https://aussichten.app/?' + Date.now());
      for(let k=0;k<45;k++){ await g.waitForTimeout(2000); if(await g.evaluate(() => !!(typeof state !== 'undefined' && state.res && state.res.ST && state.res.ST.track && document.querySelector('.days')))) break; }
      await g.waitForTimeout(4000); await shot('voll', 1);
      await g.click('#btnShare'); const share = await g.evaluate(() => window.S);
      const info = await g.evaluate(() => ({build:BUILD, warn:[...document.querySelectorAll('.warn')].map(e => e.innerText.replace(/\n/g,' | ')), flood:state.flood && state.flood.list.length, hero:(document.querySelector('.hero')||{}).innerText, past:!!document.querySelector('.row.past'), pct:[...document.querySelectorAll('.days .pc')].map(x=>x.innerText), rain2h:(document.querySelector('.rain2h')||{}).innerText, sw:document.documentElement.scrollWidth}));
      await g.evaluate(() => { state.res.cur.isDay = 1; render(state.place, state.res); }); await g.waitForTimeout(400); await shot('tag');
      for(const r of await g.$$('.days .row')){ try{ await r.click({timeout:2000}); await g.waitForTimeout(120); }catch(e){} }
      const issues = await g.evaluate(AUD); const over = await g.evaluate(() => [...document.querySelectorAll('.card *,.hero *')].filter(e => !e.closest('.hchart,svg,#map,.leaflet-container') && e.children.length === 0 && e.textContent.trim() && e.getBoundingClientRect().right > innerWidth + 1).map(e => e.className + ':' + e.textContent.slice(0,40)).slice(0,8));
      await shot('auf', 1);
      await g.evaluate(() => document.querySelector('.dsw button[data-m=p]').click()); await g.waitForTimeout(400); await g.evaluate(() => scrollTo(0, scrollY + document.querySelector('.dsw').getBoundingClientRect().top - 20)); await g.waitForTimeout(300); await shot('P');
      await g.evaluate(() => document.querySelector('#map').scrollIntoView({block:'center'})); await g.waitForTimeout(12000); await shot('karte'); const kacheln = await g.evaluate(() => document.querySelectorAll('#map img.leaflet-tile-loaded').length);
      console.log(JSON.stringify({name, share, kacheln, ...info, errs, issues, over, net}));
    }catch(e){ console.log(JSON.stringify({name, fail:String(e).slice(0,200), errs, net})); }
    await c.close(); }
  await b.close(); process.exit(0); })();
