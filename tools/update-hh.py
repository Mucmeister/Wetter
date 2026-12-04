# Hamburger Stadtstationen der Uni Hamburg (Meteorologisches Institut): Die Messwerte gibt es öffentlich nur als 48-Stunden-Diagramme
# (PNG, Aktualisierung etwa stündlich). Dieses Skript liest daraus die Lufttemperatur zur vollen Stunde ab und hält 75 Tage rollierend
# in data/hh/<KÜRZEL>.json vor (gleiches Format wie data/lmu.json) plus data/hh/index.json. Läuft über .github/workflows/hh.yml.
# Ablesen: rote Linie („Luft“), y-Achse über die Beschriftung (Texterkennung mit tesseract) und die waagerechten Gitterlinien,
# Zeitachse: Diagramm endet zur vollen Stunde nach „Last-Modified“ (Ortszeit MEZ), umfasst 48 Stunden (geprüft 04.12.2026).
import json, os, sys, io, datetime as dt, urllib.request, re
import numpy as np
from PIL import Image
import pytesseract

STATIONS = {   # Kürzel im Dateinamen: (Name, Breite, Länge, Höhe ü. NN)
    'GLM': ('Hamburg-Uhlenhorst (Uni Hamburg)', 53.5719, 10.0260, 10),
    'HCM': ('Hamburg-HafenCity (Uni Hamburg)', 53.5405, 10.0060, 8),
}
URL = 'https://wettermast.uni-hamburg.de/plots/HSC_{}_ZR_TT_2d.png'
DIR = os.path.join(os.path.dirname(__file__), '..', 'data', 'hh')
KEEP_DAYS = 75

def fetch(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'mucmeister-wetter (github.com/Mucmeister/wetter)'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read(), r.headers.get('Last-Modified')

def read_chart(png, lastmod):
    im = np.array(Image.open(io.BytesIO(png)).convert('RGB')).astype(int)
    H, W, _ = im.shape
    gray = (abs(im[:,:,0]-im[:,:,1]) < 8) & (abs(im[:,:,1]-im[:,:,2]) < 8)
    dark = gray & (im[:,:,0] < 90)
    # Rahmen: dunkle senkrechte/waagerechte Linien über den Großteil der Fläche
    cols = [x for x in range(W) if dark[:, x].mean() > 0.6]
    x0, x1 = min(c for c in cols if c < W/2), max(c for c in cols if c > W/2)
    y_bot = max(y for y in range(H) if dark[y, x0:x1].mean() > 0.5)          # untere Achse (oben gibt es keinen Rahmen)
    grid = [y for y in range(0, y_bot-1) if (gray & (im[:,:,0] > 150) & (im[:,:,0] < 215))[y, x0+5:x1-5].mean() > 0.5]
    levels = [g for i, g in enumerate(grid) if i == 0 or g - grid[i-1] > 2] + [y_bot]
    y_top = levels[0]
    # Beschriftung links lesen; unterste Zahl wird oft falsch erkannt → aus gleichmäßigem Abstand ableiten
    ax = Image.fromarray(im[:, :x0-2].astype('uint8')).resize(((x0-2)*4, H*4))
    nums = [int(v) for v in re.findall(r'-?\d+', pytesseract.image_to_string(ax, config='--psm 6 -c tessedit_char_whitelist=-0123456789'))]
    if len(nums) < 3: return None
    step = nums[0] - nums[1]
    k = min(len(nums), len(levels)) - 1        # letzte erkannte Zahl der Achse ist oft falsch → nicht prüfen
    if step <= 0 or any(nums[i] - nums[i+1] != step for i in range(k - 1)): return None
    vals = [nums[0] - k*step for k in range(len(levels))]
    if len(levels) < 3: return None
    yv = np.array(levels, float); tv = np.array(vals, float)
    # rote Linie (Legende oben rechts ausblenden)
    red = (im[:,:,0] > 190) & (im[:,:,1] < 80) & (im[:,:,2] < 80)
    red[:y_top+3, :] = False
    end = dt.datetime.strptime(lastmod, '%a, %d %b %Y %H:%M:%S GMT').replace(minute=0, second=0) + dt.timedelta(hours=1)   # UTC, volle Stunde nach Erstellung
    start = end - dt.timedelta(hours=48)
    out = {}
    for h in range(48):
        t = start + dt.timedelta(hours=h)
        x = x0 + (x1 - x0)*h/48
        xs = range(max(x0+1, int(round(x))-1), min(x1-1, int(round(x))+2))
        ys = [y for xx in xs for y in np.nonzero(red[:, xx])[0]]
        if not ys: continue
        y = float(np.median(ys))
        out[t.strftime('%Y-%m-%dT%H')] = round(float(np.interp(y, yv, tv)), 1)
    return out

def main():
    os.makedirs(DIR, exist_ok=True)
    index = []
    for sid, (name, lat, lon, elev) in STATIONS.items():
        fn = os.path.join(DIR, sid + '.json')
        rows = {}
        try:
            old = json.load(open(fn)); s = dt.datetime.fromisoformat(old['start'])
            for i, v in enumerate(old['t']):
                if v is not None: rows[(s + dt.timedelta(hours=i)).strftime('%Y-%m-%dT%H')] = v
        except Exception: pass
        try:
            png, lm = fetch(URL.format(sid)); new = read_chart(png, lm) or {}
        except Exception as e:
            print(sid, 'Fehler', e); new = {}
        rows.update(new)
        if not rows: print(sid, 'keine Daten'); continue
        keys = sorted(rows); end = dt.datetime.fromisoformat(keys[-1]); start = max(dt.datetime.fromisoformat(keys[0]), end - dt.timedelta(days=KEEP_DAYS))
        n = int((end - start).total_seconds()//3600) + 1
        T = [rows.get((start + dt.timedelta(hours=i)).strftime('%Y-%m-%dT%H')) for i in range(n)]
        json.dump({'station': {'id': sid, 'name': name, 'lat': lat, 'lon': lon, 'elevation': elev, 'source': 'Meteorologisches Institut, Universität Hamburg'},
                   'updated': dt.datetime.now(dt.UTC).isoformat()[:19], 'start': start.strftime('%Y-%m-%dT%H:00'), 't': T, 'p': [None]*n}, open(fn, 'w'))
        index.append({'id': sid, 'name': name, 'lat': lat, 'lon': lon, 'elevation': elev, 'hours': n})
        print(sid, name, 'neu', len(new), 'gesamt', sum(v is not None for v in T), 'letzte', keys[-1], 'Werte', list(new.values())[-3:])
    if index: json.dump({'updated': dt.datetime.now(dt.UTC).isoformat()[:19], 'stations': index}, open(os.path.join(DIR, 'index.json'), 'w'))

main()
