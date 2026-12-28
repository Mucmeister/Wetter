// Prüft den Ortsnamen zum Standort (Nominatim, OpenStreetMap) an echten Orten. Nutzt dieselbe Funktion wie die Seite (osmName in app.js).
// In GitHub Actions: „Rückblick analysieren“ mit script=osm-name.js. Höchstens 1 Abfrage je Sekunde (Nutzungsregeln).
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const m = src.match(/const OSM_NAME = [^\n]+\nconst osmName = [^\n]+/);
if(!m) throw new Error('osmName nicht in app.js gefunden');
const {OSM_NAME, osmName} = new Function(m[0] + '\nreturn {OSM_NAME, osmName};')();
const P = {München:[48.14,11.58], 'München-Pasing':[48.15,11.46], Hilden:[51.17,6.93], Hamburg:[53.55,9.99], Berlin:[52.52,13.40], Garmisch:[47.49,11.10], Freising:[48.40,11.75],
  'Dorf Bayern':[48.03,11.23], Sylt:[54.91,8.31], Wien:[48.21,16.37], Zürich:[47.38,8.54], Lissabon:[38.72,-9.14], 'New York':[40.71,-74.01], Pasadena:[34.15,-118.14], 'Nordsee':[54.50,6.50]};
(async () => {
  for(const [n, [lat, lon]] of Object.entries(P)){
    try{
      const r = await fetch(OSM_NAME(lat, lon), {headers:{Referer:'https://aussichten.app/', Origin:'https://aussichten.app', 'User-Agent':'aussichten.app'}});
      const j = await r.json();
      console.log(JSON.stringify({ort:n, status:r.status, cors:r.headers.get('access-control-allow-origin'), name:osmName(j), address:j.address, error:j.error}));
    }catch(e){ console.log(JSON.stringify({ort:n, fail:String(e)})); }
    await new Promise(r => setTimeout(r, 1500));
  }
})();
