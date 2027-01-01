# Aussichten – Wetterseite (aussichten.app)

Statische Seite auf GitHub Pages. **Jeder Push auf `main` ist sofort live.** Christians wichtigstes Ziel: flüssig, stabil, fehlerfrei.

## Regeln
- Bei jeder Änderung an der Seite `BUILD` in `app.js` und `version.txt` gleich hochzählen (JJJJ-MM-TT.n). `STATS_VER` nur, wenn sich die Prüfrechnung ändert.
- Was Christian im Gespräch beauftragt: testen, dann direkt auf `main`. Der tägliche automatische Check arbeitet nur mit Pull Requests.
- Gewichte und Modelle nur ändern, wenn eine Rückrechnung an der Mehrheit der Orte besser ist. Ergebnis als Kommentar an die Stelle im Code.
- Neue Datenquellen aus dem Browser: Adresse in der Content-Security-Policy in `index.html` ergänzen, Quelle und Lizenz in der Fußzeile nennen, außerdem als Empfänger in `datenschutz.html` ergänzen (Stand-Datum anpassen).
- Die Seite soll nicht in Suchmaschinen erscheinen: Jede HTML-Seite trägt `noindex` (nicht zusätzlich per `robots.txt` sperren, sonst wird es nicht gelesen). Name und Anschrift stehen nur kodiert in `kontakt.js`, nie im Klartext in Dateien oder Commits.

## Aufbau
- `impressum.html`, `datenschutz.html` mit `recht.css` und `kontakt.js`; der Service Worker lässt sie aus
- `googleec646ef27dce16ea.html`: Bestätigung für die Google Search Console, nicht löschen (ohne `noindex`, Inhalt genau so vorgegeben)
- `app.js` (Seite), `index.html` (Gerüst, CSS), `sw.js` (Offline), `radar/` (eigene Regenradar-Seite), `tools/` (Sammler und Prüfskripte)
- Ansicht „Einfach“ (Standard) / „Ausführlich“: Klasse `body.simple`, gemerkt in `wx:view`; ausgeblendet wird per CSS (Block am Ende von `index.html`). Prüfskripte mit Playwright setzen `wx:view` auf `"d"`.
- Aktuelle Flughafen-Messung (METAR) für Nordamerika und Lissabon: alle 10 Min. von `tools/update-at.js` in den Zweig `at` (`now.json`), Liste in `tools/metar-na.json` (auch für die stündlichen Reihen in `update-metar.js`).
- Messwerte in `main` unter `data/`: `lmu.json`, `ch`, `hh`, `pt`, `metar` (Nordamerika, Zürich, Lissabon, Italien), `pegel`

## Zweige mit Daten (nicht löschen; ohne Verlauf, werden überschrieben)
| Zweig | Inhalt | Workflow |
|---|---|---|
| `radar` | Niederschlagsart (alle 5 Min.) | `radar.yml` |
| `live` | LMU-Momentanwert (alle 10 Min.), amtliche Hochwasserwarnungen Bayern (alle 20 Min., `tools/update-hochwasser.js`) | `jetzt.yml` |
| `at` | Österreich (GeoSphere) und Italien: Momentanwerte alle 10 Min., Messreihen Österreich stündlich | `at.yml` |
| `mosarchiv`, `nowcastarchiv` | Archive für Rückrechnungen | `mosarchiv.yml`, `nowcastarchiv.yml` (aus) |
| `probe`, `probe2` | Ergebnisse von Testläufen | `hist-check.yml`, `probe*.yml` |

`radar.yml`, `jetzt.yml` und `at.yml` laufen je knapp 6 Stunden. GitHub lässt geplante Starts oft aus, dazwischen können Lücken bis etwa 2 Stunden entstehen. „cancelled“ bei wartenden Starts ist harmlos.

