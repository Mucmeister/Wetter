// Archivierte Vorhersagen (Open-Meteo Previous Runs) für einen Ort und Zeitraum holen, z. B. für Rückrechnungen mit
// Stationen, die heute nicht mehr messen (Köln-Stammheim bis August 2024). Nur auf Knopfdruck über „Rückblick analysieren“
// mit script=prev-archive.js; Ort und Zeitraum über ONLY="Name;Breite;Länge;Start;Ende" (mehrere mit |). Ausgabe out/P_<Name>.json
const fs = require('fs');
const MODELS = ['ecmwf_ifs', 'ecmwf_aifs025_single', 'dwd_icon_seamless', 'meteofrance_seamless', 'ukmo_seamless', 'ncep_gfs_seamless', 'ncep_aigfs025'];
const VARS = [1, 2, 3, 4, 5].map(d => `temperature_2m_previous_day${d}`);
const jobs = (process.env.ONLY || 'Köln;50.9375;6.9603;2024-01-01;2024-08-31').split('|').map(s => s.split(';'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for(const [name, lat, lon, start, end] of jobs){
    const out = {name, lat: +lat, lon: +lon, start, end, time: null, per: {}};
    // monatsweise, damit einzelne Abfragen klein bleiben
    let a = new Date(start + 'T00:00Z'); const z = new Date(end + 'T00:00Z');
    while(a <= z){
      const b = new Date(Math.min(z, Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + 1, 0)));
      const ds = a.toISOString().slice(0, 10), de = b.toISOString().slice(0, 10);
      const url = `https://previous-runs-api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&timezone=GMT&hourly=${VARS.join(',')}&models=${MODELS.join(',')}&start_date=${ds}&end_date=${de}`;
      let j = null;
      for(let k = 0; k < 4 && !j; k++){ try{ const r = await fetch(url); if(r.ok) j = await r.json(); else { console.log(JSON.stringify({name, ds, status: r.status})); await sleep(15000); } }catch(e){ await sleep(10000); } }
      if(!j){ console.log(JSON.stringify({name, ds, fail: true})); a = new Date(b.getTime() + 864e5); continue; }
      const H = j.hourly; out.time = (out.time || []).concat(H.time);
      for(const m of MODELS) for(const v of VARS){ const key = `${v}_${m}`; ((out.per[m] ||= {})[v] ||= []).push(...(H[key] || H.time.map(() => null))); }
      console.log(JSON.stringify({name, ds, de, hours: H.time.length, filled: MODELS.map(m => (H[`${VARS[0]}_${m}`] || []).filter(x => x != null).length)}));
      a = new Date(b.getTime() + 864e5); await sleep(3000);
    }
    fs.writeFileSync(`out/P_${name}.json`, JSON.stringify(out));
  }
})();
