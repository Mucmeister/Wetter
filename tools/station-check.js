// Vergleich der Messstation je Ort: veröffentlichte Seite (aussichten.app) gegen den Stand im ausgecheckten Zweig
// (nur auf Knopfdruck über „Rückblick analysieren“ mit script=station-check.js; ONLY=Hilden,Köln für einzelne Orte)
// Ausgabe je Ort: alte und neue Station mit Entfernung und Höhe, Ortshöhe, mittlerer Temperaturunterschied neu − alt
const { chromium } = require('playwright'); const fs = require('fs'); const http = require('http'); const path = require('path');
const src = fs.readFileSync(path.join(__dirname, 'backtest-fetch.py'), 'utf8');
const PLACES = Object.entries(JSON.parse(src.split('PLACES = ')[1].split('\ndef get')[0].replace(/'/g, '"').replace(/\(/g, '[').replace(/\)/g, ']')));
PLACES.push(['Zugspitze', [47.421, 10.985]], ['Feldberg', [47.874, 8.004]], ['Sylt', [54.910, 8.313]], ['Kiel', [54.323, 10.123]], ['Stuttgart', [48.776, 9.177]],
  ['Dresden', [51.050, 13.738]], ['Hannover', [52.375, 9.732]], ['Essen', [51.456, 7.012]], ['Wuppertal', [51.257, 7.150]], ['Regensburg', [49.013, 12.101]],
  ['Augsburg', [48.371, 10.898]], ['Bonn', [50.737, 7.098]], ['Saarbrücken', [49.240, 6.997]], ['Passau', [48.574, 13.461]], ['Oberstdorf', [47.410, 10.279]]);
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const root = path.join(__dirname, '..');
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0].split('#')[0]).replace(/^\/+/, '') || 'index.html');
  fs.readFile(f, (e, d) => { if(e){ r.writeHead(404); return r.end(); }
    r.writeHead(200, {'Content-Type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : f.endsWith('.html') ? 'text/html' : 'application/octet-stream'}); r.end(d); });
}).listen(8800);
setTimeout(() => { console.log(JSON.stringify({step: 'Wachhund: Abbruch'})); process.exit(0); }, 14*60e3);
(async () => {
  const b = await chromium.launch(process.env.CHROME ? {executablePath: process.env.CHROME} : {});
  const ctx = await b.newContext({timezoneId: 'Europe/Berlin'});
  const open = async url => { const pg = await ctx.newPage(); await pg.goto(url); await pg.waitForTimeout(4000); return pg; };
  const oldP = await open('https://aussichten.app/?' + Date.now() + '#demo'), newP = await open('http://localhost:8800/index.html?' + Date.now() + '#demo');
  const list = PLACES.filter(p => !ONLY.length || ONLY.includes(p[0]));
  const el = await (await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${list.map(p => p[1][0]).join(',')}&longitude=${list.map(p => p[1][1]).join(',')}`)).json();
  const run = (pg, lat, lon, elev) => pg.evaluate(async ([a, o, e]) => {
    const t0 = performance.now();
    try{ const r = await loadObs(a, o, e); if(!r) return null;
      return {ms: Math.round(performance.now() - t0), name: r.name, km: Math.round(r.dist*10)/10, h: r.elev, obs: Object.fromEntries([...r.obs].map(([k, v]) => [k, v.t]))}; }
    catch(err){ return {err: String(err).slice(0, 120)}; } }, [lat, lon, elev]);
  for(let i = 0; i < list.length; i++){
    const [name, [lat, lon]] = list[i], elev = el.elevation ? el.elevation[i] : null;
    const [a, n] = await Promise.all([run(oldP, lat, lon, elev), run(newP, lat, lon, elev)]);
    let diff = null, nh = 0;
    if(a && n && a.obs && n.obs && a.name !== n.name){ let s = 0; for(const k in n.obs) if(a.obs[k] != null && n.obs[k] != null){ s += n.obs[k] - a.obs[k]; nh++; } diff = nh ? Math.round(s/nh*100)/100 : null; }
    const short = x => x && (x.err ? {err: x.err} : {name: x.name, km: x.km, h: x.h, n: Object.keys(x.obs).length, ms: x.ms});
    console.log(JSON.stringify({name, elev, alt: short(a), neu: short(n), wechsel: !!(a && n && a.name !== n.name), diff, nh}));
  }
  server.close(); await Promise.race([b.close(), new Promise(r => setTimeout(r, 10000))]); process.exit(0);
})();