## Datenquellen und Eigenheiten
- Bright Sky füllt Lücken mit Werten anderer Stationen; die echte Quelle steht in `fallback_source_ids` (→ `bsSource`).
- Bright-Sky-Radar liefert außerhalb der Reichweite 0 statt „keine Daten“ (→ `inDwdRadar`).
- Ortskorrektur-Stärke α (automatisch aus den Bilanztagen) gilt seit 29.12.2026 nur für heute und morgen (`damp(W.d1, …)`), ab übermorgen immer volle Korrektur; Begründung als Kommentar in `app.js`.
- Stadtwärme (`data/uhi.json`): `dwd` = Stadtstation, Ort draußen → Messwerte abgesenkt (`tools/uhi.py`); `add` = Station draußen, Ort in der Stadt → angehoben (von Hand, bisher nur Köln mit Köln-Stammheim 2015–2024; `uhi.py` übernimmt den Abschnitt). Rückrechnung als Kommentar bei `uhiCorrect`. Archivierte Vorhersagen für solche Prüfungen: `prev-archive.js` (Open-Meteo hat erst ab 2024).
- Vergleichsstation: höchstens 25 km entfernt (Temperaturquelle höchstens 30 km), höchstens 150 m Höhenunterschied, mindestens 10 Tage Messwerte. Seit 28.12.2026 Wahl nach Entfernung und Höhe (100 m zählen wie 20 km; Wechsel nur bei mehr als 2 Punkten Vorsprung), aktueller Messwert im Kopf von derselben Station (≤ 20 km). Prüfen mit `station-check.js` (alt gegen Zweig).
- Open-Meteo hat Minuten-, Stunden- und Tageslimits je IP-Adresse: Tests über viele Orte in GitHub Actions laufen lassen.

- Hochwasserwarnungen (HND Bayern): Die Warntexte sind urheberrechtlich geschützt, deshalb nur Stufe, Gebiet und Gültigkeit übernehmen und verlinken.

## Prüfen
- Zweig mit echten Daten ansehen: `script=review-shots.js`, `only=lokal,Düsseldorf`
- Trefferbilanz und Vorhersage benutzen dieselbe Rechnung (`weightsAt`, `past1`); Änderungen an der Gewichtung nur dort. Prüfdaten zum Nachrechnen: `ort-diagnose.js`
- Live-Seite: `node tools/live-audit.js` (`ONLY=München,Wien` für einzelne Orte), Radarseite: `node tools/radar-check.js`
- In GitHub Actions: Workflow „Rückblick analysieren“ (`hist-check.yml`) mit `script` und `only`; Ergebnis im Zweig `probe` (`hist.jsonl`, `err.txt`)
- `eu-check.js` (Österreich/Italien, mit Varianten), `weight-test.js` (Gewichtungsvarianten)
- Sichtprüfung beider Ansichten mit echten Daten: „Rückblick analysieren“ mit `script=review-shots.js` (`only` = Orte) → Bilder und Texte je Ort im Zweig `probe`; lokal mit `BASE='http://localhost:8765/index.html?v={t}#demo'` und `CHROME=/usr/bin/google-chrome`

## Offene Prüfungen
- GeoSphere-Modell in Klagenfurt und Graz (im Dezember 2026 leicht schlechter): 08.01.2027
- ICON-2I für Italien (`REGION_MODELS`, derzeit aus): 30.01.2027
- ICON-CH2 für die Schweiz (seit 22.12.2026 an, Tag 0–1; Gewinn nur −0,8 %, schlechter in Schaffhausen, Chur, Sitten): mit `eu-check.js`, `only=CH` gegen Variante `ohne` nachprüfen am 22.01.2027
- Italien genauer (wartet auf Christians Freigabe): Radar-DPC des Zivilschutzes (Doku dpc-radar.readthedocs.io, CC BY-SA, ohne Konto) liefert Radarregen `SRI` (5 Min.), Regen je Stunde `SRT1` und eine Temperaturkarte `TEMP` aus rund 2600 Stationen (stündlich). Erst gegen `data/metar/LI*.json` prüfen, dann einbauen.
- MOSMIX in Lermoos (Station Reutte, Lechtal, fester Anteil 20 %; Messung Ehrwald): seit 01.01.2027 im MOSMIX-Archiv, nachrechnen ab 12.02.2027. Reutte und Ehrwald weichen auch gemessen im Mittel ±1,8° voneinander ab.
- Bozen: Der Flughafen meldet von 23 bis 5 Uhr UTC nichts, deshalb fehlt dort die Trefferbilanz.
- Lücken der Sammler `radar`, `live`, `at` zwischen zwei Läufen (wartet auf Freigabe): Folgelauf am Ende selbst starten, braucht `actions: write`.
