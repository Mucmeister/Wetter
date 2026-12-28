// Österreich und Italien: sammelt Messwerte und legt sie im Zweig "at" ab (nicht in main: das wären alle paar Minuten Hunderte Dateien
// Verlauf und ein Neubau der Seite). Läuft in einer Schleife über .github/workflows/at.yml. Aufruf: node tools/update-at.js <Ordner>
//  - TAWES-Stationen der GeoSphere Austria (Rohdaten, 10 Minuten, CC BY 4.0, ohne Schlüssel; höchstens 240 Abrufe pro Stunde):
//    <Ordner>/<id>.json (Format wie data/ch) und index.json; Momentanwert zur vollen Stunde, Niederschlag = Summe der 6 Werte bis dahin
//  - now.json: neueste Temperatur aller TAWES-Stationen und italienischer Flughäfen (METAR)
const fs = require('fs');
const path = require('path');
const DIR = process.argv[2] || 'out-at';
const API = 'https://dataset.api.hub.geosphere.at/v1/station', DS = 'tawes-v1-10min', KEEP_DAYS = 75;
const IT = require('./metar-it.json');
// Nordamerika und Lissabon: nur Momentanwerte (aktuelle Messung im Kopf der Seite); die Messreihen sammelt tools/update-metar.js stündlich
const NA = require('./metar-na.json');
const r1 = v => v == null ? null : Math.round(v*10)/10;
const hourKey = ms => new Date(ms).toISOString().slice(0,13);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, json = true){
  let last = '';
  for(let k = 0; k < 3; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(90000), headers: {'User-Agent': 'aussichten.app (github.com/Mucmeister/wetter)'}});
         if(r.ok) return json ? await r.json() : await r.text();
         last = r.status + ' ' + (await r.text()).slice(0, 300); if(r.status === 400 || r.status === 422) break; }
    catch(e){ last = String(e); }
    await sleep(4000*(k+1));
  }
  console.log('FEHLER', url.slice(0, 160), last); return null;
}
const read = f => { try{ return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); }catch(e){ return null; } };
const write = (f, o) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(o));
const nm = s => String(s).toLowerCase().replace(/(^|[\s\-\/.(])([a-zäöüß])/g, (m, a, b) => a + b.toUpperCase());

async function stations(){
  const old = read('stations.json');
  if(old && Date.now() - Date.parse(old.updated) < 7*864e5) return old.list;
  const m = await get(`${API}/current/${DS}/metadata`);
  if(!m || !m.stations) return old ? old.list : null;
  console.log('Parameter', (m.parameters || []).filter(p => /^(TL|RR|FF|FFX|SO)$/.test(p.name)).map(p => `${p.name}: ${p.long_name || p.desc} [${p.unit}]`).join(' | '));
  const list = m.stations.filter(s => s.is_active !== false && s.lat != null).map(s => ({id: String(s.id), name: nm(s.name), lat: s.lat, lon: s.lon, elevation: s.altitude}));
  write('stations.json', {updated: new Date().toISOString(), list}); return list;
}
// Antwort (GeoJSON) -> Station -> [{ms, t, p, w, g}]
function parse(j){
  const out = new Map(), T = (j && j.timestamps || []).map(x => Date.parse(x));
  for(const f of j && j.features || []){
    const P = f.properties && f.properties.parameters || {}, id = String(f.properties && f.properties.station), v = k => (P[k] && P[k].data) || [];
    const [t, p, w, g] = ['TL', 'RR', 'FF', 'FFX'].map(v);
    out.set(id, T.map((ms, i) => ({ms, t: t[i] ?? null, p: p[i] == null || p[i] < 0 ? null : p[i], w: w[i] == null ? null : w[i]*3.6, g: g[i] == null ? null : g[i]*3.6})));
  }
  return out;
}
const iso = ms => new Date(ms).toISOString().slice(0,16);
async function hist(list){
  const index = read('index.json'), last = index ? Date.parse(index.updated) : 0;
  const full = list.filter(s => !fs.existsSync(path.join(DIR, s.id + '.json'))), inc = list.filter(s => !full.includes(s));
  const jobs = [];
  const now = Math.floor(Date.now()/600e3)*600e3;
  for(let i = 0; i < full.length; i += 20) jobs.push([full.slice(i, i+20), now - KEEP_DAYS*864e5]);
  const back = Math.min(KEEP_DAYS*864e5, Math.max(6*3600e3, now - last + 3*3600e3));
  const step = Math.max(1, Math.floor(9e5/(4*back/600e3)));
  for(let i = 0; i < inc.length; i += step) jobs.push([inc.slice(i, i+step), now - back]);
  let ok = 0;
  for(const [part, from] of jobs){
    const j = await get(`${API}/historical/${DS}?parameters=TL,RR,FF,FFX&station_ids=${part.map(s => s.id).join(',')}&start=${iso(from)}&end=${iso(now)}`);
    if(!j) continue; ok++;
    const data = parse(j);
    for(const s of part){
      const z = data.get(s.id); if(!z) continue;
      const old = read(s.id + '.json'), rows = new Map(), byMs = new Map(z.map(x => [x.ms, x]));
      if(old) { const a = Date.parse(old.start + ':00Z'); old.t.forEach((v, i) => rows.set(a + i*3600e3, [v, old.p[i], old.w[i], old.g[i]])); }
      for(const x of z){
        if(x.ms % 3600e3 || x.t == null) continue;
        const six = [0,1,2,3,4,5].map(k => byMs.get(x.ms - k*600e3)), all = k => six.every(v => v && v[k] != null);
        const n = [x.t, all('p') ? six.reduce((a, v) => a + v.p, 0) : null, x.w, all('g') ? Math.max(...six.map(v => v.g)) : null].map(r1), o = rows.get(x.ms);
        rows.set(x.ms, o ? n.map((v, i) => v ?? o[i]) : n);
      }
      const keys = [...rows.keys()].filter(k => rows.get(k)[0] != null).sort((a, b) => a - b); if(!keys.length) continue;
      const end = keys[keys.length-1], start = Math.max(keys[0], end - KEEP_DAYS*864e5), C = [[], [], [], []];
      for(let ms = start; ms <= end; ms += 3600e3){ const r = rows.get(ms) || [null, null, null, null]; C.forEach((c, i) => c.push(r[i])); }
      write(s.id + '.json', {station: {...s, source: 'GeoSphere Austria (TAWES, CC BY 4.0)'}, updated: new Date().toISOString(), start: iso(start), t: C[0], p: C[1], w: C[2], g: C[3]});
    }
    await sleep(500);
  }
  if(jobs.length && !ok) return;
  const st = list.map(s => ({s, d: read(s.id + '.json')})).filter(x => x.d && x.d.t.length >= 240 && Date.now() - Date.parse(x.d.start + ':00Z') - x.d.t.length*3600e3 < 3*864e5);
  write('index.json', {updated: new Date().toISOString(), stations: st.map(({s, d}) => ({...s, hours: d.t.length}))});
  console.log('Messreihen', st.length, 'Abrufe', jobs.length, 'davon ok', ok);
}
async function now(list){
  const out = [], j = await get(`${API}/current/${DS}?parameters=TL,RR,FF,FFX&station_ids=${list.map(s => s.id).join(',')}`);
  if(j) for(const [id, z] of parse(j)){ const s = list.find(s => s.id === id), x = z.filter(x => x.t != null).pop(); if(s && x) out.push({id, name: s.name, lat: s.lat, lon: s.lon, h: s.elevation, t: x.t, p: x.p, time: new Date(x.ms).toISOString()}); }
  const nAT = out.length;
  const m = await get(`https://aviationweather.gov/api/data/metar?ids=${[...IT, ...NA].map(s => s[0]).join(',')}&format=json&hours=3`);
  const best = new Map(); for(const x of m || []) if(x.temp != null && x.obsTime && (!best.has(x.icaoId) || x.obsTime > best.get(x.icaoId).obsTime)) best.set(x.icaoId, x);
  for(const [id, name] of [...IT, ...NA]){ const x = best.get(id); if(x) out.push({id, name, lat: x.lat, lon: x.lon, h: x.elev, t: x.temp, p: null, time: new Date(x.obsTime*1000).toISOString()}); }
  if(out.length) write('now.json', {updated: new Date().toISOString(), stations: out});
  console.log('Momentanwerte Österreich', nAT, 'Flughäfen (Italien, Nordamerika, Lissabon)', out.length - nAT, out[0] && JSON.stringify(out[0]));
}
(async () => {
  fs.mkdirSync(DIR, {recursive: true});
  const list = await stations(); console.log('Stationen', list && list.length);
  if(list){
    const ix = read('index.json');
    if(!ix || Date.now() - Date.parse(ix.updated) > 50*60e3) await hist(list);   // Messreihen stündlich, Momentanwerte bei jedem Aufruf
  }
  await now(list || []);
})().catch(e => { console.error(e); process.exit(1); });
