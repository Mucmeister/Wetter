// Bilder und Texte der veröffentlichten Seite für eine Sichtprüfung (nur auf Knopfdruck, über „Rückblick analysieren“ mit script=review-shots.js)
// Je Ort: ausführlich zugeklappt (-d), 10 Tage Niederschlag (-dp), ausführlich mit offenen Tagen, Gestern, Kacheln und Erklärung (-do), einfach (-s), einfach mit offenem Tag (-sd)
// ONLY=München,Hilden für einzelne Orte; VIEW=s oder d für nur eine Ansicht
const { chromium } = require('playwright'); const fs = require('fs');
const PLACES = [['München', 48.137, 11.575], ['Hilden', 51.168, 6.939], ['Köln', 50.9375, 6.9603], ['Düsseldorf', 51.223, 6.779], ['Hamburg', 53.551, 9.993], ['Berlin', 52.520, 13.405], ['Garmisch', 47.492, 11.096],
  ['Zürich', 47.377, 8.540], ['Wien', 48.208, 16.373], ['Lissabon', 38.722, -9.139], ['Toronto', 43.653, -79.383], ['Pasadena', 34.148, -118.144],
  ['Rom', 41.900, 12.500], ['Zugspitze', 47.421, 10.985], ['Sylt', 54.910, 8.313], ['Bozen', 46.500, 11.350]];
// ONLY=lokal,Düsseldorf: statt der veröffentlichten Seite den ausgecheckten Zweig mit echten Daten zeigen
const LOCAL = (process.env.ONLY || '').split(',').includes('lokal');
if(LOCAL){ const http = require('http'), path = require('path'), root = path.join(__dirname, '..');
  const TYPE = {'.js':'text/javascript', '.html':'text/html', '.json':'application/json', '.css':'text/css', '.png':'image/png', '.svg':'image/svg+xml'};
  http.createServer((q, r) => fs.readFile(path.join(root, path.normalize('/' + decodeURIComponent(q.url.split('?')[0])).replace(/\/$/, '/index.html')), (e, d) => {
    r.writeHead(e ? 404 : 200, e ? {} : {'content-type': TYPE[path.extname(q.url.split('?')[0])] || 'text/html'}); r.end(d); })).listen(8765); }
const ONLY = (process.env.ONLY || '').split(',').filter(x => x && x !== 'lokal'), VIEW = process.env.VIEW || '';
const slug = s => s.normalize('NFD').replace(/[^\w]/g, '').slice(0, 12);
const t0 = Date.now(), log = (...a) => console.log(JSON.stringify({step: a.join(' '), s: Math.round((Date.now() - t0)/1000)}));
// Wachhund: nach 14 Minuten abbrechen, damit die bisherigen Bilder trotzdem hochgeladen werden
setTimeout(() => { log('Wachhund: Abbruch'); process.exit(0); }, 14*60e3);
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung: ' + what)), ms))]);
(async () => {
  const b = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME} : {});
  const ctx = await b.newContext({viewport:{width:393,height:852}, deviceScaleFactor:1.5, isMobile:true, hasTouch:true, timezoneId:'Europe/Berlin', locale:'de-DE'});
  for(const [name, lat, lon] of PLACES.filter(p => !ONLY.length || ONLY.includes(p[0]))){
    const pg = await ctx.newPage(); const errs = [];
    pg.on('pageerror', e => errs.push(String(e).slice(0, 200))); pg.setDefaultTimeout(20000);
    await pg.addInitScript(([n,a,o]) => (localStorage.setItem('wx:place', JSON.stringify({name:n, lat:a, lon:o})), localStorage.setItem('wx:view', '"d"')), [name, lat, lon]);
    const f = slug(name), txt = [];
    try{
      await pg.goto(process.env.BASE ? process.env.BASE.replace('{t}', Date.now()) : LOCAL ? 'http://localhost:8765/?' + Date.now() : 'https://aussichten.app/?' + Date.now());
      for(let k = 0; k < (process.env.BASE ? 3 : 60); k++){ await pg.waitForTimeout(2000); if(await pg.evaluate(() => !!(typeof state !== 'undefined' && state.res && state.res.ST && state.res.ST.track && document.querySelector('.days')))) break; }
      await pg.waitForTimeout(4000);
      log(name, 'geladen');
      const T = async lab => txt.push('===== ' + lab + ' =====\n' + await withTimeout(pg.evaluate(() => document.querySelector('#app').innerText), 20000, 'Text ' + lab));
      if(VIEW !== 's'){
        await pg.screenshot({path: `out/${f}-d.png`, fullPage: true}); await T('ausführlich');
        for(const sel of ['.days .row[data-i="0"]', '.days .row[data-i="1"]', '.days .row[data-i="4"]', '.days .row.past', '.card.tap[data-p]', '#howToggle'])
          for(const el of await pg.$$(sel)){ try{ await el.click({timeout: 2000}); await pg.waitForTimeout(250); }catch(e){} }
        await pg.screenshot({path: `out/${f}-do.png`, fullPage: true}); await T('ausführlich, aufgeklappt');
        // 10 Tage in der Niederschlagsansicht (nur die Karte), danach zurück auf Temperatur
        const sw = await pg.$('.dsw button[data-m="p"]');
        log(name, 'Niederschlagsansicht');
        if(sw){ await sw.click(); await pg.waitForTimeout(600); const c = await pg.$('.days'); if(c) await (await c.evaluateHandle(e => e.closest('.card'))).asElement().screenshot({path: `out/${f}-dp.png`});
          await T('ausführlich, 10 Tage Niederschlag'); const t = await pg.$('.dsw button[data-m="t"]'); if(t){ await t.click(); await pg.waitForTimeout(400); } }
      }
      if(VIEW !== 'd'){
        log(name, 'einfach');
        await pg.evaluate(() => window.scrollTo(0, 0)); await pg.click('.vsw button[data-v="s"]'); await pg.waitForTimeout(800);
        await pg.screenshot({path: `out/${f}-s.png`, fullPage: true}); await T('einfach');
        await pg.click('.days .row[data-i="1"]'); await pg.waitForTimeout(400);
        const d = await pg.$('#det1'); if(d) await d.screenshot({path: `out/${f}-sd.png`});
        await T('einfach, Tag 2 offen');
      }
      fs.writeFileSync(`out/${f}.txt`, txt.join('\n\n'));
      const info = await pg.evaluate(() => ({build: BUILD, st: state.res.ST && state.res.ST.station && state.res.ST.station.name, n: state.res.avail.length,
        nc: !!state.res.NC, alerts: (state.res.alerts || []).length, tz: state.res.tz || null}));
      console.log(JSON.stringify({name, ...info, errs}));
    }catch(e){ console.log(JSON.stringify({name, fail: String(e).slice(0, 200), errs})); }
    await pg.close();
  }
  // Schließen des Browsers hing in GitHub Actions (28.12.2026) – mit Zeitlimit und danach beenden
  await withTimeout(b.close(), 10000, 'Browser schließen').catch(() => {});
  process.exit(0);
})();
