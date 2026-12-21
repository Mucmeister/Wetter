// Sammelt stündliche Flughafen-Messwerte (METAR, aviationweather.gov) für feste Orte in Nordamerika (und Zürich)
// und schreibt je Station data/metar/<ICAO>.json (gleiches Format wie data/lmu.json) plus data/metar/index.json.
// Grund: Brightsky hat dort keine Stationen, und aviationweather.gov lässt sich aus dem Browser nicht direkt abfragen
// und hält nur ca. 15 Tage vor – deshalb sammeln wir selbst. Läuft über .github/workflows/metar.yml.
const fs = require('fs');
const path = require('path');

const STATIONS = [
  ['KBUR', 'Pasadena / Burbank'],        ['KLAX', 'Los Angeles (Flughafen)'],     ['KSFO', 'San Francisco'],
  ['KBFI', 'Seattle (Boeing Field)'],    ['CYVR', 'Vancouver'],             ['CYYJ', 'Victoria'],
  ['CYYC', 'Calgary'],                   ['CWZG', 'Banff'],                 ['KMDW', 'Chicago (Midway)'],
  ['KMGN', 'Petoskey / Harbor Springs'], ['KDET', 'Detroit (City Airport)'],['KDCY', 'Washington, Indiana'],
  ['KNYC', 'New York (Central Park)'],   ['CYTZ', 'Toronto (Billy Bishop)'],['CYUL', 'Montréal'],
  ['KBTR', 'Baton Rouge'],
  // Europa ohne DWD-/SYNOP-Station in Bright Sky (Temperatur in ganzen Grad, kein Niederschlag in der Meldung)
  ['LSZH', 'Zürich (Flughafen Kloten)'],
  ['LPPT', 'Lissabon (Flughafen)'],
  ...require('./metar-it.json'),   // Italien: keine frei abrufbaren landesweiten Stationsdaten ohne Konto
];
const DIR = path.join(__dirname, '..', 'data', 'metar');
const KEEP_DAYS = 75, API = 'https://aviationweather.gov/api/data';

async function get(url){
  for(let k = 0; k < 4; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(45000), headers: {'User-Agent': 'mucmeister-wetter (github.com/Mucmeister/wetter)'}});
         if(r.ok){ const t = await r.text(); return t.trim() ? JSON.parse(t) : []; } }
    catch(e){}
    await new Promise(r => setTimeout(r, 3000*(k+1)));
  }
  return null;
}
const hourKey = ms => new Date(ms).toISOString().slice(0,13);

(async () => {
  fs.mkdirSync(DIR, {recursive: true});
  const info = await get(`${API}/stationinfo?ids=${STATIONS.map(s => s[0]).join(',')}&format=json`) || [];
  const index = [];
  for(const [id, label] of STATIONS){
    const file = path.join(DIR, id + '.json');
    let old = null; try{ old = JSON.parse(fs.readFileSync(file, 'utf8')); }catch(e){}
    // Bestand: Stunde -> [t, p, w]
    const rows = new Map();
    if(old && old.start){ const s = Date.parse(old.start + ':00Z'); old.t.forEach((v, i) => rows.set(hourKey(s + i*3600e3), [v, old.p[i], old.w ? old.w[i] : null])); }
    // erster Lauf: alles, was es gibt (ca. 15 Tage, in 48-h-Stücken); danach die letzten 12 Stunden
    const chunks = old ? [null] : [...Array(8).keys()].map(k => new Date(Date.now() - k*48*3600e3).toISOString().slice(0,19) + 'Z');
    let got = 0;
    for(const end of chunks){
      const j = await get(`${API}/metar?ids=${id}&format=json&hours=${end ? 48 : 12}${end ? '&date=' + end : ''}`);
      if(!j || !Array.isArray(j)) continue;
      // je Stunde die reguläre Meldung nehmen (SPECI nur, wenn es keine gibt); Zeit auf volle Stunde gerundet
      const best = new Map();
      for(const m of j){
        if(m.temp == null || !m.obsTime) continue;
        const ms = m.obsTime*1000, h = Math.round(ms/3600e3)*3600e3, off = Math.abs(ms - h);
        if(off > 20*60e3) continue;
        const score = (m.metarType === 'METAR' ? 0 : 1e9) + off;
        const k = hourKey(h), b = best.get(k);
        if(!b || score < b.score) best.set(k, {score, m});
      }
      for(const [k, {m}] of best){
        // Niederschlag der letzten Stunde (nur US-Meldungen; die P-Gruppe fehlt dort, wenn nichts fiel → 0;
        // kanadische Meldungen enthalten keinen Niederschlag → null). Zoll → mm, Spuren = 0. Wind Knoten → km/h
        const p = m.precip == null ? (id.startsWith('K') ? 0 : null) : m.precip <= 0.005 ? 0 : Math.round(m.precip*25.4*10)/10;
        const w = m.wspd == null ? null : Math.round(m.wspd*1.852*10)/10;
        rows.set(k, [Math.round(m.temp*10)/10, p, w]); got++;
      }
    }
    const keys = [...rows.keys()].filter(k => rows.get(k)[0] != null).sort();
    if(!keys.length){ console.log(id, 'keine Daten'); continue; }
    const end = Date.parse(keys[keys.length-1] + ':00:00Z'), start = Math.max(Date.parse(keys[0] + ':00:00Z'), end - KEEP_DAYS*864e5);
    const T = [], P = [], W = [];
    for(let ms = start; ms <= end; ms += 3600e3){ const r = rows.get(hourKey(ms)) || [null, null, null]; T.push(r[0]); P.push(r[1]); W.push(r[2]); }
    for(let i = 1; i < T.length-1; i++) if(T[i] == null && T[i-1] != null && T[i+1] != null) T[i] = Math.round((T[i-1]+T[i+1])*5)/10;
    const si = info.find(s => s.icaoId === id || s.id === id) || {};
    const station = {id, name: label, lat: si.lat ?? old?.station?.lat, lon: si.lon ?? old?.station?.lon, elevation: si.elev ?? old?.station?.elevation,
                     source: 'Flughafen-Wetterstation (METAR), aviationweather.gov'};
    if(station.lat == null){ console.log(id, 'ohne Koordinaten'); continue; }
    fs.writeFileSync(file, JSON.stringify({station, updated: new Date().toISOString(), start: new Date(start).toISOString().slice(0,16), t: T, p: P, w: W}));
    index.push({id, name: label, lat: station.lat, lon: station.lon, elevation: station.elevation, hours: T.length});
    console.log(id, 'neu', got, 'Stunden gesamt', T.length);
  }
  if(index.length) fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify({updated: new Date().toISOString(), stations: index}));
})();
