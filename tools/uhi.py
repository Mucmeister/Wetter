#!/usr/bin/env python3
"""Stadtwärme-Korrektur (Wärmeinsel) für städtische DWD-Stationen berechnen → data/uhi.json

Problem: Liegt ein ländlicher Ort nahe einer Stadt, ist manchmal eine Station im Stadtgebiet die nächste.
Die ist – vor allem nachts – wärmer als das Umland. Die App würde die Vorhersage für den Ort dann zu warm „korrigieren“.

Vorgehen (einmalig bzw. gelegentlich von Hand ausführen, Ergebnis wird eingecheckt):
1. Städte ab 50.000 Einwohnern (Liste unten) über die Open-Meteo-Ortssuche: Mittelpunkt und Einwohnerzahl.
   Stadtradius r = √Einwohner / 100 km, begrenzt auf 2,5–15 km (100.000 → 3,2 km, 1,5 Mio. → 12 km).
2. Kandidaten: aktive DWD-Stationen (Stundenwerte Temperatur) innerhalb von r einer Stadt.
3. Vergleichsstationen: aktive Stationen außerhalb des 1,5-fachen Radius jeder Stadt, max. 60 km entfernt,
   max. 100 m Höhenunterschied; die 5 nächsten. Höhenausgleich 0,5 °C je 100 m.
4. Für jede Stunde der letzten ~500 Tage: Stadtstation minus Mittel der Vergleichsstationen (mind. 3).
   Median je Monat × Ortsstunde (Europe/Berlin), geglättet über ±1 Monat und ±1 Stunde.
5. Aufgenommen wird eine Station nur, wenn sie nachts (0–5 Uhr) im Jahresmittel mind. 0,5 °C wärmer ist.

Ausgabe: {"dwd": {"<id>": {"name", "city", "lat", "lon", "r", "night", "off": [[24 Werte] × 12 Monate]}}}
"""
import io
import json
import math
import os
import sys
import time
import zipfile
import urllib.request
import urllib.parse
import datetime as dt
from zoneinfo import ZoneInfo
from statistics import median

BASE = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/hourly/air_temperature/recent/"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "uhi.json")
CACHE = "/tmp/uhi-cache"
# Küstenstationen sind nachts wegen des Meeres milder, nicht wegen der Stadt – nicht korrigieren
COAST = ("Cuxhaven", "Bremerhaven")
BER = ZoneInfo("Europe/Berlin")

CITIES = """Berlin;Hamburg;München;Köln;Frankfurt am Main;Stuttgart;Düsseldorf;Leipzig;Dortmund;Essen;Bremen;Dresden;Hannover;
Nürnberg;Duisburg;Bochum;Wuppertal;Bielefeld;Bonn;Münster;Mannheim;Karlsruhe;Augsburg;Wiesbaden;Mönchengladbach;Gelsenkirchen;
Aachen;Braunschweig;Kiel;Chemnitz;Halle (Saale);Magdeburg;Freiburg im Breisgau;Krefeld;Mainz;Lübeck;Erfurt;Oberhausen;Rostock;
Kassel;Hagen;Potsdam;Saarbrücken;Hamm;Ludwigshafen am Rhein;Oldenburg;Mülheim an der Ruhr;Osnabrück;Leverkusen;Darmstadt;
Heidelberg;Solingen;Herne;Neuss;Regensburg;Paderborn;Ingolstadt;Offenbach am Main;Fürth;Würzburg;Ulm;Heilbronn;Pforzheim;
Wolfsburg;Göttingen;Bottrop;Reutlingen;Erlangen;Bremerhaven;Koblenz;Bergisch Gladbach;Remscheid;Trier;Recklinghausen;Jena;
Moers;Salzgitter;Siegen;Gütersloh;Hildesheim;Hanau;Kaiserslautern;Cottbus;Schwerin;Witten;Esslingen am Neckar;Ludwigsburg;
Gera;Iserlohn;Düren;Tübingen;Zwickau;Gießen;Flensburg;Ratingen;Lünen;Villingen-Schwenningen;Konstanz;Marl;Worms;Velbert;
Minden;Dessau-Roßlau;Neumünster;Norderstedt;Delmenhorst;Wilhelmshaven;Viersen;Gladbeck;Dorsten;Rheine;Detmold;Bamberg;
Bayreuth;Landshut;Passau;Rosenheim;Kempten;Aschaffenburg;Schweinfurt;Neu-Ulm;Fulda;Marburg;Wetzlar;Speyer;Frankenthal;
Neustadt an der Weinstraße;Landau in der Pfalz;Offenburg;Freising;Dachau;Straubing;Weiden in der Oberpfalz;Amberg;Hof;Coburg;
Ansbach;Memmingen;Kaufbeuren;Görlitz;Plauen;Weimar;Gotha;Stralsund;Greifswald;Neubrandenburg;Frankfurt (Oder);Brandenburg an der Havel;
Celle;Lüneburg;Wolfenbüttel;Goslar;Hameln;Emden;Lingen;Nordhorn;Cuxhaven;Stade;Itzehoe;Bocholt;Kleve;Wesel;Unna;Herford;Lippstadt;
Soest;Lüdenscheid;Sindelfingen;Böblingen;Waiblingen;Schwäbisch Gmünd;Aalen;Göppingen;Friedrichshafen;Ravensburg;Baden-Baden;Rastatt;
Bruchsal;Sinsheim;Lörrach;Kehl;Saarlouis;Neunkirchen;Homburg;Pirmasens;Zweibrücken;Bad Kreuznach;Idar-Oberstein;Wittenberg;
Halberstadt;Stendal;Suhl;Eisenach;Nordhausen;Bautzen;Freiberg;Pirna;Riesa;Meißen""".replace("\n", "").split(";")


