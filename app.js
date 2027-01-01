"use strict";
/* ================= Konfiguration ================= */
// Tagesfenster: Werte für einen Tag beziehen sich nur auf 8–20 Uhr.
const WIN_START = 8, WIN_END = 20;
const DAYS = 10;
const CACHE_MIN = 20;

// Deterministische Modelle (Forecast API). prior = Grundgewicht laut veröffentlichten
// Verifikationen (ECMWF/WMO-Scorecards); wird durch die lokale Trefferquote angepasst.
const MODELS = [
  {id:'ecmwf_ifs',            name:'ECMWF IFS',      by:'ECMWF',        ki:false, prior:1.00},
  {id:'ecmwf_aifs025_single', name:'ECMWF AIFS',     by:'ECMWF',        ki:true,  prior:1.00},
  {id:'dwd_icon_seamless',    name:'DWD ICON',       by:'Dt. Wetterdienst', ki:false, prior:0.90},
  {id:'meteofrance_seamless', name:'Météo-France',   by:'ARPEGE/AROME', ki:false, prior:0.80},
  {id:'ukmo_seamless',        name:'UK Met Office',  by:'UKMO',         ki:false, prior:0.85},
  {id:'ncep_gfs_seamless',    name:'NOAA GFS',       by:'NOAA',         ki:false, prior:0.70},
  {id:'ncep_aigfs025',        name:'NOAA AIGFS',     by:'NOAA',         ki:true,  prior:0.75},
];
// Geprüft 04.12.2026 (Rückrechnung, 6 Orte inkl. LMU, Vorlauf 1–5): ICON-CH2, GeoSphere, KNMI-/DMI-Harmonie, CHMI Aladin,
// GEM, JMA und CMA verbessern die Mischung höchstens um 1 % (JMA/GEM/CMA eher schlechter); nur ICON-CH2 im Gebirge (Garmisch) ~3 %.
// Nordamerika (16 METAR-Stationen, 15 Tage): NBM, HRRR, RRFS, HRDPS bringen nach der Ortskorrektur keinen Gewinn (US: ±0,5 %). → nicht aufgenommen.
// Ensembles (Ensemble API). WeatherNext-Mittel geht zusätzlich als eigenes Modell in den Konsens ein.
const ENSEMBLES = [
  {id:'google_weathernext2_ensemble', name:'Google WeatherNext 2', short:'WeatherNext', ki:true, prior:1.00, asModel:true},
  {id:'ecmwf_ifs025_ensemble',        name:'ECMWF ENS',  ki:false},
  {id:'ecmwf_aifs025_ensemble',       name:'ECMWF AIFS ENS', ki:true},
  {id:'dwd_icon_seamless_eps',        name:'DWD ICON-EPS', ki:false},
];
const WN = ENSEMBLES[0];
// DWD MOSMIX: vom DWD statistisch an die Messstation angepasste Vorhersage (MOS). Solange es keine Prüfdaten gibt,
// zählt sie wie ein durchschnittliches Modell (wie WeatherNext); mehr Gewicht erst, wenn das Archiv zeigt, dass sie besser trifft.
const MOS = {id:'dwd_mosmix', name:'DWD MOSMIX', by:'DWD (MOS)', ki:false, prior:1, mos:true};
// Anteil für die Temperatur. Nachprüfung MOSMIX-Archiv 22.11.–20.12.2026 (22 Orte, je ~640 Stunden, ehrlich: Ortskorrektur der Modelle
// nur aus der Zeit davor): Fehler Tag 1 bei 10 % → 20 % MOSMIX 1,118° → 1,096°, besser an 17 von 22 Orten, nirgends mehr als 2 % schlechter
// (größter Gewinn in Alpen und Voralpen); Tag 2–3 ebenso (1,241° → 1,220°, 17 von 22). Mehr als 20 % half im Mittel weiter,
// verschlechterte aber Berlin, Greven, Hamburg und Braunschweig → 20 %. Ab Tag 4 keine Prüfdaten, bleibt 11 %.
const MOS_SHARE = {d1:0.20, d2:0.20, d4:0.11, d6:0.10};
// Für den Niederschlag ist MOSMIX nicht geprüft: dort bleibt der bisherige Anteil
const MOS_SHARE_P = {d1:0.11, d2:0.11, d4:0.11, d6:0.10};
// Rechnet MOSMIX für genau die Station, an der wir messen, verdient es bis Tag 3 deutlich mehr Gewicht.
// Rückrechnung MOSMIX-Archiv 23.11.–03.12.2026, 7 Orte mit gleicher Station (68 Ort-Tage): Fehler Tag 1 1,17° → 1,11°,
// Tag 2 1,26° → 1,19°, Tag 3 unverändert; ab Tag 4 bleibt es bei 11 %. Bei anderer Station (6 Orte inkl. LMU) brachte mehr MOSMIX nichts.
// Nachprüfung je Ort (04.12.2026, gleicher Zeitraum): Der Gewinn kam fast nur aus Garmisch (Tag 1 1,89° → 1,50°); in Nürnberg,
// Bremen und München-Stadt wurde es schlechter, Freiburg/Lenggries leicht besser, Kreuth gemischt → vorerst wieder aus (11 % überall).
// Neu prüfen, wenn das MOSMIX-Archiv 6–8 Wochen umfasst (dann evtl. je Station nach gemessener Treffsicherheit).
const MOS_SAME = {};
const stationKey = n => String(n || '').toUpperCase().replace(/Ä/g,'AE').replace(/Ö/g,'OE').replace(/Ü/g,'UE').replace(/ß/g,'SS').replace(/[^A-Z]/g,'');
function mosSameStation(st, mos){
  if(!st || !mos || !mos.src || !st.name || (st.by || '').includes('LMU') || (st.by || '').includes('METAR')) return false;
  if(stationKey(st.name) !== stationKey(mos.src.name)) return false;
  return st.elev == null || mos.src.h == null || Math.abs(st.elev - mos.src.h) <= 30;
}
function boostMos(W0){
  const W = {...W0};
  for(const [k, s] of Object.entries(MOS_SAME)){
    const B = W0[k]; if(!B || !B[MOS.id]) continue;
    const sh = MOS_SHARE[k], f = (1 - s)/(1 - sh), N = {};
    for(const id in B) N[id] = {...B[id]};
    for(const id in N){ const e = N[id];
      if(id === MOS.id){ if(e.tw) e.tw = [s, s]; continue; }
      if(e.tw) e.tw = e.tw.map(v => v*f); }
    const st = Object.keys(N).filter(id => id !== MOS.id).reduce((a, id) => a + (N[id].t || 0), 0);
    N[MOS.id].t = st*s/(1 - s); N[MOS.id].boost = s;
    W[k] = N;
  }
  return W;
}
const ALL_MODELS = [...MODELS, {id:WN.id, name:'Google WeatherNext', by:'Google DeepMind', ki:true, prior:WN.prior, ens:true}, MOS];
// Regionalmodelle, nur in ihrem Gebiet und nur für heute und morgen (Vorlauf 0–1 Tag). Rückrechnung 21.12.2026 mit dem App-Code (Trefferbilanz
// 30 Tage, Messwerte GeoSphere bzw. Flughäfen): Österreich, 7 Orte: Fehler morgen im Mittel −5 % (Kitzbühel 1,49° → 1,35°, Bregenz 1,04° → 0,92°),
// in 3 Tagen +0,7 % → nur Tag 0–1 (Nachprüfung mit eingebautem Modell, 8 Orte: Tag 1 im Mittel −4 %, schlechter nur Klagenfurt +1,4 %).
// Italien (ICON-2I), 7 Orte, erst 15 Tage Flughafen-Messwerte: Tag 1 gemischt (Florenz −3 %, Venedig +4 %, Mittel ±0) → vorerst aus; neu prüfen ab Ende Januar 2027.
// Schweiz (ICON-CH2 der MeteoSchweiz, 2,1 km; ICON-CH1 hat bei Open-Meteo keine früheren Läufe), Rückrechnung 22.12.2026 mit tools/eu-check.js, 13 Orte mit
// MeteoSchweiz-Stationen, 29 Tage: Fehler morgen 1,070° → 1,061° (−0,8 %), besser an 10 von 13 Orten (St. Gallen −3,9 %, Genf −2,6 %, Burgdorf −0,5 %;
// schlechter Schaffhausen +1,4 %, Chur +0,4 %, Sitten +0,2 %); in 3 Tagen 1,269° → 1,227°, besser an 8 von 13; Regentreffer unverändert (Basel nicht auswertbar).
const REGION_MODELS = [
  {id:'meteoswiss_icon_ch2',        name:'ICON-CH2',     by:'Schweiz · MeteoSchweiz', ki:false, prior:0.90, only:'d1', area:(a, o) => isSwitzerland(a, o)},
  {id:'geosphere_seamless',         name:'GeoSphere',    by:'Österreich · C-LAEF', ki:false, prior:0.90, only:'d1', area:(a, o) => isAustria(a, o)},
  {id:'italia_meteo_arpae_icon_2i', name:'ICON-2I',      by:'Italien · ItaliaMeteo', ki:false, prior:0.90, only:'d1', area:(a, o) => false && isItaly(a, o)},
];
const BASE_MODELS = MODELS.length;
// Modellliste für den Ort setzen (MODELS und ALL_MODELS werden an Ort und Stelle geändert, alle anderen Stellen lesen sie nur)
function setRegion(lat, lon){
  const add = REGION_MODELS.filter(m => m.area(lat, lon));
  if(MODELS.slice(BASE_MODELS).map(m => m.id).join() === add.map(m => m.id).join()) return;
  MODELS.splice(BASE_MODELS, MODELS.length, ...add);
  ALL_MODELS.splice(0, ALL_MODELS.length - 2, ...MODELS);
}

// Vorlaufzeit-Klassen für die Gewichtung (Tage im Voraus)
const BUCKETS = [{k:'d1', off:1, from:0, to:1, label:'0–1'}, {k:'d2', off:2, from:2, to:3, label:'2–3'},
                 {k:'d4', off:4, from:4, to:5, label:'4–5'}, {k:'d6', off:6, from:6, to:99, label:'6+'}];
const bucketFor = d => BUCKETS.find(b => d >= b.from && d <= b.to);

const DEMO = location.hash === '#demo';
const BUILD = '2027-01-01.2';   // bei jeder Änderung erhöhen (gleich wie version.txt)
// Neue Version automatisch laden, sobald die App wieder geöffnet wird
async function checkUpdate(){
  try{ const v = (await fetch('version.txt?' + Date.now(), {cache:'no-store'}).then(r => r.ok ? r.text() : '')).trim();
       if(!v || v === BUILD) return;
       // höchstens ein Neuladen pro neuer Version, damit nie eine Schleife entsteht
       if(store.get('wx:reloadedFor') === v) return;
       store.set('wx:reloadedFor', v);
       location.reload(); }catch(e){}
}

/* ================= Hilfen ================= */
const $ = s => document.querySelector(s);
const median = a => { const s=a.filter(v=>v!=null&&!isNaN(v)).sort((x,y)=>x-y); if(!s.length) return null; const m=s.length>>1; return s.length%2?s[m]:(s[m-1]+s[m])/2; };
const mean = a => { const s=a.filter(v=>v!=null&&!isNaN(v)); return s.length? s.reduce((x,y)=>x+y,0)/s.length : null; };
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
// ganze Zahl für die Anzeige: echtes Minuszeichen, kein „-0“
const r0 = v => { if(v == null) return '–'; const n = Math.round(v) || 0; return n < 0 ? '−' + (-n) : String(n); };
const fmt2 = v => v==null? '–' : (Math.round(v*100)/100).toLocaleString('de-DE',{minimumFractionDigits:2});
const atHour = hh => +String(hh).slice(0,2) === 0 && String(hh).length <= 2 ? 'ab Mitternacht' : `ab etwa ${String(hh).replace(/^0(\d)/, '$1')} Uhr`;
const fmt1 = v => { if(v == null) return '–'; const n = Math.round(v*10)/10 || 0; return n.toLocaleString('de-DE').replace('-', '−'); };
const WD = ['So','Mo','Di','Mi','Do','Fr','Sa'];
const dayName = (iso, i) => i===0 && (!state.res || !state.res.now || iso === state.res.now.slice(0,10)) ? 'Heute' : WD[new Date(iso+'T12:00:00Z').getUTCDay()];
const store = { get(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } },
                set(k,v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} } };
// Ansicht „Einfach“ (Standard) oder „Ausführlich“, je Gerät gemerkt (Wunsch Christian 27.12.2026)
const isSimple = () => document.body.classList.contains('simple');
document.body.classList.toggle('simple', store.get('wx:view') !== 'd');

// Jede Abfrage bricht nach spätestens ms ab, damit eine hängende Verbindung nie die App blockiert
async function getJSON(url, ms = 15000){
  const ctl = new AbortController(), fail = e => new Error(e.name === 'AbortError' ? 'Zeitüberschreitung' : (e.message || 'Netzwerkfehler'));
  let r, tm = setTimeout(() => ctl.abort(), ms);
  try{ r = await fetch(url, {signal: ctl.signal}); }
  catch(e){ clearTimeout(tm); throw fail(e); }
  clearTimeout(tm);
  if(!r.ok){ let m=''; try{ m=(await r.json()).reason; }catch(e){} const err = new Error(m || ('HTTP '+r.status)); err.status = r.status; throw err; }
  // Auch das Übertragen des Inhalts darf nicht ewig hängen (schwaches Mobilnetz): dafür noch einmal ms
  tm = setTimeout(() => ctl.abort(), ms);
  try{ return await r.json(); }catch(e){ throw fail(e); }finally{ clearTimeout(tm); }
}
// Wie getJSON, aber ein zweiter Versuch nach kurzer Pause, wenn die Verbindung hing, abbrach oder der Server einen Fehler (5xx) meldete.
// Kein zweiter Versuch bei 4xx (z. B. 429 „zu viele Abfragen“): das würde nur weitere Abfragen verbrauchen.
async function getJSONRetry(url, ms1, ms2 = ms1, pause = 1500){
  try{ return await getJSON(url, ms1); }
  catch(e){
    if(e.status && e.status < 500) throw e;
    if(typeof navigator !== 'undefined' && navigator.onLine === false) throw e;
    await new Promise(r => setTimeout(r, pause));
    return getJSON(url, ms2);
  }
}

/* ============ Antwort-Parser: Variablen pro Modell zerlegen ============ */
// Open-Meteo hängt bei mehreren Modellen den Modellnamen an: temperature_2m_ecmwf_ifs
function splitByModel(block, modelIds){
  const ids = [...modelIds].sort((a,b)=>b.length-a.length);
  const out = {}; // out[model][varKey] = array
  for(const key of Object.keys(block)){
    if(key==='time') continue;
    let k = key, member = null;
    const mm = k.match(/_member(\d+)/); if(mm){ member = +mm[1]; k = k.replace(mm[0], ''); }
    const id = ids.find(m => k.endsWith('_'+m));
    if(!id) continue;
    let v = k.slice(0, k.length - id.length - 1);
    if(member!=null) v += '#'+member;
    (out[id] ||= {})[v] = block[key];
  }
  return out;
}

/* ================= Daten laden ================= */
const HOURLY = 'sunshine_duration,pressure_msl,wind_direction_10m,temperature_2m,apparent_temperature,precipitation,weather_code,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,wind_speed_10m,wind_gusts_10m,relative_humidity_2m,is_day,snowfall,freezing_level_height';
// Stand der Prüf-Rechnung (Ortskorrektur, Gewichte, Trefferbilanz). Nur hochzählen, wenn sich diese Rechnung ändert –
// sonst müsste nach jeder Änderung an der Darstellung jedes Gerät die Prüfung neu rechnen (lange erste Ladezeit, Seite zunächst ohne Ortskorrektur).
const STATS_VER = '2027-01-01.1';   // 01.01.: Lagen-Korrektur schwächer gedämpft (6 statt 12 Stunden); 29.12.: Stadtwärme-Zuschlag Köln (Station Köln/Bonn, Ort in der Stadt); davor: Abschwächung der Ortskorrektur nur noch für heute und morgen
const STATS_MIN = 360;          // Prüfung an Messwerten: alle 6 Stunden neu
// So weit zurück werden alte Vorhersagen geholt: 30 Tage Lernzeit + 30 Tage Bilanz (+ 2 für angebrochene Tage).
// Bis 28.12.2026 waren es 50, den ersten Bilanztagen fehlten dadurch 10 Tage Lernzeit. Rückrechnung: siehe Trefferbilanz in computeAllStats.
const PAST_DAYS = 62;
const WINDOW_DAYS = 30;         // Lernfenster für Korrektur und Gewichte
// Trefferbilanz: letzte 30 Tage. Rückrechnung 23 Orte × 92 Tage: Eine 14-Tage-Bilanz „App gegenüber einfachem Mittel“ schwankt
// zufällig um ±11 Prozentpunkte und zeigt in 24 % der Fälle das falsche Vorzeichen, bei 30 Tagen ±5 Punkte und 14 %.
// Für die Wahl der Korrekturstärke war die Fensterlänge gleichgültig (7–26 Tage, mit App-Code an 25 Orten: alle innerhalb ±0,5 %).
const TRACK_DAYS = 30;
const HIST_DAYS = 7;           // Rückblick: letzte 7 Tage
const STAND_DAYS = 30;         // Bilanz im Rückblick: letzte 30 Tage (wie Trefferbilanz)
const LMU = {lat:48.1481, lon:11.5733, radiusKm:12};   // Innenstadt-Station Theresienstraße

const km = (a,b,c,d) => { const r=Math.PI/180, x=(d-b)*r*Math.cos((a+c)/2*r), y=(c-a)*r; return Math.sqrt(x*x+y*y)*6371; };

function urls(lat, lon){
  setRegion(lat, lon);
  const base = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`;
  const ids = MODELS.map(m=>m.id).join(',');
  const prevVars = ['temperature_2m','precipitation'];
  for(const v of ['temperature_2m','precipitation']) for(const b of BUCKETS) prevVars.push(`${v}_previous_day${b.off}`);
  prevVars.push('temperature_2m_previous_day3', 'temperature_2m_previous_day5');   // nur für die Trefferbilanz in 3 und 5 Tagen
  prevVars.push('cloud_cover_previous_day1', 'wind_speed_10m_previous_day1', 'wind_gusts_10m_previous_day1');   // Wetterlage und Wind-Korrektur
  // Geländeprüfung: Ort + 6 Punkte im Abstand von ~15 km
  const ring = [[0,0]].concat([0,60,120,180,240,300].map(a => [Math.cos(a*Math.PI/180)*0.135, Math.sin(a*Math.PI/180)*0.135/Math.cos(lat*Math.PI/180)]));
  return {
    fc:   `https://api.open-meteo.com/v1/forecast?${base}&timezone=auto&hourly=${HOURLY}&daily=sunrise,sunset&models=${ids}&forecast_days=${DAYS}&wind_speed_unit=kmh`,
    ens:  `https://ensemble-api.open-meteo.com/v1/ensemble?${base}&timezone=auto&hourly=temperature_2m,precipitation&models=${ENSEMBLES.map(e=>e.id).join(',')}&forecast_days=${DAYS}`,
    prev: `https://previous-runs-api.open-meteo.com/v1/forecast?${base}&timezone=GMT&hourly=${prevVars.join(',')}&models=${ids}&past_days=${PAST_DAYS}&forecast_days=1`,
    elev: `https://api.open-meteo.com/v1/elevation?latitude=${ring.map(p=>(lat+p[0]).toFixed(3)).join(',')}&longitude=${ring.map(p=>(lon+p[1]).toFixed(3)).join(',')}`,
  };
}

// DWD-Radar am Ort (Bright Sky): letzte 30 Min. gemessen + 2 Std. Radar-Vorhersage, 5-Minuten-Schritte
// Trend: Nimmt der Niederschlag in der Umgebung zu oder ab? (Vergleich jetzt gegen vor 30 Min., Fläche ±TREND_R km)
const TREND_R = 15, TREND_K = 0;      // TREND_K = 0: aus (wird nach der Rückrechnung gesetzt)
// Standorte der DWD-Radare (je 150 km Reichweite). Außerhalb liefert Bright Sky „0“ statt „keine Daten“ – ohne diese Prüfung hieße es
// z. B. in Graz oder Wien immer „laut Radar trocken“.
const DWD_RADAR = [[47.874,8.004],[48.042,10.219],[48.175,12.102],[48.585,9.783],[49.541,12.403],[49.985,8.713],[50.110,6.549],[50.500,11.135],[51.125,13.769],
  [51.311,8.802],[51.406,6.967],[52.160,11.176],[52.460,9.694],[52.649,13.858],[53.339,7.025],[54.004,10.047],[54.176,12.058]];
const inDwdRadar = (lat, lon) => DWD_RADAR.some(([a, b]) => km(lat, lon, a, b) <= 150);
// Österreich und Umgebung (Rechteck; schließt Teile der Nachbarländer ein) und Italien
const inAT = (lat, lon) => lat > 46.3 && lat < 49.1 && lon > 9.5 && lon < 17.2;
const inIT = (lat, lon) => lat > 35.4 && lat < 47.1 && lon > 6.5 && lon < 18.6;
// Grobe Landesgrenzen (Länge, Breite; auf etwa 5 km genau) – nur für die Regionalmodelle, die nur hier geprüft sind
const inPoly = (lat, lon, P) => { let c = false; for(let i = 0, j = P.length - 1; i < P.length; j = i++){ const [xi, yi] = P[i], [xj, yj] = P[j];
  if((yi > lat) !== (yj > lat) && lon < (xj - xi)*(lat - yi)/(yj - yi) + xi) c = !c; } return c; };
const AUSTRIA = [[9.53,47.27],[9.56,47.54],[9.97,47.54],[10.17,47.27],[10.45,47.56],[10.88,47.48],[11.10,47.40],[11.27,47.40],[11.63,47.59],[12.20,47.61],[12.44,47.70],
  [12.80,47.56],[13.05,47.50],[13.00,47.85],[12.87,47.96],[12.75,48.12],[13.04,48.26],[13.43,48.46],[13.47,48.57],[13.83,48.77],[14.70,48.58],[14.96,48.99],[15.00,49.02],
  [15.95,48.80],[16.90,48.73],[17.08,48.13],[17.16,48.00],[16.90,47.75],[16.55,47.48],[16.44,47.35],[16.52,47.00],[16.11,46.86],[15.99,46.69],[15.60,46.69],[15.00,46.62],
  [14.55,46.42],[13.70,46.52],[13.30,46.55],[12.40,46.69],[12.14,47.08],[11.50,46.97],[11.10,46.93],[10.47,46.86],[10.10,46.85],[9.87,47.00],[9.60,47.06]];
const ITALY = [[6.62,45.12],[7.00,45.90],[7.86,45.92],[8.44,46.46],[8.90,45.95],[9.03,45.83],[9.29,46.50],[9.90,46.35],[10.05,46.45],[10.05,46.62],[10.47,46.55],[10.47,46.86],[11.10,46.93],[11.50,46.97],
  [12.14,47.08],[12.40,46.69],[13.30,46.55],[13.72,46.52],[13.50,46.20],[13.62,45.94],[13.92,45.59],[13.38,45.67],[12.30,45.25],[12.55,44.80],[12.45,44.20],[13.60,43.55],
  [14.30,42.40],[15.00,42.00],[16.18,41.90],[15.90,41.45],[17.20,41.10],[18.00,40.65],[18.52,40.13],[18.35,39.80],[17.20,40.40],[16.50,39.75],[17.15,39.40],[16.06,37.92],
  [15.65,38.00],[15.65,38.25],[16.20,38.95],[15.70,39.90],[15.28,40.03],[14.30,40.55],[13.75,41.25],[12.40,41.70],[11.10,42.40],[10.50,42.95],[10.30,43.55],[9.85,44.05],
  [8.75,44.40],[8.20,43.95],[7.75,43.75],[7.53,43.76],[7.60,44.17],[6.85,44.50]];
// Schweiz mit Liechtenstein (gleiche Genauigkeit; geprüft: Lörrach, Konstanz, Waldshut, Bregenz, Feldkirch, Como, Domodossola, Annemasse, Pontarlier liegen außerhalb)
const SWISS = [[5.96,46.13],[6.12,46.14],[6.23,46.31],[6.80,46.40],[6.80,46.13],[7.00,45.92],[7.86,45.92],[8.44,46.46],[8.90,45.95],[9.03,45.83],[9.29,46.50],[9.90,46.35],[10.05,46.45],[10.05,46.62],[10.47,46.55],[10.47,46.86],[10.10,46.85],[9.87,47.00],[9.60,47.06],[9.53,47.27],[9.56,47.54],[9.18,47.66],[8.87,47.70],[8.57,47.81],[8.40,47.62],[7.59,47.59],[7.20,47.45],[7.00,47.50],[6.85,47.35],[6.75,47.06],[6.43,46.92],[6.37,46.71],[6.10,46.45]];
const isAustria = (lat, lon) => inPoly(lat, lon, AUSTRIA);
const isSwitzerland = (lat, lon) => inPoly(lat, lon, SWISS);
const isItaly = (lat, lon) => inPoly(lat, lon, ITALY) || (lat > 36.6 && lat < 38.3 && lon > 12.4 && lon < 15.65) || (lat > 38.85 && lat < 41.3 && lon > 8.1 && lon < 9.85);
const AT_DATA = 'https://raw.githubusercontent.com/Mucmeister/wetter/at/';   // eigener Zweig, gefüllt von tools/update-at.js
const GEO_API = 'https://dataset.api.hub.geosphere.at/v1/';
// Kurzfristvorhersage der GeoSphere Austria (15 Minuten, 1 km) in der Form der Bright-Sky-Radardaten (Summe je 5 Minuten in 1/100 mm)
async function loadRadarAT(lat, lon){
  const j = await getJSON(`${GEO_API}timeseries/forecast/nowcast-v1-15min-1km?lat_lon=${lat.toFixed(3)},${lon.toFixed(3)}&parameters=rr`, 6000);
  const T = j.timestamps || [], P = j.features && j.features[0] && j.features[0].properties.parameters, v = P && P.rr && P.rr.data;
  if(!v || v.filter(x => x != null).length < 4) return null;
  const radar = [];
  T.forEach((t, i) => { if(v[i] != null) for(const m of [10, 5, 0]) radar.push({timestamp: new Date(Date.parse(t) - m*60e3).toISOString(), precipitation_5: [[Math.max(0, v[i])*100/3]]}); });
  return {radar, latlon_position: {x:0, y:0}, src: 'GeoSphere Austria'};
}
// Amtliche Warnungen der GeoSphere Austria für die Gemeinde, in der Form der DWD-Warnungen von Bright Sky (außerhalb Österreichs: Fehler 404 → null)
async function loadWarnAT(lat, lon){
  const j = await getJSON(`https://warnungen.zamg.at/wsapp/api/getWarningsForCoords?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&lang=de`, 6000);
  if(!j || !j.properties || !j.properties.location) return null;
  const ART = {1:'Sturm', 2:'Starkregen', 3:'Schneefall', 4:'Glatteis', 5:'Gewitter', 6:'Hitze', 7:'Kälte'}, ST = {1:'minor', 2:'moderate', 3:'severe'}, FARBE = {1:'gelb', 2:'orange', 3:'rot'};
  const alerts = (j.properties.warnings || []).map(w => w.properties || {}).filter(w => ART[w.warntypid] && w.rawinfo && w.rawinfo.start && w.rawinfo.end).map(w => ({
    status:'actual', category:'met', event_de: ART[w.warntypid], severity: ST[w.warnstufeid] || 'minor', src: `GeoSphere Austria · Stufe ${FARBE[w.warnstufeid] || 'gelb'}`,
    onset: new Date(w.rawinfo.start*1000).toISOString(), expires: new Date(w.rawinfo.end*1000).toISOString(),
    description_de: [w.text, w.meteotext, w.auswirkungen].filter(Boolean).join('\n\n'), instruction_de: w.empfehlungen || ''}));
  return {alerts};
}
// Neueste Temperaturen der nächsten Stationen in Österreich (10-Minuten-Werte) bzw. Flughäfen in Italien (halbstündlich, ganze Grad),
// Nordamerika und Lissabon (seit 28.12.2026; stündliche Meldung, deshalb bis 90 Min. alt). Gesammelt alle 10 Min. von tools/update-at.js
async function loadAtNow(lat, lon){
  const j = await getJSON(AT_DATA + 'now.json?t=' + Math.floor(Date.now()/3e5), 6000);
  const maxAge = id => /^LI/.test(id) ? 75 : /^[A-Z]{4}$/.test(id) ? 90 : 50;
  return (j.stations || []).map(s => ({...s, d: km(lat, lon, s.lat, s.lon), maxAge: maxAge(s.id)})).filter(s => s.d <= 20).sort((a,b) => a.d - b.d).slice(0, 4);
}
const inNA = (lat, lon) => lon < -50 && lat > 15;
const inPT = (lat, lon) => lat > 36.8 && lat < 42.2 && lon > -9.6 && lon < -6.1;
function loadRadar(lat, lon){
  if(!inDwdRadar(lat, lon)) return Promise.resolve(null);
  const from = new Date(Date.now() - 42*60e3).toISOString().slice(0,16), to = new Date(Date.now() + 125*60e3).toISOString().slice(0,16);
  return getJSON(`https://api.brightsky.dev/radar?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&distance=${TREND_K ? TREND_R*1000 : 2000}&format=plain&date=${from}&last_date=${to}&tz=Etc/UTC`, 6000)
    .then(j => j && j.radar && j.radar.length ? j : null).catch(() => null);
}

// Bright Sky füllt fehlende Werte einzelner Größen aus anderen Stationen auf (z. B. Zugspitze mit Garmisch, 2200 m tiefer).
// Woher ein Wert wirklich stammt, steht dann in fallback_source_ids; source_id nennt nur die Hauptstation.
const bsSource = (w, field) => (w.fallback_source_ids && w.fallback_source_ids[field]) || w.source_id;

