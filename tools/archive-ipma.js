// Archiviert die Tagesvorhersagen des portugiesischen Wetterdiensts IPMA (eigenes, feineres Modell für Portugal) für feste Orte,
// damit wir später prüfen können, ob sie besser treffen als unsere Mischung (wie MOSMIX beim DWD).
// Ausgabe data/pt/ipma-fc.json: je Ort Liste der Läufe {upd (IPMA dataUpdate), d: [[Datum, tMin, tMax, Regenwahrsch. %, Windrichtung, Wettertyp], …]}.
// Ein Lauf wird nur gespeichert, wenn sich dataUpdate geändert hat; 150 Tage rollierend. Läuft im Ablauf pt.yml mit.
const fs = require('fs');
const path = require('path');

const PLACES = [{id: 1110600, name: 'Lissabon'}];
const FILE = path.join(__dirname, '..', 'data', 'pt', 'ipma-fc.json');
const KEEP_DAYS = 150;

async function getJSON(url){
  for(let k = 0; k < 4; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(60000)}); if(r.ok) return await r.json(); }catch(e){}
    await new Promise(r => setTimeout(r, 3000*(k+1)));
  }
  return null;
}
const num = v => v == null || v === '' || +v <= -99 ? null : +v;

(async () => {
  let A = {}; try{ A = JSON.parse(fs.readFileSync(FILE, 'utf8')); }catch(e){}
  let changed = false;
  for(const p of PLACES){
    const j = await getJSON(`https://api.ipma.pt/open-data/forecast/meteorology/cities/daily/${p.id}.json`);
    if(!j || !j.data || !j.dataUpdate){ console.log(p.name, 'keine Vorhersage'); continue; }
    const e = A[p.id] ||= {name: p.name, lat: +j.data[0].latitude, lon: +j.data[0].longitude, runs: []};
    if(e.runs.some(r => r.upd === j.dataUpdate)){ console.log(p.name, 'unverändert', j.dataUpdate); continue; }
    e.runs.push({upd: j.dataUpdate, d: j.data.map(x => [x.forecastDate, num(x.tMin), num(x.tMax), num(x.precipitaProb), x.predWindDir || null, x.idWeatherType ?? null])});
    const cut = new Date(Date.now() - KEEP_DAYS*864e5).toISOString().slice(0,10);
    e.runs = e.runs.filter(r => r.upd.slice(0,10) >= cut);
    changed = true; console.log(p.name, 'neuer Lauf', j.dataUpdate, 'Läufe', e.runs.length);
  }
  if(changed){ fs.mkdirSync(path.dirname(FILE), {recursive: true}); fs.writeFileSync(FILE, JSON.stringify(A)); }
})();
