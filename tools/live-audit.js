// Ruft die veröffentlichte Seite für viele Orte auf, öffnet alle Details und prüft auf Widersprüche (tools/audit.js)
const { chromium } = require('playwright'); const fs = require('fs');
const AUD = fs.readFileSync(__dirname + '/audit.js', 'utf8');
const src = fs.readFileSync(__dirname + '/backtest-fetch.py', 'utf8');
const PLACES = Object.entries(JSON.parse(src.split('PLACES = ')[1].split('\ndef get')[0].replace(/'/g, '"').replace(/\(/g, '[').replace(/\)/g, ']')));
PLACES.push(['Zugspitze', [47.421, 10.985]], ['Feldberg', [47.874, 8.004]], ['Sylt', [54.910, 8.313]], ['Wien', [48.208, 16.373]], ['Paris', [48.857, 2.352]], ['Zürich', [47.377, 8.540]],
  ['Innsbruck', [47.270, 11.390]], ['Salzburg', [47.800, 13.040]], ['Graz', [47.070, 15.440]], ['Bozen', [46.500, 11.350]], ['Mailand', [45.460, 9.190]], ['Rom', [41.900, 12.500]],
  ['Burgdorf', [47.057, 7.627]]);
// Orte ohne passende Messstation (dort ist „st: null“ richtig); überall sonst wird eine Station erwartet
const NO_STATION = new Set(['Paris']);
// Fehlgeschlagene Abrufe, die harmlos sind: Kartenkacheln, Bright-Sky-Warnungen und -Momentanwerte außerhalb Deutschlands (404)
const harmless = (url, status) => /openstreetmap|eumetsat|\.(png|jpg|webp)(\?|$)/.test(url) || (status === 404 && /brightsky\.dev\/(alerts|current_weather)/.test(url));
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true, timezoneId:'Europe/Berlin', locale:'de-DE'});
  for(const [name, [lat, lon]] of PLACES.filter(p => !ONLY.length || ONLY.includes(p[0]))){
    const pg = await ctx.newPage(); const errs = [], net = new Set();
    pg.on('pageerror', e => errs.push(String(e).slice(0,200)));
    // fehlgeschlagene Abrufe mitschreiben (Adresse ohne Abfrageteil), damit ein Ausfall von einer falschen Einstellung zu unterscheiden ist
    const short = u => u.replace(/^https?:\/\//, '').split('?')[0].slice(0, 90);
    pg.on('response', r => { if(r.status() >= 400 && !harmless(r.url(), r.status())) net.add(r.status() + ' ' + short(r.url())); });
    pg.on('requestfailed', r => { if(!harmless(r.url(), 0)) net.add((r.failure() || {}).errorText + ' ' + short(r.url())); });
    await pg.addInitScript(([n,a,o]) => (localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})), localStorage.setItem('wx:view', '"d"')), [name, lat, lon]);
    try{
      await pg.goto('https://aussichten.app/?' + Date.now());
      for(let k=0;k<60;k++){ await pg.waitForTimeout(2000); if(await pg.evaluate(() => !!(typeof state !== "undefined" && state.res && state.res.ST && state.res.ST.track && document.querySelector('.days')))) break; }
      await pg.waitForTimeout(4000);
      if(!await pg.evaluate(() => typeof state !== "undefined" && !!state.res)){ console.log(JSON.stringify({name, fail: 'keine Daten geladen: ' + (await pg.evaluate(() => (document.querySelector('#app')||{}).innerText || '')).replace(/\s+/g,' ').slice(0,150), errs, net: [...net].slice(0, 8)})); await pg.close(); continue; }
      for(const r of await pg.$$('.days .row')){ try{ await r.click({timeout:2000}); await pg.waitForTimeout(120); }catch(e){} }
      const t = await pg.$('#howToggle'); if(t){ await t.click(); await pg.waitForTimeout(200); }
      const res = await pg.evaluate(AUD);
      const info = await pg.evaluate(() => ({build: BUILD, st: state.res.ST && state.res.ST.station && state.res.ST.station.name,
        stats: !state.res.ST ? 'fehlt' : state.res.ST.obsErr ? 'obsErr' : 'ok', n: state.res.avail.length, hero: (document.querySelector('#hero .cond')||{}).innerText, c0: [0,1].map(i => (document.querySelector('#det'+i+' .sures')||{}).innerText), d6: state.res.days[6] && state.res.days[6].byModel.map(x => x.m.name.slice(0,10) + ' ' + Math.round(x.share*100)).join(', ')}));
      // Prüfrechnung fehlt (z. B. Open-Meteo-Limit) oder Messwerte-Abruf gescheitert oder Station fehlt, obwohl eine erwartet wird
      if(info.stats === 'fehlt') res.push('Prüfrechnung nicht fertig: keine Station, keine Ortskorrektur (Abruf gescheitert oder zu langsam)');
      else if(info.stats === 'obsErr') res.push('Messwerte-Abruf gescheitert (obsErr): Ortskorrektur ohne Station');
      else if(!info.st && !NO_STATION.has(name)) res.push('keine Messstation, obwohl eine erwartet wird');
      console.log(JSON.stringify({name, ...info, errs, issues: res, ...(net.size ? {net: [...net].slice(0, 8)} : {})}));
    }catch(e){ console.log(JSON.stringify({name, fail: String(e).slice(0,200), errs, net: [...net].slice(0, 8)})); }
    await pg.close();
  }
  await b.close();
})();