async function stCur(lat, lon){
  const S = store.get(`wxs:${lat.toFixed(2)},${lon.toFixed(2)}`), id = S && S.v >= STATS_VER && S.station && S.station.dwd;
  const near = getJSON(`https://api.brightsky.dev/current_weather?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&max_dist=20000`, 6000).catch(() => null);
  if(!id) return near;
  const own = await getJSON(`https://api.brightsky.dev/current_weather?dwd_station_id=${id}`, 6000).catch(() => null);
  const ok = own && own.weather && own.weather.temperature != null && Date.now() - Date.parse(own.weather.timestamp) <= 90*60e3
    && (own.sources || []).some(x => x.id === bsSource(own.weather, 'temperature') && x.dwd_station_id === id);   // nur eigene Temperatur, nicht aufgefüllt
  if(!ok) return near;
  // Entfernung zum Ort selbst rechnen (bei Abfrage nach Stationsnummer fehlt sie); weiter als 20 km: wie bisher die nächste Station
  own.sources = own.sources.map(x => ({...x, distance: x.lat != null ? km(lat, lon, x.lat, x.lon)*1000 : x.distance}));
  const src = own.sources.find(x => x.id === bsSource(own.weather, 'temperature'));
  return src && src.distance <= 20000 ? own : near;
}
async function loadAll(lat, lon, force){
  const nearLMU = km(lat, lon, LMU.lat, LMU.lon) <= LMU.radiusKm;
  const lmuNow = (DEMO || !nearLMU) ? Promise.resolve(null)
    : getJSON('https://raw.githubusercontent.com/Mucmeister/wetter/live/now.json?t=' + Math.floor(Date.now()/6e4), 6000).catch(() => null);
  const none = Promise.resolve(null), at = !DEMO && inAT(lat, lon);
  const chNow = DEMO ? none : Promise.all([inCH(lat, lon) ? loadChNow(lat, lon).catch(() => null) : null, at || inIT(lat, lon) || inNA(lat, lon) || inPT(lat, lon) ? loadAtNow(lat, lon).catch(() => null) : null])
    .then(a => { const z = a.filter(Boolean).flat(); return z.length ? z.sort((x,y) => (x.d ?? km(lat, lon, x.lat, x.lon)) - (y.d ?? km(lat, lon, y.lat, y.lon))) : null; });
  // DWD-Warnungen gibt es nur für Orte in Deutschland (sonst 404). Im Rechteck um Österreich gelten dann Warnungen und Kurzfristvorhersage der GeoSphere
  const dwdWarn = DEMO ? none : getJSON(`https://api.brightsky.dev/alerts?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`, 6000).catch(() => null);
  const live = DEMO ? [null,null,null,null] : [
    at ? dwdWarn.then(w => w ? null : loadRadarAT(lat, lon).catch(() => null)).then(x => x || loadRadar(lat, lon)) : loadRadar(lat, lon),
    at ? dwdWarn.then(w => w || loadWarnAT(lat, lon).catch(() => null)) : dwdWarn,
    // aktueller Messwert: von der Station der Prüfung (nach Entfernung und Höhe gewählt, z. B. Düsseldorf für Hilden), sonst von der nächsten
    stCur(lat, lon),
    loadSunObs(lat, lon)];
  const d0 = await loadAll2(lat, lon, force);
  // Live-Daten (Radar, Warnungen, Messwert): höchstens 2,5 s warten, sonst später nachreichen
  const liveAll = Promise.all([...live, lmuNow, chNow]).then(([radar, alerts, current, sunObs, lmu, ch]) => ({radar, alerts, current, sunObs, lmuNow: lmu, chNow: ch}));
  const quick = await Promise.race([liveAll, new Promise(r => setTimeout(() => r(null), 2500))]);
  if(quick) return {...d0, ...quick};
  return {...d0, radar:null, alerts:null, current:null, sunObs:null, lmuNow:null, chNow:null, liveP: liveAll};
}
// Gemessene Sonnenscheindauer (DWD-Stationen über Bright Sky, max. 25 km): letzte 4 Tage bis jetzt, Stundenwerte in Minuten
// (gelten wie bei Open-Meteo für die Stunde vor dem Zeitstempel). Ersetzt für heute die vergangenen Stunden
// und erkennt anhaltenden Hochnebel. Nur Stationen, die Sonnenschein melden; Höhe prüft build.
function loadSunObs(lat, lon){
  const from = new Date(Date.now() - 4*86400e3).toISOString().slice(0,13) + ':00', to = new Date().toISOString().slice(0,16);
  return getJSON(`https://api.brightsky.dev/weather?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&max_dist=25000&date=${from}&last_date=${to}&tz=Etc/UTC`, 8000)
    .then(j => {
      if(!j || !j.weather || !j.sources) return null;
      const src = {}; j.sources.forEach(x => src[x.id] = x);
      const w = j.weather.filter(x => x.sunshine != null && src[bsSource(x, 'sunshine')]).map(x => { const s = src[bsSource(x, 'sunshine')]; return [x.timestamp.slice(0,19) + 'Z', x.sunshine, s.height, s.station_name]; });
      return w.length ? w : null;
    }).catch(() => null);
}
// Aktuelle 10-Minuten-Werte der zwei nächsten MeteoSchweiz-Stationen (max. 20 km; die Höhe prüft build); Datei „t_now“, Zeitstempel in UTC
async function loadChNow(lat, lon){
  const near = (await ownIndex('ch')).map(s => ({...s, d: km(lat, lon, s.lat, s.lon)})).filter(s => s.d <= 20).sort((a,b) => a.d - b.d).slice(0, 2);
  const one = async st => {
    const id = st.id.toLowerCase();
    const r = await fetch(`https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/${id}/ogd-smn_${id}_t_now.csv`, {signal: AbortSignal.timeout(6000)});
    if(!r.ok) return null;
    const L = (await r.text()).trim().split(/\r?\n/), H = L[0].split(';'), iT = H.indexOf('tre200s0'), iZ = H.indexOf('reference_timestamp');
    for(let k = L.length - 1; k > 0; k--){
      const v = L[k].split(';'); if(v[iT] === '' || v[iT] == null) continue;
      const m = v[iZ].match(/(\d+)\.(\d+)\.(\d+) (\d+):(\d+)/); if(!m) return null;
      return {t: +v[iT], time: new Date(Date.UTC(+m[3], +m[2]-1, +m[1], +m[4], +m[5])).toISOString(), lat: st.lat, lon: st.lon, h: st.elevation, name: st.name};
    }
    return null;
  };
  return (await Promise.all(near.map(st => one(st).catch(() => null)))).filter(Boolean);
}
// MOSMIX: nächstgelegene DWD-Vorhersagestation (max. 30 km, höchstens 150 m Höhenunterschied)
async function loadMOS(lat, lon, elev){
  const mk = `wxm:${lat.toFixed(2)},${lon.toFixed(2)}`, c = store.get(mk);
  if(c && Date.now() - c.t < 30*60e3) return c.d;
  let failed = false;                                // Abfrage gescheitert ≠ „hier gibt es keine Station“
  const src = await getJSON(`https://api.brightsky.dev/sources?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&max_dist=30000`, 8000).catch(() => { failed = true; return null; });
  const cand = src ? (src.sources || []).filter(s => s.observation_type === 'forecast' && !(Date.parse(s.last_record) < Date.now()) && s.distance <= 30000 && (elev == null || s.height == null || Math.abs(s.height - elev) <= 150))
                        .sort((a,b) => a.distance - b.distance).slice(0, 3) : [];
  let d = null;
  // manche Einträge liefern keine aktuellen Daten: nächste Station versuchen
  const from = new Date().toISOString().slice(0,10), to = new Date(Date.now() + 11*864e5).toISOString().slice(0,10);
  for(const pick of cand){
    const w = await getJSON(`https://api.brightsky.dev/weather?source_id=${pick.id}&date=${from}&last_date=${to}&tz=Etc/UTC`, 12000).catch(e => { if(e.status !== 404) failed = true; return null; });
    const rows = w && (w.weather || []).filter(x => x.temperature != null);
    if(!rows || rows.length < 48) continue;
    d = {src: {name: pick.station_name, dist: pick.distance/1000, h: pick.height}, w: rows.map(x => [x.timestamp, x.temperature, x.precipitation, x.cloud_cover, x.wind_speed, x.wind_gust_speed, x.wind_direction, x.pressure_msl, x.sunshine, x.dew_point])};
    break;
  }
  // Gemerkt wird „nichts gefunden“ nur, wenn es hier wirklich keine Station gibt – sonst fehlte MOSMIX (und die 9. Vorhersage) 30 Minuten lang
  if(!d && (failed || cand.length)) throw new Error('MOSMIX nicht erreichbar');
  try{ store.set(mk, {t: Date.now(), d}); }catch(e){}
  return d;
}
// Abfrage bei einem Ausfall mehrmals wiederholen (nach 10 s, 40 s, 2 und 5 Min.), solange still() gilt; null, wenn alle scheitern
async function keepTrying(get, still){
  for(const wait of [10e3, 40e3, 120e3, 300e3, 0]){
    try{ return await get(); }catch(e){ if(!wait) return null; }
    await new Promise(r => setTimeout(r, wait));
    if(!still()) return null;
  }
}
// Gespeicherte MOSMIX- und Ensemble-Werte bis zu diesem Alter gleich zeigen, während die neuen laden
// (beide reichen 10 Tage voraus) – sonst fehlte solange eine Vorhersage („Aus 8 …“)
const KEEP_OLD = 12*3600e3;
async function loadAll2(lat, lon, force){
  const key = `wx:${lat.toFixed(2)},${lon.toFixed(2)}`, skey = `wxs:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const c = store.get(key);
  let S = store.get(skey);
  // Ensemble im Hintergrund holen (first: schon laufende Abfrage) und im Zwischenspeicher ergänzen
  const here = () => !!state.place && state.place.lat === lat && state.place.lon === lon;
  const ensNew = first => keepTrying(() => { const p = first || getJSON(urls(lat, lon).ens, 30000); first = null; return p; }, here).then(v => {
    if(!v) return null;
    const c2 = store.get(key); if(c2 && c2.d && (!c2.d.ens || c2.d.ensOld)){ c2.d.ens = v; c2.d.ensOld = 0; c2.d.errs = []; store.set(key, c2); }
    return v; });
  const statsOld = S => !S || !S.v || S.v < STATS_VER;   // gespeicherte Prüfung aus älterer Rechnung (Stände ab STATS_VER sind gleichwertig)
  const statsDue = statsOld(S) || Date.now()-S.t > STATS_MIN*60e3;
  if(!force && !statsDue && c && Date.now()-c.t < CACHE_MIN*60e3){
    state.dataTime = c.t;
    return {...c.d, stats:S, ensLate: c.d.ens && !c.d.ensOld ? null : ensNew(null)}; }
  if(DEMO){ state.dataTime = Date.now(); return makeDemo(); }
  const u = urls(lat, lon);
  // Die Ensemble-Abfrage (Spannen, Regenwahrscheinlichkeit) ist manchmal sehr langsam (gemessen bis 15 s).
  // Die Seite wartet darauf höchstens 2,5 s länger als auf die Vorhersage und zeichnet nach, sobald sie da ist.
  const ensP = getJSON(u.ens, 30000);
  ensP.catch(() => {});   // Fehler werden unten ausgewertet; so gilt eine frühe Absage nicht als unbehandelt
  const [fc] = await Promise.allSettled([getJSONRetry(u.fc, 12000, 20000)]);
  const ensQ = ensP.then(v => ({status:'fulfilled', value:v}), e => ({status:'rejected', reason:e}));
  const ens = await Promise.race([ensQ, new Promise(r => setTimeout(() => r(null), 2500))]) || {status:'late'};
  if(fc.status!=='fulfilled'){
    // Offline oder Server-Fehler: letzten Stand zeigen, falls vorhanden
    if(c){ state.dataTime = c.t; state.stale = true; return {...c.d, stats:S}; }
    throw fc.reason;
  }
  state.dataTime = Date.now(); state.stale = false;
  // Ensemble verspätet oder gescheitert: solange die letzten gespeicherten Läufe zeigen (ensOld = deren Zeitpunkt), die neuen nachreichen
  const ok = ens.status === 'fulfilled', oldT = c && c.d.ens ? c.d.ensOld || c.t : 0, old = !ok && Date.now() - oldT < KEEP_OLD ? c.d.ens : null;
  const d = {fc: fc.value, ens: ok ? ens.value : old, ensOld: old ? oldT : 0,
             errs: old ? [] : [ens].filter(x=>x.status==='rejected').map(x=>String(x.reason&&x.reason.message||x.reason))};
  let statsP = null;
  if(statsDue){
    // läuft im Hintergrund; die Seite erscheint sofort und wird danach mit den Prüfdaten neu gezeichnet
    // Scheitert die Rechnung (z. B. Archiv-Abfrage hängt), nach 20 s ein zweiter Versuch – sonst fehlte bis zum nächsten Laden die Ortskorrektur
    const run = () => computeAllStats(lat, lon, fc.value.utc_offset_seconds, fc.value.timezone);
    statsP = run().catch(e => { if(e && e.status && e.status < 500) throw e; return new Promise(r => setTimeout(r, 20000)).then(run); })
      .then(N => { N.t = N.obsErr ? Date.now() - (STATS_MIN - 10)*60e3 : Date.now(); N.v = STATS_VER; store.set(skey, N); return N; })   // ohne Messwerte wegen Fehler: nach 10 Min. neu
      .catch(() => null);
    if(S && statsOld(S)) S = null;
  }
  try{
    Object.keys(localStorage).filter(k => /^wx[sm]?:\d/.test(k) && k.split(':')[1] !== key.split(':')[1])
      .map(k => ({k, t:(store.get(k)||{}).t||0})).sort((a,b)=>b.t-a.t).slice(3).forEach(x => localStorage.removeItem(x.k));   // Speicher schonen (iPhone: ca. 5 MB)
  }catch(e){}
  store.set(key, {t:Date.now(), d});
  return {...d, stats:S, statsP, ensLate: ok ? null : ensNew(ensP)};
}

/* ============ Messwerte: Innenstadt (LMU) oder nächste DWD-Station ============ */
async function loadObs(lat, lon, elev){
  const dL = km(lat, lon, LMU.lat, LMU.lon);
  if(dL <= LMU.radiusKm){
    const j = await getJSON('data/lmu.json?v=' + Math.floor(Date.now()/9e5));
    const s = Date.parse(j.start + ':00Z'), obs = new Map();
    j.t.forEach((v,i) => obs.set(new Date(s + i*3600e3).toISOString().slice(0,13), {t:v, p:j.p[i]}));
    return {name:'LMU-Stadtstation Theresienstraße', by:'Meteorologisches Institut der LMU', dist:dL, elev:j.station.elevation, obs};
  }
  // Nordamerika: nur selbst gesammelte Flughafen-Messwerte (Bright Sky hat dort keine Stationen)
  if(lon < -50 && lat > 15) return loadOwnObs(lat, lon, elev, OWN_OBS.filter(d => d.dir === 'metar'));
  // Stadtstationen mit Vorrang im Umkreis (Eintrag `prefer: <km>` in OWN_OBS; derzeit keine)
  for(const d of OWN_OBS.filter(d => d.prefer)){
    const ix = await ownIndex(d.dir);
    if(ix.some(s => km(lat, lon, s.lat, s.lon) <= d.prefer)){ const o = await loadOwnObs(lat, lon, elev, [d]); if(o && o.dist <= d.prefer) return o; }
  }
  // Schweiz: MeteoSchweiz-Stationen haben Vorrang (Bright Sky hat dort keine Messreihen)
  if(inCH(lat, lon)){ const o = await loadOwnObs(lat, lon, elev); if(o) return o; }
  // Österreich: nächste Station der GeoSphere Austria; liegt sie höchstens 5 km entfernt, sofort nehmen, sonst gewinnt weiter unten die nähere (DWD oder GeoSphere)
  const atObs = inAT(lat, lon) ? await loadOwnObs(lat, lon, elev, OWN_OBS.filter(d => d.dir === 'at')) : null;
  if(atObs && atObs.dist <= 5) return atObs;
  const from = new Date(Date.now() - PAST_DAYS*864e5).toISOString().slice(0,10);
  const to = new Date().toISOString().slice(0,13) + ':00';
  const bsUrl = `https://api.brightsky.dev/weather?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&date=${from}&last_date=${to}&tz=Etc/UTC`;
  // Stationen der Umgebung (für Ersatz- und Höhenwahl weiter unten) gleich mit anfragen, damit es nicht länger dauert
  const nearP = getJSON(`https://api.brightsky.dev/sources?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&max_dist=30000`, 8000).catch(() => null);
  const j = await getJSON(bsUrl, 30000).catch(() => getJSON(bsUrl, 45000));   // einmal neu versuchen (Mobilfunk, Bright Sky kurz überlastet)
  const src = (j.sources||[]).filter(s => s.observation_type !== 'forecast');
  // Station: höchstens 25 km entfernt und höchstens 150 m Höhenunterschied
  // nächste Station, für die auch wirklich Messreihen geliefert werden (manche Stationen haben nur aktuelle Werte, z. B. Köln-Stammheim)
  const cands = src.filter(s => s.distance <= 25000 && (elev==null || s.height==null || Math.abs(s.height - elev) <= 150)).sort((a,b) => a.distance - b.distance);
  const sameSt = (a, b) => (a.dwd_station_id && a.dwd_station_id === b.dwd_station_id) || (a.wmo_station_id && a.wmo_station_id === b.wmo_station_id) || a.id === b.id;
  // Von Bright Sky aufgefüllte Werte nur, wenn auch die Ersatzstation höchstens 150 m Höhenunterschied hat (sonst z. B. Zugspitze für Garmisch
  // oder Großer Arber für Schöllnach), Temperaturen außerdem nur aus höchstens 30 km Entfernung (sonst z. B. Garmisch für Lenggries)
  const okH = s => elev==null || s.height==null || Math.abs(s.height - elev) <= 150;
  const byId = new Map(src.map(s => [s.id, s])), okIds = new Set(src.filter(okH).map(s => s.id));
  const okVal = (w, f) => w[f] != null && okIds.has(bsSource(w, f)) ? w[f] : null;
  const tOk = w => okVal(w, 'temperature') != null && byId.get(bsSource(w, 'temperature')).distance <= 30000;
  const entry = w => ({t:w.temperature, p:okVal(w, 'precipitation'), w:okVal(w, 'wind_speed'), g:okVal(w, 'wind_gust_speed')});
  let pick = null, obs = null, rain = null, all = src;
  for(const c of cands){
    const ids = new Set(src.filter(s => sameSt(c, s)).map(s => s.id)), o = new Map(), cnt = new Map(), r = new Map();
    for(const w of j.weather || []){ if(!ids.has(w.source_id)) continue;
      const k = w.timestamp.slice(0,13), p = okVal(w, 'precipitation'); if(p != null) r.set(k, p);
      if(!tOk(w)) continue;
      o.set(k, entry(w)); const id = bsSource(w, 'temperature'); cnt.set(id, (cnt.get(id) || 0) + 1); }
    if(!rain && r.size >= 24*10) rain = r;
    // genannt wird die Station, von der die Temperaturen wirklich stammen (manche Stationen messen nur Niederschlag, z. B. Dormagen-Zons)
    if(o.size >= 24*10){ pick = byId.get([...cnt].sort((a,b) => b[1] - a[1])[0][0]); obs = o; break; }
  }
  if(atObs && (!pick || atObs.dist < pick.distance/1000)) return atObs;
  // eine Station direkt abfragen: nur ihre eigenen Messwerte (ohne von Bright Sky aufgefüllte), mindestens 10 Tage Temperatur
  // Stationen ohne eigenes Thermometer (nur Niederschlag) merkt sich das Gerät 14 Tage, damit sie nicht bei jeder Prüfung neu geladen werden
  const noT = (() => { try{ const m = store.get('wx:notemp') || {}; for(const k in m) if(Date.now() - m[k] > 14*864e5) delete m[k]; return m; }catch(e){ return {}; } })();
  const loadSt = async s0 => {
    if(noT[s0.dwd_station_id]) return null;
    const w = await getJSON(`https://api.brightsky.dev/weather?dwd_station_id=${s0.dwd_station_id}&date=${from}&last_date=${to}&tz=Etc/UTC`, 15000).catch(() => null);
    if(!w) return null;   // Netzfehler: nicht merken
    const own = new Set((w.sources || []).filter(s => s.observation_type !== 'forecast' && sameSt(s0, s)).map(s => s.id)), o = new Map();
    const own1 = (x, f) => x[f] != null && own.has(bsSource(x, f)) ? x[f] : null;
    for(const x of w.weather || []) if(own1(x, 'temperature') != null) o.set(x.timestamp.slice(0,13), {t:x.temperature, p:own1(x, 'precipitation'), w:own1(x, 'wind_speed'), g:own1(x, 'wind_gust_speed')});
    if(o.size >= 24*10) return o;
    if(o.size < 24){ noT[s0.dwd_station_id] = Date.now(); try{ store.set('wx:notemp', noT); }catch(e){} }   // misst gar keine Temperatur
    return null;
  };
  const near = await nearP, nearSrc = (near && near.sources) || [];
  const hist = f => { const seen = new Set(); return nearSrc.filter(s => s.observation_type === 'historical' && s.dwd_station_id && okH(s) && String(s.last_record) >= from && f(s))
    .filter(s => !seen.has(s.dwd_station_id) && seen.add(s.dwd_station_id)); };
  if(!pick){
    // Die Stationen der Umgebung messen selbst keine Temperatur: nächste passende Station mit eigenem Thermometer (max. 30 km) direkt abfragen.
    // Der Niederschlag kommt weiter von der näheren Station, falls sie ihn misst.
    const alt = hist(() => true).sort((a,b) => a.distance - b.distance).slice(0, 8);
    for(let i=0; i<alt.length && !pick; i+=4){   // je 4 gleichzeitig, die nächste brauchbare gewinnt
      const res = await Promise.all(alt.slice(i, i+4).map(loadSt));
      for(let k=0; k<res.length && !pick; k++) if(res[k]){ pick = alt[i+k]; obs = res[k]; all = [...src, ...nearSrc]; }
    }
    if(pick && rain) for(const [k, o] of obs) if(rain.has(k)) o.p = rain.get(k);
  }
  // Station nach Entfernung UND Höhe (28.12.2026, von Christian freigegeben): 100 m Höhenunterschied zählen wie 20 km Entfernung.
  // Anlass Hilden: Die nächste Station (Dormagen-Zons) misst nur Niederschlag, Bright Sky füllte die Temperatur mit Wuppertal-Buchenhofen auf
  // (13 km, 88 m höher, im Tal; 13.–27.12. im Mittel 0,6 ° kälter als Düsseldorf). Düsseldorf liegt 19 km entfernt, aber nur 9 m höher.
  // Eine andere Station ersetzt die gefundene nur, wenn sie um mehr als 2 Punkte besser ist (kein Hin und Her bei fast gleichen Stationen).
  // Höchstens 25 km wie sonst; der Niederschlag kommt weiter von der nächsten Station, die ihn misst.
  if(pick && elev != null && pick.height != null){
    const score = s => s.distance/1000 + Math.abs(s.height - elev)/5, sP = score(pick);
    // viele nahe Stationen messen nur Niederschlag (Dormagen-Zons, Neuss): bis zu 8 Kandidaten, je 4 gleichzeitig
    const alt = hist(s => s.height != null && s.distance <= 25000 && !sameSt(pick, s) && score(s) < sP - 2).sort((a,b) => score(a) - score(b)).slice(0, 8);
    for(let i = 0; i < alt.length; i += 4){
      const res = await Promise.all(alt.slice(i, i+4).map(loadSt)), k = res.findIndex(Boolean);
      if(k >= 0){ pick = alt[i+k]; obs = res[k]; all = [...src, ...nearSrc]; if(rain) for(const [h, o] of obs) if(rain.has(h)) o.p = rain.get(h); break; }
    }
  }
  // keine passende DWD-/SYNOP-Station (z. B. Zürich): selbst gesammelte Flughafen-Messwerte, falls es dort welche gibt
  if(!pick) return loadOwnObs(lat, lon, elev);
  const named = all.find(s => sameSt(pick, s) && s.observation_type === 'historical') || pick;   // ausgeschriebener Name statt Kürzel
  const dwdId = (all.find(s => sameSt(pick, s) && s.dwd_station_id) || {}).dwd_station_id;
  const uhi = await uhiCorrect(lat, lon, dwdId, obs);
  return {name: named.station_name, by:'Deutscher Wetterdienst', dist: pick.distance/1000, elev: pick.height, obs, uhi, dwd: dwdId || null};
}
// Stadtwärme: Liegt der Ort außerhalb der Stadt, die Station aber im Stadtgebiet, ist die Station vor allem nachts wärmer
// als der Ort. Die Messwerte werden dann um die Stadtwärme dieser Station verringert (je Monat und Uhrzeit, ermittelt mit
// tools/uhi.py aus gut einem Jahr Stundenwerten gegenüber den 5 nächsten ländlichen Stationen; nur Stationen mit
// nachts ≥ 0,5 °C Stadtwärme). Liegt der Ort selbst in der Stadt, bleibt alles unverändert.
// Umgekehrt (Abschnitt „add“, 29.12.2026, von Christian beauftragt): Ort in der Stadt, Station am Flughafen draußen. Dann werden die
// Messwerte um die Stadtwärme angehoben – voll bis r0 km vom Stadtmittelpunkt, bis r km abnehmend. Bisher nur Köln (Flughafen Köln/Bonn,
// 16 km): Die Stadtstation Köln-Stammheim misst seit 09/2024 keine Temperatur mehr, war 2015–2024 aber im Schnitt 0,8° wärmer
// (nachts 1,1°, tags 0,4°; jedes Jahr 0,7–0,9°). Rückrechnung Köln Feb.–Aug. 2024 (archivierte Vorhersagen ICON, Météo-France, GFS,
// Zuschlag nur aus 2015–2023, Fehler gegen Stammheim): Tag 1 1,06° → 0,87° (−18 %), Tag 3 1,35° → 1,20° (−11 %), Tag 5 1,72° → 1,59° (−7 %);
// mit echter Stadtstation wäre es 0,85 / 1,18 / 1,59. Gegenprobe gleiche Rechnung Berlin (Tempelhof/Potsdam) −13/−7/−4 %, München (Stadt/Flughafen)
// −19/−13/−7 %. Andere Städte: entweder eigene Stadtstation (Berlin, München, Frankfurt …) oder keine bzw. nur bis 2012–2015 gemessene
// Stadtstation (Düsseldorf, Hannover, Leipzig, Nürnberg, Bonn; Kassel, Halle, Ulm) – dort nicht nachprüfbar, Frankfurt zeigt, dass sich
// der Unterschied ändern kann (Westend–Flughafen 2015–2023 0,5°, seit 2024 nur 0,1–0,4°). Dresden: Unterschied nur 0,05°.
const BER_FMT = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Berlin', month:'numeric', hour:'numeric', hourCycle:'h23'});
const uhiAt = (adj, date) => { const p = {}; BER_FMT.formatToParts(date).forEach(x => { p[x.type] = x.value; }); const r = adj && adj[+p.month - 1]; return r && r[+p.hour] != null ? r[+p.hour] : null; };
async function uhiCorrect(lat, lon, dwdId, obs){
  if(!dwdId || !obs) return null;
  let U = null;
  try{ U = await getJSON('data/uhi.json?v=' + BUILD, 8000); }catch(e){ return null; }
  let u = U && U.dwd && U.dwd[dwdId], f = -1;
  if(u && km(lat, lon, u.lat, u.lon) <= u.r) u = null;
  if(!u){
    const a = U && U.add && U.add[dwdId], d = a ? km(lat, lon, a.lat, a.lon) : Infinity;
    if(!a || d >= a.r) return null;
    u = a; f = d <= a.r0 ? 1 : (a.r - d) / (a.r - a.r0);
  }
  const adj = u.off.map(row => row.map(v => v == null ? null : f * v));
  for(const [k, o] of obs){
    if(o.t == null) continue;
    const a = uhiAt(adj, new Date(k + ':00:00Z'));
    if(a != null) o.t = Math.round((o.t + a) * 10) / 10;
  }
  const keep = adj.map(row => row.map(v => v == null ? null : Math.round(v * 100) / 100));   // für den aktuellen Messwert im Kopf
  return f < 0 ? {city: u.city, night: u.night, day: u.day, adj: keep}
    : {city: u.city, add: true, share: Math.round(f * 100), mean: u.mean, night: u.night, ref: u.ref, years: u.years, adj: keep};
}
// Selbst gesammelte Messreihen (gleiche Regeln wie bei DWD-Stationen: ≤ 25 km, ≤ 150 m Höhenunterschied, ≥ 10 Tage):
// MeteoSchweiz-Stationen (tools/update-ch.js) und Flughafen-Messwerte (METAR, tools/update-metar.js). Nächste Station gewinnt.
// Hamburg: Vorrang der Uni-Stadtstation Uhlenhorst am 27.12.2026 entfernt – Rückrechnung 14 Tage brachte ≤ 0,05° (Vorlauf 1–5),
// die Station misst im Mittel nur 0,2° wärmer als Fuhlsbüttel, und die Uni-Diagramme fielen zweimal tagelang aus (04.–09.12., ab 23.12.).
const OWN_OBS = [{dir:'hh', by:'Meteorologisches Institut der Universität Hamburg'}, {dir:'ch', by:'MeteoSchweiz'}, {dir:'pt', by:'IPMA (Portugal)'}, {dir:'at', by:'GeoSphere Austria', base: AT_DATA, near: inAT}, {dir:'metar', by:'Flughafen-Wetterstation (METAR)'}];
const inCH = (lat, lon) => lat > 45.8 && lat < 47.85 && lon > 5.9 && lon < 10.55;
const ownUrl = (dir, f) => ((OWN_OBS.find(d => d.dir === dir) || {}).base || `data/${dir}/`) + f + '?v=' + Math.floor(Date.now()/9e5);
async function ownIndex(dir){
  try{ return (await getJSON(ownUrl(dir, 'index.json'), 8000)).stations.map(s => ({...s, dir})); }catch(e){ return []; }
}
async function loadOwnObs(lat, lon, elev, dirs = OWN_OBS){
  const all = (await Promise.all(dirs.filter(d => !d.near || d.near(lat, lon)).map(d => ownIndex(d.dir)))).flat();
  const near = all.map(s => ({...s, d: km(lat, lon, s.lat, s.lon)}))
    .filter(s => s.d <= 25 && (elev == null || s.elevation == null || Math.abs(s.elevation - elev) <= 150)).sort((a,b) => a.d - b.d);
  for(const n of near.slice(0, 2)){
    try{
      const j = await getJSON(ownUrl(n.dir, n.id + '.json'), 10000);
      const s = Date.parse(j.start + ':00Z'), obs = new Map();
      j.t.forEach((t,i) => { if(t != null) obs.set(new Date(s + i*3600e3).toISOString().slice(0,13), {t, p:j.p[i], w:j.w ? j.w[i] : null, g:j.g ? j.g[i] : null}); });
      if(obs.size >= 24*10) return {name: j.station.name, by: dirs.find(d => d.dir === n.dir).by, dist: n.d, elev: j.station.elevation, obs, id: n.id};
    }catch(e){}
  }
  return null;
}

/* ============ Fehler je Modell: systematische Abweichung + Treffsicherheit ============ */
// Systematische Abweichung (z. B. „in der Stadt nachts 1,5° zu kalt“) getrennt nach Tageszeit (6 Blöcke à 4 h).
const BINS = 6, binOf = h => Math.floor(h/4);
// Wetterlage: klar und windstill (Wolken < 30 %, Wind < 10 km/h im Modellmittel). Dann irren die Modelle anders
// (Kaltluft, Nebel, Inversion) – eigene Korrektur. Rückrechnung 23 Orte × 274 Tage: stündlicher Fehler 1,035° → 1,003°,
// in klaren, ruhigen Stunden 1,17° → 1,06°; besser in allen Jahreszeiten und an 20 von 23 Orten.
const calmOf = (cl, ws) => { const c = cl.filter(v => v != null), w = ws.filter(v => v != null);
  return c.length >= 3 && w.length >= 3 && mean(c) < 30 && mean(w) < 10 ? 1 : 0; };
const biasOf = (w, h, calm) => !w || !w.bias ? 0 : w.bias2 ? w.bias2[calm ? 1 : 0][binOf(h)] : w.bias[binOf(h)];
function prepPrev(prev, obsInfo, loc){
  const H = prev.hourly, time = H.time, per = splitByModel(H, MODELS.map(m=>m.id));
  const n = time.length, obsT = new Array(n).fill(null), obsP = new Array(n).fill(null);
  if(obsInfo){
    time.forEach((t,i) => { const o = obsInfo.obs.get(t.slice(0,13)); if(o){ obsT[i] = o.t; obsP[i] = o.p; } });
  } else { // ohne Station: Median der jüngsten Modellläufe als Ersatz-Referenz
    for(let i=0;i<n;i++){ obsT[i] = median(MODELS.map(m => per[m.id]?.temperature_2m?.[i])); obsP[i] = median(MODELS.map(m => per[m.id]?.precipitation?.[i])); }
  }
  const lt = time.map(t => loc(Date.parse(t+':00Z')));                           // Ortszeit inkl. Sommer-/Winterzeit
  const lh = lt.map(x => +x.slice(11,13));                                        // Ortszeit-Stunde
  const lday = lt.map(x => x.slice(0,10));
  const nowKey = new Date().toISOString().slice(0,13);
  const past = time.map(t => t.slice(0,13) < nowKey);
  const obsW = new Array(n).fill(null), obsG = new Array(n).fill(null);
  if(obsInfo) time.forEach((t,i) => { const o = obsInfo.obs.get(t.slice(0,13)); if(o){ obsW[i] = o.w ?? null; obsG[i] = o.g ?? null; } });
  const calm = time.map((t,i) => calmOf(MODELS.map(m => per[m.id]?.cloud_cover_previous_day1?.[i]), MODELS.map(m => per[m.id]?.wind_speed_10m_previous_day1?.[i])));
  return {time, per, obsT, obsP, obsW, obsG, calm, lh, lday, past, n};
}
function statsWindow(D, i0, i1, withBias, only){
  const S = {};
  for(const m of MODELS){
    const P = D.per[m.id]; if(!P) continue;
    S[m.id] = {};
    for(const b of BUCKETS){
      if(only && !only.includes(b.k)) continue;
      const F = P[`temperature_2m_previous_day${b.off}`], R = P[`precipitation_previous_day${b.off}`];
      if(!F) continue;
      const sum = new Array(BINS).fill(0), cnt = new Array(BINS).fill(0); let absRaw = 0, n = 0;
      for(let i=i0;i<i1;i++){ if(!D.past[i] || F[i]==null || D.obsT[i]==null) continue;
        const e = F[i] - D.obsT[i], k = binOf(D.lh[i]); sum[k] += e; cnt[k]++; absRaw += Math.abs(e); n++; }
      if(n < 72) continue;
      const bias = withBias ? sum.map((s,k) => s/(cnt[k]+12)) : new Array(BINS).fill(0);   // gedämpft gegen Ausreißer
      // je Wetterlage, gedämpft zur allgemeinen Korrektur hin
      let bias2 = null;
      if(withBias && D.calm){ const s2 = [new Array(BINS).fill(0), new Array(BINS).fill(0)], c2 = [new Array(BINS).fill(0), new Array(BINS).fill(0)];
        for(let i=i0;i<i1;i++){ if(!D.past[i] || F[i]==null || D.obsT[i]==null) continue; const g = D.calm[i], k = binOf(D.lh[i]); s2[g][k] += F[i] - D.obsT[i]; c2[g][k]++; }
        // Dämpfung 12 → 6 Stunden (01.01.2027): Rückrechnung 34 Orte (23 Standardorte + 11 in Österreich/Schweiz), 60 Prüftage, gelernt nur bis zur Ausgabe:
        // Fehler Tag 1 1,0760° → 1,0741° (besser an 20, schlechter an 12 Orten), Tag 3 1,2957° → 1,2935° (20/10), Tag 5 1,5738° → 1,5703° (21/11);
        // gleiches Bild in den letzten 30 Tagen allein. Geprüft, nicht übernommen: 3 (Tag 5 besser, aber mehr Orte schlechter), Schwelle für „klar und
        // windstill“ 20–50 % Wolken / 10–20 km/h (keine Variante an der Mehrheit besser), ruhige Stunden aus 10–30 Tagen mehr Vorgeschichte (Tag 1
        // an 19–20 Orten schlechter), jüngere Tage stärker gewichtet (Halbwertszeit 5–20 Tage: hilft Lermoos, an 22–31 Orten schlechter).
        bias2 = [0, 1].map(g => bias.map((b,k) => (s2[g][k] + 6*b)/(c2[g][k] + 6))); }
      const bw = {bias, bias2};
      let absC = 0;
      for(let i=i0;i<i1;i++){ if(!D.past[i] || F[i]==null || D.obsT[i]==null) continue; absC += Math.abs(F[i] - biasOf(bw, D.lh[i], D.calm[i]) - D.obsT[i]); }
      // Niederschlag: Tagessummen 8–20 Uhr
      const days = {};
      if(R) for(let i=i0;i<i1;i++){ const h = D.lh[i]; if(!D.past[i] || h<=WIN_START || h>WIN_END || R[i]==null || D.obsP[i]==null) continue;
        const d = (days[D.lday[i]] ||= {f:0, o:0, n:0}); d.f += R[i]; d.o += D.obsP[i]; d.n++; }
      const dd = Object.values(days).filter(d => d.n >= 10);
      S[m.id][b.k] = {bias, bias2, maeRaw: absRaw/n, maeT: absC/n, maeP: dd.length >= 5 ? dd.reduce((s,d)=>s+Math.abs(d.f-d.o),0)/dd.length : null, n};
    }
  }
  return S;
}
// ===== Optimale Mischung: welche Kombination der Modelle hätte die Messungen der letzten 30 Tage am besten getroffen? =====
// Getrennt für Tag (9–18 Uhr) und Nacht, weil Modelle nachts (Kaltluft, Nebel) ganz anders abschneiden als tagsüber.
// Rückrechnung an 9 Stationen über 60 Tage: Fehler 0,98° → 0,93° gegenüber den bisherigen Gewichten (Tage 1–4).
const isDayH = h => h >= 9 && h <= 18;
// WeatherNext hat keine Archivdaten bei Open-Meteo: fester Anteil. Nachprüfung mit dem eigenen Archiv (Ensemble-Median Hoch/Tief,
// 22.11.–20.12.2026, 23 Orte, 574 Tage, Vorlauf 1 Tag, ohne Korrektur): Fehler Höchstwert 1,22° (zweitbester nach DWD ICON 1,16°,
// Mittel der 7 übrigen 1,30°), Tiefstwert 1,26° (bester; Mittel 1,29°) → etwas mehr als ein durchschnittlicher Anteil: 12 % → 15 %.
const WN_SHARE = 0.15;
const STACK_A = 0.75;             // 75 % optimale Mischung, 25 % bisherige Gewichte: robuster (Rückrechnung inkl. LMU-Station)
// Ab Tag 6 gibt es keine Prüfdaten. Dann zählt, wer in Deutschland langfristig am besten abschneidet:
// ECMWF AIFS (eigene Rückrechnung 1–5 Tage: bestes Modell, Vorsprung wächst mit dem Vorlauf; ECMWF: 5–15 % geringere Fehler als IFS),
// dazu Ensemble-Mittel (WeatherNext 2) und ECMWF IFS.
const LONG_W = {ecmwf_aifs025_single:0.38, google_weathernext2_ensemble:0.22, ecmwf_ifs:0.15, dwd_icon_seamless:0.08,
                ukmo_seamless:0.06, ncep_aigfs025:0.06, ncep_gfs_seamless:0.05, meteofrance_seamless:0.03};
