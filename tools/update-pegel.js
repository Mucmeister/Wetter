// Hochwasser-Hinweise: sammelt Pegel, die eine Meldestufe erreicht haben oder laut Vorhersage erreichen werden,
// und schreibt data/pegel/warnungen.json (meist leer). Die App zeigt einen Hinweis nur, wenn ein solcher Pegel nahe am Ort liegt.
// Quelle bisher: Hochwassernachrichtendienst Bayern (HND, Landesamt für Umwelt) – Übersichtsseite aller Pegel mit aktueller Meldestufe,
// Stammdaten (Lage, Meldestufen-Grenzen) werden einmalig je Pegel geholt und in data/pegel/bayern-stammdaten.json gespeichert,
// Vorhersagen (Stundenwerte mit Spanne) nur für Pegel, die schon nahe an Meldestufe 1 sind.
// Läuft über .github/workflows/pegel.yml.
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, '..', 'data', 'pegel');
const HND = 'https://www.hnd.bayern.de';
const NEW_PER_RUN = 120;          // so viele fehlende Stammdaten je Lauf nachladen (schont den Server)
const NEAR_MS1 = 0.6;             // Vorhersage holen, wenn der Wasserstand mindestens 60 % von Meldestufe 1 erreicht

async function get(url){
  for(let k = 0; k < 3; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(30000), headers: {'User-Agent': 'mucmeister-wetter (github.com/Mucmeister/wetter)'}});
         if(r.ok) return await r.text(); }catch(e){}
    await new Promise(r => setTimeout(r, 2000*(k+1)));
  }
  return null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const text = h => h.replace(/<[^>]+>/g, '|').replace(/&nbsp;/g, ' ').replace(/&uuml;/g, 'ü').replace(/&ouml;/g, 'ö').replace(/&auml;/g, 'ä').replace(/&szlig;/g, 'ß').replace(/\s+/g, ' ');
const de = s => s == null ? null : +String(s).replace(/\./g, '').replace(',', '.');
// UTM Zone 32N (ETRS89) → geografische Breite/Länge
function utm32(E, N){
  const a = 6378137, f = 1/298.257222101, k0 = 0.9996, e2 = f*(2-f), ep2 = e2/(1-e2), x = E - 500000, y = N;
  const M = y/k0, mu = M/(a*(1 - e2/4 - 3*e2*e2/64 - 5*e2**3/256));
  const e1 = (1 - Math.sqrt(1-e2))/(1 + Math.sqrt(1-e2));
  const p1 = mu + (3*e1/2 - 27*e1**3/32)*Math.sin(2*mu) + (21*e1*e1/16 - 55*e1**4/32)*Math.sin(4*mu) + (151*e1**3/96)*Math.sin(6*mu);
  const C1 = ep2*Math.cos(p1)**2, T1 = Math.tan(p1)**2, N1 = a/Math.sqrt(1 - e2*Math.sin(p1)**2), R1 = a*(1-e2)/(1 - e2*Math.sin(p1)**2)**1.5, D = x/(N1*k0);
  const lat = p1 - (N1*Math.tan(p1)/R1)*(D*D/2 - (5 + 3*T1 + 10*C1 - 4*C1*C1 - 9*ep2)*D**4/24 + (61 + 90*T1 + 298*C1 + 45*T1*T1 - 252*ep2 - 3*C1*C1)*D**6/720);
  const lon = (D - (1 + 2*T1 + C1)*D**3/6 + (5 - 2*C1 + 28*T1 - 3*C1*C1 + 8*ep2 + 24*T1*T1)*D**5/120)/Math.cos(p1);
  return {lat: Math.round(lat*180/Math.PI*1e5)/1e5, lon: Math.round((9 + lon*180/Math.PI)*1e5)/1e5};
}
const attr = (s, k) => { const m = s.match(new RegExp(k + '="([^"]*)"')); return m ? m[1] : null; };

