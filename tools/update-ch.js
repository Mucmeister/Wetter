// Sammelt stündliche Messwerte ausgewählter MeteoSchweiz-Stationen (SwissMetNet, Open Data) und schreibt je Station
// data/ch/<KÜRZEL>.json (gleiches Format wie data/lmu.json bzw. data/metar, plus Wind w und Böen g in km/h) und data/ch/index.json.
// Grund: Bright Sky hat in der Schweiz keine Stationen mit Messreihe; MeteoSchweiz liefert die Jahresdatei „h_recent“ (bis gestern,
// Stundenmittel) und „t_now“ (10-Minuten-Werte der letzten Stunden). Wir halten 75 Tage rollierend vor – auch über den Jahreswechsel.
// Zeitstempel: MeteoSchweiz-Stundenwerte gelten für die Stunde BIS zum Zeitstempel (geprüft 04.12.2026). Für neue Stunden nehmen wir
// den 10-Minuten-Momentanwert zur vollen Stunde (wie DWD), Niederschlag = Summe der 6 Werte bis zur vollen Stunde.
// Läuft über .github/workflows/ch.yml.
const fs = require('fs');
const path = require('path');

const STATIONS = ['SMA','REH','KLO','WAE','TAE','SHA','BAS','BER','KOP','LUZ','GVE','PUY','NEU','LUG','STG','CHU','DAV','SIO','INT','ALT','GLA','VAD','ENG','SAM'];   // KOP = Koppigen (7 km von Burgdorf, Emmental-Ebene; näher als Bern/Zollikofen)
const BASE = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn';
const DIR = path.join(__dirname, '..', 'data', 'ch');
const KEEP_DAYS = 75;

async function get(url, enc = 'utf-8'){
  for(let k = 0; k < 4; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(60000)}); if(r.ok) return new TextDecoder(enc).decode(await r.arrayBuffer()); }catch(e){}
    await new Promise(r => setTimeout(r, 3000*(k+1)));
  }
  return null;
}
const csv = t => { const L = t.trim().split(/\r?\n/), H = L[0].split(';'); return L.slice(1).map(l => { const v = l.split(';'), o = {}; H.forEach((h,i) => o[h] = v[i]); return o; }); };
const ts = s => { const m = s.match(/(\d+)\.(\d+)\.(\d+) (\d+):(\d+)/); return Date.UTC(+m[3], +m[2]-1, +m[1], +m[4], +m[5]); };
const num = s => s === undefined || s === '' ? null : +s;
const hourKey = ms => new Date(ms).toISOString().slice(0,13);
const r1 = v => v == null ? null : Math.round(v*10)/10;

(async () => {
  fs.mkdirSync(DIR, {recursive: true});
  const metaT = await get(`${BASE}/ogd-smn_meta_stations.csv`, 'windows-1252');   // Stationsliste ist Latin-1
  if(!metaT){ console.log('keine Stationsliste'); process.exit(1); }
  const meta = csv(metaT);
  const index = [];
  for(const id of STATIONS){
    const m = meta.find(x => x.station_abbr === id);
    if(!m){ console.log(id, 'nicht in der Stationsliste'); continue; }
    const file = path.join(DIR, id + '.json');
    let old = null; try{ old = JSON.parse(fs.readFileSync(file, 'utf8')); }catch(e){}
    const rows = new Map();   // Stunde -> [t, p, w, g]
    if(old && old.start){ const s = Date.parse(old.start + ':00Z'); old.t.forEach((v, i) => rows.set(hourKey(s + i*3600e3), [v, old.p[i], old.w[i], old.g[i]])); }
    const lc = id.toLowerCase();
    // Stundenwerte bis gestern: beim ersten Lauf alles, danach nur, um Lücken zu füllen (überschreibt keine Momentanwerte)
    const hT = await get(`${BASE}/${lc}/ogd-smn_${lc}_h_recent.csv`);
    if(hT) for(const r of csv(hT)){
      const k = hourKey(ts(r.reference_timestamp)), t = num(r.tre200h0);
      if(t == null || (rows.has(k) && rows.get(k)[0] != null)) continue;
      rows.set(k, [t, num(r.rre150h0), num(r.fu3010h0), num(r.fu3010h1)]);
    }
    // 10-Minuten-Werte der letzten Stunden: Momentanwert zur vollen Stunde
    const nT = await get(`${BASE}/${lc}/ogd-smn_${lc}_t_now.csv`);
    if(nT){
      const z = csv(nT).map(r => ({ms: ts(r.reference_timestamp), t: num(r.tre200s0), p: num(r.rre150z0), w: num(r.fu3010z0), g: num(r.fu3010z1)}));
      const byMs = new Map(z.map(x => [x.ms, x]));
      for(const x of z){
        if(new Date(x.ms).getUTCMinutes() !== 0 || x.t == null) continue;
        const six = [0,1,2,3,4,5].map(k => byMs.get(x.ms - k*600e3));
        const p = six.every(v => v && v.p != null) ? six.reduce((a, v) => a + v.p, 0) : null;
        const g = six.every(v => v && v.g != null) ? Math.max(...six.map(v => v.g)) : null;
        rows.set(hourKey(x.ms), [x.t, p, x.w, g]);
      }
    }
    const keys = [...rows.keys()].filter(k => rows.get(k)[0] != null).sort();
    if(!keys.length){ console.log(id, 'keine Daten'); continue; }
    const end = Date.parse(keys[keys.length-1] + ':00:00Z'), start = Math.max(Date.parse(keys[0] + ':00:00Z'), end - KEEP_DAYS*864e5);
    const T = [], P = [], W = [], G = [];
    for(let ms = start; ms <= end; ms += 3600e3){ const r = rows.get(hourKey(ms)) || [null, null, null, null]; T.push(r1(r[0])); P.push(r1(r[1])); W.push(r1(r[2])); G.push(r1(r[3])); }
    const station = {id, name: m.station_name, lat: +m.station_coordinates_wgs84_lat, lon: +m.station_coordinates_wgs84_lon,
                     elevation: +m.station_height_masl, source: 'MeteoSchweiz (SwissMetNet, Open Data)'};
    fs.writeFileSync(file, JSON.stringify({station, updated: new Date().toISOString(), start: new Date(start).toISOString().slice(0,16), t: T, p: P, w: W, g: G}));
    index.push({id, name: station.name, lat: station.lat, lon: station.lon, elevation: station.elevation, hours: T.length});
    console.log(id, station.name, 'Stunden', T.length, 'letzte', keys[keys.length-1]);
  }
  if(index.length) fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({updated: new Date().toISOString(), stations: index}));
})();