// Ab Tag 4: halb örtlich gemessene Gewichte (Tag 4–5), halb Langfrist-Gewichte. Rückrechnung 23 Orte, Vorlauf 4–7 Tage:
// besser als rein örtlich an 18–20 von 23 Orten und besser als rein langfristig (Fehler Tag 6: 1,523° örtlich, 1,518° langfristig, 1,507° halb/halb).
// WeatherNext und MOSMIX behalten ihren festen Anteil.
function longMix(W){
  const ms = MODELS.filter(m => W.d4[m.id]);
  const lt = ms.reduce((a,m) => a + (LONG_W[m.id] ?? 0.03), 0);
  const loc = [0, 1].map(dn => { const v = ms.map(m => W.d4[m.id].tw ? W.d4[m.id].tw[dn] : W.d4[m.id].t), t = v.reduce((a,c)=>a+c,0) || 1; return v.map(x => x/t); });
  for(const k of ['d4', 'd6']){
    const rest = 1 - WN_SHARE - MOS_SHARE[k];
    ms.forEach((m, j) => { const lg = (LONG_W[m.id] ?? 0.03)/lt; if(W[k][m.id]) W[k][m.id].tw = [0, 1].map(dn => rest*(0.5*loc[dn][j] + 0.5*lg)); });
    if(W[k][WN.id]) W[k][WN.id].tw = [WN_SHARE, WN_SHARE];
    if(W[k][MOS.id]) W[k][MOS.id].tw = [MOS_SHARE[k], MOS_SHARE[k]];
  }
}
function nnls(A, b, k){                 // nichtnegative kleinste Quadrate über die Normalgleichungen (k ≤ 8)
  const w = new Array(k).fill(1/k);
  for(let it=0; it<400; it++){
    let moved = 0;
    for(let j=0;j<k;j++){ if(A[j][j] <= 0) continue; let r = b[j]; for(let q=0;q<k;q++) r -= A[j][q]*w[q];
      const nw = Math.max(0, w[j] + r/A[j][j]); moved += Math.abs(nw - w[j]); w[j] = nw; }
    if(moved < 1e-7) break;
  }
  return w;
}
// Schreibt für die Vorlaufklassen 'keys' die Gewichte tw = [Nacht, Tag] in W (Basis: Korrektur aus S, Fenster i0..i1)
function stackInto(W, D, S, i0, i1, keys){
  for(const b of BUCKETS){
    if(!keys.includes(b.k)) continue;
    const key = `temperature_2m_previous_day${b.off}`;
    // nur Modelle mit lückenarmen Daten im Fenster (sonst bleiben zu wenige gemeinsame Stunden)
    const cov = m => { const F = D.per[m.id][key]; let c = 0, n = 0; for(let i=i0;i<i1;i++){ if(!D.past[i] || D.obsT[i]==null) continue; n++; if(F[i]!=null) c++; } return n ? c/n : 0; };
    const ms = MODELS.filter(m => (!m.only || m.only === b.k) && S[m.id]?.[b.k] && D.per[m.id]?.[key] && cov(m) >= 0.8);
    const ws = stackW(D, key, i0, i1, ms, (m, bin) => S[m.id][b.k].bias[bin]);
    if(!ws) continue;
    const cur = ms.map(m => W[b.k][m.id].t); ws[0] = mixW(ws[0], cur); ws[1] = mixW(ws[1], cur);
    const rest = 1 - WN_SHARE - MOS_SHARE[b.k];
    for(const m of ALL_MODELS){ const e = W[b.k][m.id]; if(!e) continue;
      const j = ms.indexOf(m);
      e.tw = j >= 0 ? [ws[0][j]*rest, ws[1][j]*rest] : m.id === WN.id ? [WN_SHARE, WN_SHARE] : m.mos ? [MOS_SHARE[b.k], MOS_SHARE[b.k]] : [0, 0]; }
  }
}
// Mischungsgewichte [Nacht[], Tag[]] für die Modelle ms (Summe je 1) oder null bei zu wenig Daten
function stackW(D, key, i0, i1, ms, biasOf){
  {
    if(ms.length < 3) return null;
    const k = ms.length, parts = [0, 1].map(() => ({A: [...Array(k)].map(() => new Array(k).fill(0)), b: new Array(k).fill(0), n: 0}));
    const x = new Array(k);
    for(let i=i0;i<i1;i++){
      const o = D.obsT[i]; if(!D.past[i] || o == null) continue;
      const bin = binOf(D.lh[i]); let ok = true;
      for(let j=0;j<k;j++){ const f = D.per[ms[j].id][key][i]; if(f == null){ ok = false; break; } x[j] = f - biasOf(ms[j], bin); }
      if(!ok) continue;
      const P = parts[isDayH(D.lh[i]) ? 1 : 0]; P.n++;
      for(let j=0;j<k;j++){ P.b[j] += x[j]*o; for(let q=0;q<k;q++) P.A[j][q] += x[j]*x[q]; }
    }
    if(parts.some(P => P.n < 72)) return null;
    return parts.map(P => { const w = nnls(P.A, P.b, k), t = w.reduce((a,c)=>a+c,0); return w.map(v => t > 0 ? v/t : 1/k); });
  }
}
// optimale Mischung mit den bisherigen Gewichten (cur, beliebig skaliert) verbinden
const mixW = (st, cur) => { const t = cur.reduce((a,c)=>a+c,0) || 1; return st.map((v,j) => STACK_A*v + (1-STACK_A)*cur[j]/t); };
const wT = (w, h) => w.tw ? w.tw[isDayH(h) ? 1 : 0] : w.t;       // Temperaturgewicht zur Tageszeit
// Gewichte für die Vorhersage vom Vortag, nur mit Wissen bis s0 (für Trefferbilanz und Rückblick)
// Ortskorrektur abschwächen (a = 0…1). Nach einem Wetterumschwung kann die aus 30 Tagen gelernte Korrektur
// in die falsche Richtung ziehen; die Stärke wird deshalb je Ort danach gewählt, wie gut sie in den letzten 30 Tagen half.
// Rückrechnung 21 Orte, 18.10.–13.12.: Fehler 1 Tag 0,978 → 0,965°, 3 Tage 1,165 → 1,156°; 14-Tage-Bilanzen mit
// App > 15 % schlechter als der Durchschnitt 3,6 % → 1,4 %, schlimmster Fall 67 % → 24 % schlechter.
const ALPHAS = [0, 0.25, 0.5, 0.75, 1];
function damp(Wb, a){
  if(a >= 1 || !Wb) return Wb;
  for(const id in Wb){ const w = Wb[id]; if(!w) continue;
    if(w.bias) w.bias = w.bias.map(v => v*a);
    if(w.bias2) w.bias2 = w.bias2.map(r => r.map(v => v*a)); }
  return Wb;
}
const bestAlpha = recs => { if(recs.length < 7) return 1;
  let best = 1, be = Infinity;
  for(let k=0;k<ALPHAS.length;k++){ const e = recs.reduce((t,r) => t + r.st[k][0], 0), c = recs.reduce((t,r) => t + r.st[k][1], 0);
    if(c && e/c < be - 1e-9){ be = e/c; best = ALPHAS[k]; } }
  return best; };
// Gewichte und Ortskorrektur einer Vorlaufklasse, wie sie zum Zeitpunkt E (Index) aus den 30 Tagen davor entstanden wären
function weightsAt(D, E, hilly, k = 'd1'){
  const i0 = Math.max(0, E - WINDOW_DAYS*24), S = statsWindow(D, i0, E, true, [k]);
  const W = weightsFrom(S, hilly); stackInto(W, D, S, i0, E, [k]); if(k === 'd4') longMix(W); return W[k];
}

function weightsFrom(S, hilly){
  const W = {};
  for(const b of BUCKETS){
    W[b.k] = {};
    const mT = median(MODELS.map(m => S[m.id]?.[b.k]?.maeT)), mP = median(MODELS.map(m => S[m.id]?.[b.k]?.maeP));
    const medBias = [...Array(BINS).keys()].map(k => median(MODELS.map(m => S[m.id]?.[b.k]?.bias[k])) || 0);
    const medBias2 = MODELS.some(m => S[m.id]?.[b.k]?.bias2) ? [0, 1].map(g => [...Array(BINS).keys()].map(k => median(MODELS.map(m => S[m.id]?.[b.k]?.bias2?.[g][k])) || 0)) : null;
    for(const m of ALL_MODELS){
      if(m.only && m.only !== b.k) continue;
      // Gelände: hochaufgelöste Modelle (ICON-D2, AROME) bilden Berge/Täler in den ersten Tagen besser ab
      const prior = m.prior * (hilly && b.k !== 'd4' && b.k !== 'd6' && ['dwd_icon_seamless','meteofrance_seamless'].includes(m.id) ? 1.3 : 1);
      const s = S[m.id]?.[b.k];
      if(s && mT){
        const fT = clamp(Math.pow(mT/Math.max(s.maeT,0.15), 2), 0.35, 2.5);
        const fP = (s.maeP!=null && mP!=null) ? clamp(Math.pow(Math.max(mP,0.3)/Math.max(s.maeP,0.3), 2), 0.35, 2.5) : 1;
        W[b.k][m.id] = {t: prior*fT, p: prior*fP, src:'skill', maeT:s.maeT, maeRaw:s.maeRaw, bias:s.bias, bias2:s.bias2};
      } else {
        // ohne eigene Prüfdaten (WeatherNext): typische Abweichung der anderen Modelle übernehmen
        W[b.k][m.id] = {t: prior, p: prior, src:'prior', bias: medBias, bias2: medBias2};
      }
    }
  }
  // Ab Tag 6: feste Gewichte nach langfristiger Treffsicherheit; Ortskorrektur aus 4–5 Tagen, abgeschwächt
  for(const m of ALL_MODELS){
    if(m.mos || m.only) continue;
    const e = W.d6[m.id], b4 = W.d4[m.id] && W.d4[m.id].bias;
    W.d6[m.id] = {...e, t: LONG_W[m.id] ?? 0.03, src: e.src === 'skill' ? 'skill' : e.src, long: true,
                  bias: b4 ? b4.map(v => v*0.7) : e.bias, bias2: W.d4[m.id]?.bias2 ? W.d4[m.id].bias2.map(a => a.map(v => v*0.7)) : null};
  }
  for(const b of BUCKETS){
    const sh = MOS_SHARE[b.k], shP = MOS_SHARE_P[b.k], others = ALL_MODELS.filter(m => !m.mos);
    const st = others.reduce((a,m) => a + (W[b.k][m.id]?.t || 0), 0), sp = others.reduce((a,m) => a + (W[b.k][m.id]?.p || 0), 0);
    W[b.k][MOS.id] = {t: st*sh/(1-sh), p: sp*shP/(1-shP), src:'mos', bias: new Array(BINS).fill(0)};
  }
  return W;
}

// ===== Hoch und Tief direkt: Abweichung jedes Modells beim Tageshöchst- und -tiefstwert (8–20 Uhr) =====
// Rückrechnung 23 Orte × 60 Tage: Hälfte Tageskurve + Hälfte direkt korrigierte Modell-Extreme
// senkt den Fehler bei Hoch+Tief um ca. 4 % (1,86° → 1,78°), besser an 22 von 23 Orten (Vorlauf 1, 2 und 4 Tage).
const winExt = (A, s) => { const v = []; for(let i=s+WIN_START;i<=s+WIN_END;i++) if(A[i]!=null) v.push(A[i]); return v.length >= 10 ? [Math.min(...v), Math.max(...v)] : null; };
function extStats(D, key, end){
  const days = [];
  for(let s=Math.max(1, end - WINDOW_DAYS*24); s+WIN_END < end; s++) if(D.lh[s] === 0 && D.past[s+WIN_END]){ const o = winExt(D.obsT, s); if(o) days.push([s, o]); }
  const X = {lo:{}, hi:{}};
  for(const k of [0, 1]){
    const st = [];
    for(const m of MODELS){ const F = D.per[m.id]?.[key]; if(!F) continue;
      const e = []; for(const [s, o] of days){ const f = winExt(F, s); if(f) e.push(f[k] - o[k]); }
      if(e.length < 10) continue;
      const b = e.reduce((a,x)=>a+x,0)/(e.length+3);
      st.push([m, b, mean(e.map(x => Math.abs(x - b)))]); }
    if(st.length < 3) return null;
    const md = median(st.map(x => x[2]));
    for(const [m, b, mae] of st) X[k ? 'hi' : 'lo'][m.id] = [b, m.prior * clamp(Math.pow(md/Math.max(mae, 0.15), 2), 0.35, 2.5)];
  }
  return X;
}
// Mittel der korrigierten Modell-Extreme; ext = {id: [tief, hoch]} (Rohwerte der Modelle)
function extBlend(X, ext){
  const out = [];
  for(const [k, key] of [[0,'lo'], [1,'hi']]){ let sw = 0, sv = 0, n = 0;
    for(const id in ext){ const c = X[key][id]; if(!c || !ext[id]) continue; sw += c[1]; sv += c[1]*(ext[id][k] - c[0]); n++; }
    if(n < 3) return null; out.push(sv/sw); }
  return out;
}

async function computeAllStats(lat, lon, offSec, tz){
  const u = urls(lat, lon), offH = Math.round(offSec/3600);
  const [prev, el] = await Promise.all([getJSONRetry(u.prev, 30000), getJSONRetry(u.elev, 15000).catch(() => null)]);
  const e = el && el.elevation ? el.elevation.filter(v => v!=null) : null;
  // Höhe des Ortes; scheitert die Höhenabfrage (z. B. Open-Meteo-Limit), die Höhe aus der Vorhersage-Antwort – sonst fiele die Höhenprüfung der Station weg
  const elev = e && e.length ? e[0] : (prev && typeof prev.elevation === 'number' ? prev.elevation : null);
  const sd = e && e.length > 3 ? Math.sqrt(mean(e.map(v => (v - mean(e))**2))) : 0;
  const hilly = sd > 100;
  let station = null;
  let obsErr = false;   // Abruf gescheitert (z. B. Bright Sky langsam) ≠ „keine Station in der Nähe“ → dann bald neu versuchen
  try{ station = await loadObs(lat, lon, elev); }catch(err){ station = null; obsErr = true; }
  const D = prepPrev(prev, station, tzLocal(tz, offSec));
  // Regen-Kalibrierung: Wie viel Regen kam tatsächlich, verglichen mit dem Modell-Mittel (1 Tag Vorlauf, 8–20 Uhr)?
  const rday = {};
  if(station) for(let i=0;i<D.n;i++){ const h = D.lh[i]; if(!D.past[i] || h <= WIN_START || h > WIN_END) continue;
    const r = (rday[D.lday[i]] ||= {i0:i, o:0, on:0, f:[], fn:0}); if(D.obsP[i] != null){ r.o += D.obsP[i]; r.on++; }
    const v = MODELS.map(m => D.per[m.id]?.precipitation_previous_day1?.[i]).filter(x => x != null);
    if(v.length >= 3){ r.f.push(mean(v)); r.fn++; } }
  const rdays = Object.entries(rday).sort().map(([d,r]) => ({d, i0:r.i0, o:r.o, f:r.f.reduce((a,b)=>a+b,0), ok: r.on >= 10 && r.fn >= 10}));
  // Faktor aus den Tagen vor Index i0 (max. 30 Tage), gedämpft und begrenzt
  const rainK = before => { const h = rdays.filter(x => x.ok && x.i0 < before).slice(-WINDOW_DAYS);
    if(h.length < 10) return 1; const so = h.reduce((a,x)=>a+x.o,0), sf = h.reduce((a,x)=>a+x.f,0); return clamp((so+2)/(sf+2), 0.4, 1.5); };
  const kNow = station ? rainK(Infinity) : 1;
  const all = statsWindow(D, Math.max(0, D.n - WINDOW_DAYS*24), D.n, !!station);
  const W = weightsFrom(all, hilly);
  if(station){ stackInto(W, D, all, Math.max(0, D.n - WINDOW_DAYS*24), D.n, ['d1','d2','d4']); longMix(W); }
  // Ortskorrektur in Worten: mittlere Abweichung der Modelle bei 1 Tag Vorlauf
  const cityBias = station ? median(MODELS.map(m => all[m.id]?.d1 ? mean(all[m.id].d1.bias) : null)) : null;
  const nightBias = station ? median(MODELS.map(m => all[m.id]?.d1 ? Math.min(...all[m.id].d1.bias.slice(0,2)) : null)) : null;
  // Trefferbilanz: jeder der letzten Tage mit derselben Rechnung wie die echte Vorhersage und nur mit Wissen bis zu ihrer Ausgabe
  // (Vorhersage für in L Tagen: gelernt wird nur bis L Tage vor dem Prüftag).
  // Rückrechnung 28.12.2026 (23 Orte, 28.11.–27.12., gelernt nur bis zur Ausgabe): Abstand zwischen Bilanz und nachgerechneter echter Vorhersage
  // (Verhältnis App/Ø) bei 1/3/5 Tagen im Mittel 1,6/4,1/3,6 → 1,0/1,0/0,7 Punkte; Düsseldorf 3 Tage: Anzeige 7 % schlechter, tatsächlich 6 % besser.
  // Vorhersage selbst (62 statt 50 Tage Vorgeschichte, immer die optimale Mischung statt Auswahl je Ort): Fehler 1 Tag 0,878° → 0,875° (besser an 12,
  // schlechter an 5 Orten), 3 Tage 1,118° → 1,119° (7 zu 12), 5 Tage 1,438° unverändert (10 zu 9) → insgesamt neutral. Geprüft, nicht übernommen:
  // Korrekturstärke aus 14 Tagen (hilft Hilden, an der Mehrheit nicht), Beimischung des einfachen Durchschnitts (deutlich schlechter).
  let track = null, alpha = 1;
  const past1 = new Map();                          // Prüftag → {W, a, E}: Gewichte, Korrekturstärke und Wissensstand der Vorhersage vom Vortag
  if(station){
    const dayStarts = [];
    for(let i=1;i<D.n;i++) if(D.lh[i] === 0 && D.past[i] && i+23 < D.n && D.past[i+23]) dayStarts.push(i);
    const use = new Set(dayStarts.slice(-TRACK_DAYS)), minE = 20*24;   // mindestens 20 Tage Lernzeit
    const yieldUI = () => new Promise(r => setTimeout(r, 0));   // Rechnung stückeln, damit Scrollen/Tippen flüssig bleibt
    // Fehler eines Tages (24 Stunden ab s0) bei Vorlauf L: App je Korrekturstärke, einfacher Durchschnitt, einzelne Vorhersagen
    const dayErr = (s0, L, W) => {
      const r = {s0, st: ALPHAS.map(() => [0,0]), avg: [0,0], per: {}};
      for(let i=s0;i<s0+24;i++){
        const o = D.obsT[i]; if(o==null) continue;
        let sw=0, sv=0, sb=0; const raw=[];
        for(const m of MODELS){ const f = D.per[m.id]?.[`temperature_2m_previous_day${L}`]?.[i]; if(f==null) continue;
          raw.push([m.id, Math.abs(f-o), f]);
          const w = W[m.id]; if(!w) continue;
          const ww = wT(w, D.lh[i]); sw += ww; sv += ww*f; sb += ww*biasOf(w, D.lh[i], D.calm[i]); }
        if(!sw || raw.length < 3) continue;
        ALPHAS.forEach((a, k) => { r.st[k][0] += Math.abs((sv - a*sb)/sw - o); r.st[k][1]++; });
        r.avg[0] += Math.abs(mean(raw.map(x => x[2])) - o); r.avg[1]++;
        for(const [id, e] of raw){ (r.per[id] ||= [0,0]); r.per[id][0] += e; r.per[id][1]++; }
      }
      return r;
    };
    // Korrekturstärke, wie sie zum Zeitpunkt E gewählt worden wäre: aus den bis dahin abgeschlossenen Tagen (höchstens 30)
    const recs = [], alphaAt = E => bestAlpha(recs.filter(r => r.s0 + 24 <= E).slice(-TRACK_DAYS));
    const rain = {days:0, ours:0, avg:0, per:{}};
    await yieldUI();
    for(const [j, s0] of dayStarts.entries()){
      const E = s0 - 24; if(E < minE) continue;
      if(j % 3 === 0) await yieldUI();
      const Ww = weightsAt(D, E, hilly), rec = dayErr(s0, 1, Ww);
      past1.set(s0, {W: Ww, a: alphaAt(E), E});
      if(rec.avg[1] >= 18) recs.push(rec);
      if(!use.has(s0)) continue;                    // Tage vor der Bilanz zählen nur für die Korrekturstärke
      // Regen ja/nein zwischen 8 und 20 Uhr (ab 0,5 mm)
      let o = 0, on = 0; const ms = {};
      for(let i=s0;i<s0+24;i++){ const h = D.lh[i]; if(h <= WIN_START || h > WIN_END) continue;
        if(D.obsP[i] != null){ o += D.obsP[i]; on++; }
        for(const m of MODELS){ const f = D.per[m.id]?.precipitation_previous_day1?.[i]; if(f != null){ (ms[m.id] ||= [0,0]); ms[m.id][0] += f; ms[m.id][1]++; } } }
      const full = Object.entries(ms).filter(([id,v]) => v[1] >= 10);
      if(on >= 10 && full.length >= 3){
        const wetO = o >= 0.5; rain.days++;
        let sw = 0, sv = 0; for(const [id,v] of full){ const w = Ww[id] ? Ww[id].p : 1; sw += w; sv += w*v[0]; }
        if((sv/sw * rainK(E) >= 0.5) === wetO) rain.ours++;
        if((mean(full.map(([id,v]) => v[0])) >= 0.5) === wetO) rain.avg++;
        for(const [id,v] of full){ (rain.per[id] ||= 0); if((v[0] >= 0.5) === wetO) rain.per[id]++; }
      }
    }
    // Stärke der Ortskorrektur für heute aus den letzten 30 Tagen
    alpha = bestAlpha(recs.slice(-TRACK_DAYS));
    // Abschwächung nur für heute und morgen (Vorlaufklasse 0–1), ab übermorgen volle Ortskorrektur (29.12.2026, von Christian freigegeben).
    // Rückrechnung 23 Orte, 60 Prüftage (Prüfdaten aus ort-diagnose.js): volle Korrektur statt der automatischen Stärke bei 3 Tagen
    // 1,135° statt 1,151° (besser an 21 Orten), bei 5 Tagen 1,408° statt 1,419° (an 14 Orten), in Hilden bei beiden besser;
    // bei 1 Tag gleich (0,925°), deshalb dort unverändert. Gewichte passend zur Stärke lernen war schlechter (Hilden 0,83° statt 0,82°).
    damp(W.d1, alpha);
    // Mittel über Tage: [Fehlersumme, Stunden] → Fehler
    const maeOf = (rs, get) => { let e = 0, c = 0; for(const r of rs){ const v = get(r); if(v){ e += v[0]; c += v[1]; } } return c ? e/c : null; };
    const at = (r, a) => r.st[ALPHAS.indexOf(a)];
    const shown = recs.filter(r => use.has(r.s0)), days = shown.length;
    if(days >= 5){
      const ids = [...new Set(shown.flatMap(r => Object.keys(r.per)))];
      const pm = ids.map(id => ({id, mae: maeOf(shown, r => r.per[id])})).sort((a,b)=>a.mae-b.mae);
      track = {days, ours: maeOf(shown, r => at(r, past1.get(r.s0).a)), avg: maeOf(shown, r => r.avg), best: pm[0], models: pm};
      if(rain.days >= 5){ const bp = Object.entries(rain.per).sort((a,b) => b[1]-a[1])[0];
        track.rain = {days: rain.days, ours: rain.ours, avg: rain.avg, best: bp ? {id: bp[0], hits: bp[1]} : null}; }
      // Bilanz für 3 und 5 Tage im Voraus: gleiche Rechnung mit der Vorlaufklasse, die die App dann verwendet
      track.leads = [{lead: 1, ours: track.ours, avg: track.avg}];
      for(const L of [3, 5]){
        const k = bucketFor(L).k, rs = [];
        for(const [j, s0] of [...use].entries()){
          const E = s0 - L*24; if(E < minE) continue;
          if(j % 3 === 0) await yieldUI();
          rs.push(dayErr(s0, L, weightsAt(D, E, hilly, k)));
        }
        if(rs.reduce((c, r) => c + r.avg[1], 0) >= 24*5) track.leads.push({lead: L, ours: maeOf(rs, r => at(r, 1)), avg: maeOf(rs, r => r.avg)});   // ab Tag 2 volle Korrektur
      }
    }
  }
  // Rückblick: die letzten Tage – gemessen gegenüber dem, was am Vortag vorhergesagt war
  let hist = null;
  if(station){
    const starts = [];
    for(let i=1;i<D.n;i++) if(D.lh[i] === 0 && D.past[i] && i+23 < D.n && D.past[i+23]) starts.push(i);
    const out = [];
    for(const s0 of starts.slice(-STAND_DAYS)){
      const P1 = past1.get(s0); if(!P1) continue;    // dieselbe Vorhersage wie in der Trefferbilanz
      if(out.length % 3 === 0) await new Promise(r => setTimeout(r, 0));
      const Ww = damp(P1.W, P1.a);
      const rk = rainK(P1.E), obsH = [], obsP = [], ourH = [], ourP = [];
      for(let i=s0;i<s0+24;i++){
        obsH.push(D.obsT[i]); obsP.push(D.obsP[i]);
        let sw=0, sv=0, pw=0, pv=0, n=0;
        for(const m of MODELS){ const w = Ww[m.id]; if(!w) continue;
          const f = D.per[m.id]?.temperature_2m_previous_day1?.[i]; if(f!=null){ const ww = wT(w, D.lh[i]); sw += ww; sv += ww*(f - biasOf(w, D.lh[i], D.calm[i])); n++; }
          const q = D.per[m.id]?.precipitation_previous_day1?.[i]; if(q!=null){ pw += w.p; pv += w.p*q; } }
        ourH.push(n >= 3 ? sv/sw : null); ourP.push(pw ? pv/pw*rk : null);
      }
      // Kennzahlen 8–20 Uhr (Temperatur 8:00–20:00, Regen der Stunden bis 9…20 Uhr)
      const win = a => { const v = a.slice(WIN_START, WIN_END+1).filter(x => x!=null); return v.length >= 10 ? {tmax: Math.max(...v), tmin: Math.min(...v)} : null; };
      const rsum = a => { const v = a.slice(WIN_START+1, WIN_END+1); return v.filter(x => x!=null).length >= 10 ? v.reduce((t,x) => t + (x||0), 0) : null; };
      const o = win(obsH), f = win(ourH);
      if(!o || !f) continue;
      const XS = extStats(D, 'temperature_2m_previous_day1', P1.E), xe = {};
      for(const m of MODELS){ const T = D.per[m.id]?.temperature_2m_previous_day1; if(T) xe[m.id] = winExt(T, s0); }
      const xb = XS && extBlend(XS, xe);
      if(xb){ f.tmin = (f.tmin + xb[0])/2; f.tmax = (f.tmax + xb[1])/2; }
      const models = [];
      for(const m of MODELS){
        const T = D.per[m.id]?.temperature_2m_previous_day1, P = D.per[m.id]?.precipitation_previous_day1; if(!T) continue;
        const tw = win(T.slice(s0, s0+24)); if(!tw) continue;
        models.push({id: m.id, ...tw, rain: P ? rsum(P.slice(s0, s0+24)) : null});
      }
      out.push({d: D.lday[s0], obsH, obsP, ourH, ourP, o: {...o, rain: rsum(obsP)}, f: {...f, rain: rsum(ourP)}, models});
    }
    if(out.length){
      // Bilanz: mittlere Abweichung bei Hoch + Tief über die letzten 30 Tage, App-Prognose gegenüber den Modellen
      // je Tag Platz nach derselben Regel wie in der Tagesansicht (Hoch/Tief, bei Gleichstand Niederschlag), dann Durchschnitt
      const placeOf = (d, v) => { const cmp = histCmp(d.o), pool = [d.f, ...d.models]; return 1 + pool.filter(x => cmp(x, v) < 0).length; };
      const sc = (get) => { const e = out.map(d => { const v = get(d); return v ? placeOf(d, v) : null; }).filter(x => x != null);
        return e.length >= Math.min(10, out.length) ? mean(e) : null; };
      const app = sc(d => d.f), others = MODELS.map(m => sc(d => d.models.find(x => x.id === m.id))).filter(x => x != null);
      const standing = out.length >= 10 && app != null && others.length >= 3 ? {place: 1 + others.filter(x => x < app).length, of: others.length + 1, days: out.length} : null;
      hist = {days: out.slice(-HIST_DAYS), standing};
    }
  }
  // Wind und Böen: Faktor Messung/Modellmittel aus den letzten 30 Tagen (Rückrechnung: Fehler Wind 3,8 → 3,1 km/h, Böen 6,2 → 5,7 km/h)
  const windF = (key, O) => { let so = 0, sm = 0, c = 0;
    for(let i=Math.max(0, D.n - WINDOW_DAYS*24); i<D.n; i++){ if(!D.past[i] || O[i]==null) continue;
      const v = MODELS.map(m => D.per[m.id]?.[key]?.[i]).filter(x => x != null); if(v.length < 3) continue; so += O[i]; sm += mean(v); c++; }
    return c >= 200 && sm > 0 ? clamp(so/sm, 0.4, 2.5) : 1; };
  const windK = station ? {w: windF('wind_speed_10m_previous_day1', D.obsW), g: windF('wind_gusts_10m_previous_day1', D.obsG)} : null;
  const XT = {};
  if(station) for(const b of BUCKETS.filter(b => b.k !== 'd6')) XT[b.k] = extStats(D, `temperature_2m_previous_day${b.off}`, D.n);
  return {obsErr, W, track, cityBias, nightBias, elev, hilly, rainK: kNow, hist, alpha, XT, windK,
          station: station ? {name:station.name, by:station.by, dist:station.dist, elev:station.elev, uhi:station.uhi || null, dwd:station.dwd || null} : null};
}

