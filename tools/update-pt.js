// Sammelt stündliche Messwerte ausgewählter Stationen des portugiesischen Wetterdiensts IPMA (Open Data) und schreibt je Station
// data/pt/<ID>.json (gleiches Format wie data/ch: t, p, w, g) und data/pt/index.json.
// Grund: Bright Sky hat in Portugal keine Stationen; IPMA liefert über api.ipma.pt nur die letzten 24 Stunden aller Stationen,
// deshalb sammeln wir selbst und halten 75 Tage rollierend vor.
// Zeitstempel in UTC; Niederschlag (precAcumulada) und Wind gelten für die Stunde BIS zum Zeitstempel; -99 = fehlt. Keine Böen.
// Höhen stehen nicht in der Stationsliste von IPMA und sind deshalb hier fest eingetragen.
// Läuft über .github/workflows/pt.yml.
const fs = require('fs');
const path = require('path');

const STATIONS = [
  {id: '1200535', name: 'Lissabon (Geofísico)', elevation: 77},   // Stadtstation im Zentrum (Príncipe Real), Gegenstück zur LMU
];
const BASE = 'https://api.ipma.pt/open-data/observation/meteorology/stations';
const DIR = path.join(__dirname, '..', 'data', 'pt');
const KEEP_DAYS = 75;

async function getJSON(url){
  for(let k = 0; k < 4; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(60000)}); if(r.ok) return await r.json(); }catch(e){}
    await new Promise(r => setTimeout(r, 3000*(k+1)));
  }
  return null;
}
const val = v => v == null || v <= -99 ? null : v;
const hourKey = ms => new Date(ms).toISOString().slice(0,13);
const r1 = v => v == null ? null : Math.round(v*10)/10;

(async () => {
  fs.mkdirSync(DIR, {recursive: true});
  const [obs, list] = await Promise.all([getJSON(`${BASE}/observations.json`), getJSON(`${BASE}/stations.json`)]);
  if(!obs || !list){
    // Einzelne IPMA-Aussetzer sind harmlos (IPMA liefert 24 Stunden, wir holen alle 2 Stunden): nur warnen,
    // solange der letzte erfolgreiche Abruf jünger als 12 Stunden ist; danach als Fehler melden.
    let age = Infinity;
    try{ age = (Date.now() - Date.parse(JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8')).updated)) / 3600e3; }catch(e){}
    if(age < 12){ console.log(`::warning::keine Daten von IPMA, letzter Abruf vor ${age.toFixed(1)} h – nächster Lauf holt nach`); process.exit(0); }
    console.log('keine Daten von IPMA', isFinite(age) ? `(letzter Abruf vor ${age.toFixed(1)} h)` : ''); process.exit(1);
  }
  const index = [];
  for(const st of STATIONS){
    const f = list.find(x => String(x.properties.idEstacao) === st.id);
    if(!f){ console.log(st.id, 'nicht in der Stationsliste'); continue; }
    const file = path.join(DIR, st.id + '.json');
    let old = null; try{ old = JSON.parse(fs.readFileSync(file, 'utf8')); }catch(e){}
    const rows = new Map();   // Stunde -> [t, p, w, g]
    if(old && old.start){ const s = Date.parse(old.start + ':00Z'); old.t.forEach((v, i) => rows.set(hourKey(s + i*3600e3), [v, old.p[i], old.w[i], old.g[i]])); }
    for(const [ts, all] of Object.entries(obs)){
      const o = all && all[st.id]; if(!o) continue;
      const t = val(o.temperatura); if(t == null) continue;
      rows.set(hourKey(Date.parse(ts + ':00Z')), [t, val(o.precAcumulada), val(o.intensidadeVentoKM), null]);
    }
    const keys = [...rows.keys()].filter(k => rows.get(k)[0] != null).sort();
    if(!keys.length){ console.log(st.id, 'keine Daten'); continue; }
    const end = Date.parse(keys[keys.length-1] + ':00:00Z'), start = Math.max(Date.parse(keys[0] + ':00:00Z'), end - KEEP_DAYS*864e5);
    const T = [], P = [], W = [], G = [];
    for(let ms = start; ms <= end; ms += 3600e3){ const r = rows.get(hourKey(ms)) || [null, null, null, null]; T.push(r1(r[0])); P.push(r1(r[1])); W.push(r1(r[2])); G.push(r1(r[3])); }
    const [lon, lat] = f.geometry.coordinates;
    const station = {id: st.id, name: st.name, lat, lon, elevation: st.elevation, source: 'IPMA (Instituto Português do Mar e da Atmosfera, Open Data)'};
    fs.writeFileSync(file, JSON.stringify({station, updated: new Date().toISOString(), start: new Date(start).toISOString().slice(0,16), t: T, p: P, w: W, g: G}));
    index.push({id: st.id, name: station.name, lat, lon, elevation: station.elevation, hours: T.length});
    console.log(st.id, station.name, 'Stunden', T.length, 'letzte', keys[keys.length-1]);
  }
  if(index.length) fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({updated: new Date().toISOString(), stations: index}));
})();
