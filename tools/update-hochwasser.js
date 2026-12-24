// Amtliche Hochwasserwarnungen für Bayern (Hochwassernachrichtendienst, Warnungen der 17 Wasserwirtschaftsämter) -> hochwasser.json
// Läuft in .github/workflows/jetzt.yml alle 20 Minuten und landet im Zweig "live". Eine Seite je Amt; das Gebiet steht als Text darin
// („für Lkr. Freising, Stadt und Lkr. München“) und wird in Kreisnummern übersetzt (amtlicher Gemeindeschlüssel ohne „09“).
const fs = require('fs');
const BASE = 'https://www.hnd.bayern.de/warnungen';
const OFFICES = [411,412,413,414,415,421,422,432,433,441,443,451,452,461,462,471,472];
// Nur Stufe, Gebiet und Gültigkeit werden übernommen: Die Warntexte selbst sind urheberrechtlich geschützt (Impressum HND), die App verlinkt sie.
// kreisfreie Städte (die Landkreise kommen aus der Karte der Übersichtsseite)
const CITY = {Ingolstadt:161, 'München':162, Rosenheim:163, Landshut:261, Passau:262, Straubing:263, Amberg:361, Regensburg:362, Weiden:363,
  Bamberg:461, Bayreuth:462, Coburg:463, Hof:464, Ansbach:561, Erlangen:562, 'Fürth':563, 'Nürnberg':564, Schwabach:565,
  Aschaffenburg:661, Schweinfurt:662, 'Würzburg':663, Augsburg:761, Kaufbeuren:762, Kempten:763, Memmingen:764};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ent = s => s.replace(/&nbsp;/g,' ').replace(/&auml;/g,'ä').replace(/&ouml;/g,'ö').replace(/&uuml;/g,'ü').replace(/&Auml;/g,'Ä').replace(/&Ouml;/g,'Ö').replace(/&Uuml;/g,'Ü').replace(/&szlig;/g,'ß').replace(/&quot;/g,'"').replace(/&#0?39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const plain = h => ent(h.replace(/<br\s*\/?>\s*/gi,'\n').replace(/<\/p>/gi,'\n').replace(/<[^>]+>/g,'')).replace(/[ \t]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim();
const norm = s => s.toLowerCase().replace(/\(.*?\)/g,'').replace(/[^a-zäöüß]/g,'');
async function get(url){
  for(let k = 0; k < 2; k++){
    try{ const r = await fetch(url, {signal: AbortSignal.timeout(20000), headers: {'User-Agent': 'aussichten.app (github.com/Mucmeister/wetter)'}}); if(r.ok) return await r.text(); }catch(e){}
    await sleep(2000);
  }
  return null;
}
// Ortszeit Bayern -> ISO/UTC
function iso(D, M, Y, h, m){
  const g = Date.UTC(+Y, M-1, +D, +h, +m), p = new Intl.DateTimeFormat('en-GB', {timeZone:'Europe/Berlin', hourCycle:'h23', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'}).formatToParts(new Date(g));
  const v = t => +p.find(x => x.type === t).value;
  return new Date(2*g - Date.UTC(v('year'), v('month')-1, v('day'), v('hour'), v('minute'))).toISOString();
}
const DT = '(\\d\\d)\\.(\\d\\d)\\.(\\d{4}),? (\\d\\d):(\\d\\d)';
const time = (t, re) => { const m = t.match(new RegExp(re + '\\s*' + DT)); return m ? iso(...m.slice(1, 6)) : null; };
// „Stadt Weiden, Lkr. Neustadt a.d.Waldnaab“ / „Stadt und Lkr. München“ -> Kreisnummern
function areaIds(area, LKR){
  const ids = [], miss = [];
  for(const part of area.split(',').map(s => s.trim()).filter(Boolean)){
    const m = part.match(/^(Stadt und Lkr\.|Stadt u\. Lkr\.|Stadt|Lkr\.|Landkreis|Stadt und Landkreis)\s+(.+)$/);
    if(!m){ miss.push(part); continue; }
    const n = m[2], city = /^Stadt/.test(m[1]), lk = /Lkr|Landkreis/.test(m[1]);
    const c = CITY[Object.keys(CITY).find(k => norm(k) === norm(n) || norm(n).startsWith(norm(k)))], l = LKR[norm(n)];
    if(city){ if(c) ids.push(c); else miss.push(part); }
    if(lk){ if(l) ids.push(l); else miss.push(part); }
  }
  return {ids, miss};
}
function parse(html, LKR){
  const out = [];
  for(const m of html.matchAll(/<h2>([^<]*(?:warnung|Entwarnung)[^<]*)<\/h2>([\s\S]*?)(?=<h2>|Anzeige als PDF|$)/gi)){
    const title = ent(m[1]).trim(), t = plain(m[2]);
    if(/^Keine /i.test(title) || /^Entwarnung/i.test(title)) continue;
    const area = (t.match(/^für ([^\n]+)/m) || [])[1], until = time(t, 'bis'), from = time(t, 'gültig von'), issued = time(t, 'ausgegeben am');
    if(!area || !until) { console.log('nicht lesbar:', title); continue; }
    const a = areaIds(area, LKR); if(a.miss.length) console.log('Gebiet unbekannt:', a.miss.join(' | '));
    const level = /bebaut/i.test(title) ? 3 : /^Vorwarnung/i.test(title) ? 1 : 2;
    out.push({level, title, area, ids: a.ids, from, until, issued, office: (t.match(/^vom ([^\n]+)/m) || [])[1] || ''});
  }
  return out;
}
module.exports = {parse, areaIds, iso};
if(require.main === module) (async () => {
  const idx = await get(BASE); if(!idx) throw new Error('HND nicht erreichbar');
  const LKR = {}; for(const m of idx.matchAll(/<area id="lkr(\d+)"[^>]*title="([^"]+)"/g)) LKR[norm(ent(m[2]))] = +m[1];
  if(Object.keys(LKR).length < 60) throw new Error('Landkreise nicht gefunden');
  let prev = {}; try{ prev = JSON.parse(fs.readFileSync('hochwasser.json', 'utf8')).offices || {}; }catch(e){}
  const offices = {}; let ok = 0;
  for(const id of OFFICES){
    const h = await get(`${BASE}?id=${id}&warnungstyp=wwa`);
    if(h && /Hochwasserwarnung|Hochwassergefahr/.test(h)){ offices[id] = parse(h, LKR); ok++; }
    else if(prev[id]) offices[id] = prev[id];     // Seite gerade nicht lesbar: letzten Stand behalten (läuft über „gültig bis“ aus)
    await sleep(300);
  }
  if(ok < 12) throw new Error('zu viele Ämter nicht erreichbar: ' + ok);
  fs.writeFileSync('hochwasser.json', JSON.stringify({updated: new Date().toISOString(), offices}));
  const all = Object.values(offices).flat(); console.log('Ämter', ok, 'Warnungen', all.length, all.map(w => `${w.level} ${w.area} [${w.ids}]`).join(' / '));
})().catch(e => { console.error(e.message); process.exit(1); });