def km(a, b, c, d):
    p = math.pi / 180
    h = math.sin((c - a) * p / 2) ** 2 + math.cos(a * p) * math.cos(c * p) * math.sin((d - b) * p / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def get(url, binary=False, tries=4):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mucmeister-wetter"}), timeout=90) as r:
                b = r.read()
                return b if binary else b.decode("utf-8", "replace")
        except Exception as e:
            if k == tries - 1:
                print("  Fehler:", url, e, flush=True)
                return None
            time.sleep(3 * (k + 1))


def stations():
    t = get(BASE + "TU_Stundenwerte_Beschreibung_Stationen.txt", binary=True).decode("latin-1").splitlines()[2:]
    files = set(x for x in get(BASE).split('"') if x.startswith("stundenwerte_TU_") and x.endswith("_akt.zip"))
    out = {}
    recent = (dt.date.today() - dt.timedelta(days=10)).strftime("%Y%m%d")
    for line in t:
        p = line.split()
        if len(p) < 7 or p[2] < recent:
            continue
        sid = p[0]
        if f"stundenwerte_TU_{sid}_akt.zip" not in files:
            continue
        # Name steht zwischen Länge und Bundesland; Bundesland kann aus mehreren Wörtern bestehen → feste Spalten
        name = line[61:102].strip()
        out[sid] = {"id": sid, "h": float(p[3]), "lat": float(p[4]), "lon": float(p[5]), "name": name}
    return out


def cities():
    cache = os.path.join(CACHE, "cities.json")
    if os.path.exists(cache):
        return json.load(open(cache))
    res = []
    for n in CITIES:
        q = urllib.parse.quote(n.split(" (")[0] if "(" in n and "Halle" not in n and "Frankfurt" not in n else n)
        j = get(f"https://geocoding-api.open-meteo.com/v1/search?name={q}&count=5&language=de&countryCode=DE")
        time.sleep(0.4)
        if not j:
            continue
        cand = [r for r in json.loads(j).get("results", []) if r.get("country_code") == "DE" and r.get("population")]
        if not cand:
            print("  nicht gefunden:", n)
            continue
        c = max(cand, key=lambda r: r["population"])
        if c["population"] < 50000:
            continue
        r = max(2.5, min(15.0, math.sqrt(c["population"]) / 100))
        res.append({"name": n, "lat": c["latitude"], "lon": c["longitude"], "pop": c["population"], "r": round(r, 1)})
    json.dump(res, open(cache, "w"), ensure_ascii=False)
    return res


def series(sid):
    """Stündliche Temperatur {UTC-Zeitpunkt (int Stunden seit 1970): °C}"""
    f = os.path.join(CACHE, f"{sid}.json")
    if os.path.exists(f):
        return {int(k): v for k, v in json.load(open(f)).items()}
    b = get(BASE + f"stundenwerte_TU_{sid}_akt.zip", binary=True)
    out = {}
    if b:
        z = zipfile.ZipFile(io.BytesIO(b))
        name = next(n for n in z.namelist() if n.startswith("produkt_"))
        for line in z.read(name).decode("latin-1").splitlines()[1:]:
            p = [x.strip() for x in line.split(";")]
            if len(p) < 4:
                continue
            try:
                t = float(p[3])
            except ValueError:
                continue
            if t <= -999:
                continue
            d = dt.datetime.strptime(p[1], "%Y%m%d%H").replace(tzinfo=dt.timezone.utc)  # DWD: MESS_DATUM in UTC
            out[int(d.timestamp() // 3600)] = t
    json.dump(out, open(f, "w"))
    return out


def main():
    os.makedirs(CACHE, exist_ok=True)
    st = stations()
    cs = cities()
    print(f"{len(st)} aktive Stationen, {len(cs)} Städte", flush=True)

    def city_of(s):
        best = None
        for c in cs:
            d = km(s["lat"], s["lon"], c["lat"], c["lon"])
            if d <= c["r"] and (best is None or c["pop"] > best["pop"]):
                best = c
        return best

    def rural(s):
        return all(km(s["lat"], s["lon"], c["lat"], c["lon"]) > 1.5 * c["r"] for c in cs)

    cands = [(s, city_of(s)) for s in st.values() if city_of(s)]
    rur = [s for s in st.values() if rural(s)]
    print(f"{len(cands)} Stationen in Städten, {len(rur)} ländliche Vergleichsstationen", flush=True)

    result = {}
    for s, c in sorted(cands, key=lambda x: -x[1]["pop"]):
        refs = sorted([r for r in rur if abs(r["h"] - s["h"]) <= 100 and km(s["lat"], s["lon"], r["lat"], r["lon"]) <= 60],
                      key=lambda r: km(s["lat"], s["lon"], r["lat"], r["lon"]))[:5]
        if len(refs) < 3:
            print(f"  {s['name']} ({c['name']}): zu wenige Vergleichsstationen", flush=True)
            continue
        ts = series(s["id"])
        rs = [(r, series(r["id"])) for r in refs]
        buckets = [[[] for _ in range(24)] for _ in range(12)]
        for h, t in ts.items():
            vals = [rv[h] + 0.005 * (r["h"] - s["h"]) for r, rv in rs if h in rv]
            if len(vals) < 3:
                continue
            loc = dt.datetime.fromtimestamp(h * 3600, BER)
            buckets[loc.month - 1][loc.hour].append(t - sum(vals) / len(vals))
        raw = [[median(b) if len(b) >= 10 else None for b in mo] for mo in buckets]
        # glätten: ±1 Monat, ±1 Stunde (zyklisch)
        off = []
        for m in range(12):
            row = []
            for hr in range(24):
                v = [raw[(m + dm) % 12][(hr + dh) % 24] for dm in (-1, 0, 1) for dh in (-1, 0, 1)]
                v = [x for x in v if x is not None]
                row.append(round(sum(v) / len(v), 2) if v else 0.0)
            off.append(row)
        night = sum(off[m][hr] for m in range(12) for hr in range(0, 6)) / 72
        day = sum(off[m][hr] for m in range(12) for hr in range(10, 17)) / 84
        dist = km(s["lat"], s["lon"], c["lat"], c["lon"])
        print(f"  {s['name']:32s} {c['name']:20s} {dist:4.1f}/{c['r']:4.1f} km  nachts {night:+.2f}  tags {day:+.2f}  Vgl: {', '.join(r['name'] for r in refs)}", flush=True)
        if night >= 0.5 and not any(k in s["name"] for k in COAST):
            result[s["id"]] = {"name": s["name"], "city": c["name"], "lat": c["lat"], "lon": c["lon"], "r": c["r"],
                               "night": round(night, 2), "day": round(day, 2), "off": off}
    out = {"_info": "Stadtwärme je städtischer DWD-Station: °C wärmer als das Umland, je Monat (0–11) und Ortsstunde (0–23). Erzeugt von tools/uhi.py",
           "created": dt.date.today().isoformat(), "dwd": result}
    # Abschnitt „add“ (Stadtwärme-Zuschlag für Orte in der Stadt, Station am Flughafen, z. B. Köln) ist von Hand eingetragen: übernehmen
    try:
        old = json.load(open(OUT))
        for k in ("_add", "add"):
            if k in old: out[k] = old[k]
    except Exception:
        pass
    json.dump(out, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
    print(f"{len(result)} Stationen mit Stadtwärme ≥ 0,5 °C nachts → data/uhi.json")


if __name__ == "__main__":
    main()