(async () => {
  fs.mkdirSync(DIR, {recursive: true});
  const stFile = path.join(DIR, 'bayern-stammdaten.json');
  let ST = {}; try{ ST = JSON.parse(fs.readFileSync(stFile, 'utf8')); }catch(e){}
  const html = await get(`${HND}/pegel/meldestufen`);
  if(!html){ console.log('HND-Übersicht nicht erreichbar'); process.exit(1); }
  // alle Pegel mit Wasserstand und Meldestufen (art=w, data-ms gesetzt)
  const gauges = [];
  for(const m of html.matchAll(/<a href="(https:\/\/www\.hnd\.bayern\.de\/pegel\/[^"]+)">\s*<img ([^>]+)>/g)){
    const a = m[2], ms = attr(a, 'data-ms'), graph = attr(a, 'data-graph') || '';
    if(!/art=w/.test(graph) || ms === null || ms === '') continue;
    gauges.push({url: m[1].replace(/\/(abfluss|wasserstand)$/, ''), name: attr(a, 'data-name'), river: attr(a, 'data-zeile2'),
                 cm: de(attr(a, 'data-wert')), ms: +ms, vhs: /vhs=[a-z]/.test(graph), time: attr(a, 'data-datum')});
  }
  console.log('Pegel mit Meldestufen:', gauges.length);
  // fehlende Stammdaten nachladen
  let added = 0;
  for(const g of gauges){
    if(ST[g.url] || added >= NEW_PER_RUN) continue;
    const s = await get(g.url + '/stammdaten?'); await sleep(300);
    if(!s) continue;
    const t = text(s);
    const E = de((t.match(/Ostwert:\|[ |]*([\d.,]+)/) || [])[1]), N = de((t.match(/Nordwert:\|[ |]*([\d.,]+)/) || [])[1]);
    const msv = [1,2,3,4].map(k => de((t.match(new RegExp('Meldestufe ' + k + ':\\|[ |]*([\\d.,]+) cm')) || [])[1]));
    if(!E || !N) continue;
    ST[g.url] = {name: g.name, river: g.river, ...utm32(E, N), ms: msv};
    added++;
  }
  fs.writeFileSync(stFile, JSON.stringify(ST));
  console.log('Stammdaten neu:', added, 'gesamt:', Object.keys(ST).length);
  // Warnungen: Meldestufe erreicht, oder Vorhersage erreicht eine Meldestufe
  const out = [];
  for(const g of gauges){
    const s = ST[g.url]; if(!s) continue;
    const ms1 = s.ms[0];
    let fc = null;
    if(g.vhs && ms1 && g.cm != null && g.cm >= NEAR_MS1*ms1){
      const tb = await get(g.url + '/tabelle?methode=wasserstand&'); await sleep(300);
      if(tb){
        const t = text(tb), i = t.indexOf('Vorhersage vom');
        // Zeilen „TT.MM.JJJJ HH:MM | Wert“ bzw. „| a - b“ (Vorhersage mit Spanne): oberen Wert nehmen
        const rows = [...t.slice(i).matchAll(/(\d\d)\.(\d\d)\.(\d{4}) (\d\d):(\d\d)\|+ ?(\d+)(?: - (\d+))?/g)]
          .map(r => ({t: `${r[3]}-${r[2]}-${r[1]}T${r[4]}:${r[5]}`, v: +(r[7] || r[6]), range: !!r[7]}));
        const f = rows.filter(r => r.range);
        if(f.length){ const mx = f.reduce((a, r) => r.v > a.v ? r : a, f[0]); fc = {max: mx.v, at: mx.t}; }
      }
    }
    const msFc = fc ? s.ms.reduce((a, v, k) => v != null && fc.max >= v ? k + 1 : a, 0) : 0;
    if(g.ms >= 1 || msFc >= 1)
      out.push({name: s.name, river: s.river, lat: s.lat, lon: s.lon, cm: g.cm, ms: g.ms, msFc, fc, limits: s.ms, time: g.time, url: g.url, src: 'HND Bayern'});
  }
  // Bundeswasserstraßen (Rhein, Elbe, Donau, …) über Pegelonline (WSV): ein Abruf für alle Pegel, nur aktueller Wasserstand.
  // Grenzen: Hochwasser-Meldestufen M_I–M_III, wo vorhanden; sonst mittleres Hochwasser (MHW) bzw. höchster Schifffahrtswasserstand (HSW);
  // Tidepegel (Elbe/Weser/Ems an der Küste): Sturmflut ab 1,5 m über mittlerem Tidehochwasser (MThw), schwer ab 2,5 m, sehr schwer ab 3,5 m.
  const po = await get('https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true&includeCharacteristicValues=true');
  let nPo = 0;
  if(po) for(const st of JSON.parse(po)){
    const W = (st.timeseries || []).find(t => t.shortname === 'W'); if(!W || !W.currentMeasurement || st.latitude == null) continue;
    const cv = Object.fromEntries((W.characteristicValues || []).map(c => [c.shortname, c.value])), cm = W.currentMeasurement.value;
    let lim = null, names = null;
    if(cv.M_I != null){ lim = [cv.M_I, cv.M_II, cv.M_III].filter(v => v != null); names = lim.map((_, k) => `Meldestufe ${k+1}`); }
    else if(cv.MThw != null){ lim = [cv.MThw + 150, cv.MThw + 250, cv.MThw + 350]; names = ['Sturmflut', 'schwere Sturmflut', 'sehr schwere Sturmflut']; }
    else if(cv.MHW != null){ lim = [cv.MHW, cv.HSW].filter(v => v != null).sort((a,b) => a-b); names = lim.map(v => v === cv.MHW ? 'über mittlerem Hochwasser' : 'über höchstem Schifffahrtswasserstand'); }
    if(!lim || !lim.length || W.unit !== 'cm') continue;
    if(cm > (cv.HHW != null ? 1.5*cv.HHW : 2*Math.max(...lim))) continue;   // unplausibel (andere Bezugshöhe), z. B. Schnackenburg
    const k = lim.reduce((a, v, i) => cm >= v ? i + 1 : a, 0);
    nPo++;
    if(k >= 1) out.push({name: st.longname.charAt(0) + st.longname.slice(1).toLowerCase(), river: st.water.longname.charAt(0) + st.water.longname.slice(1).toLowerCase(),
      lat: st.latitude, lon: st.longitude, cm, ms: k, msFc: 0, fc: null, limits: lim, label: names[k-1], time: W.currentMeasurement.timestamp, src: 'Pegelonline (WSV)'});
  }
  console.log('Pegelonline geprüft:', nPo);
  // nur schreiben, wenn sich etwas geändert hat (sonst jede Stunde ein Commit)
  const wf = path.join(DIR, 'warnungen.json');
  let prev = null; try{ prev = JSON.stringify(JSON.parse(fs.readFileSync(wf, 'utf8')).pegel); }catch(e){}
  if(prev !== JSON.stringify(out)) fs.writeFileSync(wf, JSON.stringify({updated: new Date().toISOString(), pegel: out}));
  console.log('Warnungen:', out.length, out.map(x => `${x.river} ${x.name} MS${x.ms}→${x.msFc}`).join(', '));
})();