/* ================= Konsens bilden ================= */
// UTC-Zeitpunkt → Ortszeit „YYYY-MM-DDTHH:MM“ mit Sommer-/Winterzeit des Ortes (Zeitzone von Open-Meteo); sonst fester Versatz
function tzLocal(tz, offSec){
  let f = null; try{ if(tz) f = new Intl.DateTimeFormat('sv-SE', {timeZone: tz, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23'}); }catch(e){ f = null; }
  const c = {};
  return ms => { const k = Math.floor(ms/60000); if(c[k]) return c[k];
    let r = null; if(f){ try{ r = f.format(new Date(ms)).replace(' ', 'T'); }catch(e){ r = null; } }
    if(!r || r.length !== 16) r = new Date(ms + (offSec||0)*1000).toISOString().slice(0,16);
    return c[k] = r; };
}
function localNow(off){ return new Date(Date.now() + off*1000).toISOString().slice(0,13)+':00'; }

function build(data){
  if(state.place) setRegion(state.place.lat, state.place.lon);
  const fc = data.fc, H = fc.hourly, time = H.time, off = fc.utc_offset_seconds;
  const now = localNow(off), loc = tzLocal(fc.timezone, off);
  const per = splitByModel(H, MODELS.map(m=>m.id));
  const dailyPer = fc.daily ? splitByModel(fc.daily, MODELS.map(m=>m.id)) : {};

  // Ensembles
  const ensPer = data.ens ? splitByModel(data.ens.hourly, ENSEMBLES.map(e=>e.id)) : {};
  const ensTimeIdx = {};
  if(data.ens) data.ens.hourly.time.forEach((t,i)=> ensTimeIdx[t]=i);
  const members = {}; // members[ensId] = {T:[arrays], P:[arrays]}
  for(const e of ENSEMBLES){
    const E = ensPer[e.id]; if(!E) continue;
    const T=[], P=[];
    for(const k of Object.keys(E)){
      if(k.startsWith('temperature_2m') && E[k].some(v=>v!=null)) T.push(E[k]);
      if(k.startsWith('precipitation') && E[k].some(v=>v!=null)) P.push(E[k]);
    }
    if(T.length) members[e.id] = {T, P};
  }
  // WeatherNext-Mittel als Modell einhängen (auf Zeitachse der Forecast API)
  if(members[WN.id]){
    const M = members[WN.id];
    per[WN.id] = {
      temperature_2m: time.map(t => { const i=ensTimeIdx[t]; return i==null? null : mean(M.T.map(a=>a[i])); }),
      precipitation:  time.map(t => { const i=ensTimeIdx[t]; return i==null? null : mean(M.P.map(a=>a[i])); }),
    };
  }

  // MOSMIX auf die Zeitachse der Vorhersage legen (Höhenunterschied zur Station mit 0,65 °C/100 m ausgleichen)
  if(data.mos && data.mos.w && data.mos.w.length){
    const ix = {}; time.forEach((t,i) => ix[t] = i);
    const n = time.length, A = () => new Array(n).fill(null);
    const M = {temperature_2m:A(), precipitation:A(), cloud_cover:A(), wind_speed_10m:A(), wind_gusts_10m:A(), wind_direction_10m:A(), pressure_msl:A(), sunshine_duration:A(), relative_humidity_2m:A()};
    const dz = fc.elevation != null && data.mos.src.h != null ? (data.mos.src.h - fc.elevation)*0.0065 : 0;
    for(const [ts, T, P, C, WS, G, WD, PR, SU, TD] of data.mos.w){
      const i = ix[loc(Date.parse(ts))]; if(i == null) continue;
      if(T != null) M.temperature_2m[i] = T + dz;
      M.precipitation[i] = P; M.cloud_cover[i] = C; M.wind_speed_10m[i] = WS; M.wind_gusts_10m[i] = G; M.wind_direction_10m[i] = WD; M.pressure_msl[i] = PR;
      M.sunshine_duration[i] = SU == null ? null : SU*60;
      if(T != null && TD != null){ const f = t => Math.exp(17.62*t/(243.12+t)); M.relative_humidity_2m[i] = Math.min(100, 100*f(TD)/f(T)); }
    }
    if(M.temperature_2m.filter(v => v != null).length >= 48) per[MOS.id] = M;
  }
  const ST = data.stats || null;
  const W0 = ST && ST.W ? ST.W : weightsFrom({}, false);
  const mosSame = Object.keys(MOS_SAME).length > 0 && !!(per[MOS.id] && mosSameStation(ST && ST.station, data.mos));
  const W = mosSame ? boostMos(W0) : W0;
  const avail = ALL_MODELS.filter(m => per[m.id] && per[m.id].temperature_2m && per[m.id].temperature_2m.some(v=>v!=null));

  const nowIdx = Math.max(0, time.findIndex(t => t >= now));
  const leadDay = i => Math.max(0, Math.floor((i - nowIdx)/24));

  // Regen-Kalibrierung: Mengen um den lokal gemessenen Faktor anpassen (Radar bleibt unverändert)
  const RK = ST && ST.rainK ? ST.rainK : 1;
  if(RK !== 1){
    for(const m of avail){ const A = per[m.id].precipitation; if(A) per[m.id].precipitation = A.map(x => x==null ? null : x*RK); }
    for(const M of Object.values(members)) M.P = M.P.map(a => a.map(x => x==null ? null : x*RK));
  }

  // Wetterlage je Stunde aus den Rohwerten der Modelle (für die Korrektur je Wetterlage)
  const calmF = time.map((t,i) => calmOf(avail.filter(m => !m.mos).map(m => per[m.id].cloud_cover?.[i]), avail.filter(m => !m.mos).map(m => per[m.id].wind_speed_10m?.[i])));
  // Wind/Böen an die Station anpassen (Faktor aus den letzten 30 Tagen; MOSMIX ist bereits stationsangepasst)
  const WK = ST && ST.windK;
  if(WK) for(const m of avail){ if(m.mos) continue;
    for(const [v, f] of [['wind_speed_10m', WK.w], ['wind_gusts_10m', WK.g]]){ const A = per[m.id][v]; if(A && f !== 1) per[m.id][v] = A.map(x => x==null ? null : x*f); } }
  // Ortskorrektur: systematische Abweichung je Modell, Vorlaufzeit, Tageszeit und Wetterlage abziehen
  const raw = {};
  for(const m of avail){
    raw[m.id] = per[m.id].temperature_2m.slice();
    for(const v of ['temperature_2m','apparent_temperature']){
      const A = per[m.id][v]; if(!A) continue;
      per[m.id][v] = A.map((x,i) => { if(x==null) return null; const w = W[bucketFor(leadDay(i)).k][m.id];
        return x - biasOf(w, +time[i].slice(11,13), calmF[i]); });
    }
  }

  // Windrichtung: Mittel als Vektor (sonst ergäbe 350° und 10° fälschlich 180°), gewichtet mit Windstärke und Modellanteil
  function blendDir(i){
    const b = bucketFor(leadDay(i)).k; let u = 0, v = 0, n = 0;
    for(const m of avail){ const d = per[m.id].wind_direction_10m?.[i], sp = per[m.id].wind_speed_10m?.[i]; if(d == null || sp == null) continue;
      if(!W[b][m.id]) continue;   // Regionalmodelle zählen nur für heute und morgen
      const ww = W[b][m.id].t * Math.max(sp, 1); u += ww*Math.sin(d*Math.PI/180); v += ww*Math.cos(d*Math.PI/180); n++; }
    return n ? (Math.atan2(u, v)*180/Math.PI + 360) % 360 : null;
  }
  function blend(varName, i, kind){
    const b = bucketFor(leadDay(i)).k;
    let s=0, w=0;
    for(const m of avail){
      const v = per[m.id][varName]?.[i]; if(v==null) continue;
      const e = W[b][m.id]; if(!e) continue;
      const ww = kind === 't' ? wT(e, +time[i].slice(11,13)) : e[kind]; s += v*ww; w += ww;
    }
    return w ? s/w : null;
  }
  const hourly = time.map((t,i) => {
    const temp = blend('temperature_2m', i, 't');
    const prcp = blend('precipitation', i, 'p');
    const cloud = blend('cloud_cover', i, 't');
    // Gewitter-/Nebelanteil der Modelle (gewichtet)
    const b = bucketFor(leadDay(i)).k; let th=0, fog=0, wsum=0;
    for(const m of avail){ const c = per[m.id].weather_code?.[i]; if(c==null || !W[b][m.id]) continue; const ww=W[b][m.id].p; wsum+=ww; if(c>=95) th+=ww; if(c===45||c===48) fog+=ww; }
    // Regenwahrscheinlichkeit dieser Stunde
    const pr = rainProb(i, i, 0.1);
    const isDay = (() => { for(const m of MODELS){ const v = per[m.id]?.is_day?.[i]; if(v!=null) return v; } const h=+t.slice(11,13); return h>=7&&h<18?1:0; })();
    // Spanne der Ensemble-Läufe für diese Stunde (10–90 %), später auf den Konsens zentriert
    let tq = null; const ej = ensTimeIdx[t];
    if(ej != null){ const v = []; for(const M of Object.values(members)) for(const a of M.T){ if(a[ej] != null) v.push(a[ej]); }
      if(v.length >= 20){ v.sort((x,y) => x-y); const q = p => v[Math.round(p*(v.length-1))]; tq = [q(.1) - q(.5), q(.9) - q(.5)]; } }
    return {t, i, temp, base: temp, prcp, cloud, snowf: blend('snowfall', i, 'p'), fl: blend('freezing_level_height', i, 't'), el: fc.elevation, cl: blend('cloud_cover_low', i, 't'), cm: blend('cloud_cover_mid', i, 't'), ch: blend('cloud_cover_high', i, 't'), pr, isDay, tq, thunder: wsum? th/wsum : 0, fog: wsum? fog/wsum:0,
      feels: blend('apparent_temperature', i, 't'), wind: blend('wind_speed_10m', i, 't'),
      gust: blend('wind_gusts_10m', i, 't'), rh: blend('relative_humidity_2m', i, 't'), sun: blend('sunshine_duration', i, 't'), pres: blend('pressure_msl', i, 'p'), wdir: blendDir(i)};
  });

  { const m = +now.slice(5,7);
    if(m >= 10 || m <= 3) hourly.forEach(h => { if(h.cl != null && h.cm != null && h.ch != null && h.cl >= 70 && h.cm < 40 && h.ch < 50 && (h.wind == null || h.wind < 20) && (h.prcp || 0) < 0.1) h.stratus = true; }); }
  // ===== Gemessene Sonnenscheindauer: vergangene Stunden von heute durch Messwerte ersetzen =====
  // (Modelle lösen Hochnebel oft zu früh auf; was schon gemessen ist, soll nicht mehr als Vorhersage erscheinen.)
  // Höhe der Station höchstens 150 m vom Ort entfernt – Bergstationen liegen bei Hochnebel oft in der Sonne.
  const sunObs = {}; let sunObsName = null;
  if(data.sunObs){
    const ref = fc.elevation;
    for(const [ts, mins, h, nm] of data.sunObs){
      if(ref != null && h != null && Math.abs(h - ref) > 150) continue;
      const k = loc(Date.parse(ts));
      if(sunObs[k] == null){ sunObs[k] = mins*60; sunObsName ||= nm; }
    }
    const today0 = now.slice(0,10);
    hourly.forEach((h, i) => { if(i <= nowIdx && h.t.slice(0,10) === today0 && sunObs[h.t] != null){ h.sun = sunObs[h.t]; h.sunMeasured = true; } });
  }
  // Tage in Folge (vor heute) ohne nennenswerte Sonne – Hinweis, dass die Modelle bei Hochnebel oft zu viel Sonne liefern
  let sunlessDays = 0;
  { const m = +now.slice(5,7);
    if(Object.keys(sunObs).length && (m >= 10 || m <= 3)){
      for(let d = 1; d <= 3; d++){
        const day = new Date(Date.parse(now.slice(0,10) + 'T12:00Z') - d*86400e3).toISOString().slice(0,10);
        let s = 0, n = 0; for(let hr = 1; hr <= 24; hr++){ const k = hr === 24 ? new Date(Date.parse(day + 'T00:00Z') + 86400e3).toISOString().slice(0,16) : `${day}T${String(hr).padStart(2,'0')}:00`; if(sunObs[k] != null){ s += sunObs[k]; n++; } }
        if(n < 20 || s/3600 >= 0.5) break; sunlessDays++;
      }
    }
  }
  // Gemessene Sonnenstunden gestern 8–20 Uhr (für das Symbol der Gestern-Zeile)
  let ySun = null;
  { const yd = new Date(Date.parse(now.slice(0,10) + 'T12:00Z') - 86400e3).toISOString().slice(0,10); let s = 0, n = 0;
    for(let hr = WIN_START + 1; hr <= WIN_END; hr++){ const k = `${yd}T${String(hr).padStart(2,'0')}:00`; if(sunObs[k] != null){ s += sunObs[k]; n++; } }
    if(n >= 10) ySun = s/3600; }
  // Anhaltender Hochnebel: Die Modelle lösen ihn meist zu früh auf. Bis Ende morgen Symbole/Text höchstens „bewölkt“,
  // solange in den letzten 3 Stunden keine Sonne gemessen wurde (dann hat er sich offenbar aufgelöst).
  let fogHold = false;
  if(sunlessDays >= 2){
    const recent = hourly.slice(Math.max(0, nowIdx - 2), nowIdx + 1).reduce((a, h) => a + (h.sunMeasured ? h.sun || 0 : 0), 0);
    if(recent < 1200){
      fogHold = true;
      const end = new Date(Date.parse(now.slice(0,10) + 'T12:00Z') + 2*86400e3).toISOString().slice(0,10);
      hourly.forEach((h, i) => { if(i >= nowIdx && h.t < end && h.cloud != null){ if(h.cloud < 85){ h.cloudModel = h.cloud; h.cloud = 85; } if(!(h.cm >= 60 || h.ch >= 60)) h.stratus = true; } });   // dichte mittlere/hohe Wolken = Front, kein Hochnebel
      // vergangene Tagstunden von heute ohne gemessene Sonne ebenfalls als bewölkt werten
      hourly.forEach((h, i) => { if(i < nowIdx && h.sunMeasured && h.isDay && (h.sun || 0) < 600 && h.cloud != null){ if(h.cloud < 85){ h.cloudModel = h.cloud; h.cloud = 85; } h.stratus = true; } });
    }
  }

  // Wahrscheinlichkeit für ≥thr mm Niederschlag im Stundenbereich [i0..i1] (Summe)
  function rainProb(i0, i1, thr){
    const b = bucketFor(leadDay(i0)).k;
    // Deterministische Modelle, gewichtet nach Niederschlags-Trefferquote
    let hit=0, w=0;
    for(const m of avail){
      const P = per[m.id].precipitation; if(!P) continue;
      let s=0, ok=true; for(let i=i0;i<=i1;i++){ if(P[i]==null){ok=false;break;} s+=P[i]; }
      if(!ok || !W[b][m.id]) continue; const ww = W[b][m.id].p; w+=ww; if(s>=thr) hit+=ww;
    }
    const det = w ? hit/w : null;
    // Ensembles: Anteil der Läufe
    const ens = [];
    for(const e of ENSEMBLES){
      const M = members[e.id]; if(!M || !M.P.length) continue;
      const j0 = ensTimeIdx[time[i0]], j1 = ensTimeIdx[time[i1]]; if(j0==null||j1==null) continue;
      let h=0, n=0;
      for(const a of M.P){ let s=0, ok=true; for(let j=j0;j<=j1;j++){ if(a[j]==null){ok=false;break;} s+=a[j]; } if(ok){ n++; if(s>=thr) h++; } }
      if(n>=5) ens.push(h/n);
    }
    const ensP = ens.length ? mean(ens) : null;
    if(det==null) return ensP; if(ensP==null) return det;
    return 0.6*ensP + 0.4*det;
  }

  // ===== Jetzt und die nächsten 2 Stunden: Radar statt Modell =====
  const NC = nowcast(data.radar, off);
  if(NC){
    const H0 = hourly[nowIdx];
    if(H0){ H0.prcp = NC.rateNow; H0.pr = NC.rateNow >= 0.1 ? 0.95 : NC.rateNow > 0 ? 0.5 : 0.03; H0.radar = true; }
    for(const k of [1,2]){
      const h = hourly[nowIdx+k]; if(!h) continue;
      const sum = NC.sumFor(h.t); if(sum == null) continue;
      const wR = k === 1 ? 1 : 0.5;     // nach über einer Stunde wird die Radar-Vorhersage unsicherer
      h.prcp = wR*sum + (1-wR)*(h.prcp||0);
      h.pr = wR*(sum >= 0.1 ? 0.9 : sum > 0.02 ? 0.45 : 0.05) + (1-wR)*(h.pr||0); h.radar = true;
    }
  }

  // ===== Regenmesser der LMU-Station: nur bis 3 km, nur wenn frisch (≤ 30 Min.), nur wenn das Radar trocken meldet =====
  let gauge = null;
  const LG = data.lmuNow;
  if(LG && LG.rain_mmh != null && LG.rain_mmh >= 0.05 && LG.time && (Date.now() - Date.parse(LG.time))/60e3 <= 30){
    const P = state.place || {}, from = P.exact || P;
    if(km(from.lat, from.lon, LG.lat, LG.lon) <= 3 && !(NC && NC.rateNow >= 0.1)){
      gauge = {mmh: LG.rain_mmh};
      const H0 = hourly[nowIdx];
      if(H0){ H0.prcp = Math.max(H0.prcp || 0, LG.rain_mmh, 0.1); H0.pr = 0.9; }
    }
  }

  // ===== Gemessene Temperatur für „Jetzt“ (nächste DWD-Station, max. 20 km, ähnliche Höhe, max. 90 Min. alt) =====
  let curObs = null;
  const CW = data.current;
  if(CW && CW.weather && CW.weather.temperature != null && CW.sources && CW.sources[0]){
    const src = CW.sources.find(x => x.id === bsSource(CW.weather, 'temperature'));   // Station, von der die Temperatur wirklich stammt
    const age = (Date.now() - Date.parse(CW.weather.timestamp))/60e3;
    // Höhe des Ortes: aus der Prüfung, solange die noch rechnet (erster Aufruf) aus der Vorhersage – sonst fiele die Höhenprüfung weg
    // und z. B. der Grubigstein (1900 m) bekäme den Talwert von Ehrwald (982 m), der auch die nächsten Stunden um bis zu 5° verschiebt
    const elev = ST && ST.elev != null ? ST.elev : fc.elevation;
    if(src && src.distance <= 20000 && age <= 90 && (elev == null || src.height == null || Math.abs(src.height - elev) <= 150))
      { let nm = umlaut(src.station_name); const full = ST && ST.station && ST.station.name;
        if(full && full.toLowerCase().startsWith(nm.toLowerCase().slice(0, 12))) nm = full;
        const P = state.place || {};
        const from = P.exact || null;
        const dist = (from && src.lat != null) ? km(from.lat, from.lon, src.lat, src.lon) : src.distance/1000;
        curObs = {t: CW.weather.temperature, name: nm, dist, age, fromYou: !!from};
        // Stadtwärme wie bei den Messreihen dieser Station (sonst zöge der Messwert die Vorhersage der nächsten Stunden wieder auf Flughafen- bzw. Stadtniveau)
        const U = ST && ST.station && ST.station.uhi, a = U && U.adj && src.dwd_station_id && src.dwd_station_id === ST.station.dwd ? uhiAt(U.adj, new Date(CW.weather.timestamp)) : null;
        if(a != null && Math.abs(a) >= 0.05){ curObs.t = Math.round((curObs.t + a) * 10) / 10; curObs.uhi = a; } }
  }
  // In der Innenstadt hat die LMU-Station Vorrang (max. 60 Min. alt)
  const LN = data.lmuNow;
  // LMU bevorzugen, solange der Wert frisch ist (≤ 30 Min.) oder frischer als der DWD-Wert (max. 90 Min.)
  const lnAge = LN && LN.time ? (Date.now() - Date.parse(LN.time))/60e3 : 999;
  if(LN && LN.t != null && (lnAge <= 30 || (lnAge <= 90 && (!curObs || lnAge <= curObs.age)))){
    const P = state.place || {}, from = P.exact || null;
    curObs = {t: LN.t, name: 'LMU-Station Theresienstraße', dist: km(from ? from.lat : P.lat, from ? from.lon : P.lon, LN.lat, LN.lon),
              age: (Date.now() - Date.parse(LN.time))/60e3, fromYou: !!from};
  }
  // Schweiz: 10-Minuten-Wert der nächsten MeteoSchweiz-Station (≤ 20 km, ähnliche Höhe), wenn frisch (≤ 40 Min.) und frischer oder näher
  for(const CN of data.chNow || []){
    const P = state.place || {}, from = P.exact || null, elev = ST && ST.elev != null ? ST.elev : fc.elevation;
    const age = (Date.now() - Date.parse(CN.time))/60e3, dist = km(from ? from.lat : P.lat, from ? from.lon : P.lon, CN.lat, CN.lon);
    if(CN.t == null || age > (CN.maxAge || 40) || dist > 20 || (elev != null && CN.h != null && Math.abs(CN.h - elev) > 150)) continue;
    if(!curObs || age <= curObs.age || dist < curObs.dist) curObs = {t: CN.t, name: CN.name, dist, age, fromYou: !!from};
    break;
  }
  if(curObs && hourly[nowIdx] && hourly[nowIdx].temp != null){
    // Gemessene Abweichung klingt über die nächsten Stunden ab (Rückrechnung: Fehler in 1 Std. 1,0° → 0,5°, in 3 Std. → 0,8°)
    const delta = clamp(curObs.t - hourly[nowIdx].temp, -5, 5);
    for(let h=0; h<=18 && hourly[nowIdx+h]; h++){ const H = hourly[nowIdx+h], f = delta*Math.exp(-h/6);
      if(H.temp != null) H.temp += f; if(H.feels != null) H.feels += f; }
    hourly[nowIdx].temp = curObs.t;
  }

  // Tage (Fenster 8–20 Uhr)
  // Tage ab heute (Ortszeit). Wichtig bei altem, zwischengespeichertem Stand ohne Verbindung:
  // sonst stünde der erste gespeicherte Tag als „Heute“ da und alle Wochentage wären verschoben
  const allDates = [...new Set(time.map(t=>t.slice(0,10)))], dSkip = Math.max(0, allDates.findIndex(d => d >= now.slice(0,10)));
  const dates = allDates.slice(dSkip, dSkip + DAYS);
  const days = dates.map((d, di) => {
    const idx = h => time.indexOf(`${d}T${String(h).padStart(2,'0')}:00`);
    const iS = idx(WIN_START), iE = idx(WIN_END);
    if(iS<0 || iE<0) return null;
    const win = hourly.slice(iS, iE+1);             // Momentanwerte 8:00–20:00
    const acc = hourly.slice(iS+1, iE+1);           // Niederschlag 8–20 (Stundensummen bis 9..20 Uhr)
    if(!win.some(h => h.temp != null)) return null;
    let tmax = Math.max(...win.map(h=>h.temp).filter(v=>v!=null));
    let tmin = Math.min(...win.map(h=>h.temp).filter(v=>v!=null));
    // Hoch/Tief: Hälfte Tageskurve, Hälfte direkt korrigierte Modell-Extreme (nur für Tage, die noch nicht begonnen haben)
    const XT = ST && ST.XT && ST.XT[bucketFor(Math.max(0, Math.floor((iS - nowIdx)/24))).k];
    if(XT && iS > nowIdx){
      const xe = {}; for(const m of avail) if(raw[m.id]) xe[m.id] = winExt(raw[m.id], iS - WIN_START);
      const xb = extBlend(XT, xe), bv = win.map(h=>h.base).filter(v=>v!=null);
      if(xb && bv.length){ tmin += (xb[0] - Math.min(...bv))/2; tmax += (xb[1] - Math.max(...bv))/2; }
    }
    const psum = acc.reduce((s,h)=>s+(h.prcp||0),0);
    const pprob = rainProb(iS+1, iE, 0.5);
    const cloud = mean(win.map(h=>h.cloud));
    const thunder = Math.max(...win.map(h=>h.thunder));
    const fog = mean(win.slice(0,4).map(h=>h.fog));
    // Ganzer Kalendertag (0–24 Uhr) – nur für Detailansicht und Nacht-Hinweis
    const i0 = idx(0);
    const full = i0>=0 ? hourly.slice(i0, i0+24) : win;
    const sumP = (a,b) => { let s=0, n=0; for(let i=Math.max(a,0);i<=b && i<hourly.length;i++){ if(hourly[i].prcp!=null){ s+=hourly[i].prcp; n++; } } return n? s : null; };
    const pEarly = i0>=0 ? sumP(i0+1, iS) : null;          // 0–8 Uhr
    const pLate  = sumP(iE+1, (i0>=0?i0:iS-WIN_START)+24); // 20–24 Uhr
    const fullT = full.map(h=>h.temp).filter(v=>v!=null);
    // Sonnenscheindauer 8–20 Uhr (Stundenwerte gelten für die Stunde davor); nur Modelle, die sie liefern
    const sunV = acc.map(h=>h.sun).filter(v=>v!=null);
    const sunH = sunV.length >= acc.length - 2 ? sunV.reduce((a,b)=>a+b,0)/3600 : null;
    // Sonnenstunden des ganzen Tages (Stundenwerte gelten für die Stunde davor: 1:00 … 24:00)
    const sunF = hourly.slice(i0 + 1, i0 + 25).map(h => h.sun);
    const sunDay = i0 >= 0 && sunF.filter(v => v != null).length >= 22 ? sunF.reduce((a,b) => a + (b||0), 0)/3600 : null;
    const sunM = avail.map(m => { const S = per[m.id].sunshine_duration; if(!S) return null; let x=0;
      for(let i=iS+1;i<=iE;i++){ if(S[i]==null) return null; x+=S[i]; } return x/3600; }).filter(v=>v!=null);
    const fullDay = {hours: full, tmin: fullT.length ? Math.min(tmin, ...fullT) : tmin, tmax: fullT.length ? Math.max(tmax, ...fullT) : tmax, pEarly, pLate};
    const nightP = (pEarly||0) + (pLate||0);
    // Modellstreuung + Einzelwerte
    const lead = Math.max(0, Math.floor((iS - nowIdx)/24));
    const b = bucketFor(lead).k;
    const byModel = avail.map(m => {
      const T = per[m.id].temperature_2m, P = per[m.id].precipitation;
      const tw = []; for(let i=iS;i<=iE;i++) if(T[i]!=null) tw.push(T[i]);
      let ps=0, pn=0; if(P) for(let i=iS+1;i<=iE;i++) if(P[i]!=null){ps+=P[i];pn++;}
      return {m, tmax: tw.length? Math.max(...tw):null, tmin: tw.length? Math.min(...tw):null, psum: pn? ps:null, w: W[b][m.id]};
    }).filter(x=>x.tmax!=null);
    // tatsächlicher Anteil: Stundengewichte (Tag/Nacht, Vorlauf) über 8–20 Uhr gemittelt
    byModel.forEach(x => x.share = 0); let nh = 0;
    for(let i=iS;i<=iE;i++){
      const hb = bucketFor(leadDay(i)).k, hr = +time[i].slice(11,13);
      const ws = byModel.map(x => per[x.m.id].temperature_2m[i] != null && W[hb][x.m.id] ? wT(W[hb][x.m.id], hr) : 0), t = ws.reduce((a,c)=>a+c,0);
      if(t > 0){ byModel.forEach((x,j) => x.share += ws[j]/t); nh++; }
    }
    if(nh) byModel.forEach(x => x.share /= nh);
    const sd = Math.sqrt(mean(byModel.map(x => (x.tmax - tmax)**2)) || 0);
    const minT = Math.min(...win.map(h=>h.temp));
    // Spanne aus den Ensembles (10–90 %), auf den Konsens zentriert
    let range = null;
    const j0 = ensTimeIdx[time[iS]], j1 = ensTimeIdx[time[iE]];
    if(j0!=null && j1!=null){
      const hi=[], lo=[];
      for(const M of Object.values(members)) for(const a of M.T){ let mx=-99, mn=99, ok=0;
        for(let j=j0;j<=j1;j++) if(a[j]!=null){ mx=Math.max(mx,a[j]); mn=Math.min(mn,a[j]); ok++; }
        if(ok>=6){ hi.push(mx); lo.push(mn); } }
      if(hi.length >= 20){
        const q = (arr,p) => { const s=arr.slice().sort((x,y)=>x-y); return s[Math.min(s.length-1, Math.max(0, Math.round(p*(s.length-1))))]; };
        const sh = tmax - q(hi,.5), sl = tmin - q(lo,.5);
        range = {hi:[q(hi,.1)+sh, q(hi,.9)+sh], lo:[q(lo,.1)+sl, q(lo,.9)+sl], n: hi.length};
        range.width = range.hi[1] - range.hi[0];
      }
    }
    const stratus = win.filter(h => h.stratus).length >= win.length*0.6;
    const gmax = Math.max(0, ...win.map(h => h.gust || 0));
    // Schneeanteil im Tagesfenster (mengengewichtet)
    let sw = 0, sp = 0; win.forEach(h => { const f = snowFrac(h); if(f != null){ sw += f*(h.prcp||0); sp += (h.prcp||0); } });
    let cond = condition({cloud, psum, pprob, thunder, fog, temp: (tmax+tmin)/2, isDay:1, stratus, sf: sp >= 0.2 ? sw/sp : null});
    // Symbol und Text dürfen der Sonnenscheindauer nicht widersprechen („überwiegend sonnig“ bei 1 von 8 h Sonne):
    // dünne hohe Wolken lassen viel Sonne durch, flacher Dunst/Nebel kaum – die Sonnenstunden entscheiden mit
    const dayH = win.filter(h => h.isDay).length;
    if(sunH != null && dayH >= 3 && ['sun','mostlysun','partly','cloud'].includes(cond.k) && cond.txt !== 'Hochnebel'){
      const q = sunH/dayH;
      if(q < 0.1 && cond.k !== 'cloud') cond = {k:'cloud', txt:'Bewölkt'};
      else if(q < 0.3 && (cond.k === 'sun' || cond.k === 'mostlysun')) cond = {k:'partly', txt:'Teils bewölkt'};
      else if(q >= 0.75 && (cond.k === 'partly' || cond.k === 'cloud')) cond = {k:'mostlysun', txt:'Überwiegend sonnig'};
      else if(q >= 0.5 && cond.k === 'cloud') cond = {k:'partly', txt:'Teils bewölkt'};
    }
    return {d, di, tmax, tmin, psum, pprob, cloud, thunder, gmax, nightP, fullDay, byModel, sd, cond, minT, bucket:b, range, sunH, sunM, sunDay};
  }).filter(Boolean);

  const cur = hourly[nowIdx];
  // Sonnenauf-/untergang
  let sun = null;
  for(const m of MODELS){ const D = dailyPer[m.id]; if(D && D.sunrise && D.sunrise[0]){ sun = {rise:D.sunrise.slice(dSkip), set:D.sunset.slice(dSkip)}; break; } }
  if(!sun && fc.daily && fc.daily.sunrise) sun = {rise: fc.daily.sunrise.slice(dSkip), set: fc.daily.sunset.slice(dSkip)};

  return {hourly, days, cur, nowIdx, W, ST, avail, per, members, sun, now, meta:fc, NC, curObs, sunlessDays, fogHold, ySun, sunObsName, gauge, alerts: data.alerts, mos: data.mos, mosSame};
}

// Radar auswerten: Werte in 0,01 mm je 5 Min.; Ort = latlon_position im Raster, dazu Nachbarschaft ±1 Pixel
function nowcast(radar, offSec){
  if(!radar) return null;
  const pos = radar.latlon_position, cx = Math.round(pos.x), cy = Math.round(pos.y);
  const nowMs = Date.now();
  const frames = radar.radar.map(f => {
    const g = f.precipitation_5, at = (y,x) => (g[y] && g[y][x] != null) ? g[y][x] : null;
    const c = at(cy, cx); let mx = 0, sum = 0, n = 0;
    for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++){ const v = at(cy+dy, cx+dx); if(v!=null) mx = Math.max(mx, v); }
    for(const row of g) for(const v of row) if(v != null){ sum += v; n++; }
    return {ms: Date.parse(f.timestamp), mm: c==null ? null : c/100, near: mx/100, area: n ? sum/n*0.12 : null};
  }).filter(f => f.mm != null).sort((a,b) => a.ms - b.ms);
  if(frames.length < 6) return null;
  // Ab- oder Zunahme der Fläche fortschreiben (nur wenn es in der Umgebung tatsächlich nass ist)
  if(TREND_K){
    const an = frames.filter(f => f.ms <= nowMs), a1 = an[an.length-1], a0 = a1 && an.find(f => Math.abs(f.ms - (a1.ms - 30*60e3)) < 3*60e3);
    if(a1 && a0 && a1.area > 0.02 && a0.area > 0.02){
      const g = (a1.area + 0.05)/(a0.area + 0.05);
      for(const f of frames) if(f.ms > a1.ms){ const k = Math.min(2, Math.max(0.3, Math.pow(g, TREND_K*(f.ms - a1.ms)/(30*60e3)))); f.mm *= k; f.near *= k; f.trend = k; }
    }
  }
  const past = frames.filter(f => f.ms <= nowMs);
  const cur = past.length ? past[past.length-1] : frames[0];
  // aktuelle Stärke (mm/h): Regenbeginn sofort aus dem neuesten Bild,
  // „trocken“ erst, wenn auch das Bild davor trocken war (verhindert Flackern)
  const lastF = past.length ? past[past.length-1] : frames[0], prevF = past.length > 1 ? past[past.length-2] : null;
  const wetMM = 0.1/12;
  const rateNow = lastF.mm >= wetMM ? lastF.mm*12 : (prevF && prevF.mm >= wetMM ? prevF.mm*12 : 0);
  const toLocal = ms => new Date(ms + offSec*1000).toISOString().slice(0,16);
  const last = frames[frames.length-1].ms;
  return {
    frames, rateNow, nearNow: cur.near*12, last,
    // Summe für die Stunde, die zur Ortszeit tLocal endet (wie Open-Meteo)
    sumFor(tLocal){ const end = Date.parse(tLocal + ':00Z') - offSec*1000, start = end - 3600e3;
      if(end > last + 60e3 || end <= frames[0].ms) return null;
      return frames.filter(f => f.ms > start && f.ms <= end).reduce((s,f) => s + f.mm, 0); },
    // nächster Wechsel trocken/nass in der Radar-Vorhersage
    change(){ const wet = rateNow >= 0.1; const f = frames.find(f => f.ms > nowMs && ((f.mm*12 >= 0.1) !== wet));
      if(!f) return null;
      const peak = Math.max(...frames.filter(x => x.ms >= f.ms).map(x => x.mm*12));
      return {wet: !wet, at: toLocal(f.ms).slice(11,16), light: peak < 0.5}; },
  };
}

const umlaut = n => String(n||'').replace(/Ae/g,'Ä').replace(/Oe/g,'Ö').replace(/Ue/g,'Ü').replace(/ae/g,'ä').replace(/oe/g,'ö').replace(/(^|[^qQ])ue/g, (m, c) => c + 'ü');   // ohne Lookbehind: ältere iPhones (iOS < 16.4) kennen den nicht

/* ================= Wetterzustand + Icons ================= */
// Anteil Schnee am Niederschlag einer Stunde (0–1): aus dem Schneefall der Modelle (Wasser = Schnee-cm / 0,7), die Phase
// selbst berechnen (Feuchtkugel, Schichtung); ersatzweise aus Nullgradgrenze gegenüber Ortshöhe. Unsere korrigierte
// Temperatur setzt Grenzen: ab 3 °C kein Schnee, unter −1 °C kein Regen. null = unbekannt (dann gilt die Temperatur).
function snowFrac(h){
  if(!h || (h.prcp || 0) < 0.05) return null;
  let f = null;
  if(h.snowf != null) f = Math.min(1, (h.snowf/0.7) / Math.max(h.prcp, 0.05));
  else if(h.fl != null && h.el != null){ const d = h.fl - h.el; f = d < 150 ? 1 : d < 450 ? 0.5 : 0; }
  if(f == null) return null;
  if(h.temp != null){ if(h.temp >= 3) f = Math.min(f, 0.1); else if(h.temp <= -1) f = Math.max(f, 0.9); }
  return f;
}
// Farbe eines Niederschlagsbalkens aus dem Schneeanteil (mengengewichtet), nicht aus dem Wettersymbol: Das Symbol zeigt bei
// wenig Niederschlag oft nur Wolken, der Balken war dann blau wie Regen – am 28.12.2026 sogar bei −8 ° auf der Zugspitze.
// Gleiche Grenzen wie bei den Symbolen (Schnee ab Anteil 0,7, Schneeregen ab 0,3); bei sehr wenig Niederschlag zählt die Temperatur.
function pcolOf(G){
  let sw = 0, sp = 0;
  for(const h of G){ const v = h.prcp || 0; if(v <= 0) continue;
    let f = snowFrac(h);
    if(f == null && h.temp != null) f = h.temp <= 0.5 ? 1 : h.temp >= 3 ? 0 : (3 - h.temp)/2.5;
    if(f == null) continue; sw += f*v; sp += v; }
  const f = sp > 0 ? sw/sp : 0;
  return f >= 0.7 ? '#ff9fd6' : f >= 0.3 ? '#b49bff' : '#6fb6f2';
}
// Stärke von Niederschlag, überall gleich (DWD-Einteilung in mm je Stunde): Regen mäßig ab 2,5, stark ab 10; Schnee mäßig ab 1, stark ab 5
const strength = (mmh, snow) => mmh >= (snow ? 5 : 10) ? 2 : mmh >= (snow ? 1 : 2.5) ? 1 : 0;
const STRONG = ['Leichter', 'Mäßiger', 'Starker'];
function condition({cloud, psum, pprob, thunder, fog, temp, isDay, hourly, stratus, sf}){
  const snow = sf != null ? sf >= 0.7 : temp!=null && temp < 1;
  const pr = Math.round(pprob*10)/10;               // so wie die Prozentzahl angezeigt wird
  const wet = hourly ? (psum >= 0.1 && pr >= 0.4) : (pr >= 0.6 && psum >= 1);
  const showers = !wet && (hourly ? (psum >= 0.1 && pr >= 0.3) : (pr >= 0.4 && psum >= 0.2));
  // Anzahl Regenstriche im Symbol nach Menge: leicht / mäßig / kräftig (Tag 8–20 Uhr bzw. pro Stunde)
  const n = hourly ? (psum < 0.5 ? 1 : psum < 2.5 ? 2 : 3) : (psum < 2 ? 1 : psum < 8 ? 2 : 3);
  if(thunder >= 0.3 && (pprob>=0.35)) return {k:'thunder', txt:'Gewitter'};
  if(wet && !snow && (sf != null ? sf >= 0.3 : temp!=null && temp < 2)) return {k:'sleet', txt:'Schneeregen'};   // um 1–2 °C: wie bei der Niederschlagsart (Schnee oder Regen offen)
  if(wet) return snow ? {k:'snow', txt: hourly ? STRONG[strength(psum, true)] + ' Schneefall' : psum > 8 ? 'Starker Schneefall' : 'Schnee'}
                      : {k:'rain', n, txt: hourly ? STRONG[strength(psum)] + ' Regen' : psum > 10 ? 'Starker Regen' : psum < 2 ? 'Leichter Regen' : 'Regen'};
  if(showers) return snow ? {k: isDay ? 'snowshower' : 'snowshowernight', txt:'Schneeschauer möglich'} : {k: isDay ? 'showers' : 'showersnight', n: Math.min(n, 2), txt:'Schauer möglich'};
  if(fog >= 0.4) return {k:'fog', txt:'Nebel'};
  if(stratus && cloud != null && cloud >= 70) return {k:'cloud', txt:'Hochnebel'};
  if(cloud == null) return {k:'partly', txt:'–'};
  if(cloud < 20) return {k: isDay?'sun':'moon', txt: isDay?'Sonnig':'Klar'};
  if(cloud < 50) return {k: isDay?'mostlysun':'mostlymoon', txt: isDay?'Überwiegend sonnig':'Überwiegend klar'};
  if(cloud < 80) return {k: isDay?'partly':'partlynight', txt:'Teils bewölkt'};
  return {k:'cloud', txt:'Bewölkt'};
}
function hourCond(h){
  const c = condition({cloud:h.cloud, psum:h.prcp||0, pprob:h.pr||0, thunder:h.thunder, fog:h.fog, temp:h.temp, isDay:h.isDay, hourly:true, stratus:h.stratus, sf:snowFrac(h)});
  // Symbol passend zur Sonnenzeile: Sonnensymbol nur, wenn in der Stunde auch Sonne erwartet wird – und umgekehrt.
  // Bei fast wolkenlosem Himmel ohne Sonnenschein steht die Sonne nur zu tief (Morgen/Abend): Symbol bleibt.
  if(h.isDay && h.sun != null && c.txt !== 'Hochnebel'){
    if((c.k === 'sun' || c.k === 'mostlysun') && h.sun < 300 && (h.cloud || 0) >= 25) return {k:'partly', txt:'Teils bewölkt'};
    if((c.k === 'partly' || c.k === 'cloud') && h.sun >= 3000) return {k:'mostlysun', txt:'Überwiegend sonnig'};
  }
  return c;
}

const SUNSYM = '<svg class="sunsym" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3.2" fill="currentColor"/><g stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1"/></g></svg>';
const inflCell = (v, max) => `<div class="infl"><span>${Math.round(v*100)} %</span><i style="width:${Math.max(2, Math.round(v/max*22))}px"></i></div>`;
const shortName = m => m.id === WN.id ? 'WeatherNext' : m.name;
// Herkunft in Alltagssprache, unter dem Modellnamen
const ORIGIN = {ecmwf_ifs:'Europa', ecmwf_aifs025_single:'Europa · KI', dwd_icon_seamless:'Deutschland',
  meteofrance_seamless:'Frankreich', ukmo_seamless:'Großbritannien', ncep_gfs_seamless:'USA', ncep_aigfs025:'USA · KI',
  google_weathernext2_ensemble:'Google · KI', dwd_mosmix:'Stationsprognose'};
const mLabel = m => `<span class="mn2">${shortName(m)}<small>${ORIGIN[m.id] || ''}</small></span>`;
const SUNUP = '<svg class="srs" viewBox="0 0 24 24" aria-label="Aufgang"><path d="M5 18a7 7 0 0 1 14 0" fill="#ffd23f"/><path d="M2 20h20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12 3v7M9 6l3-3 3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SUNDOWN = '<svg class="srs" viewBox="0 0 24 24" aria-label="Untergang"><path d="M5 18a7 7 0 0 1 14 0" fill="#ff9a3c"/><path d="M2 20h20" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12 10V3M9 7l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Windrichtung: Name (woher der Wind kommt) und Pfeil (wohin er weht)
const DIRS = ['Nord','Nordost','Ost','Südost','Süd','Südwest','West','Nordwest'];
const dirName = d => DIRS[Math.round(d/45) % 8];
const windArrow = d => `<svg class="warr" viewBox="0 0 24 24" style="transform:rotate(${Math.round(d+180)}deg)" aria-hidden="true"><path d="M12 3v16M6 13l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" transform="rotate(180 12 12)"/></svg>`;
// Wird an diesem Tag (8–20 Uhr) Hochnebel erwartet? Mindestens 3 Stunden mit tiefer Bewölkung ohne Front darüber
// nicht an Regentagen (≥ 50 %): dann bestimmt der Regen das Wetter, nicht der Nebel (München 28.12.2026: Hinweis trotz 90 % Regen und Sturmböen)
const fogDay = d => !!d && pct(d) < 50 && (d.fullDay ? d.fullDay.hours : []).filter(h => { const hr = +h.t.slice(11,13); return hr >= 8 && hr < 20 && h.stratus; }).length >= 3;
// Sonnenstunden: erwartet gegenüber astronomisch möglich (Sonnenaufgang bis -untergang)
function sunPossible(R, day, k){
  if(!R.sun || !R.sun.rise[k] || day.sunDay == null) return '';
  const max = (Date.parse(R.sun.set[k]) - Date.parse(R.sun.rise[k]))/3600e3, v = Math.min(day.sunDay, max);
  const exp = v < 0.5 ? 'kaum Sonne' : `${Math.round(v)} h Sonne`;
  const isToday = day.d === R.now.slice(0,10);
  const note = R.sunlessDays >= 2 && v >= 1 && fogDay(day) ? `<br>Seit ${R.sunlessDays >= 3 ? 'mindestens 3' : '2'} Tagen kaum Sonne gemessen – Auflösung des Hochnebels unsicher`
             : isToday && R.sunObsName && +R.now.slice(11,13) >= 10 ? '<br>bisher gemessen, Rest Vorhersage' : '';
  return `${exp.replace(' h ', '\u00a0h ')} von ${Math.round(max)}\u00a0h möglichen${note}`;
}
// Taupunkt (Magnus-Formel) und Luftdruck-Tendenz
function dewTxt(c){
  if(c.temp == null || c.rh == null) return '';
  const a = 17.62, b = 243.12, g = Math.log(Math.max(c.rh, 1)/100) + a*c.temp/(b + c.temp), td = b*g/(a - g);
  const feel = td >= 16 ? 'schwül' : c.rh >= 93 ? 'sehr feucht' : c.rh < 35 ? 'trocken' : '';
  return `Taupunkt ${r0(td)}°${feel ? '<br>' + feel : ''}`;
}
function presTxt(R){
  const a = R.hourly[R.nowIdx], b = R.hourly[R.nowIdx + 3];
  if(!a || !b || a.pres == null || b.pres == null) return '';
  const d = b.pres - a.pres, dd = (d > 0 ? '+' : '−') + Math.abs(Math.round(d)) + ' hPa in 3 h';
  const p = b.pres, high = p >= 1025, low = p <= 1000;
  // Faustregel Drucktendenz: unter 1,5 hPa in 3 h kaum Änderung, ab 3,5 hPa rasche Änderung
  if(Math.abs(d) < 1.5) return `→ gleichbleibend${high ? '<br>Hochdruck' : low ? '<br>Tiefdruck' : ''}`;
  if(d > 0) return `steigt (${dd})<br>${d >= 3.5 ? 'Wetter beruhigt sich deutlich' : 'Wetter beruhigt sich'}`;
  return `fällt (${dd})<br>${d <= -3.5 ? 'rasche Wetteränderung, oft mit Wind' : high ? 'Hochdruck lässt nach' : 'Wetter wird wechselhafter'}`;
}
// Fußzeile: „Vorhersage für 11:00 Uhr · abgerufen 11:22“ (Datum nur, wenn nicht heute)
function standTxt(R){
  const g = String(R.meta.generated_at_local || R.now.replace('T',' ')), d = g.slice(0,10), hm = g.slice(11,16);
  const today = new Date().toLocaleDateString('sv-SE');
  const day = d && d !== today ? `${+d.slice(8,10)}.${+d.slice(5,7)}., ` : '';
  return `Stand der Vorhersage: ${day}${hm} Uhr · abgerufen ${new Date(state.fetched||Date.now()).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'})} Uhr`;
}
const sunHrs = h => h < 0.5 ? 'kaum Sonne' : `${Math.round(h)} h Sonne`;
const MOONSYM = '<svg class="msym" viewBox="0 0 24 24"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z" fill="currentColor"/></svg>';
const DROPSYM = '<svg class="drop" viewBox="0 0 10 14" aria-hidden="true"><path d="M5 1C5 1 1 6.2 1 9a4 4 0 0 0 8 0C9 6.2 5 1 5 1z" fill="currentColor"/></svg>';
const SUN = '#ffd23f', CLOUD='#fff', DARK='#c9d3df', DROP='#5ec2ff', MOONC='#e9eefc';
function icon(k, n){
  const sun = (cx,cy,r)=>`<g stroke="${SUN}" stroke-width="2" stroke-linecap="round">${[0,45,90,135,180,225,270,315].map(a=>{const x=Math.cos(a*Math.PI/180),y=Math.sin(a*Math.PI/180);return `<line x1="${cx+x*(r+3)}" y1="${cy+y*(r+3)}" x2="${cx+x*(r+6)}" y2="${cy+y*(r+6)}"/>`}).join('')}</g><circle cx="${cx}" cy="${cy}" r="${r}" fill="${SUN}"/>`;
  const moon = (cx,cy,r)=>`<path d="M${cx+r*.3} ${cy-r} a${r} ${r} 0 1 0 ${r*.8} ${r*1.55} a${r*.8} ${r*.8} 0 0 1 -${r*.8} -${r*1.55}z" fill="${MOONC}"/>`;
  const cloud = (dx,dy,s,c)=>`<path transform="translate(${dx} ${dy}) scale(${s})" d="M7 19h11a4.5 4.5 0 0 0 .6-8.96A6 6 0 0 0 7.1 9.4 4.8 4.8 0 0 0 7 19z" fill="${c||CLOUD}"/>`;
  const drops = n => [6,11,16].slice(0,n).map((x,i)=>`<line x1="${x+3}" y1="${24+(i%2)}" x2="${x+1.5}" y2="${28.5+(i%2)}" stroke="${DROP}" stroke-width="2.2" stroke-linecap="round"/>`).join('');
  const flakes = [7,12.5,18].map((x,i)=>`<circle cx="${x+1}" cy="${26+(i%2)*1.5}" r="1.6" fill="#fff"/>`).join('');
  const bolt = `<path d="M14 21l-3 5h3l-2 5 6-7h-3l2-3z" fill="${SUN}"/>`;
  const inner = {
    sun: sun(16,16,6.5), moon: moon(15,16,7),
    mostlysun: sun(12,12,5)+cloud(6,8,.85), mostlymoon: moon(11,11,5.5)+cloud(6,8,.85),
    partly: sun(11,11,5)+cloud(3,5,1.05), partlynight: moon(10,10,5.5)+cloud(3,5,1.05),
    cloud: cloud(-1,1,1.1,DARK)+cloud(3,5,1.0),
    showers: sun(11,9,4.5)+cloud(3,2,1.05)+drops(n||2), rain: cloud(2,0,1.15,DARK)+drops(n||3),
    snow: cloud(2,0,1.15,DARK)+flakes, sleet: cloud(2,0,1.15,DARK)+`<line x1="9" y1="24" x2="7.5" y2="28.5" stroke="${DROP}" stroke-width="2.2" stroke-linecap="round"/><circle cx="14" cy="27" r="1.6" fill="#fff"/><line x1="21" y1="24" x2="19.5" y2="28.5" stroke="${DROP}" stroke-width="2.2" stroke-linecap="round"/>`, snowshower: sun(11,9,4.5)+cloud(3,2,1.05)+flakes,
    showersnight: moon(10,8,5)+cloud(3,2,1.05)+drops(n||2), snowshowernight: moon(10,8,5)+cloud(3,2,1.05)+flakes,
    thunder: cloud(2,-1,1.15,DARK)+bolt, fog: cloud(2,0,1.1,DARK)+`<g stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".85"><line x1="5" y1="25" x2="27" y2="25"/><line x1="8" y1="29" x2="24" y2="29"/></g>`,
  }[k] || '';
  return `<svg viewBox="0 0 32 32">${inner}</svg>`;
}
const tempColor = t => { // für Temperaturbalken
  const stops = [[-10,'#9ab4ff'],[0,'#7fd3ff'],[8,'#7ee0c3'],[15,'#c6e36a'],[22,'#ffd24a'],[28,'#ff9a3c'],[35,'#ff5a4a']];
  for(let i=1;i<stops.length;i++) if(t<=stops[i][0]) return stops[i][1];
  return stops[stops.length-1][1];
};

/* ================= Darstellung ================= */
let state = {place:null, res:null, mapLayers:null};

function render(place, R){
  $('#btnLoc').style.opacity = 1;
  if(!R.days.length || !R.cur){ $('#app').innerHTML = `<div class="hero"><div class="place">${esc(place.name)}</div></div><div class="err">Für diesen Ort liegen gerade keine vollständigen Vorhersagedaten vor. Zum erneuten Versuch nach unten ziehen.</div>`; return; }
  const c = R.cur, today = R.days[0], AQN = aqData(R);
  const hc = nowCond(R);
  // Hintergrund
  const cls = [];
  if(!c.isDay) cls.push('night');
  if(['rain','thunder','showers','showersnight'].includes(hc.k)) cls.push('rain'); else if(hc.k.startsWith('snow') || hc.k === 'sleet') cls.push('snow'); else if(c.cloud>75 || hc.k==='fog') cls.push('overcast');
  document.body.className = cls.join(' ') + (document.body.classList.contains('mapopen') ? ' mapopen' : '') + (isSimple() ? ' simple' : '');
  requestAnimationFrame(() => { const c1 = getComputedStyle(document.body).getPropertyValue('--bg1').trim();
    if(c1){ document.querySelector('meta[name=theme-color]').setAttribute('content', c1); document.documentElement.style.background = c1; } });

  const afterWin = +R.now.slice(11,13) >= WIN_END;
  const hlDay = afterWin && R.days[1] ? R.days[1] : today;
  // Hinweis nur, wenn am gezeigten Tag (8–20 Uhr) wirklich Hochnebel erwartet wird – nicht nachts allein wegen fehlender Sonne
  // und nicht bei einer Front mit Regen (27.12.2026: München zeigte den Hinweis bei 100 % Regen und 0 h Sonne)
  const fogNote = fogDay(hlDay) && (R.fogHold || (R.sunlessDays >= 2 && hlDay.sunH >= 1));
  const hlLabel = afterWin ? 'Vorhersage morgen · 8–20 Uhr' : 'Heute · 8–20 Uhr';

  // Text-Zusammenfassung

  // Stunden: nächste 26 h als Diagramm
  const hrs = hourChart(R.hourly.slice(R.nowIdx, R.nowIdx+26), {first: 'Jetzt', st: true});   // st: feste Temperaturzeile für die einfache Ansicht

  // 10 Tage
  const gMin = Math.min(...R.days.map(d => d.range ? Math.min(d.tmin, d.range.lo[0]) : d.tmin)), gMax = Math.max(...R.days.map(d => d.range ? Math.max(d.tmax, d.range.hi[1]) : d.tmax));
  const span = Math.max(1, gMax-gMin);
  const days = R.days.map((d,i) => {
    const l = (d.tmin-gMin)/span*100, w = (d.tmax-d.tmin)/span*100;
    const grad = `linear-gradient(90deg, ${tempColor(d.tmin)}, ${tempColor(d.tmax)})`;
    const dot = i===0 && !afterWin && c.temp!=null ? `<b style="left:calc(${clamp((c.temp-gMin)/span*100,0,100)}% - 4.5px)"></b>` : '';
    const u = d.range ? {a: clamp((Math.min(d.range.lo[0], d.tmin) - gMin)/span*100, 0, 100), b: clamp((Math.max(d.range.hi[1], d.tmax) - gMin)/span*100, 0, 100)} : null;
    // „unsicher“ nur in den ersten 6 Tagen: danach ist jede Vorhersage unsicher, der Hinweis wäre nur Rauschen
    const sl = sureOf(d), night = sl && i > 0 && ['bad','vbad'].includes(sl[0]) ? `<div class="nightrain unsure">${sl[1]}</div>` : '';
    if(dmode() === 'p') return `<div class="row pm" data-i="${i}"><div class="d">${dayName(d.d,i)}${sl && i > 0 && ['bad','vbad'].includes(sl[0]) ? `<div class="nightrain unsure">${sl[1]}</div>` : ''}</div>${icon(d.cond.k, d.cond.n)}${precipLine(d, i)}<i class="rch" aria-hidden="true">›</i></div>
      <div class="detail" id="det${i}"></div>`;
    return `<div class="row" data-i="${i}"><div class="d">${dayName(d.d,i)}${night}</div><div class="ic">${icon(d.cond.k, d.cond.n)}</div><div class="pc">${pct(d) >= 20 ? `${pct(d)} %` : d.nightP >= 1 ? `<span class="nt" role="img" aria-label="nachts Niederschlag">${MOONSYM}${DROPSYM}</span>` : ''}${d.gmax >= 50 ? `<small>Böen ${r0(d.gmax)}</small>` : ''}</div>
      <div class="mn">${r0(d.tmin)}°</div><div class="bar">${u && u.b - u.a > w + 2 ? `<i class="unc" style="left:${u.a}%;width:${u.b - u.a}%;background:${grad}"></i>` : ''}<i style="left:${l}%;width:${Math.max(w,3)}%;background:${grad}"></i>${dot}</div><div class="mx">${r0(d.tmax)}°</div><i class="rch" aria-hidden="true">›</i></div>
      <div class="detail" id="det${i}"></div>`;
  }).join('');

  // Kacheln
  const wdir = '';
  const sd = afterWin && R.sun && R.sun.rise[1] ? 1 : 0;
  const sunRS = R.sun ? `<span>${SUNUP}${R.sun.rise[sd].slice(11,16)}</span><span>${SUNDOWN}${R.sun.set[sd].slice(11,16)}</span>` : '–';
  const pDay = (hlDay.fullDay ? (hlDay.fullDay.pEarly||0) + (hlDay.fullDay.pLate||0) : 0) + (hlDay.psum||0);
  const pToday = hlDay.psum;

  $('#app').innerHTML = `
  <div class="hero" id="hero">
    <div class="place-row"><div class="place">${esc(place.name)}</div><button class="star ${isFav(place)?'on':''}" id="star" aria-label="Favorit">${isFav(place)?'★':'☆'}</button></div>
    ${favDots(place)}
    <div class="temp">${r0(c.temp)}°</div>
    ${feelLine(c)}
    ${measuredLine(R.curObs)}
    <div class="cond">${hc.txt}</div>
    <div class="daybox">
      <div class="dlbl">${hlLabel}</div>
      <div class="hl2"><span><i>↑</i>${r0(hlDay.tmax)}°</span><span><i>↓</i>${r0(hlDay.tmin)}°</span>${hlDay.sunH!=null ? `<span>${SUNSYM}${Math.round(hlDay.sunH)} h</span>` : ''}<span class="w">${DROPSYM}${pct(hlDay)} %</span></div>
      ${fogNote ? '<div class="fogn">Auflösung des Hochnebels unsicher</div>' : ''}
    </div>
    <button class="usp" id="usp">Aus ${R.avail.length} Vorhersagen kombiniert<i>›</i></button>
    <div class="updated${updOld() ? ' old' : ''}">${updatedTxt()}</div>
  </div>

  ${warnBlock(R)}
  ${state.warn ? `<div class="err">${state.warn}</div>`:''}

  <div class="card">
    ${rainChart(R)}
    ${hrs}
  </div>

  ${alertsBlock(R, state.aq && state.aq.key === state.place.lat + ',' + state.place.lon ? state.aq.d : null)}

  <div class="card">
    <h3>${svgCal()} 10 Tage<span class="dsw"><button data-m="t" class="${dmode() === 't' ? 'on' : ''}">Temperatur</button><button data-m="p" class="${dmode() === 'p' ? 'on' : ''}">Niederschlag</button></span></h3>
    ${dmode() === 'p' ? `<div class="legend">${DROPSYM} Niederschlag 0–24 Uhr, Menge pro Tag<span class="lg2">Helles Feld 8–20 Uhr · <b class="lc r">Regen</b> <b class="lc sl">Schneeregen</b> <b class="lc sn">Schnee</b> · blass = unsicher</span></div>`
      : '<div class="legend tw">Tageswerte 8–20 Uhr</div>'}
    <div class="days${gMin <= -9.5 ? ' neg' : ''}">${dmode() === 'p' ? histPRow(R) : histRow(R, gMin, gMax)}${days}</div>
  </div>

  <div class="tsec">Jetzt</div>
  <div class="grid">
    <div class="card tap" data-p="pWind"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3"/></svg> Wind<i class="chev">›</i></h3><div class="tile"><div class="v">${r0(c.wind)} <span style="font-size:16px">km/h</span>${c.wdir != null && c.wind >= 2 ? windArrow(c.wdir) : ''}</div><div class="s">${c.wdir != null && c.wind >= 2 ? `aus ${dirName(c.wdir)}<br>` : ''}Böen bis ${r0(c.gust)} km/h</div></div></div>
    <div class="card"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11z"/></svg> Feuchte</h3><div class="tile"><div class="v">${r0(c.rh)} %</div><div class="s">${dewTxt(c)}</div></div></div>
    <div class="card xpanel gfull" id="pWind"><h3>Wind · nächste 36 Stunden</h3>${hourChart(R.hourly.slice(R.nowIdx, R.nowIdx+36), {first: 'Jetzt', icons: false, wind: true, temp: false, rain: false})}</div>
    <div class="card"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 12l4-4"/></svg> Luftdruck</h3><div class="tile"><div class="v">${c.pres != null ? `${Math.round(c.pres)} <span style="font-size:16px">hPa</span>` : '–'}</div><div class="s">${presTxt(R)}</div></div></div>
    ${AQN ? aqTile(AQN) + aqPanel(AQN) : ''}
  </div>
  <div class="tsec">${afterWin ? 'Morgen' : 'Heute'}</div>
  <div class="grid">
    ${pDay < 0.05 && (hlDay.pprob||0) < 0.15 ? '' : `<div class="card"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3s-6 7-6 11a6 6 0 0 0 12 0c0-4-6-11-6-11z"/></svg> Niederschlag</h3><div class="tile"><div class="v">${fmt1(pDay)} mm</div><div class="s">ganzer Tag<br>8–20 Uhr: <span style="white-space:nowrap">${(hlDay.pprob||0) < 0.5 ? 'vielleicht ' : ''}${fmt1(pToday)} mm</span></div></div></div>`}
    <div class="card"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/></svg> Sonne</h3><div class="tile"><div class="v sunv">${sunRS}</div><div class="s">${sunPossible(R, hlDay, sd)}</div></div></div>
  </div>


  <div class="card mapcard">
    <h3>${svgRadar()} Niederschlagsradar</h3>
    <div class="mapwrap"><div id="map"></div>
      <button class="expand" id="mapToggle" aria-label="Karte vergrößern"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg></button></div>
    <div class="mapbar">
      <button class="chip on" data-l="radar">Radar</button>
      <button class="chip" data-l="warn">DWD-Warnungen</button>
      <button class="chip" data-l="sat">Satellit</button>
      <button class="chip" data-l="flash">Blitze</button>
      <span class="plegend"><i style="background:linear-gradient(90deg,#62d6ff,#1466c8)"></i>Regen <i style="background:linear-gradient(90deg,#ffb0de,#cc2f93)"></i>Schnee <i style="background:linear-gradient(90deg,#d3c2ff,#6340c9)"></i>Schneeregen</span>
      <span style="margin-left:auto">Karte © <a href="https://www.openstreetmap.org/copyright" style="color:inherit">OpenStreetMap</a></span>
    </div>
  </div>

  <div class="card models">
    <h3 id="howToggle" class="fold">${svgScale()} Wie diese Vorhersage entsteht <span class="chev">›</span></h3>
    <div class="teaser">${teaser(R)}</div>
    <div class="foldbody">
    <div class="explain">
      <p>Diese Seite kombiniert <b>${R.avail.length} Vorhersagen</b> großer Wetterdienste, drei davon mit KI berechnet. Wer an diesem Ort zuletzt besser lag, zählt mehr. Typische Fehler werden herausgerechnet.</p>
    </div>
    ${trackBlock(R)}
    ${modelTable(R)}
    <div class="explain">
      <p><b>Fehler:</b> So weit lag die Vorhersage hier zuletzt im Schnitt daneben (Temperatur am nächsten Tag, vor der Ortskorrektur).</p>
      <p><b>Anteil:</b> Bis Tag 3 zählt, wer hier zuletzt am besten traf. Ab Tag 4 zählt zur Hälfte auch, wer in Deutschland langfristig am besten ist.</p>
      ${R.curObs ? `<p><b>Aktuelle Temperatur:</b> gemessen an ${R.curObs.name.startsWith('LMU') ? 'der ' : 'der Station '}${esc(R.curObs.name)}.</p>` : ''}
      <p><b>Sicherheit:</b> Grundlage sind ${Object.values(R.members).reduce((s,m)=>s+m.P.length,0)} leicht variierte Rechenläufe von Google, ECMWF und DWD. Je ähnlicher ihre Ergebnisse, desto sicherer die Vorhersage.</p>
      <p class="muted"><b>Google WeatherNext</b> hat einen festen Anteil, weil frühere Vorhersagen zum Vergleich fehlen.</p>
      ${R.per[MOS.id] && R.mos ? `<p class="muted"><b>DWD MOSMIX</b> ist die vom Deutschen Wetterdienst an Messstationen angepasste Vorhersage (Station ${esc(umlaut(String(R.mos.src.name).toLowerCase().replace(/(^|[\s-])\S/g, c => c.toUpperCase())))}, ${fmt1(R.mos.src.dist)} km).</p>` : ''}
    </div>
    </div>
  </div>

  <div class="foot">Daten: <a href="https://open-meteo.com/">Open-Meteo</a> (CC BY 4.0) · ECMWF · DWD · NOAA · Météo-France · UK Met Office · Google DeepMind<br>
  Messwerte: ${R.ST && R.ST.station && R.ST.station.by.includes('LMU') ? 'Meteorologisches Institut der LMU München (Stadtstation)' : R.ST && R.ST.station && R.ST.station.by.includes('METAR') ? '<a href="https://aviationweather.gov/">NOAA Aviation Weather Center</a> (Flughafen-Wetterstationen)' : R.ST && R.ST.station && R.ST.station.by.includes('Universität Hamburg') ? 'Meteorologisches Institut der Universität Hamburg (Stadtstation, aus Diagrammen abgelesen)' : R.ST && R.ST.station && R.ST.station.by === 'MeteoSchweiz' ? '<a href="https://www.meteoschweiz.admin.ch/">MeteoSchweiz</a> (Open Data)' : R.ST && R.ST.station && R.ST.station.by === 'GeoSphere Austria' ? '<a href="https://data.hub.geosphere.at/">GeoSphere Austria</a> (Data Hub, <a href="https://creativecommons.org/licenses/by/4.0/deed.de">CC BY 4.0</a>)' : R.ST && R.ST.station && R.ST.station.by.startsWith('IPMA') ? '<a href="https://www.ipma.pt/">IPMA</a> (portugiesischer Wetterdienst, Open Data)' : '<a href="https://brightsky.dev/">Bright Sky</a> / Deutscher Wetterdienst'}<br>
  Radar, Kurzfristvorhersage &amp; Warnungen: <a href="https://www.dwd.de/">Deutscher Wetterdienst</a> (über Bright Sky, Radar nur Deutschland) · Hochwasser: Hochwassernachrichtendienst Bayern (Datenquelle: Bayerisches Landesamt für Umwelt, <a href="https://www.lfu.bayern.de/">www.lfu.bayern.de</a>), Pegelonline (WSV) · Blitze: DWD (Satellit, letzte 15 Min.) · Satellitenbild: © EUMETSAT · Karte und Ortsname des Standorts © OpenStreetMap-Mitwirkende<br>
  Luftqualität, Pollen &amp; UV: Copernicus Atmosphere Monitoring Service (CAMS, Europäische Union) über Open-Meteo<br>
  Vorhersagen, Messwerte und Radardaten sind für diese Seite zusammengefasst und bearbeitet. Daten von DWD und MeteoSchweiz: <a href="https://creativecommons.org/licenses/by/4.0/deed.de">CC BY 4.0</a><br>
  ${standTxt(R)}</div>`;

  document.querySelectorAll('.days .row[data-i]').forEach(r => r.onclick = () => toggleDetail(+r.dataset.i));
  { const u = $('#usp'); if(u) u.onclick = () => { const h = $('#howToggle'); if(!h) return; if(!h.parentElement.classList.contains('open')) h.click(); h.scrollIntoView({behavior:'smooth'}); }; }
  document.querySelectorAll('.dsw button').forEach(b => b.onclick = e => { e.stopPropagation(); if(dmode() === b.dataset.m) return;
    store.set('wx:dmode', b.dataset.m); const y = window.scrollY; render(state.place, state.res); window.scrollTo(0, y); });
  const hr = document.querySelector('.days .row.past'); if(hr) hr.onclick = () => toggleHist();
  document.querySelectorAll('.warn').forEach(w => w.onclick = () => w.classList.toggle('open'));
  document.querySelectorAll('.card.tap').forEach(t => t.onclick = () => { const p = document.getElementById(t.dataset.p); if(!p) return; const open = !p.classList.contains('open'); p.classList.toggle('open', open); t.classList.toggle('on', open); if(open) setTimeout(() => p.scrollIntoView({behavior:'smooth', block:'nearest'}), 50); });
  $('#howToggle').onclick = $('.models .teaser').onclick = () => $('.models').classList.toggle('open');
  $('#star').onclick = () => { toggleFav(place); render(place, R); };
  lazyMap(place);
}

// ===== Rückblick: Wie war es wirklich – und was war vorhergesagt? =====
let histK = null;                                   // gezeigter Tag im Rückblick (Index in hist.days)
const fmtDay = iso => { const d = new Date(iso + 'T12:00:00Z'); return WD[d.getUTCDay()] + ', ' + d.getUTCDate() + '.' + (d.getUTCMonth()+1) + '.'; };
function histRow(R, gMin, gMax){
  const H = R.ST && R.ST.hist; if(!H || !H.days.length) return '';
  const d = H.days[H.days.length-1], o = d.o, span = Math.max(1, gMax - gMin);
  const yest = new Date(Date.parse(R.days[0].d + 'T12:00:00Z') - 864e5).toISOString().slice(0,10);
  const l = clamp((o.tmin-gMin)/span*100, 0, 100), w = clamp((o.tmax-o.tmin)/span*100, 3, 100 - l);
  // Symbol aus Messwerten: Niederschlag (Schnee bei Höchstwert unter 1°) oder gemessene Sonne; sonst bewölkt
  const r = o.rain, sun = d.d === yest ? R.ySun : null;
  const k = r != null && r >= 0.5 ? (o.tmax < 1 ? 'snow' : 'rain') : sun == null ? 'cloud' : sun >= 7 ? 'sun' : sun >= 4 ? 'mostlysun' : sun >= 1.5 ? 'partly' : 'cloud';
  const rain = r != null && r >= 0.1 ? `${fmt1(r)}<small>mm</small>` : '';
  return `<div class="row past"><div class="d">${d.d === yest ? 'Gestern' : WD[new Date(d.d+'T12:00:00Z').getUTCDay()]}<div class="nightrain">gemessen<i class="chev">›</i></div></div><div class="ic">${icon(k, 1)}</div><div class="pc mm">${rain}</div>
    <div class="mn">${r0(o.tmin)}°</div><div class="bar"><i style="left:${l}%;width:${w}%;background:linear-gradient(90deg,${tempColor(o.tmin)},${tempColor(o.tmax)})"></i></div><div class="mx">${r0(o.tmax)}°</div></div>
    <div class="detail" id="detH"></div>`;
}
// Gestern in der Niederschlagsansicht: gemessener Niederschlag je Stunde (Schnee, wenn unter 1 °C gemessen)
function histPRow(R){
  const H = R.ST && R.ST.hist; if(!H || !H.days.length) return '';
  const d = H.days[H.days.length-1];
  const yest = new Date(Date.parse(R.days[0].d + 'T12:00:00Z') - 864e5).toISOString().slice(0,10);
  if(!d.obsP || d.obsP.filter(v => v != null).length < 20) return '';
  const hours = d.obsP.map((v, j) => ({prcp: v, pr: 1, temp: d.obsH[j], snowT: d.obsH[j] != null && d.obsH[j] < 1}));
  const W = 240, HT = 26, cw = W/24; let bars = '', total = 0;
  hours.forEach((h, j) => { const v = h.prcp || 0; total += v; if(v < 0.03) return;
    const col = h.snowT ? '#ff9fd6' : h.temp != null && h.temp < 2 ? '#b49bff' : '#6fb6f2';
    const bh = Math.max(2.5, Math.sqrt(Math.min(v, 3)/3)*(HT - 3));
    bars += `<rect x="${(j*cw + 1).toFixed(1)}" y="${(HT - bh).toFixed(1)}" width="${(cw - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="${col}"/>`; });
  const day = `<rect x="${8*cw}" y="0" width="${12*cw}" height="${HT}" class="dayf"/>`;
  const ticks = [6, 12, 18].map(hh => `<line x1="${hh*cw}" x2="${hh*cw}" y1="${HT - 3}" y2="${HT}" class="tk"/>`).join('');
  const tot = total < 0.1 ? '<span class="dry">trocken</span>' : `${fmt1(total)}&nbsp;mm<span class="amt">gemessen</span>`;
  return `<div class="row past pm"><div class="d">${d.d === yest ? 'Gestern' : WD[new Date(d.d+'T12:00:00Z').getUTCDay()]}<div class="nightrain">gemessen<i class="chev">›</i></div></div><span></span>
    <div class="ptl"><svg viewBox="0 0 ${W} ${HT}" preserveAspectRatio="none">${day}${ticks}${total < 0.1 ? '' : bars}</svg></div><div class="ptot">${tot}</div></div>
    <div class="detail" id="detH"></div>`;
}
function toggleHist(forceOpen){
  const el = document.getElementById('detH'), H = state.res && state.res.ST && state.res.ST.hist; if(!el || !H) return;
  if(histK == null || histK >= H.days.length) histK = H.days.length - 1;
  el.innerHTML = histDetail(H, histK);
  el.classList.toggle('open', forceOpen === true ? true : !el.classList.contains('open'));
  const pr = document.querySelector('.days .row.past'); if(pr) pr.classList.toggle('open', el.classList.contains('open'));
  toggleHistBind(el, H);
}
function toggleHistBind(el, H){ el.querySelectorAll('[data-k]').forEach(b => b.onclick = ev => { ev.stopPropagation(); histK = +b.dataset.k; el.innerHTML = histDetail(H, histK); toggleHistBind(el, H); }); }
function histChart(d){
  const W = 300, L = 26, Rr = 40, top = 14, Ht = 104, gap = 30, Hp = 34, all = [...d.obsH, ...d.ourH].filter(v => v != null);
  if(all.length < 10) return '';
  const x = h => L + h/23*(W-L-Rr);
  // Temperatur
  const lo0 = Math.min(...all), hi0 = Math.max(...all), stp = hi0 - lo0 <= 5 ? 1 : hi0 - lo0 <= 12 ? 2 : 5;
  const lo = Math.floor((lo0 - .5)/stp)*stp, hi = Math.ceil((hi0 + .5)/stp)*stp;
  const y = t => top + (hi - t)/(hi - lo)*(Ht - top);
  const line = (a, attrs) => { let p = '', pen = false; a.forEach((v,h) => { if(v == null){ pen = false; return; } p += (pen ? 'L' : 'M') + x(h).toFixed(1) + ' ' + y(v).toFixed(1); pen = true; }); return `<path d="${p}" fill="none" ${attrs}/>`; };
  let grid = '';
  for(let t = lo; t <= hi + 1e-9; t += stp){
    const z = Math.abs(t) < 1e-9;
    grid += `<line x1="${L}" x2="${W-Rr}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="${z ? '#9fd3ff' : 'rgba(243,238,228,.13)'}" stroke-width="${z ? 1.4 : 1}"${z ? '' : ' stroke-dasharray="2 3"'}/>`
          + `<text x="${L-4}" y="${(y(t)+3).toFixed(1)}" text-anchor="end"${z ? ' style="fill:#9fd3ff"' : ''}>${String(t).replace('-', '−')}°</text>`;
  }
  // Niederschlag: eigener Bereich darunter, gleiche Zeitachse, eigene Skala in mm pro Stunde
  const pv = [...d.obsP, ...d.ourP].filter(v => v != null), pm = Math.max(...pv, 0);
  const wetDay = pm >= 0.05, p0 = Ht + gap, pTop = [0.5, 1, 2, 5, 10, 20, 50].find(v => v >= pm) || 50;
  const yp = v => p0 + Hp - Math.min(1, v/pTop)*Hp;
  let pgrid = '', pbars = '';
  if(wetDay){
    // eigener, abgesetzter Bereich: Überschrift, Skala rechts (die Temperaturskala steht links)
    pgrid = `<line x1="0" x2="${W}" y1="${Ht+10}" y2="${Ht+10}" stroke="rgba(243,238,228,.22)"/>`
          + `<rect x="${L}" y="${p0}" width="${W-L-Rr}" height="${Hp}" fill="rgba(124,196,255,.06)"/>`
          + `<text x="0" y="${p0-5}" class="ph">Niederschlag pro Stunde</text>`
          + [pTop, pTop/2].map(v => `<line x1="${L}" x2="${W-Rr}" y1="${yp(v)}" y2="${yp(v)}" stroke="rgba(124,196,255,.22)" stroke-dasharray="2 3"/><text x="${W}" y="${yp(v)+3}" text-anchor="end" class="pl">${v.toLocaleString('de-DE')} mm</text>`).join('')
          + `<line x1="${L}" x2="${W-Rr}" y1="${yp(0)}" y2="${yp(0)}" stroke="rgba(243,238,228,.3)"/>`;
    const bw = (W-L-Rr)/24*0.62;
    pbars = d.obsP.map((v,h) => v > 0.05 ? `<rect x="${(x(h)-bw/2).toFixed(1)}" y="${yp(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(p0+Hp-yp(v)).toFixed(1)}" rx="1" fill="#7cc4ff"/>` : '').join('')
          + d.ourP.map((v,h) => v > 0.05 ? `<rect x="${(x(h)-bw/2).toFixed(1)}" y="${yp(v).toFixed(1)}" width="${bw.toFixed(1)}" height="${(p0+Hp-yp(v)).toFixed(1)}" rx="1" fill="none" stroke="#d9b26f" stroke-width="1.2" stroke-dasharray="2 2"/>` : '').join('');
  }
  const Hb = wetDay ? p0 + Hp : Ht;
  const win = `<rect x="${x(WIN_START)}" y="0" width="${x(WIN_END)-x(WIN_START)}" height="${Ht}" fill="rgba(243,238,228,.06)"/>`
            + (wetDay ? `<rect x="${x(WIN_START)}" y="${p0}" width="${x(WIN_END)-x(WIN_START)}" height="${Hp}" fill="rgba(243,238,228,.06)"/>` : '')
            + `<text x="${(x(WIN_START)+x(WIN_END))/2}" y="9" text-anchor="middle" class="wl">Tageswerte 8–20 Uhr</text>`;
  const ticks = [[0,'0 Uhr','start'],[6,'6','middle'],[12,'12','middle'],[18,'18','middle'],[23,'24','end']].map(([h,t,a]) => `<text x="${x(h)}" y="${Hb+13}" text-anchor="${a}">${t}</text>`).join('');
  return `<svg class="histchart" viewBox="0 0 ${W} ${Hb+16}">${win}${grid}${pgrid}${pbars}${line(d.ourH, 'stroke="#d9b26f" stroke-width="2" stroke-dasharray="5 4"')}${line(d.obsH, 'stroke="#f3eee4" stroke-width="2.4" stroke-linejoin="round"')}${ticks}</svg>
    <div class="histleg"><span><i class="m"></i>gemessen</span><span><i class="f"></i>App-Prognose vom Vortag</span>${wetDay ? '<span><i class="r"></i>Niederschlag gemessen</span>' : '<span>kein Niederschlag</span>'}</div>`;
}
// Rangregel im Rückblick: zuerst Hoch+Tief (gerundet), bei Gleichstand Niederschlag (0,1 mm), dann exakte Temperatur-Abweichung
function histCmp(o){
  const err = m => Math.abs(m.tmax - o.tmax) + Math.abs(m.tmin - o.tmin);
  const re = m => Math.abs(Math.round(m.tmax) - Math.round(o.tmax)) + Math.abs(Math.round(m.tmin) - Math.round(o.tmin));
  const rr = m => m.rain == null || o.rain == null ? Infinity : Math.abs(Math.round(m.rain*10) - Math.round(o.rain*10));
  return (a, b) => re(a) - re(b) || rr(a) - rr(b) || err(a) - err(b);
}
function histDetail(H, k){
  const d = H.days[k], o = d.o, f = d.f, st = state.res.ST.station;
  const mm = v => v == null ? '–' : v < 0.05 ? 'trocken' : fmt1(v) + '\u00a0mm';
  const dv = (a, b) => { const x = Math.round(a) - Math.round(b); return x === 0 ? 'getroffen' : `${Math.abs(x)}° zu ${x > 0 ? 'warm' : 'kalt'}`; };
  const wetO = o.rain != null && o.rain >= 0.5, wetF = f.rain != null && f.rain >= 0.5;
  const rainV = o.rain == null || f.rain == null ? '' : wetO === wetF ? (wetO ? 'Niederschlag richtig vorhergesagt' : 'kein nennenswerter Niederschlag, wie vorhergesagt')
    : wetO ? (f.rain >= 0.1 ? 'mehr Niederschlag als vorhergesagt' : 'Niederschlag nicht vorhergesagt')
           : (o.rain >= 0.05 ? 'weniger Niederschlag als vorhergesagt' : 'Niederschlag vorhergesagt, blieb aber trocken');
  const nm = id => (MODELS.find(m => m.id === id) || {name:id}).name;
  const err = m => Math.abs(m.tmax - o.tmax) + Math.abs(m.tmin - o.tmin);
  // Platzierung nach Treffsicherheit (Abweichung bei Hoch + Tief), die App-Prognose zählt mit
  // Platz = 1 + Anzahl der Vorhersagen, die echt besser lagen (gleich gute teilen sich den Platz)
  const cmp = histCmp(o);
  const appM = {tmin:f.tmin, tmax:f.tmax, rain:f.rain}, pool = [appM, ...d.models];
  const place = m => { const k = 1 + pool.filter(x => cmp(x, m) < 0).length; return k <= 3 ? `<i class="rank r${k}">${k}</i>` : '<i class="rank"></i>'; };
  const rows = d.models.slice().sort((a,b) => cmp(a, b) || err(a) - err(b)).map(m => `<div class="hrow"><div class="n">${place(m)}${mLabel(MODELS.find(x => x.id === m.id) || {id:m.id, name:nm(m.id)})}</div><div>${r0(m.tmin)}°</div><div>${r0(m.tmax)}°</div><div>${m.rain == null ? '–' : fmt1(m.rain)}</div></div>`).join('');
  const nav = `<div class="histnav">${k > 0 ? `<button data-k="${k-1}" aria-label="Tag davor">‹</button>` : '<span></span>'}<b>${fmtDay(d.d)}</b>${k < H.days.length-1 ? `<button data-k="${k+1}" aria-label="Tag danach">›</button>` : '<span></span>'}</div>`;
  return `${nav}
    ${histChart(d)}
    <div class="dline">App-Prognose: Höchstwert ${dv(f.tmax, o.tmax)}, Tiefstwert ${dv(f.tmin, o.tmin)}${rainV ? ', ' + rainV : ''}.</div>
    ${H.standing ? `<div class="dline" style="margin-top:6px">Bilanz der letzten ${H.standing.days} Tage: App-Prognose auf <b>Platz ${H.standing.place} von ${H.standing.of}</b>.</div>` : ''}
    <div class="dsec">Vorhersagen vom Vortag (8–20 Uhr)</div>
    <div class="hrow head"><div class="n"></div><div>Tief</div><div>Hoch</div><div>mm</div></div>
    <div class="hrow obs"><div class="n"><i class="rank"></i>Gemessen</div><div>${r0(o.tmin)}°</div><div>${r0(o.tmax)}°</div><div>${o.rain == null ? '–' : fmt1(o.rain)}</div></div>
    <div class="hrow cons"><div class="n">${place(appM)}App-Prognose</div><div>${r0(f.tmin)}°</div><div>${r0(f.tmax)}°</div><div>${f.rain == null ? '–' : fmt1(f.rain)}</div></div>
    ${rows}
    <div class="hint" style="margin-top:6px"><i class="rank r1">1</i><i class="rank r2">2</i><i class="rank r3">3</i> Platz nach Hoch und Tief, bei Gleichstand nach Niederschlag.${st ? ` Gemessen: ${esc(st.name)}.` : ''}</div>`;
}

// Tagesdetail: Inhalt wird beim ersten Öffnen erzeugt
function toggleDetail(i, forceOpen){
  const el = document.getElementById('det' + i); if(!el || !state.res || !state.res.days[i]) return;
  const fresh = !el.innerHTML;
  if(fresh) el.innerHTML = dayDetail(state.res.days[i], i);
  el.classList.toggle('open', forceOpen === true ? true : !el.classList.contains('open'));
  // Pfeil an der Tageszeile dreht sich mit (zeigt, dass man Tage antippen kann; Wunsch Christian 28.12.2026)
  const row = document.querySelector(`.days .row[data-i="${i}"]`); if(row) row.classList.toggle('open', el.classList.contains('open'));
  // Tagesverlauf beim ersten Öffnen auf 7 Uhr stellen (die Nacht liegt links)
  if(fresh){ const hc = el.querySelector('.hchart'); if(hc) hc.scrollLeft = 7*46; }
}
function dayDetail(d, i){
  const F = d.fullDay;
  if(isSimple()) return simpleDayDetail(d, F);
  const hrs = hourChart(F.hours, {cw: 46, iconSize: 26, wind: true, clouds: true});
  const mm = v => v==null ? '–' : (v<0.05 ? 'trocken' : fmt1(v)+'\u00a0mm');
  const lo = Math.min(...d.byModel.map(x=>x.tmin), d.tmin), hi = Math.max(...d.byModel.map(x=>x.tmax), d.tmax), sp = Math.max(1, hi-lo);
  const bar = (a,b) => `<div class="bar"><i style="left:${(a-lo)/sp*100}%;width:${Math.max((b-a)/sp*100,4)}%;background:linear-gradient(90deg,${tempColor(a)},${tempColor(b)})"></i></div>`;
  const maxShare = Math.max(...d.byModel.map(x=>x.share));
  const rows = d.byModel.slice().sort((a,b)=>b.share-a.share).map(x => `<div class="mrow">
    <div class="n">${mLabel(x.m)}</div>
    <div class="r">${r0(x.tmin)}°</div>${bar(x.tmin,x.tmax)}<div>${r0(x.tmax)}°</div>
    <div class="r">${x.psum==null?'–':fmt1(x.psum)}</div>
    ${inflCell(x.share, maxShare)}</div>`).join('');
  return `
    <div class="dsec">Tagesverlauf 0–24 Uhr</div><div class="dcap">Fläche um die Kurve: mögliche Abweichung</div>
    ${hrs}
    ${dayKV(d, F, false)}
    ${certainty(d)}
    <div class="dsec">Die einzelnen Vorhersagen · 8–20 Uhr</div>
    <div class="mrow head"><div></div><div class="r">Tief</div><div></div><div>Hoch</div><div class="r">mm</div><div></div></div>
    <div class="mrow cons"><div class="n">App-Prognose</div><div class="r">${r0(d.tmin)}°</div>${bar(d.tmin,d.tmax)}<div>${r0(d.tmax)}°</div><div class="r">${fmt1(d.psum)}</div><div></div></div>
    <div class="mcap">Anteil an der App-Prognose</div>
    ${rows}
    <div class="mnote">Der Anteil gilt für die Temperatur, für Niederschlag wird eigens gewichtet.</div>`;
}

// Tagesdetail der einfachen Ansicht: nur die Vorhersage (Stunden mit Symbol und Temperatur, Tageswerte), keine Einzelvorhersagen
function simpleDayDetail(d, F){
  return `<div class="sday">${hourChart(F.hours, {cw: 46, iconSize: 26, st: true})}${dayKV(d, F, true)}</div>`;
}
// Tageswerte (ganzer Tag, in Klammern 8–20 Uhr wie in der Liste); einfach: ohne Spanne der Einzelvorhersagen bei der Sonne
function dayKV(d, F, simple){
  const mm = v => v==null ? '–' : (v<0.05 ? 'trocken' : fmt1(v)+'\u00a0mm');
  return `<div class="kv">
      <div>Temperatur</div><div>${r0(F.tmin)}° bis ${r0(F.tmax)}°${r0(F.tmin) !== r0(d.tmin) || r0(F.tmax) !== r0(d.tmax) ? ` <span class="nw">(8–20 Uhr: ${r0(d.tmin)}° bis ${r0(d.tmax)}°)</span>` : ''}</div>
      <div>Niederschlag</div><div>${(() => { const rest = (F.pEarly||0) + (F.pLate||0);
        return d.psum < 0.05 && rest < 0.05 ? 'trocken' : rest < 0.05 ? mm(d.psum) : `${mm(d.psum + rest)} <span class="nw">(8–20 Uhr: ${mm(d.psum)})</span>`; })()}</div>
      ${d.sunH!=null ? `<div>Sonne</div><div>${d.sunH<0.1 ? 'keine' : d.sunH<0.5 ? 'kaum' : 'etwa ' + Math.round(d.sunH) + ' h'}${!simple && d.sunM.length>=2 && Math.round(Math.max(...d.sunM)) > Math.round(Math.min(...d.sunM)) ? ` <span>· je nach Vorhersage ${Math.round(Math.min(...d.sunM))}–${Math.round(Math.max(...d.sunM))} h</span>` : ''}</div>` : ''}
    </div>`;
}

// Stunden als Diagramm: Uhrzeit, Symbol, Temperaturkurve mit Spanne der Ensembles, darunter Niederschlagsbalken (Höhe = Menge)
function hourChart(hours, {cw = 54, first = null, iconSize = 30, wind = false, clouds = false, temp = true, rain = true, icons = true, st = false} = {}){
  const n = hours.length; if(!n) return '';
  const gid = 'tg' + (hourChart.k = (hourChart.k || 0) + 1);
  const W = n*cw, HT = 58, HR = 30, x = j => j*cw + cw/2;
  const T = hours.map(h => h.temp), lo = hours.map(h => h.temp != null && h.tq ? h.temp + h.tq[0] : h.temp), hi = hours.map(h => h.temp != null && h.tq ? h.temp + h.tq[1] : h.temp);
  const vals = [...T, ...lo, ...hi].filter(v => v != null); if(!vals.length) return '';
  let mn = Math.min(...vals), mx = Math.max(...vals); if(mx - mn < 4){ const c = (mx+mn)/2; mn = c - 2; mx = c + 2; }
  const y = v => 20 + (1 - (v - mn)/(mx - mn))*(HT - 28);
  const pts = hours.map((h,j) => h.temp == null ? null : [x(j), y(h.temp)]);
  const path = pts.reduce((a, p, j) => p ? a + (a && pts[j-1] ? ' L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1) : a, '');
  const band = hours.every(h => h.tq) ? 'M' + hours.map((h,j) => `${x(j).toFixed(1)} ${y(hi[j]).toFixed(1)}`).join(' L') + ' L' + hours.map((h,j) => `${x(j).toFixed(1)} ${y(lo[j]).toFixed(1)}`).reverse().join(' L') + 'Z' : '';
  const out = hours.map(h => { const hh = +h.t.slice(11,13); return hh < WIN_START || hh > WIN_END; });
  const lbl = pts.map((p,j) => p ? `<text x="${p[0]}" y="${(p[1] - 7).toFixed(1)}" class="${out[j] ? 'o' : ''}">${r0(hours[j].temp)}°</text><circle cx="${p[0]}" cy="${p[1].toFixed(1)}" r="2.4"/>` : '').join('');
  // Regen: Höhe nach Menge (Wurzelskala, volle Höhe bei 2 mm/h), Farbe nach Art, Zahl = mm; unsichere Stunden blasser
  const bars = hours.map((h,j) => { const v = h.prcp || 0; if(v < 0.05 || (h.pr != null && h.pr < 0.2)) return '';
    const col = pcolOf([h]);
    const bh = Math.max(2, Math.sqrt(Math.min(v, 2)/2)*(HR - 14)), op = h.pr != null ? 0.3 + 0.7*h.pr : 1;
    const pr = `<text x="${x(j)}" y="${HR - 1}" class="pr">${fmt1(v)}</text>`;
    return `<rect x="${x(j) - 9}" y="${(HR - 14 - bh).toFixed(1)}" width="18" height="${bh.toFixed(1)}" rx="2" fill="${col}" fill-opacity="${op.toFixed(2)}"/>${pr}`; }).join('');
  const heads = hours.map((h,j) => { const hh = +h.t.slice(11,13);
    // „17 Uhr“ statt „17“; um Mitternacht (nicht am Anfang) der neue Wochentag, damit der Tageswechsel erkennbar ist
    const newDay = j > 0 && hh === 0, lab = j === 0 && first ? first : newDay ? WD[new Date(h.t.slice(0,10) + 'T12:00Z').getUTCDay()] : `${hh}`;
    return `<div class="hc ${out[j] ? 'out' : ''}${newDay ? ' nd' : ''}" style="width:${cw}px"><div class="t">${lab}</div>${!icons ? '' : j === 0 && first ? `<span class="nowi">${(c => icon(c.k, c.n))(nowCond(state.res))}</span>` : (c => icon(c.k, c.n))(hourCond(h))}${st ? `<b class="st">${h.temp == null ? '' : r0(h.temp) + '°'}</b>` : ''}</div>`; }).join('');
  return `<div class="hchart${st ? ' main' : ''}"><div class="hin" style="width:${W}px;--ic:${iconSize}px"><div class="hheads">${heads}</div>
    ${temp ? '' : '<!--'}<svg class="htemp" viewBox="0 0 ${W} ${HT}" style="width:${W}px;height:${HT}px">${band ? `<path d="${band}" class="band"/>` : ''}<path d="${path}" class="line" style="stroke:url(#${gid})"/>
      <defs><linearGradient id="${gid}" x1="0" x2="${W}" gradientUnits="userSpaceOnUse">${hours.map((h,j) => h.temp == null ? '' : `<stop offset="${(x(j)/W).toFixed(3)}" stop-color="${tempColor(h.temp)}"/>`).join('')}</linearGradient></defs>${lbl}</svg>${temp ? '' : '-->'}
    ${rain && bars ? `<div class="hwl hrl"><span class="rl"><em>Niederschlag in mm</em></span></div><svg class="hrain" viewBox="0 0 ${W} ${HR}" style="width:${W}px;height:${HR}px"><line x1="0" x2="${W}" y1="${HR - 14}" y2="${HR - 14}" class="base"/>${bars}</svg>` : ''}
    ${wind ? windRow(hours, cw) : ''}${clouds ? cloudRows(hours, cw) : ''}</div></div>`;
}

// Windzeile: Pfeil (wohin der Wind weht), Mittelwind, darunter Böen – kräftige Böen hervorgehoben
function windRow(hours, cw){
  return `<div class="hwl"><span class="rl"><em>Wind in km/h · Pfeil zeigt, wohin er weht</em></span></div><div class="hwind">${hours.map(h => { const w = h.wind;
    return `<div class="wc" style="width:${cw}px">${h.wdir != null && w >= 2 ? windArrow(h.wdir) : '<i class="calm">·</i>'}<b>${r0(w)}</b></div>`; }).join('')}</div>
    <div class="hwl"><span class="rl"><em>Böen in km/h</em></span></div><div class="hwind hgust">${hours.map(h => { const g = h.gust;
    return `<div class="wc" style="width:${cw}px"><span class="${g >= 60 ? 'g3' : g >= 45 ? 'g2' : ''}">${r0(g)}</span></div>`; }).join('')}</div>`;
}
// Sonne je Stunde (Bewölkung zeigen die Symbole; ein eigenes Wolkenband widersprach oft der Sonnenzeile)
function cloudRows(hours, cw){
  // durchgehendes Band wie bei meteoblue: je kräftiger das Grau, desto bewölkter
  const col = `<div class="hcl cband"><span class="rl"><em>Bewölkung</em></span>${hours.map(h => { const v = h.cloud == null ? 0 : h.cloud/100;
    return `<i style="width:${cw}px"><b style="opacity:${(0.06 + 0.94*v).toFixed(2)}"></b></i>`; }).join('')}</div>`;
  // Sonne je Stunde: tagsüber eine blasse Spur (so ist auch „keine Sonne“ sichtbar), gelbe Füllung = Anteil der Stunde mit Sonne;
  // Sonne, die nur bei Auflösung des Hochnebels käme: gestrichelt statt gefüllt. Nachts keine Spur.
  const tot = hours.reduce((a, h) => a + (h.sun || 0), 0)/3600;
  const cap = tot < 0.1 ? 'Sonne · keine erwartet' : 'Sonne · gelb: Anteil der Stunde mit Sonne';
  const sun = `<div class="hwl"><span class="rl"><em>${cap}</em></span></div><div class="hcl sunr">${hours.map(h => { const v = h.sun == null ? 0 : Math.min(1, h.sun/3600), maybe = h.stratus && h.cloudModel != null && !h.sunMeasured;
    if(!h.isDay && v < 0.05) return `<i style="width:${cw}px"></i>`;
    return `<i style="width:${cw}px"><span class="trk"><b class="${maybe ? 'mb' : ''}" style="width:${v < 0.05 ? 0 : Math.max(18, Math.round(v*100))}%"></b></span></i>`; }).join('')}</div>`;
  return `<div class="hclouds">${sun}</div>`;
}

// 10-Tage-Liste: Ansicht „Temperatur“ (t) oder „Niederschlag“ (p), wird gemerkt
const dmode = () => !isSimple() && store.get('wx:dmode') === 'p' ? 'p' : 't';   // in der einfachen Ansicht immer Temperatur
// Niederschlags-Zeitleiste 0–24 Uhr: 24 Stundenbalken (Höhe = Menge, Farbe = Art, Blässe = Unsicherheit), Tagesfeld 8–20 Uhr hell
function precipLine(d, di){
  const F = d.fullDay, H = F && F.hours && F.hours.length >= 20 ? F.hours : null;
  if(!H) return '<div class="ptl"></div><div class="ptot"></div>';
  const W = 240, HT = 26, cw = W/24;
  let bars = '', total = 0, wet = 0, pmax = 0;
  // „nass“ zählt nur, wenn die Mehrheit der Wetterdienste in dieser Stunde Niederschlag rechnet – nicht schon,
  // weil der Mittelwert über viele Dienste den Regen gleichmäßig über den Tag verschmiert
  H.forEach(h => { const v = h.prcp || 0; total += v; if(v >= 0.1 && (h.pr == null || h.pr >= 0.5)) wet++; if(v >= 0.05 && h.pr != null) pmax = Math.max(pmax, h.pr); });
  // ab dem dritten Tag 3-Stunden-Blöcke: so weit voraus rechnen die Dienste nur in 3–6-Stunden-Schritten,
  // gleich hohe Stundenbalken würden eine Genauigkeit vortäuschen, die es nicht gibt
  const step = di >= 2 ? 3 : 1;
  for(let j = 0; j < H.length; j += step){
    const G = H.slice(j, j + step), v = G.reduce((s, h) => s + (h.prcp || 0), 0)/G.length;
    if(v < 0.03) continue;
    const prs = G.filter(h => h.pr != null).map(h => h.pr), pr = prs.length ? prs.reduce((s, x) => s + x, 0)/prs.length : null;
    const col = pcolOf(G);
    const bh = Math.max(2.5, Math.sqrt(Math.min(v, 3)/3)*(HT - 3)), op = pr != null ? 0.25 + 0.75*pr : 1;
    bars += `<rect x="${(j*cw + 1).toFixed(1)}" y="${(HT - bh).toFixed(1)}" width="${(G.length*cw - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="${col}" fill-opacity="${op.toFixed(2)}"/>`;
  }
  const day = `<rect x="${8*cw}" y="0" width="${12*cw}" height="${HT}" class="dayf"/>`;
  const ticks = [6, 12, 18].map(hh => `<line x1="${hh*cw}" x2="${hh*cw}" y1="${HT - 3}" y2="${HT}" class="tk"/>`).join('');
  if(total < 0.2) bars = '';
  const word = total < 0.2 ? '' : pmax < 0.5 ? 'vielleicht' : total < 0.3 ? 'wenig' : wet >= 12 ? 'anhaltend' : wet >= 4 ? 'zeitweise' : 'Schauer';
  return `<div class="ptl"><svg viewBox="0 0 ${W} ${HT}" preserveAspectRatio="none">${day}${ticks}${bars}</svg></div>
    <div class="ptot${word === 'vielleicht' ? ' maybe' : ''}">${total < 0.2 ? '<span class="dry">trocken</span>' : `${fmt1(total)}&nbsp;mm<span class="amt">${word}</span>`}</div>`;
}


// Wahrscheinlichkeit für mindestens 0,5 mm zwischen 8 und 20 Uhr, auf 10 % gerundet (Wunsch Christian 23.12.2026)
const pct = d => Math.round((d.pprob||0)*10)*10;

// Regenbalken: nur sichtbar, wenn in den nächsten 2 Stunden laut Radar Regen fällt
function rainChart(R){
  const NC = R.NC; if(!NC) return '';
  const now = Date.now(), fr = NC.frames.filter(f => f.ms >= now - 5*60e3 && f.ms <= now + 120*60e3);
  const ch = NC.change();
  if(fr.length < 6 || !(NC.rateNow >= 0.1 || (ch && ch.wet))) return '';
  // Balkenhöhe mit fester Skala (Wurzel, voll bei 10 mm/h) ohne Achse: leichter Regen bleibt niedrig, keine Scheingenauigkeit
  const W = 300, H = 46, L0 = 0, R0 = 0, top = 4, bw = (W - L0 - R0)/fr.length;
  const mx = Math.max(...fr.map(f => f.mm*12));
  const y = v => H - Math.min(1, Math.sqrt(v/10))*(H - top);
  // Farbe nach Niederschlagsart: jetzt gemessen, später nach vorhergesagter Temperatur
  const PCOL = {Regen:'#a9dcff', Schnee:'#ff9fd6', Schneeregen:'#b49bff', Niederschlag:'#a9c3da', Graupel:'#ffd447', Hagel:'#ffa43d', 'gefrierender Regen':'#45e285'};
  const used = new Set();
  const bars = fr.map((f,i) => { const v = f.mm*12; if(v <= 0) return ''; const h = Math.max(1.5, H - y(v));
    const P = f.ms <= now + 20*60e3 ? ptypeAt(R, R.nowIdx, true) : ptypeAt(R, R.nowIdx + Math.round((f.ms - now)/3600e3));
    used.add(P.noun);
    return `<rect x="${(L0 + i*bw + 0.8).toFixed(1)}" y="${(H-h).toFixed(1)}" width="${(bw-1.6).toFixed(1)}" height="${h.toFixed(1)}" rx="1.2" fill="${PCOL[P.noun] || '#7fb8e6'}"/>`; }).join('');
  const kinds = [...used].filter(k => k !== 'Regen' || used.size > 1);
  const grid = `<line x1="0" x2="${W-R0+2}" y1="${H-0.5}" y2="${H-0.5}" stroke="rgba(243,238,228,.25)"/>`;
  // gleiche Einteilung wie im Kopf; wird es später stärker als jetzt, beides nennen; hört es bald auf, stattdessen das Ende nennen
  const snowNow = ptypeAt(R, R.nowIdx, true).noun === 'Schnee', sMax = strength(Math.max(mx, NC.rateNow), snowNow), sNow = NC.rateNow >= 0.1 ? strength(NC.rateNow, snowNow) : sMax;
  // Art nennen, wenn sie eindeutig ist („Regen“ ist kürzer und klarer als „Niederschlag“)
  const what = used.size === 1 && used.has('Regen') ? 'Regen' : used.size === 1 && used.has('Schnee') ? 'Schneefall' : 'Niederschlag';
  const word = sNow < sMax && ch && !ch.wet ? `Zeitweise ${STRONG[sMax].toLowerCase()} ${what} bis ${ch.at.replace(/^0/, '')} Uhr`
    : sNow < sMax ? `Erst ${STRONG[sNow].toLowerCase()}, dann ${STRONG[sMax].toLowerCase()} ${what}`
    : `${STRONG[sMax]} ${what}${ch ? ` ${ch.wet ? 'ab' : 'bis'} ca. ${ch.at.replace(/^0/, '')} Uhr` : ''}`;
  const t = ms => new Date(ms).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
  // einfache Ansicht: nur die Textzeile, und nur wenn der Niederschlag in den nächsten 2 Stunden beginnt oder endet (Klasse chg)
  return `<div class="rain2h${ch ? ' chg' : ''}"><div class="rhead">Nächste 2 Stunden · Radar</div><div class="rlab"><i class="rd">${DROPSYM}</i>${word}${kinds.length ? '<span class="rk"><br>' + kinds.map(k => `<i class="pk" style="background:${PCOL[k]}"></i>${k === 'Niederschlag' ? 'Regen oder Schnee' : k}`).join(' ') + '</span>' : ''}</div><svg viewBox="0 0 ${W} ${H}">${grid}${bars}</svg>
    <div class="ax" style="padding-right:${(R0/W*100).toFixed(1)}%"><span>Jetzt</span><span>${t(now+30*60e3)}</span><span>${t(now+60*60e3)}</span><span>${t(now+90*60e3)}</span><span>${t(now+120*60e3)}</span></div></div>`;
}

// Warnungen: in Deutschland (DWD) und Österreich (GeoSphere) amtlich, sonst eigene Hinweise aus den Modellen
// Amtliche Hochwasserwarnungen Bayern (tools/update-hochwasser.js, Zweig „live“); Zuordnung über die Kreisnummer aus der Warngebiets-Kennung des DWD
async function loadFlood(){
  const j = await getJSON('https://raw.githubusercontent.com/Mucmeister/wetter/live/hochwasser.json?t=' + Math.floor(Date.now()/3e5), 6000);
  const list = Object.entries(j.offices || {}).flatMap(([id, a]) => a.map(w => ({...w, id}))), key = JSON.stringify(list), changed = !state.flood || state.flood.key !== key;
  state.flood = {key, list};
  return changed && list.length > 0;
}
function floodBlock(R){
  const c = String((R.alerts && R.alerts.location && R.alerts.location.warn_cell_id) || '');
  if(!state.flood || c.length !== 9 || c.slice(1, 3) !== '09') return '';
  const kreis = +c.slice(3, 6), now = Date.now(), fmtT = iso => { const d = new Date(iso); return WD[d.getDay()] + ' ' + d.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'}); };
  const L = {1:['minor','Vorwarnung Hochwasser','Mit steigenden Wasserständen ist zu rechnen.'], 2:['moderate','Hochwasserwarnung','Flüsse und Bäche können über die Ufer treten.'], 3:['severe','Hochwasserwarnung für bebaute Gebiete','Auch Häuser und Straßen können überflutet werden.']};
  return state.flood.list.filter(w => w.ids.includes(kreis) && Date.parse(w.until) > now && L[w.level]).sort((a,b) => b.level - a.level).slice(0, 2).map(w => { const [cls, t, tx] = L[w.level];
    return `<div class="warn ${cls}"><b>⚠︎ ${t}</b><small>HND Bayern · ${Date.parse(w.from) > now ? 'ab ' + fmtT(w.from) + ' ' : ''}bis ${fmtT(w.until)} · Details ›</small>
      <div class="more">${tx} Gilt für ${esc(w.area)}.${w.issued ? ` Ausgegeben am ${fmtT(w.issued)} Uhr vom ${esc(w.office)}.` : ''}\n\n<a href="https://www.hnd.bayern.de/warnungen?id=${+w.id}&amp;warnungstyp=wwa" target="_blank" rel="noopener">Amtlichen Warntext lesen</a></div></div>`; }).join('');
}
function warnBlock(R){ return floodBlock(R) + wetterWarn(R); }
function wetterWarn(R){
  // „Mo 3 Uhr“, „Mo 3:30 Uhr“; ein Ende um Mitternacht heißt „Mo 24 Uhr“ statt „Di 00:00“ (Uhrzeiten ohne führende Null)
  const fmtT = (iso, end) => { let d = new Date(iso); const mid = end && d.getHours() === 0 && d.getMinutes() === 0; if(mid) d = new Date(d - 60e3);
    return WD[d.getDay()] + ' ' + (mid ? '24' : d.getHours()) + (d.getMinutes() && !mid ? ':' + String(d.getMinutes()).padStart(2,'0') : '') + ' Uhr'; };
  const A = R.alerts && R.alerts.alerts;
  if(A){
    const now = Date.now(), rank = {extreme:4, severe:3, moderate:2, minor:1};
    // gleiche Warnart zusammenfassen (DWD schickt oft mehrere Zeitabschnitte)
    const by = {};
    for(const a of A.filter(a => Date.parse(a.expires || a.onset) > now && a.status === 'actual' && a.category === 'met')){
      const k = a.event_de, b = by[k];
      if(!b) by[k] = {...a};
      else { if(a.onset < b.onset) b.onset = a.onset; if(a.expires > b.expires) b.expires = a.expires;
             if((rank[a.severity]||0) > (rank[b.severity]||0)){ b.severity = a.severity; b.description_de = a.description_de; b.instruction_de = a.instruction_de; } }
    }
    const act = Object.values(by).sort((a,b) => (rank[b.severity]||0) - (rank[a.severity]||0)).slice(0,3);
    return act.map(a => `<div class="warn ${a.severity}"><b>⚠︎ ${esc(cap(a.event_de))}</b><small>${esc(a.src || 'DWD')} · ${Date.parse(a.onset) > now ? 'ab ' + fmtT(a.onset) + ' ' : ''}bis ${fmtT(a.expires, true)} · Details ›</small>
      <div class="more">${esc(a.description_de || '')}${a.instruction_de ? '\n\n' + esc(a.instruction_de) : ''}</div></div>`).join('');
  }
  // Ausland: Hinweise aus dem Modell-Konsens der nächsten 48 Stunden
  const H = R.hourly.slice(R.nowIdx, R.nowIdx + 48), out = [];
  const g = Math.max(...H.map(h => h.gust || 0)); if(g >= 65) out.push(`Sturmböen bis ${r0(g)} km/h möglich`);
  let rr = 0; for(let i=0;i<H.length;i++){ let s=0; for(let j=i;j<Math.min(H.length,i+24);j++) s += H[j].prcp || 0; rr = Math.max(rr, s); }
  if(rr >= 25) out.push(`Starkregen möglich, bis ${r0(rr)} mm in 24 Stunden`);
  if(H.some(h => h.thunder >= 0.4)) out.push('Gewitter möglich');
  const tx = Math.max(...H.map(h => h.temp ?? -99)), tn = Math.min(...H.map(h => h.temp ?? 99));
  if(tx >= 32) out.push(`Hitze bis ${r0(tx)}°`); if(tn <= -10) out.push(`Strenger Frost bis ${r0(tn)}°`);
  if(!out.length) return '';
  return `<div class="warn hint"><b>Hinweis: ${out.join(' · ')}</b><small>Keine amtliche Warnung · Details ›</small>
    <div class="more">Amtliche Warnungen zeigt die App nur für Deutschland und Österreich. Übriges Europa: meteoalarm.org</div></div>`;
}
// Warntitel des DWD (GROSSBUCHSTABEN) in normale Schreibweise: Hauptwörter groß, Eigenschaftswörter und Bindewörter klein
const cap = t => String(t||'').toLowerCase().split(' ').map((w, i) => i && /^(mit|und|oder|vor|von|bis|(extrem|heftig|schwer|stark|leicht|orkanartig|ergiebig|streng|mäßig)(e|er|es|em|en)?)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

// Favoriten
const favs = () => store.get('wx:favs') || [];
const sameP = (a,b) => Math.abs(a.lat-b.lat) < 0.01 && Math.abs(a.lon-b.lon) < 0.01;
const isFav = p => favs().some(f => sameP(f,p));
function toggleFav(p){ const f = favs(); store.set('wx:favs', isFav(p) ? f.filter(x => !sameP(x,p)) : f.concat([{name:p.name, lat:p.lat, lon:p.lon, region:p.region}])); }
function favDots(p){ const f = favs(); if(f.length < 2) return ''; const i = f.findIndex(x => sameP(x,p));
  return `<div class="dots">${f.map((x,k) => `<i class="${k===i?'on':''}"></i>`).join('')}</div>`; }
// Wischen nach links/rechts wechselt zum nächsten gespeicherten Ort – überall auf der Seite, außer in Bereichen, die selbst
// waagerecht scrollen (Stundenleisten, Karte) und am Bildschirmrand (Zurück-Geste). Die Scrollposition bleibt erhalten.
function hScrolls(el){
  for(; el && el !== document.body; el = el.parentElement){
    if(el.matches && el.matches('input,textarea,select,#map,.mapwrap,.mapbar,#sheet')) return true;
    if(el.scrollWidth > el.clientWidth + 2){ const o = getComputedStyle(el).overflowX; if(o === 'auto' || o === 'scroll') return true; }
  }
  return false;
}
function swipeFavs(){
  let x0 = null, y0 = null, t0 = 0;
  window.addEventListener('touchstart', e => {
    x0 = null; if(e.touches.length !== 1) return;
    const t = e.touches[0];
    if(t.clientX < 24 || t.clientX > window.innerWidth - 24) return;
    if(document.body.classList.contains('mapopen') || $('#sheet').classList.contains('open') || hScrolls(e.target)) return;
    x0 = t.clientX; y0 = t.clientY; t0 = Date.now();
  }, {passive:true});
  window.addEventListener('touchend', e => {
    if(x0 == null) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; x0 = null;
    const f = favs(); if(f.length < 2 || Math.abs(dx) < 70 || Math.abs(dx) < 2*Math.abs(dy) || Date.now() - t0 > 700) return;
    let i = f.findIndex(x => sameP(x, state.place)); i = (i < 0 ? 0 : i + (dx < 0 ? 1 : -1) + f.length) % f.length;
    if(window.scrollY > 40){ state.keepScroll = window.scrollY; toast(`${f[i].name} · ${i + 1} von ${f.length}`); }
    setPlace(f[i]);
  }, {passive:true});
}

// Sicherheit der Temperatur: Breite der Spanne, in der 8 von 10 Rechenläufen liegen (die größere von Hoch und Tief)
const SURE = [[1.5,'vgood','sehr sicher'], [3,'good','sicher'], [4.5,'mid','etwas unsicher'], [6,'bad','unsicher'], [Infinity,'vbad','sehr unsicher']];
const innerSpread = d => { const v = (d.byModel || []).map(x => x.tmax).filter(x => x != null).sort((a,b) => a-b);
  return v.length >= 5 ? v[v.length-2] - v[1] : v.length >= 2 ? v[v.length-1] - v[0] : 0; };
const sureOf = d => d.range ? SURE.find(x => Math.max(d.range.width, d.range.lo[1] - d.range.lo[0], innerSpread(d)) <= x[0]).slice(1) : null;
// Sicherheit beim Niederschlag: wie klar die Wahrscheinlichkeit (8–20 Uhr) zu „ja“ oder „nein“ tendiert
const PSURE = [[0.9,'vgood','sehr sicher'], [0.8,'good','sicher'], [0.65,'mid','etwas unsicher'], [0,'bad','unsicher']];
const psureOf = d => { const p = Math.round(d.pprob*10)/10, a = Math.max(p, 1 - p); return PSURE.find(x => a >= x[0]).slice(1); };
function certainty(d){
  const rows = [], badges = [];
  if(d.range){ const c = sureOf(d); badges.push(`<span class="sure ${c[0]}">Temperatur ${c[1]}</span>`); }
  // Beim Niederschlag sagen, worauf sich die Sicherheit bezieht: trocken oder Niederschlag
  if(d.pprob != null){ const c = psureOf(d), p = Math.round(d.pprob*10)/10, what = c[0] === 'bad' ? 'Niederschlag' : p < 0.5 ? 'Trocken' : 'Niederschlag';
    badges.push(`<span class="sure ${c[0]}">${what} ${c[1]}</span>`); }
  // Spanne „a° bis b°“, bei gleichen Werten „etwa a°“
  const span = (a, b) => r0(a) === r0(b) ? `etwa ${r0(a)}°` : `${r0(a)}° bis ${r0(b)}°`;
  if(d.range){
    rows.push(['Höchstwert', `wahrscheinlich ${span(d.range.hi[0], d.range.hi[1])}`]);
    rows.push(['Tiefstwert', `wahrscheinlich ${span(d.range.lo[0], d.range.lo[1])}`]);
  }
  const wet = d.byModel.filter(x => x.psum != null && x.psum >= 1), dry = d.byModel.filter(x => x.psum != null && x.psum < 0.2);
  const names = a => a.map(x => shortName(x.m)).join(', ');   // gleiche Namen wie in der Tabelle darunter
  let rain = '';
  const few = d.byModel.length - wet.length - dry.length;   // dazwischen: nur wenig (0,2–1 mm)
  const n = d.byModel.length, mm1 = a => a.length === 1 ? `erwartet ${fmt1(a[0].psum)} mm` : 'erwarten mindestens 1 mm';
  // nur ein oder zwei Ausreißer: so sagen, statt „uneinig“
  if(wet.length && dry.length && wet.length <= 2 && dry.length >= 3*wet.length) rain = `Fast alle bleiben trocken, nur ${names(wet)} ${mm1(wet)}`;
  else if(wet.length && dry.length && dry.length <= 2 && wet.length >= 3*dry.length) rain = `Fast alle erwarten Niederschlag, nur ${names(dry)} ${dry.length === 1 ? 'bleibt' : 'bleiben'} trocken`;
  else if(wet.length && dry.length) rain = `Uneinig: ${wet.length} von ${n} Vorhersagen erwarten mindestens 1 mm <span>(${names(wet)})</span>, ${dry.length} ${dry.length === 1 ? 'bleibt' : 'bleiben'} trocken${few ? `, ${few} ${few === 1 ? 'erwartet' : 'erwarten'} nur wenig` : ''}`;
  else if(wet.length === n) rain = 'Alle Vorhersagen erwarten Niederschlag';
  else if(dry.length === n) rain = 'Alle Vorhersagen bleiben trocken';
  if(rain) rows.push(['Niederschlag', rain]);
  const s = d.byModel.slice().sort((a,b)=>a.tmax-b.tmax);
  if(s.length > 2 && s[s.length-1].tmax - s[0].tmax >= 2){
    const most = s.length >= 5 && r0(s[s.length-2].tmax) - r0(s[1].tmax) < r0(s[s.length-1].tmax) - r0(s[0].tmax);
    rows.push(['Je Dienst', `Höchstwert ${r0(s[0].tmax)}° <span>(${shortName(s[0].m)})</span> bis ${r0(s[s.length-1].tmax)}° <span>(${shortName(s[s.length-1].m)})</span>${most ? `, die meisten ${span(s[1].tmax, s[s.length-2].tmax).replace('etwa ', '')}` : ''}`]);
  }
  if(!badges.length && !rows.length) return '';
  return `<div class="dsec">Wie sicher ist die Vorhersage? <span class="dsub">8–20 Uhr</span></div>
    ${badges.length ? `<div class="dline sures">${badges.join('')}</div>` : ''}
    ${rows.length ? `<div class="kv cert">${rows.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join('')}</div>` : ''}`;
}

// Eine Zeile, die auch eingeklappt sichtbar bleibt
function teaser(R){
  const T = R.ST && R.ST.track;
  const base = `${R.avail.length} Vorhersagen, gewichtet nach Treffsicherheit`;
  if(T && (1 - T.ours/T.avg) >= 0.05) return `${base} · zuletzt <b>${Math.round((1 - T.ours/T.avg)*100)} % genauer</b> als der Durchschnitt.`;
  if(R.ST && R.ST.station) return `${base}, geprüft an der Messstation ${esc(R.ST.station.name)}.`;
  return `${base}.`;
}

function trackBlock(R){
  const S = R.ST;
  if(!S || !S.station) return `<div class="explain"><p>Für diesen Ort gibt es keine Messstation in der Nähe. Die Vorhersagen werden deshalb nur untereinander verglichen.</p></div>`;
  const st = S.station, T = S.track;
  const where = `<b>${esc(st.name)}</b> (${st.by}, ${fmt1(st.dist)} km entfernt${st.elev!=null? ', '+Math.round(st.elev)+' m':''})`;
  let html = `<div class="explain"><p>Geprüft an echten Messwerten: ${where}.</p>`;
  if(st.uhi && st.uhi.add) html += `<p><b>Stadtwärme berücksichtigt:</b> Die Station liegt außerhalb von ${esc(st.uhi.city)}, dieser Ort in der Stadt. Die Stadt ist im Schnitt ${fmt1(st.uhi.mean)}° wärmer, nachts ${fmt1(st.uhi.night)}° (Parallelmessung ${esc(st.uhi.ref)} ${esc(st.uhi.years)}). Das wird zu den Messwerten addiert${st.uhi.share < 100 ? `, am Stadtrand anteilig (hier zu ${st.uhi.share} %)` : ''}.</p>`;
  else if(st.uhi) html += `<p><b>Stadtwärme ausgeglichen:</b> Die Station steht in ${esc(st.uhi.city)}, dieser Ort liegt außerhalb. Städte sind nachts wärmer (hier im Schnitt ${fmt1(st.uhi.night)}°), das wird herausgerechnet.</p>`;
  // Ortskorrektur in einem Absatz: wie weit die Vorhersagen danebenlagen und wie viel davon zurzeit ausgeglichen wird
  const damped = S.alpha != null && S.alpha < 1, pc = damped ? Math.round(S.alpha*100) : 100;
  if(S.cityBias != null && Math.abs(S.cityBias) >= 0.3)
    html += `<p><b>Ortskorrektur:</b> Die Vorhersagen lagen hier zuletzt im Schnitt ${fmt1(Math.abs(S.cityBias))}° zu ${S.cityBias<0?'kalt':'warm'}${S.nightBias!=null && S.cityBias<0 && S.nightBias < S.cityBias-0.3 ? `, nachts bis ${fmt1(Math.abs(S.nightBias))}°` : ''}. ${!damped ? 'Das wird ausgeglichen.' : `Das wird für heute und morgen zurzeit ${pc === 0 ? 'nicht' : `nur zu ${pc} %`} ausgeglichen, weil die Korrektur zuletzt wenig geholfen hat, ab übermorgen voll.`}</p>`;
  else if(damped)
    html += `<p><b>Ortskorrektur:</b> für heute und morgen zurzeit ${pc === 0 ? 'ausgesetzt' : `nur zu ${pc} % wirksam`}, weil sie zuletzt wenig geholfen hat, ab übermorgen voll.</p>`;
    if(S.windK && (Math.abs(S.windK.w - 1) >= 0.05 || Math.abs(S.windK.g - 1) >= 0.05))
      html += `<p><b>Wind:</b> zuletzt ${S.windK.w >= 1 ? 'stärker' : 'schwächer'} als vorhergesagt${Math.sign(S.windK.w - 1) !== Math.sign(S.windK.g - 1) ? `, Böen ${S.windK.g >= 1 ? 'stärker' : 'schwächer'}` : ''}, das wird ausgeglichen.</p>`;
  if(S.rainK && Math.abs(1 - S.rainK) >= 0.15)
    html += `<p><b>Niederschlag:</b> Vorhergesagt wurden hier zuletzt rund ${Math.round(Math.abs(1 - S.rainK)*100)} % ${S.rainK < 1 ? 'zu viel' : 'zu wenig'}, das wird ausgeglichen.</p>`;
  html += `</div>`;
  if(T){
    const leads = T.leads || [{lead:1, ours:T.ours, avg:T.avg}];
    const f1 = v => v.toLocaleString('de-DE', {minimumFractionDigits:1, maximumFractionDigits:1});
    html += `<div class="dsec" style="padding:0 16px">Trefferbilanz · letzte ${T.days} Tage</div><div class="track">
      <div class="hrow head"><div class="n">Temperatur</div><div>App</div><div>Ø alle</div><div>Unterschied</div></div>` +
      // besser: um so viel % kleiner ist die Abweichung der App; schlechter: um so viel % größer
      leads.map(l => { const b = Math.round((1 - l.ours/l.avg)*100), w = Math.round((l.ours/l.avg - 1)*100);
        const diff = b > 0 ? `<div class="plus">${b} %<span class="sub">besser</span></div>` : w > 0 ? `<div class="minus">${w} %<span class="sub">schlechter</span></div>` : '<div>gleich</div>';
        return `<div class="hrow"><div class="n">${l.lead === 1 ? '1 Tag' : l.lead + ' Tage'} im Voraus</div><div class="us">±${f1(l.ours)}°</div><div>±${f1(l.avg)}°</div>${diff}</div>`; }).join('');
    if(T.rain){
      // Niederschlag als drei klare Zeilen: App, Durchschnitt der Modelle, bestes Einzelmodell
      const r = T.rain, bm = r.best && ALL_MODELS.find(m => m.id === r.best.id);
      const row = (label, hits, us) => `<div class="rrow${us ? ' us' : ''}"><div>${label}</div><div>${hits} von ${r.days} Tagen</div></div>`;
      html += `<div class="rhead">Niederschlag ja oder nein richtig (8–20 Uhr)</div>` +
        row('App', r.ours, true) + row('Ø alle', r.avg) + (r.best ? row(`Beste Einzelvorhersage${bm ? ` <span class="sub" style="white-space:nowrap">${shortName(bm)}</span>` : ''}`, r.best.hits) : '');
    }
    // Ehrlich erklären, wenn der einfache Durchschnitt zuletzt vorn lag (meist nach einem Wetterumschwung)
    const worseNote = leads[0] && leads[0].ours > leads[0].avg ? `<div class="explain" style="padding-top:8px"><p>Hier lag zuletzt der einfache Durchschnitt vorn. Das passiert meist nach einem Wetterumschwung, weil die Ortskorrektur aus den letzten 30 Tagen lernt.</p></div>` : '';
    html += `</div>${worseNote}<div class="explain" style="padding-top:4px">Temperatur: mittlere Abweichung, kleiner ist besser. „Ø alle“: einfacher Durchschnitt der Vorhersagen. Niederschlag: ab 0,5 mm am Tag. WeatherNext und MOSMIX sind nicht enthalten.</div>`;
  }
  return html;
}

function modelTable(R){
  const g = (bk, id) => { const e = R.W[bk][id]; return !e ? 0 : e.tw ? (e.tw[0] + e.tw[1])/2 : e.t; };
  const share = (bk, id) => { const tot = R.avail.reduce((s,x)=>s+g(bk, x.id),0); return g(bk, id)/tot; };
  const list = R.avail.slice().sort((a,b)=>share('d1',b.id)-share('d1',a.id));
  // drei Spalten wie die Vorlaufklassen der Gewichtung (0–1, 2–3, ab 4 Tagen; ab Tag 6 gleiche Anteile wie Tag 4–5);
  // die Tönung zeigt die Größe des Anteils (statt Balken, damit drei Spalten nebeneinander passen)
  const ks = ['d1', 'd2', 'd4'];
  const cell = (bk, m) => { const v = share(bk, m.id); return `<div class="r shr" style="--a:${Math.min(0.55, 0.04 + 1.3*v).toFixed(2)}">${Math.round(v*100)} %</div>`; };
  const G = 'style="grid-template-columns:minmax(0,1fr) 44px 50px 50px 50px"';
  const rows = list.map(m => {
    // gleiche Tage wie die Trefferbilanz und ohne Ortskorrektur, damit der Wert mit „App“ und „Ø alle“ vergleichbar ist
    const T = R.ST && R.ST.track, err = T ? T.models.find(x => x.id === m.id)?.mae : R.W.d1[m.id]?.src === 'skill' ? R.W.d1[m.id].maeRaw : null;
    return `<div class="mrow" ${G}>
      <div class="n">${mLabel(m)}</div>
      <div class="r">${err!=null? '±'+err.toLocaleString('de-DE', {minimumFractionDigits:1, maximumFractionDigits:1})+'°' : '<span class="muted">–</span>'}</div>
      ${ks.map(k => cell(k, m)).join('')}</div>`;
  }).join('');
  return `<div style="padding:4px 16px 0">
    <div class="mrow head mgrp" ${G}><div></div><div></div><div class="g3">Anteil an der App-Prognose</div></div>
    <div class="mrow head" ${G}><div>Vorhersage</div><div class="r">Fehler</div><div class="r">bis<br>morgen</div><div class="r">in 2–3<br>Tagen</div><div class="r">ab 4<br>Tagen</div></div>
    ${rows}</div>`;
}

// Niederschlagsart: gemessene DWD-Niederschlagsart am Ort (wenn frisch), sonst nach Temperatur
// verb: „Laut Radar …“, it: Satz ohne Radar
const PTYPE = [{verb:'regnet es gerade', it:'Es regnet gerade', noun:'Regen', fall:'Regen'},
  {verb:'fällt gerade Schneeregen', it:'Gerade fällt Schneeregen', noun:'Schneeregen', fall:'Schneeregen'},
  {verb:'schneit es gerade', it:'Es schneit gerade', noun:'Schnee', fall:'Schneefall'},
  {verb:'fällt gerade gefrierender Regen (Glätte!)', it:'Gerade fällt gefrierender Regen (Glätte!)', noun:'gefrierender Regen', fall:'gefrierender Regen'},
  {verb:'fällt gerade Graupel', it:'Gerade fällt Graupel', noun:'Graupel', fall:'Graupel'},
  {verb:'hagelt es gerade', it:'Es hagelt gerade', noun:'Hagel', fall:'Hagel'}];
const PT_ANY = {verb:'gibt es gerade Niederschlag', it:'Gerade gibt es Niederschlag', noun:'Niederschlag', fall:'Niederschlag'};
function ptypeAt(R, i, now){
  if(now && state.hgType && state.hgType.key === (state.place && state.place.lat + ',' + state.place.lon) && Date.now() - state.hgType.at < 60*60e3 && state.hgType.type <= 5)
    return PTYPE[state.hgType.type];
  const t = now && R.curObs ? R.curObs.t : R.hourly[i] && R.hourly[i].temp;
  if(t == null) return PT_ANY;
  if(t <= 0.5) return PTYPE[2];
  if(t >= 3) return PTYPE[0];
  const f = snowFrac(R.hourly[i]);                                      // um 0,5–3 °C entscheidet der Schneeanteil der Modelle
  if(f != null) return f >= 0.7 ? PTYPE[2] : f >= 0.3 ? PTYPE[1] : PTYPE[0];
  return t < 2 ? PT_ANY : PTYPE[0];
}
function nowCond(R){
  const c = R.cur, hc = hourCond(c);
  const radarWet = R.NC && R.NC.rateNow >= 0.1, wet = radarWet || ['rain','showers','showersnight','snow','snowshower','snowshowernight'].includes(hc.k);
  // Die LMU-Station misst Niederschlag, den das Radar nicht sieht (meist Niesel): im Kopf nennen
  if(R.gauge && !radarWet && hc.k !== 'thunder'){
    const g = R.gauge.mmh, noun = ptypeAt(R, R.nowIdx, true).noun;
    if(noun === 'Schnee') return {k:'snow', txt: STRONG[strength(g, true)] + ' Schneefall'};
    if(noun === 'Regen') return {k:'rain', n: g < 0.5 ? 1 : 2, txt: g < 0.5 ? 'Nieselregen' : STRONG[strength(g)] + ' Regen'};
  }
  if(!wet || hc.k === 'thunder') return hc;
  const P = ptypeAt(R, R.nowIdx, true), rate = radarWet ? R.NC.rateNow : (c.prcp || 0);
  const st = STRONG[strength(rate, P.noun === 'Schnee')] + ' ';
  if(P.noun === 'Schnee') return {k:'snow', txt: st + 'Schneefall'};
  if(P.noun === 'Schneeregen') return {k:'sleet', txt:'Schneeregen'};
  if(P.noun === 'gefrierender Regen') return {k:'rain', n:1, txt:'Gefrierender Regen – Glätte!'};
  if(P.noun === 'Graupel' || P.noun === 'Hagel') return {k:'snowshower', txt: P.noun};
  if(P.noun === 'Regen') return !radarWet && ['rain','showers','showersnight'].includes(hc.k) ? hc : {k:'rain', n: rate < 0.5 ? 1 : rate < 2.5 ? 2 : 3, txt: st + 'Regen'};
  return ['rain','showers','showersnight','snow','snowshower','snowshowernight'].includes(hc.k) ? {...hc, txt:'Niederschlag'} : {k:'rain', n:1, txt:'Niederschlag'};
}
// wenn die gemessene Niederschlagsart nachträglich eintrifft: Text, Symbol und Satz anpassen
function applyNowCond(){
  const R = state.res; if(!R || !R.cur) return;
  const hc = nowCond(R), el = document.querySelector('#hero .cond'); if(el) el.textContent = hc.txt;
  const ni = document.querySelector('.nowi'); if(ni) ni.innerHTML = icon(hc.k, hc.n);
  const rc = document.querySelector('.rain2h'); if(rc){ const h = rainChart(R); if(h) rc.outerHTML = h; }
}
// Kurze Hinweise, nur wenn sie zutreffen – keine Prosa
// Hochwasser: Pegel, die eine Meldestufe erreicht haben oder laut Vorhersage erreichen (tools/update-pegel.js, meist leere Liste)
async function loadPegel(){
  const j = await getJSON('data/pegel/warnungen.json?v=' + Math.floor(Date.now()/9e5), 8000);
  const key = JSON.stringify(j.pegel || []), changed = !state.pegel || state.pegel.key !== key;
  state.pegel = {key, list: j.pegel || []};
  return changed && state.pegel.list.length > 0;
}
function pegelAlerts(){
  const P = state.place; if(!P || !state.pegel) return [];
  const fmt = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString('de-DE', {weekday:'short'}) + ' ' + t.slice(11,16) + ' Uhr'; };
  return state.pegel.list.filter(g => km(P.lat, P.lon, g.lat, g.lon) <= 12).sort((a,b) => Math.max(b.ms, b.msFc) - Math.max(a.ms, a.msFc)).slice(0, 2).map(g => {
    const now = g.ms >= 1, soon = g.msFc > g.ms;
    const head = `Hochwasser ${g.river} (${g.name}): ` + (g.label ? g.label : now ? `Meldestufe ${g.ms}` : `Meldestufe ${g.msFc} erwartet`);
    const sub = [g.cm != null ? `jetzt ${g.cm} cm` : '', soon && g.fc ? `bis ${g.fc.max} cm ${fmt(g.fc.at)}${now ? ` (Meldestufe ${g.msFc})` : ''}` : '', g.src].filter(Boolean).join(' · ');
    return ['flood', head, sub];
  });
}
/* ================= Luftqualität ================= */
// Europäischer Luftqualitätsindex der EU-Umweltagentur (EEA, sechs Klassen good … extremely poor); Werte von CAMS (Copernicus) über Open-Meteo.
// Wörter wie beim Index des Umweltbundesamts (sehr gut … sehr schlecht) plus „extrem schlecht“; Farben als Ampelfolge
// blau – grün – gelb – orange – rot – violett, damit benachbarte Stufen klar unterscheidbar sind
const AQ_CL = [[20,'sehr gut','#4fc3f7'],[40,'gut','#66d17a'],[60,'mäßig','#f2e14c'],[80,'schlecht','#ff9a45'],[100,'sehr schlecht','#ff5a5a'],[Infinity,'extrem schlecht','#c58af0']];
const AQ_POL = [['pm2_5','Feinstaub (PM2,5)','Feinstaub'],['pm10','Feinstaub (PM10)','Feinstaub'],['nitrogen_dioxide','Stickstoffdioxid','Stickstoffdioxid'],['ozone','Ozon','Ozon']];
const aqClass = v => AQ_CL.findIndex(c => v < c[0]);
function aqData(R){
  const P = state.place, Q = state.aq;
  if(!Q || !Q.d || !Q.d.hourly || !P || Q.key !== P.lat + ',' + P.lon) return null;
  const A = Q.d.hourly, now = R.hourly[R.nowIdx] && R.hourly[R.nowIdx].t, i = now ? A.time.indexOf(now.slice(0,13) + ':00') : -1;
  return i >= 0 && A.european_aqi && A.european_aqi[i] != null ? {A, i, d0: now.slice(0,10)} : null;
}
// Hauptursache: Schadstoff mit dem höchsten Teilindex
const aqCause = (A, k) => { const x = AQ_POL.map(([key,, short]) => ({short, v: A['european_aqi_' + key] && A['european_aqi_' + key][k]})).filter(x => x.v != null).sort((a,b) => b.v - a.v)[0];
  return x ? x.short : null; };
const aqWhen = (Q, k) => { const t = Q.A.time[k], dd = Math.round((Date.parse(t.slice(0,10)) - Date.parse(Q.d0))/864e5);
  return `${dd === 0 ? 'heute' : dd === 1 ? 'morgen' : 'übermorgen'} gegen ${+t.slice(11,13)} Uhr`; };
function aqTile(Q){
  const {A, i} = Q, v = A.european_aqi[i], k = aqClass(v), cl = AQ_CL[k];
  const lo = k ? AQ_CL[k-1][0] : 0, frac = Math.max(0, Math.min(1, (v - lo)/20)), pos = (k + frac)/AQ_CL.length*100;
  // nächste Änderung innerhalb von 24 Stunden
  let nxt = '';
  for(let j = i+1; j <= i+24 && j < A.time.length; j++){ const w = A.european_aqi[j]; if(w == null) continue;
    const kj = aqClass(w); if(kj !== k){ nxt = `${aqWhen(Q, j).replace(' gegen ', ' ab etwa ')} ${AQ_CL[kj][1]}`; break; } }
  const cause = k >= 2 ? aqCause(A, i) : null;
  return `<div class="card tap" data-p="pAQ"><h3><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20c0-9 6-14 16-15 0 10-5 15-13 14M4 20c3-5 6-7 10-9"/></svg> Luft<i class="chev">›</i></h3><div class="tile">
    <div class="v aqv" style="color:${cl[2]}">${cl[1]}</div>
    <div class="aqbar">${AQ_CL.map(c => `<i style="background:${c[2]}"></i>`).join('')}<b style="left:calc(${pos.toFixed(1)}% - 2px)"></b></div>
    <div class="s">${[cause ? `vor allem ${cause}` : '', nxt || '→ gleichbleibend'].filter(Boolean).join('<br>')}</div></div></div>`;
}
function aqPanel(Q){
  const {A, i} = Q, n = Math.min(48, A.time.length - i), W = 300, H = 56, bw = W/n;
  let bars = '', ax = '', worst = i;
  const top = Math.max(60, ...A.european_aqi.slice(i, i+n).filter(v => v != null));   // Skala bis mindestens „mäßig“
  for(let j = 0; j < n; j++){ const k = i + j, v = A.european_aqi[k]; if(v == null) continue;
    if(v > A.european_aqi[worst]) worst = k;
    const h = Math.max(3, v/top*(H-4));
    bars += `<rect x="${(j*bw + 0.6).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${(bw - 1.2).toFixed(1)}" height="${h.toFixed(1)}" rx="1" fill="${AQ_CL[aqClass(v)][2]}" fill-opacity=".85"/>`;
    const hh = +A.time[k].slice(11,13);
    if(j === 0 || (hh % 6 === 0 && j >= 3)) ax += `<span style="left:${(j/n*100).toFixed(1)}%">${j === 0 ? 'Jetzt' : hh === 0 ? A.time[k].slice(8,10) + '.' + A.time[k].slice(5,7) + '.' : hh}</span>`;
  }
  const k0 = aqClass(A.european_aqi[i]), kw = aqClass(A.european_aqi[worst]);
  const kb = Math.min(...A.european_aqi.slice(i, i+n).filter(v => v != null).map(aqClass));
  const sum = kw === kb ? `In den nächsten 48 Stunden durchgehend ${AQ_CL[kw][1]}.`
    : kw <= k0 ? `In den nächsten 48 Stunden nicht schlechter als jetzt, zeitweise ${AQ_CL[kb][1]}.`
    : `Am schlechtesten ${aqWhen(Q, worst)}: ${AQ_CL[kw][1]}${kw >= 2 && aqCause(A, worst) ? `, vor allem ${aqCause(A, worst)}` : ''}.`;
  const rows = AQ_POL.map(([key, name]) => { const c = A[key] && A[key][i], x = A['european_aqi_' + key] && A['european_aqi_' + key][i];
    if(c == null || x == null) return ''; const cl = AQ_CL[aqClass(x)];
    return `<div class="aqrow"><div>${name}</div><div>${Math.round(c)} µg/m³</div><div style="color:${cl[2]}">${cl[1]}</div></div>`; }).join('');
  return `<div class="card xpanel gfull" id="pAQ"><h3>Luftqualität · nächste 48 Stunden</h3>
    <div class="aqsum">${sum}</div>
    <div class="aqchart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg><div class="aqax">${ax}</div></div>
    <div class="aqrows"><div class="aqrow head"><div>Jetzt</div><div>Wert</div><div>Einstufung</div></div>${rows}</div>
    <div class="dcap">Europäischer Luftqualitätsindex, berechnet, nicht gemessen. An viel befahrenen Straßen oft höher.</div></div>`;
}
function alertsBlock(R, AQ){
  const out = [...pegelAlerts()], H = R.hourly, i0 = R.nowIdx;
  // Warnt der DWD schon vor Glätte bzw. Frost, wiederholt die App das nicht mit eigenem Hinweis (Zugspitze 27.12.2026: zweimal Glätte)
  const dwd = ((R.alerts && R.alerts.alerts) || []).filter(a => Date.parse(a.expires || a.onset) > Date.now() && a.status === 'actual').map(a => String(a.event_de || '').toLowerCase());
  const dwdIce = dwd.some(e => /glätte|glatteis/.test(e)), dwdFrost = dwd.some(e => /frost/.test(e));
  // Glätte und Frost in den nächsten 18 Stunden
  const nx = H.slice(i0, i0 + 18).filter(h => h.temp != null);
  const cold = nx.filter(h => h.temp <= 0.5);
  if(cold.length){
    const wetBefore = H.slice(Math.max(0, i0 - 6), i0 + 1).reduce((a,h) => a + (h.prcp||0), 0) >= 0.3;
    const wetCold = cold.some(h => (h.prcp||0) >= 0.1 && h.pr >= 0.3);
    const tmin = Math.min(...nx.map(h => h.temp)), first = cold[0].t.slice(11,13);
    if(wetBefore || wetCold){ if(!dwdIce) out.push(['ice', first === R.hourly[i0].t.slice(11,13) ? 'Jetzt Glätte möglich' : `Glätte möglich ${atHour(first)}`, wetCold ? 'Niederschlag bei Frost' : 'nasse Straßen gefrieren']); }
    else if(tmin <= -0.5 && !dwdFrost){
      // Frost schon jetzt: nur melden, wenn er neu ist (letzte 24 h nicht durchgehend frostig), dann mit Ende statt Beginn
      const nowCold = cold[0] === nx[0];
      const past = H.slice(Math.max(0, i0 - 24), i0).filter(h => h.temp != null);
      const ongoing = nowCold && past.length >= 6 && past.filter(h => h.temp <= 0.5).length >= past.length * 0.5;
      if(!nowCold) out.push(['frost', `Frost bis ${r0(tmin)}°`, atHour(first)]);
      else if(!ongoing){
        const end = nx.find(h => h.temp > 0.5);
        out.push(['frost', `Frost bis ${r0(tmin)}°`, end ? `bis etwa ${+end.t.slice(11,13)} Uhr` : 'hält an']);
      }
    }
  }
  if(AQ && AQ.hourly){
    const A = AQ.hourly, t = A.time, today = R.days[0] && R.days[0].d;
    // nur die restlichen Stunden von heute 8–20 Uhr (Pasadena 27.12.2026: „Luftqualität schlecht“ vom Morgen stand nachmittags noch da, obwohl sie jetzt gut war)
    const nowH = R.now.slice(0,13);
    const idx = t.map((x,k) => k).filter(k => t[k].slice(0,10) === today && +t[k].slice(11,13) >= 8 && +t[k].slice(11,13) <= 20 && t[k].slice(0,13) >= nowH);
    const max = key => Math.max(0, ...idx.map(k => A[key] && A[key][k]).filter(v => v != null));
    // Pollen (Körner/m³): erst ab „mittel“ zeigen, dann alle ab „gering“ nennen
    const POL = [['alder_pollen','Erle',10,100],['birch_pollen','Birke',10,100],['grass_pollen','Gräser',10,50],['mugwort_pollen','Beifuß',5,30],['ragweed_pollen','Ambrosia',5,10],['olive_pollen','Olive',10,100]];
    const lvl = (v, lo, hi) => v >= hi ? 3 : v >= lo ? 2 : v >= 1 ? 1 : 0;
    const pl = POL.map(([k, n, lo, hi]) => ({n, l: lvl(max(k), lo, hi)})).filter(x => x.l > 0).sort((a,b) => b.l - a.l);
    if(pl.some(x => x.l >= 2)) out.push(['pollen', 'Pollenflug ' + pl.filter(x => x.l >= 2).map(x => `${x.n} ${x.l === 3 ? 'hoch' : 'mittel'}`).join(', '), pl.some(x => x.l === 1) ? 'gering: ' + pl.filter(x => x.l === 1).map(x => x.n).join(', ') : 'tagsüber']);
    // UV-Index ab 3
    const uv = Math.round(max('uv_index'));
    if(uv >= 3){
      const hrs = idx.filter(k => A.uv_index[k] >= 2.5).map(k => +t[k].slice(11,13));   // gleiche Rundung wie der angezeigte Wert
      const word = uv >= 11 ? 'extrem' : uv >= 8 ? 'sehr hoch' : uv >= 6 ? 'hoch' : 'mäßig';
      out.push(['uv', `UV-Index ${uv} (${word})`, hrs.length ? `Sonnenschutz etwa ${hrs[0]}–${hrs[hrs.length-1]+1} Uhr` : '']);
    }
    // Luftqualität: nur wenn schlecht (Europäischer Index ab 60)
    const aqi = max('european_aqi');
    if(aqi >= 60){
      const sub = [['european_aqi_pm2_5','Feinstaub'],['european_aqi_pm10','Feinstaub'],['european_aqi_ozone','Ozon'],['european_aqi_nitrogen_dioxide','Stickstoffdioxid']]
        .map(([k, n]) => ({n, v: max(k)})).sort((a,b) => b.v - a.v)[0];
      out.push(['air', `Luftqualität ${aqi >= 80 ? 'sehr schlecht' : 'schlecht'}`, sub && sub.v ? `vor allem ${sub.n}` : '']);
    }
  }
  if(!out.length) return '';
  const IC = {ice:'#9fd3ff', frost:'#9fd3ff', pollen:'#e7c27e', uv:'#ffb347', air:'#c9a0ff', flood:'#5fb4ff'};
  const SY = {
    ice: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" stroke-width="2"/><path d="M9.5 4.5 12 6.5l2.5-2M9.5 19.5 12 17.5l2.5 2" stroke-width="1.6"/>',
    frost: '<path d="M10 4a2 2 0 0 1 4 0v9.5a4 4 0 1 1-4 0z" stroke-width="2"/><path d="M12 9v7" stroke-width="2.4"/>',
    pollen: '<circle cx="12" cy="12" r="2.2" stroke-width="2"/><circle cx="12" cy="5.8" r="2.6" stroke-width="1.8"/><circle cx="12" cy="18.2" r="2.6" stroke-width="1.8"/><circle cx="5.8" cy="12" r="2.6" stroke-width="1.8"/><circle cx="18.2" cy="12" r="2.6" stroke-width="1.8"/>',
    uv: '<circle cx="12" cy="12" r="4.5" stroke-width="2"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8" stroke-width="2"/>',
    air: '<path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7" stroke-width="2"/>',
    flood: '<path d="M2.5 9c2 0 2-1.5 4-1.5S8.5 9 10.5 9s2-1.5 4-1.5S16.5 9 18.5 9s2-1.5 3-1.5M2.5 14c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 3-1.5M2.5 19c2 0 2-1.5 4-1.5s2 1.5 4 1.5 2-1.5 4-1.5 2 1.5 4 1.5 2-1.5 3-1.5" stroke-width="1.8"/>'};
  return `<div class="card alerts">${out.map(([k, a, b]) => `<div class="al"><svg viewBox="0 0 24 24" fill="none" stroke="${IC[k]}" stroke-linecap="round" stroke-linejoin="round">${SY[k]}</svg><div><b>${a}</b>${b ? `<span>${b}</span>` : ''}</div></div>`).join('')}</div>`;
}
// Gefühlte Temperatur: Windchill (bis 10 °C, ab 5 km/h) bzw. Hitzeindex (ab 26 °C, schwül), sonst wie gemessen.
// Open-Meteos „apparent temperature“ liegt im Winter auch bei Windstille 3–4° zu tief (Formelkonstante) – daher nicht genutzt.
function feelsOf(c){
  const T = c.temp, v = c.wind, rh = c.rh;
  if(T == null) return null;
  if(T <= 10 && v != null && v > 4.8){ const p = Math.pow(v, 0.16); return Math.min(T, 13.12 + 0.6215*T - 11.37*p + 0.3965*T*p); }
  if(T >= 26 && rh != null && rh >= 40){ const F = T*9/5 + 32;
    const HI = -42.379 + 2.04901523*F + 10.14333127*rh - .22475541*F*rh - .00683783*F*F - .05481717*rh*rh + .00122874*F*F*rh + .00085282*F*rh*rh - .00000199*F*F*rh*rh;
    return Math.max(T, (HI - 32)*5/9); }
  return T;
}
// Herkunft der großen Temperatur: gemessen, wie weit weg und wann (Name der Station steht in der Erklärung)
function measuredLine(o){
  if(!o) return '';
  const wo = o.dist < 1 ? (o.fromYou ? 'ganz in deiner Nähe' : 'im Ortszentrum') : `${Math.round(o.dist)} km ${o.fromYou ? 'von dir' : 'vom Ortszentrum'}`;
  const m = Math.round(o.age);
  const u = o.uhi ? `, ${o.uhi > 0 ? 'zuzüglich' : 'abzüglich'} ${fmt1(Math.abs(o.uhi))}° Stadtwärme` : '';
  return `<div class="measured">Gemessen ${wo}, ${m < 2 ? 'gerade eben' : `vor ${m} Minuten`}${u}</div>`;
}
// „Gefühlt −6°“ direkt unter der großen Temperatur, in beiden Ansichten (Wunsch Christian 28.12.2026) – nur ab FEEL_MIN Grad Abweichung (0 = immer)
const FEEL_MIN = 2;
function feelLine(c){
  const f = feelsOf(c); if(f == null || c.temp == null || Math.abs(f - c.temp) < FEEL_MIN) return '';
  return `<div class="feel">Gefühlt ${r0(f)}°</div>`;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const svgCal = () => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;
const svgRadar = () => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 12l6-6"/></svg>`;
const svgScale = () => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v18M5 7h14M5 7l-3 7h6zM19 7l-3 7h6z"/></svg>`;

/* ================= Karte (DWD-WMS) ================= */
// Die Karte wird nur einmal pro Ort erzeugt und beim Neuzeichnen der Seite weiterverwendet,
// damit Kacheln nicht neu geladen werden müssen.
let map = null, mapEl = null, mapKey = null, mapLayers = null;

// ===== Radar mit Niederschlagsart (Schnee rosa) – nutzt die Rechenlogik der Radarseite im Hintergrund =====
// Fällt das aus, bleibt das normale DWD-Radarbild (ohne Niederschlagsart) stehen.
const RB = {s: 45.6, n: 55.95, w: 1.4, e: 18.8}, mercY = lat => Math.log(Math.tan(Math.PI/4 + lat*Math.PI/360));
const RPAL = [
  ['#8fe8ff','#62d6ff','#38bff9','#26a6f2','#1787e0','#1466c8','#1847a8','#1b2f8a','#ff4b3e','#d1002f','#8b0022'],
  ['#e8ddff','#d3c2ff','#bca5ff','#a488fb','#8c6cf0','#7653e0','#6340c9','#5230ae','#432393','#36197a','#2a1163'],
  ['#ffc8ea','#ffb0de','#ffa3d9','#ff85cc','#f765bc','#e548a8','#cc2f93','#b01d7e','#93136a','#760b57','#5c0646'],
  ['#c6ffd9','#9af7bd','#6eeea0','#45e285','#22d36d','#0fbf5b','#0aa64d','#088c41','#067336','#055c2c','#044823'],
  ['#fff3b0','#ffec95','#ffe47a','#ffdc60','#ffd447','#ffcc2e','#ffc414','#f5b800','#e0a800','#cc9900','#b88a00'],
  ['#ffd199','#ffc27a','#ffb35c','#ffa43d','#ff951f','#ff8600','#f07a00','#db6f00','#c76400','#b35900','#9e4f00']];
let radarEng = null;
function radarEngine(){
  if(radarEng) return radarEng;
  try{
    const W = Math.round((RB.e - RB.w)*256*128/360), H = Math.round((mercY(RB.n) - mercY(RB.s))*256*128/(2*Math.PI));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const wk = new Worker('radar/worker.js');
    const E = radarEng = {cv, wk, W, H, init:false, ok:false, t:null, hg:false, busy:false, onReady:null, vid:0};
    const val = () => { const P = state.place; if(!P || !E.hg) return; const id = ++E.vid;
      wk.postMessage({cmd:'value', id, t: E.t, lat: P.lat, lon: P.lon}); E.valKey = P.lat + ',' + P.lon; };
    wk.onmessage = e => {
      const m = e.data;
      if(m.cmd === 'init'){ E.init = true; E.load(); }
      else if(m.cmd === 'hg'){ E.hg = !!(m.meta && Date.now() - Date.parse(m.meta.time) < 60*60e3); val(); if(E.ok) E.draw(); }
      else if(m.cmd === 'frame'){ if(m.t === E.t && m.ok) E.draw(); else if(m.t === E.t){ E.busy = false; } }
      else if(m.cmd === 'render'){ E.busy = false;
        cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(m.buf), W, H), 0, 0); E.buf = m.buf;
        E.ok = true; if(E.onReady) E.onReady(); if(E.again) E.draw(); }
      else if(m.cmd === 'value' && m.id === E.vid){
        state.hgType = m.type != null && m.type <= 5 ? {type: m.type, at: Date.now(), key: E.valKey} : null;
        applyNowCond();
      }
    };
    wk.onerror = () => { E.failed = true; };
    E.buf = new ArrayBuffer(W*H*4);
    E.load = () => { if(!E.init) return; E.t = Math.floor((Date.now() - 7*60e3)/300e3)*300e3;
      wk.postMessage({cmd:'hg'}); wk.postMessage({cmd:'frame', t: E.t}); };
    E.draw = () => { if(!E.buf){ E.again = true; return; } E.again = false; const b = E.buf; E.buf = null; E.busy = true; wk.postMessage({cmd:'render', t: E.t, buf: b, type: E.hg, id: 1}, [b]); };
    E.place = () => val();
    wk.postMessage({cmd:'init', W, H, west: RB.w, east: RB.e, yN: mercY(RB.n), yS: mercY(RB.s), palette: RPAL});
    return E;
  }catch(err){ return null; }
}
// Karte erst laden, wenn sie in die Nähe des Bildschirms kommt: Kartenkacheln und Radarbilder (DWD, teils 5–20 s)
// sollen beim Öffnen nicht mit den Wetterdaten um die Verbindung konkurrieren
let mapIO = null;
function lazyMap(place){
  const h = $('#map'); if(!h) return;
  const go = () => { try{ initMap(place); }catch(e){ const m = $('#map'); if(m) m.innerHTML = '<div class="loading" style="padding:120px 0">Karte gerade nicht verfügbar</div>'; } };
  if(mapIO){ mapIO.disconnect(); mapIO = null; }
  if((map && mapKey === place.lat + ',' + place.lon && !isSimple()) || !('IntersectionObserver' in window)) return go();   // einfache Ansicht: Karte ausgeblendet, erst beim Umschalten laden
  mapIO = new IntersectionObserver(es => { if(es.some(e => e.isIntersecting)){ mapIO.disconnect(); mapIO = null; go(); } }, {rootMargin: '600px 0px'});
  mapIO.observe(h);
}
function initMap(place){
  const holder = $('#map'); if(!holder) return;
  if(typeof L === 'undefined') { holder.innerHTML = '<div class="loading" style="padding:120px 0">Karte nicht verfügbar</div>'; return; }
  const key = place.lat + ',' + place.lon;
  document.body.classList.remove('mapopen');
  if(map && mapKey === key && mapEl){
    holder.replaceWith(mapEl);                       // bestehende Karte samt geladenen Kacheln wieder einsetzen
    setTimeout(() => map.invalidateSize(), 30);
    const stamp = Math.floor(Date.now()/300e3);      // neues Radarbild höchstens alle 5 Minuten holen
    if(mapLayers.radarStamp !== stamp){ mapLayers.radarStamp = stamp; mapLayers.radar.setParams({_t: stamp}); if(radarEng) radarEng.load(); }
  } else {
    if(map){ map.remove(); map = null; }
    // In der Seite ist die Karte fest (sonst blockiert sie das Scrollen); per Tipp öffnet sie im Vollbild.
    map = L.map(holder, {zoomControl:false, attributionControl:false, dragging:false, touchZoom:false, doubleClickZoom:false,
      scrollWheelZoom:false, boxZoom:false, keyboard:false, tap:false, keepBuffer:4}).setView([place.lat, place.lon], 7);
    mapEl = holder; mapKey = key;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:12, className:'basemap', keepBuffer:4}).addTo(map);
    const wms = (layers, op) => L.tileLayer.wms('https://maps.dwd.de/geoserver/dwd/wms', {layers, format:'image/png', transparent:true, opacity:op, version:'1.3.0', keepBuffer:4, zIndex:5});
    mapLayers = {radar: wms('dwd:Niederschlagsradar', .75).addTo(map), warn: null, radarStamp: Math.floor(Date.now()/300e3), on: true, own: null};
    const E = radarEngine();
    if(E){
      mapLayers.own = L.svgOverlay(E.cv, [[RB.s, RB.w], [RB.n, RB.e]], {interactive:false, opacity: 0}).addTo(map);
      const ML = mapLayers;
      E.onReady = () => { if(mapLayers !== ML) return; ML.own.setOpacity(ML.on ? .85 : 0); ML.radar.setOpacity(0); ML.ownOk = true; };
      if(E.ok) E.onReady(); else E.load();
    }
    L.circleMarker([place.lat, place.lon], {radius:6, color:'#fff', weight:2, fillColor:'#2b7cff', fillOpacity:1}).addTo(map);
    mapEl.addEventListener('click', () => { const c = document.querySelector('.mapcard'); if(c && !c.classList.contains('full')) setMapFull(true); });
  }
  // Ebenen-Schalter: nur ein-/ausblenden (sofort), nichts neu laden
  document.querySelectorAll('.mapbar .chip').forEach(btn => {
    const k = btn.dataset.l;
    const isOn = k === 'radar' ? mapLayers.on !== false : k === 'flash' ? !!(mapLayers.flash && mapLayers.flash.options.opacity > 0) : k === 'sat' ? !!(mapLayers.sat && mapLayers.sat.options.opacity > 0) : !!(mapLayers.warn && mapLayers.warn.options.opacity > 0);
    btn.classList.toggle('on', isOn);
    btn.onclick = () => {
      const on = !btn.classList.contains('on'); btn.classList.toggle('on', on);
      if(k === 'radar'){ mapLayers.on = on; if(mapLayers.ownOk) mapLayers.own.setOpacity(on ? .85 : 0); else mapLayers.radar.setOpacity(on ? .75 : 0); }
      if(k === 'flash'){
        // Blitze vom Satelliten (MTG Lightning Imager, DWD): Flächen mit Blitzen der letzten 15 Minuten (30 Min. luden zu langsam)
        if(!mapLayers.flash){ const e = Math.floor((Date.now() - 2*60e3)/60e3)*60e3, iso = t => new Date(t).toISOString().slice(0,19) + '.000Z';
          mapLayers.flash = L.tileLayer.wms('https://maps.dwd.de/geoserver/dwd/wms', {layers:'dwd:Accumulated_Flash_Area', format:'image/png', transparent:true, version:'1.3.0',
            time: iso(e - 15*60e3) + '/' + iso(e), opacity: 1, zIndex: 6, className: 'flashl', keepBuffer: 2}).addTo(map); }
        else mapLayers.flash.setOpacity(on ? 1 : 0);
      }
      if(k === 'sat'){
        // EUMETSAT Meteosat-Echtfarbbild (tagsüber Farbe, nachts Infrarot), alle 10 Minuten, ~20 Min. Verzug
        if(!mapLayers.sat){ const st = Math.floor((Date.now() - 25*60e3)/600e3)*600e3;
          mapLayers.sat = L.tileLayer.wms('https://view.eumetsat.int/geoserver/wms', {layers:'mtg_fd:rgb_geocolour', format:'image/jpeg', transparent:false, version:'1.3.0',
            time: new Date(st).toISOString().slice(0,19) + 'Z', opacity: .85, zIndex: 2, maxNativeZoom: 9, keepBuffer: 2}).addTo(map); }
        else mapLayers.sat.setOpacity(on ? .85 : 0);
      }
      if(k === 'warn'){
        if(!mapLayers.warn) mapLayers.warn = L.tileLayer.wms('https://maps.dwd.de/geoserver/dwd/wms', {layers:'dwd:Warnungen_Gemeinden', format:'image/png', transparent:true, opacity:.55, version:'1.3.0', zIndex:4}).addTo(map);
        else mapLayers.warn.setOpacity(on ? .55 : 0);
      }
    };
  });
  $('#mapToggle').onclick = e => { e.stopPropagation(); setMapFull(!document.querySelector('.mapcard').classList.contains('full')); };
}
function setMapFull(full){
  const card = document.querySelector('.mapcard'), tog = $('#mapToggle'); if(!card || !map) return;
  card.classList.toggle('full', full); document.body.classList.toggle('mapopen', full);
  ['dragging','touchZoom','doubleClickZoom'].forEach(h => full ? map[h].enable() : map[h].disable());
  tog.innerHTML = full ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>'
                       : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/></svg>';
  setTimeout(() => { map.invalidateSize(); if(!full){ const [la, lo] = mapKey.split(',').map(Number); map.setView([la, lo], 7); } }, 60);
}

/* ================= Orte ================= */
const DEFAULT_PLACE = {name:'München', lat:48.137, lon:11.575};
// Koordinaten auf ca. 1 km runden: genauer braucht es kein Wettermodell, und es gibt weniger über den Standort preis
function setPlace(p){ p = {...p, lat: Math.round(p.lat*100)/100, lon: Math.round(p.lon*100)/100}; store.set('wx:place', p); state.place = p; load(); }

// Pollen, UV und Luftqualität (CAMS über Open-Meteo); stündlich neu, Fehler sind egal
async function loadAQ(p){
  const key = p.lat + ',' + p.lon;
  if(state.aq && state.aq.key === key && Date.now() - state.aq.t < 60*60e3) return false;
  const v = 'uv_index,european_aqi,european_aqi_pm2_5,european_aqi_pm10,european_aqi_ozone,european_aqi_nitrogen_dioxide,pm2_5,pm10,nitrogen_dioxide,ozone,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen';
  const d = await getJSON(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${p.lat}&longitude=${p.lon}&timezone=auto&hourly=${v}&forecast_days=3`, 10000);
  state.aq = {key, t: Date.now(), d}; return true;
}
let loading = false, loadSeq = 0;
// Fehlermeldungen verständlich auf Deutsch
function errText(e){
  const m = String((e && e.message) || e || '');
  if(/limit exceeded|too many requests|429/i.test(m)) return 'Der Wetterdienst (Open-Meteo) hat gerade zu viele Abfragen erhalten.';
  if(typeof navigator !== 'undefined' && navigator.onLine === false) return 'Keine Internetverbindung.';
  if(/failed to fetch|networkerror|load failed|network/i.test(m)) return 'Der Wetterdienst ist gerade nicht erreichbar.';
  if(/timeout|abort|zeitüberschreitung/i.test(m)) return 'Der Wetterdienst antwortet gerade nicht.';
  return 'Daten konnten nicht geladen werden (' + m.slice(0, 120) + ').';
}
// Laden gescheitert und nichts gespeichert: von selbst neu versuchen, mit wachsenden Pausen (Sekunden). Bei „zu viele Abfragen“ gleich 5 Minuten warten.
const RETRY_S = [10, 20, 40, 60, 120, 300];
let retryT = null, failN = 0, failKey = '';
function stopRetry(){ clearInterval(retryT); retryT = null; }
function planRetry(e){
  stopRetry();
  const limit = e && (e.status === 429 || /limit exceeded|too many requests/i.test(String(e.message)));
  const end = Date.now() + (limit ? 300 : RETRY_S[Math.min(failN++, RETRY_S.length - 1)])*1000;
  const tick = () => {
    const s = Math.ceil((end - Date.now())/1000), el = $('#retryTxt'), off = navigator.onLine === false;
    if(el) el.textContent = off ? 'Sobald du wieder online bist, geht es von selbst weiter.' : s > 0 ? `Neuer Versuch in ${s > 90 ? Math.ceil(s/60) + ' Minuten' : s + (s === 1 ? ' Sekunde' : ' Sekunden')}` : 'Neuer Versuch …';
    if(s <= 0 && !off && !document.hidden && !loading) load();
  };
  retryT = setInterval(tick, 1000); tick();
}
async function load(force){
  const my = ++loadSeq; loading = true; stopRetry();
  const p = state.place;
  if(failKey !== p.lat + ',' + p.lon){ failN = 0; failKey = p.lat + ',' + p.lon; }
  if($('#retryTxt')){ $('#retryTxt').textContent = 'Neuer Versuch läuft …'; $('#retryBtn').style.visibility = 'hidden'; }
  const slow = setTimeout(() => { const l = $('#app').querySelector('.loading'); if(my === loadSeq && l) l.insertAdjacentHTML('beforeend', '<div class="slow">Der Wetterdienst antwortet langsam.<br>Einen Moment noch …</div>'); }, 8000);
  const shown = $('#app').querySelector('.hero .place');
  // beim Wischen weiter unten auf der Seite: alten Inhalt gedämpft stehen lassen, danach an derselben Stelle weiterlesen
  const keep = state.keepScroll; state.keepScroll = null;
  if(keep != null && shown){ $('#app').classList.add('switching'); }
  else if(!shown || shown.textContent !== p.name) $('#app').innerHTML = `<div class="loading"><div class="spin"></div>Lade ${esc(p.name)} …</div>`;
  try{
    const data = await loadAll(p.lat, p.lon, force);
    if(my !== loadSeq) return;                      // inzwischen wurde ein anderer Ort gewählt
    let mosFresh = false;
    { const mc = store.get(`wxm:${p.lat.toFixed(2)},${p.lon.toFixed(2)}`); if(mc && mc.d && Date.now() - mc.t < KEEP_OLD){ data.mos = mc.d; mosFresh = Date.now() - mc.t < 30*60e3; } }
    state.fetched = Date.now(); failN = 0; clearTimeout(slow);
    const show = d => {
      state.warn = '';
      if(state.stale) state.warn = 'Die Vorhersage ließ sich gerade nicht laden – du siehst den Stand von ' + whenTxt(state.dataTime) + ' Uhr. Zum Aktualisieren nach unten ziehen.';
      else if(d.errs && d.errs.length) state.warn = 'Die Ensemble-Läufe sind gerade nicht erreichbar. Die Vorhersage läuft, nur Niederschlagswahrscheinlichkeit und Spannen sind ungenauer.';
      const R = build(d); state.res = R; render(p, R);
    };
    show(data); ptrDone();
    if(keep != null){ $('#app').classList.remove('switching'); window.scrollTo(0, keep); }
    // Nachzügler (Live-Daten, Prüfdaten) still einarbeiten; offene Ansichten und Scrollposition bleiben
    let cur = data;
    const patch = add => {
      if(my !== loadSeq || document.body.classList.contains('mapopen')) { cur = {...cur, ...add}; return; }
      const y = window.scrollY, open = [...document.querySelectorAll('.detail.open')].map(x => x.id), mo = document.querySelector('.models.open'), xo = [...document.querySelectorAll('.xpanel.open')].map(x => x.id);
      cur = {...cur, ...add}; show(cur);
      xo.forEach(id => { document.getElementById(id)?.classList.add('open'); document.querySelector(`.card.tap[data-p="${id}"]`)?.classList.add('on'); });
      open.forEach(id => id === 'detH' ? toggleHist(true) : toggleDetail(+id.slice(3), true));
      if(mo) document.querySelector('.models')?.classList.add('open');
      window.scrollTo(0, y);
    };
    await Promise.all([
      data.liveP ? data.liveP.then(L => patch(L)).catch(() => {}) : null,
      data.statsP ? data.statsP.then(N => { if(!N) return; patch({stats: N});
        // erste Prüfung an diesem Ort: Station nach Entfernung und Höhe steht jetzt fest – aktuellen Messwert von ihr holen, falls er von einer anderen kam
        const C = cur.current, s0 = C && C.weather && (C.sources || []).find(x => x.id === bsSource(C.weather, 'temperature'));
        if(N.station && N.station.dwd && s0 && s0.dwd_station_id !== N.station.dwd)
          return stCur(p.lat, p.lon).then(c => { const s1 = c && (c.sources || []).find(x => x.id === bsSource(c.weather, 'temperature')); if(s1 && s1.dwd_station_id === N.station.dwd && my === loadSeq) patch({current: c}); });
      }).catch(() => {}) : null,
      data.ensLate ? void data.ensLate.then(E => { if(E) patch({ens: E, errs: []}); }).catch(() => {}) : null,
      (radarEng && radarEng.place(), null),
      mosFresh ? null : void keepTrying(() => loadMOS(p.lat, p.lon, data.fc && data.fc.elevation), () => my === loadSeq).then(M => { if(M && my === loadSeq) patch({mos: M}); }).catch(() => {}),
      loadAQ(p).then(ch => { if(ch && my === loadSeq && state.res) patch({}); }).catch(() => {}),
      loadFlood().then(ch => { if(ch && my === loadSeq && state.res) patch({}); }).catch(() => {}),
      loadPegel().then(ch => { if(ch && my === loadSeq && state.res) patch({}); }).catch(() => {}),
    ]);
  }catch(e){
    if(my === loadSeq){
      state.res = null;   // sonst könnten Daten des vorigen Ortes unter dem neuen Namen erscheinen
      $('#app').innerHTML = `<div class="hero"><div class="place">${esc(p.name)}</div></div><div class="err">${esc(errText(e))}<div id="retryTxt"></div><button id="retryBtn">Jetzt versuchen</button></div>`;
      $('#retryBtn').onclick = () => load(); planRetry(e);
    }
  }finally{ clearTimeout(slow); if(my === loadSeq){ loading = false; ptrDone(); $('#app').classList.remove('switching'); } }
}
const hhmm = t => new Date(t).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
// Zeitpunkt eines Datenstands: heute nur Uhrzeit, sonst mit Tag („gestern 14:05“, „Dienstag 14:05“)
const whenTxt = t => { const d = new Date(t), n = new Date(), y = new Date(n.getTime() - 864e5);
  const same = (a, b) => a.toDateString() === b.toDateString();
  const hm = hhmm(t).replace(/^0(?=\d:)/, '');   // „5:07 Uhr“ ohne führende Null wie überall im Fließtext
  return same(d, n) ? hm : same(d, y) ? 'gestern ' + hm : d.toLocaleDateString('de-DE', {weekday:'long'}) + ' ' + hm; };
// alte Daten (offline oder über eine Stunde): Hinweis bleibt auch in der einfachen Ansicht sichtbar
const updOld = () => !!state.dataTime && (state.stale || Date.now() - state.dataTime >= 60*60e3);
function updEl(){ const u = document.querySelector('.updated'); if(u){ u.textContent = updatedTxt(); u.classList.toggle('old', updOld()); } }
function updatedTxt(){
  if(!state.dataTime) return '';
  const min = Math.round((Date.now()-state.dataTime)/60e3);
  return (state.stale ? 'Offline · ' : '') + 'Aktualisiert ' + (min < 1 ? 'gerade eben' : min < 60 ? `vor ${min} Min.` : (new Date(state.dataTime).toDateString() === new Date().toDateString() ? 'um ' : '') + whenTxt(state.dataTime) + ' Uhr');
}

/* ================= Ziehen zum Aktualisieren ================= */
const ptr = $('#ptr'); let ptrY = null, ptrD = 0;
window.addEventListener('touchstart', e => {
  if(window.scrollY < 5 && !$('#sheet').classList.contains('open') && !document.body.classList.contains('mapopen') && !e.target.closest('.hours,#map'))
    ptrY = e.touches[0].clientY; else ptrY = null;
}, {passive:true});
window.addEventListener('touchmove', e => {
  if(ptrY==null) return;
  ptrD = Math.max(0, e.touches[0].clientY - ptrY);
  const d = Math.min(ptrD, 110);
  ptr.style.opacity = Math.min(1, d/70);
  ptr.style.transform = `translateY(${d*0.6 - 40}px) rotate(${d*3}deg)`;
}, {passive:true});
window.addEventListener('touchend', () => {
  if(ptrY==null) return;
  if(ptrD > 75){ ptr.classList.add('spin'); ptr.style.transform = 'translateY(26px)'; load(true); }
  else ptrDone();
  ptrY = null; ptrD = 0;
});
function ptrDone(){ ptr.classList.remove('spin'); ptr.style.opacity = 0; ptr.style.transform = 'translateY(-50px)'; }

function setView(v){
  const was = isSimple(); store.set('wx:view', v);
  document.body.classList.toggle('simple', v === 's');
  document.querySelectorAll('.vsw button').forEach(b => { const on = b.dataset.v === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  if(was === isSimple() || !state.res || !state.place) return;
  // immer neu aufbauen: Jede Ansicht beginnt wie gewohnt mit zugeklappten Tagen und Kacheln (aufgeklappte Tage der einfachen
  // Ansicht blieben sonst in der ausführlichen offen), Tagesdetails und 10-Tage-Modus hängen von der Ansicht ab
  render(state.place, state.res); window.scrollTo(0, 0);
  if(!isSimple() && map) setTimeout(() => map.invalidateSize(), 60);
}
document.querySelectorAll('.vsw button').forEach(b => b.onclick = () => setView(b.dataset.v));
setView(isSimple() ? 's' : 'd');
$('#btnSearch').onclick = () => { $('#sheet').classList.add('open'); showRecent(); setTimeout(()=>$('#q').focus(), 50); };
$('#close').onclick = () => $('#sheet').classList.remove('open');
function showRecent(){
  const F = favs(), rec = (store.get('wx:recent') || [DEFAULT_PLACE]).filter(p => !F.some(f => sameP(f,p)));
  $('#results').innerHTML =
    (F.length ? `<div class="fav-h">Favoriten</div>` + F.map((p,i)=>`<div data-f="${i}"><span class="rm" data-x="${i}">×</span>★ ${esc(p.name)}<small>${esc(p.region||'')}</small></div>`).join('') : '') +
    (rec.length ? `<div class="fav-h">Zuletzt</div>` + rec.map((p,i)=>`<div data-r="${i}">${esc(p.name)}<small>${esc(p.region||'')}</small></div>`).join('') : '') +
    (F.length ? '' : `<div class="fav-h" style="text-transform:none">Tipp: Mit dem ☆ neben dem Ortsnamen speicherst du Favoriten und wechselst dann durch Wischen.</div>`);
  $('#results').querySelectorAll('[data-f]').forEach(el => el.onclick = e => { if(e.target.dataset.x != null){ e.stopPropagation(); toggleFav(F[+e.target.dataset.x]); showRecent(); } else choose(F[+el.dataset.f]); });
  $('#results').querySelectorAll('[data-r]').forEach(el => el.onclick = () => choose(rec[+el.dataset.r]));
}
function choose(p){
  const rec = (store.get('wx:recent') || []).filter(x => x.name!==p.name);
  rec.unshift(p); store.set('wx:recent', rec.slice(0,8));
  $('#sheet').classList.remove('open'); $('#q').value = '';
  setPlace(p);
}
let qT, qSeq = 0;
$('#q').oninput = () => {
  clearTimeout(qT);
  const q = $('#q').value.trim();
  if(q.length < 2){ showRecent(); return; }
  qT = setTimeout(async () => {
    const mySeq = ++qSeq;
    try{
      const r = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=de&format=json`, 8000);
      if(mySeq !== qSeq) return;
      const list = (r.results||[]).map(x => ({name:x.name, lat:x.latitude, lon:x.longitude, region:[x.admin1, x.country].filter(Boolean).join(', ')}));
      $('#results').innerHTML = list.length ? list.map((p,i)=>`<div data-i="${i}">${esc(p.name)}<small>${esc(p.region)}</small></div>`).join('') : '<div>Kein Ort gefunden</div>';
      $('#results').querySelectorAll('[data-i]').forEach(el => el.onclick = () => choose(list[+el.dataset.i]));
    }catch(e){ if(mySeq === qSeq) $('#results').innerHTML = '<div>Suche nicht erreichbar – bitte erneut versuchen</div>'; }
  }, 280);
};
// Teilen: nur die App (kein Ort, kein Wetter) mit einem kurzen Satz; ohne Teilen-Menü in die Zwischenablage
function toast(msg){ const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), 2500); }
$('#btnShare').onclick = async () => {
  const url = 'https://aussichten.app/', text = 'Aussichten: viele Wetterdienste, eine Vorhersage. Geprüft an echten Messwerten.';
  try {
    if(navigator.share){ await navigator.share({title: 'Aussichten', text, url}); return; }
    await navigator.clipboard.writeText(text + '\n' + url); toast('Link kopiert');
  } catch(e){ if(e && e.name !== 'AbortError') toast('Teilen nicht möglich'); }
};
// Ortsname zum Standort über OpenStreetMap (Nominatim, nur beim Antippen, gerundete Koordinaten). Prüfen mit tools/osm-name.js
const OSM_NAME = (lat, lon) => `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=14&addressdetails=1&accept-language=de`;
const osmName = r => { const a = (r && r.address) || {}; return a.city || a.town || a.village || a.municipality || a.hamlet || a.county || ''; };
$('#btnLoc').onclick = () => {
  if(!navigator.geolocation){ return; }
  $('#btnLoc').style.opacity = .5;
  navigator.geolocation.getCurrentPosition(async pos => {
    const exact = {lat: pos.coords.latitude, lon: pos.coords.longitude};   // bleibt auf dem Gerät, nur für die Entfernungsanzeige
    const lat = Math.round(exact.lat*100)/100, lon = Math.round(exact.lon*100)/100;
    let name = 'Mein Standort';
    const last = store.get('wx:place');   // gleicher Standort wie zuletzt: Namen behalten statt neu abfragen (Nutzungsregeln von Nominatim)
    if(last && last.gps && last.lat === lat && last.lon === lon && last.name !== name) name = last.name;
    else try{ name = osmName(await getJSON(OSM_NAME(lat, lon), 8000)) || name;
    }catch(e){}
    setPlace({name, lat, lon, gps:true, exact});
  }, () => { $('#btnLoc').style.opacity = 1; alertBox('Standort nicht verfügbar – bitte unter Einstellungen › Datenschutz › Ortungsdienste für Safari-Websites erlauben.'); }, {enableHighAccuracy:true, timeout:15000, maximumAge:60000});
};
function alertBox(msg){ state.warn = msg; if(state.res) render(state.place, state.res); }

