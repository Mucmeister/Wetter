// Trefferbilanz und Stärke der Ortskorrektur (α) je Ort von der veröffentlichten Seite auslesen
// (nur auf Knopfdruck über „Rückblick analysieren“ mit script=track-check.js; ONLY=Hilden,Köln für einzelne Orte)
const { chromium } = require('playwright');
const PLACES = [['Hilden', 51.1714, 6.9394], ['Düsseldorf', 51.2277, 6.7735], ['Köln', 50.9375, 6.9603], ['München', 48.137, 11.575],
  ['Hamburg', 53.551, 9.993], ['Berlin', 52.520, 13.405], ['Frankfurt', 50.110, 8.682], ['Nürnberg', 49.454, 11.077]];
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
setTimeout(() => { console.log(JSON.stringify({step: 'Wachhund: Abbruch'})); process.exit(0); }, 12*60e3);
(async () => {
  const b = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME} : {});
  const ctx = await b.newContext({timezoneId: 'Europe/Berlin'});
  for(const [name, lat, lon] of PLACES.filter(p => !ONLY.length || ONLY.includes(p[0]))){
    const pg = await ctx.newPage();
    await pg.addInitScript(([n, a, o]) => (localStorage.setItem('wx:place', JSON.stringify({name: n, lat: a, lon: o})), localStorage.setItem('wx:view', '"d"')), [name, lat, lon]);
    try{
      await pg.goto('https://aussichten.app/?' + Date.now());
      let r = null;
      for(let k = 0; k < 60 && !r; k++){ await pg.waitForTimeout(2000);
        r = await pg.evaluate(() => { const S = typeof state !== 'undefined' && state.res && state.res.ST; if(!S || !S.track) return null;
          const T = S.track, f = x => Math.round(x*100)/100;
          return {build: BUILD, station: S.station && S.station.name, km: S.station && Math.round(S.station.dist*10)/10, alpha: S.alpha, days: T.days,
            leads: (T.leads || []).map(l => ({lead: l.lead, app: f(l.ours), avg: f(l.avg), diff: Math.round((l.ours/l.avg - 1)*100)})),
            best: T.best && {name: T.best.m && T.best.m.name, mae: T.best.mae != null ? f(T.best.mae) : null}}; }); }
      console.log(JSON.stringify({name, ...(r || {fail: 'keine Trefferbilanz'})}));
    }catch(e){ console.log(JSON.stringify({name, fail: String(e).slice(0, 200)})); }
    await pg.close();
  }
  await Promise.race([b.close(), new Promise(r => setTimeout(r, 10000))]); process.exit(0);
})();