// Neu laden, wenn die App wieder in den Vordergrund kommt
document.addEventListener('visibilitychange', () => {
  if(document.hidden) return;
  checkUpdate();
  if(retryT) return;      // Fehleranzeige: der Zähler startet den neuen Versuch selbst
  if(state.fetched && Date.now()-state.dataTime > CACHE_MIN*60e3) load();
  else updEl();
});
window.addEventListener('online', () => { if(state.stale || retryT) load(true); });
window.addEventListener('pageshow', e => { if(e.persisted && state.fetched && Date.now()-state.dataTime > CACHE_MIN*60e3 && !loading) load(); });
setInterval(() => {
  if(document.hidden || !state.fetched || retryT) return;
  if(Date.now() - state.dataTime > CACHE_MIN*60e3 && !loading) load();
  else updEl();
}, 60e3);

/* ================= Offline-Fähigkeit (Service Worker) ================= */
if('serviceWorker' in navigator && location.protocol === 'https:'){
  navigator.serviceWorker.register('sw.js').catch(()=>{});
}

/* ================= Demo-Daten (nur #demo, zum Testen ohne Netz) ================= */
function makeDemo(){
  const off = 3600, start = new Date(Date.now()+off*1000); start.setUTCHours(0,0,0,0);
  const N = DAYS*24, time=[]; for(let i=0;i<N;i++) time.push(new Date(start.getTime()+i*3600e3).toISOString().slice(0,16));
  const rnd = (s => () => (s = (s*16807)%2147483647)/2147483647)(42);
  const base = i => { const h=i%24, d=Math.floor(i/24); return 4 + 5*Math.sin((h-9)/24*2*Math.PI) - d*0.4 + (d===3? 3:0); };
  const rainBase = i => { const h=i%24, d=Math.floor(i/24); if(d===1 && (h>=1&&h<=6)) return 1.2; if(d===2 && h>=11&&h<=16) return 0.8; if(d===5) return 0.4; return 0; };
  const hourly = {time};
  const daily = {time: [...new Set(time.map(t=>t.slice(0,10)))]};
  MODELS.forEach((m,mi) => {
    const bias = (mi-3)*0.35;
    hourly['temperature_2m_'+m.id] = time.map((t,i)=> +(base(i)+bias+(rnd()-.5)*(0.5+i/60)).toFixed(1));
    hourly['apparent_temperature_'+m.id] = hourly['temperature_2m_'+m.id].map(v=>+(v-2.5).toFixed(1));
    hourly['precipitation_'+m.id] = time.map((t,i)=> +(Math.max(0, rainBase(i)*(0.6+rnd()*0.8) - (mi===5?0.3:0))).toFixed(1));
    hourly['cloud_cover_'+m.id] = time.map((t,i)=> Math.round(clamp((rainBase(i)>0?95:40+30*Math.sin(i/7))+ (rnd()-.5)*30,0,100)));
    hourly['cloud_cover_low_'+m.id] = hourly['cloud_cover_'+m.id].map((v,i)=> Math.round(clamp(v*(i%48<20?0.9:0.3),0,100)));
    hourly['cloud_cover_mid_'+m.id] = hourly['cloud_cover_'+m.id].map((v,i)=> Math.round(clamp(v*(i%48<20?0.1:0.6),0,100)));
    hourly['cloud_cover_high_'+m.id] = hourly['cloud_cover_'+m.id].map((v,i)=> Math.round(clamp(v*(i%48<20?0.1:0.8),0,100)));
    hourly['weather_code_'+m.id] = hourly['precipitation_'+m.id].map(v=> v>0.1? 61 : 2);
    hourly['wind_speed_10m_'+m.id] = time.map(()=> +(8+rnd()*10).toFixed(0));
    hourly['wind_gusts_10m_'+m.id] = time.map(()=> +(18+rnd()*20).toFixed(0));
    hourly['wind_direction_10m_'+m.id] = time.map((t,i)=> (200 + i*7) % 360);
    hourly['pressure_msl_'+m.id] = time.map((t,i)=> +(1012 + 6*Math.sin(i/30)).toFixed(1));
    hourly['relative_humidity_2m_'+m.id] = time.map(()=> Math.round(70+rnd()*25));
    hourly['is_day_'+m.id] = time.map(t=> { const h=+t.slice(11,13); return h>=7&&h<17?1:0; });
    hourly['sunshine_duration_'+m.id] = time.map((t,i)=> { const h=+t.slice(11,13), d=Math.floor(i/24); return h>=8&&h<16&&d!==1 ? Math.round(3600*Math.max(0, 1-hourly['cloud_cover_'+m.id][i]/100)) : 0; });
    daily['sunrise_'+m.id] = daily.time.map(d=>d+'T07:32'); daily['sunset_'+m.id] = daily.time.map(d=>d+'T16:31');
  });
  const ens = {time}, eh = {time};
  ENSEMBLES.forEach((e,ei) => { const n = [64,51,51,40][ei];
    for(let k=0;k<n;k++){ const kk = k===0?'':`_member${String(k).padStart(2,'0')}`;
      eh[`temperature_2m${kk}_${e.id}`] = time.map((t,i)=> +(base(i)+(rnd()-.5)*(1+i/30)).toFixed(1));
      eh[`precipitation${kk}_${e.id}`] = time.map((t,i)=> +(rainBase(i)*(rnd()<0.75?rnd()*2:0)).toFixed(1)); } });
  const ptime = []; for(let i=-21*24;i<24;i++) ptime.push(new Date(start.getTime()+i*3600e3).toISOString().slice(0,16));
  const ph = {time: ptime};
  MODELS.forEach((m,mi) => { const q = [0.9,0.95,1.0,1.3,1.1,1.6,1.3][mi];
    ph['temperature_2m_'+m.id] = ptime.map((t,i)=> +(5+3*Math.sin(i/9)).toFixed(1));
    ph['precipitation_'+m.id] = ptime.map((t,i)=> (i%37<4)? 0.6:0);
    BUCKETS.forEach(b => { ph[`temperature_2m_previous_day${b.off}_${m.id}`] = ptime.map((t,i)=> +(5+3*Math.sin(i/9)+(rnd()-.5)*q*(1+b.off*.5)).toFixed(1));
      ph[`precipitation_previous_day${b.off}_${m.id}`] = ptime.map((t,i)=> (i%37<4)? +(0.6*rnd()*2*q).toFixed(1):0); }); });
  return {fc:{utc_offset_seconds:off, hourly, daily}, ens:{hourly:eh}, prev:{utc_offset_seconds:off, hourly:ph}, errs:[]};
}

/* ================= Start ================= */
state.place = store.get('wx:place') || DEFAULT_PLACE;
// geteilter Link (?ort=…&lat=…&lon=…): diesen Ort anzeigen, ohne den eigenen gespeicherten Ort zu überschreiben
{ const q = new URLSearchParams(location.search), la = parseFloat(q.get('lat')), lo = parseFloat(q.get('lon'));
  if(isFinite(la) && isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180) state.place = {name: (q.get('ort') || 'Geteilter Ort').slice(0, 60), lat: la, lon: lo}; }
checkUpdate();
swipeFavs();
load();
