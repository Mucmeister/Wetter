# Rückrechnung Hamburg-Innenstadt (Prüfung 27.12.2026, nur Testzwecke): Lohnt die Uni-Stadtstation Uhlenhorst als Messquelle?
# Vergleicht die Ortskorrektur (wie in der App: je Vorhersage Abweichung nach Tageszeit, 6 Blöcke à 4 h, geschrumpft mit +12)
# gelernt an Uhlenhorst (data/hh/GLM.json) bzw. an der DWD-Station, die die App sonst nähme (Bright Sky), jeweils gemessen
# gegen Uhlenhorst. Vorlauf 1–5 Tage, Previous-Runs-Archiv von Open-Meteo (eine Abfrage).
import json, urllib.request, datetime as dt, time, statistics as st, sys
from zoneinfo import ZoneInfo
LA, LO = 53.551, 9.993
M = ['ecmwf_ifs','ecmwf_aifs025_single','dwd_icon_seamless','meteofrance_seamless','ukmo_seamless','ncep_gfs_seamless','ncep_aigfs025']
TZ = ZoneInfo('Europe/Berlin')
def get(u):
    for k in range(3):
        try: return json.load(urllib.request.urlopen(u, timeout=120))
        except Exception as e: err = e; time.sleep(8)
    raise err
V = ','.join(f'temperature_2m_previous_day{d}' for d in (1,2,3,4,5))
P = get(f'https://previous-runs-api.open-meteo.com/v1/forecast?latitude={LA}&longitude={LO}&timezone=GMT&hourly={V}&models={",".join(M)}&past_days=70&forecast_days=1')
H = P['hourly']; T = [t[:13] for t in H['time']]; N = len(T); elev = P.get('elevation')
# Uhlenhorst
G = json.load(open('data/hh/GLM.json')); s0 = dt.datetime.fromisoformat(G['start']).replace(tzinfo=dt.timezone.utc)
UH = {(s0 + dt.timedelta(hours=i)).strftime('%Y-%m-%dT%H'): v for i, v in enumerate(G['t']) if v is not None}
# DWD-Station wie in der App (nächste Quelle ≤ 25 km, ±150 m, ≥ 240 Stunden Temperatur)
end = dt.datetime.now(dt.UTC).replace(tzinfo=None)
W = get(f'https://api.brightsky.dev/weather?lat={LA}&lon={LO}&date={(end-dt.timedelta(days=70)).strftime("%Y-%m-%dT%H:00")}&last_date={end.strftime("%Y-%m-%dT%H:00")}&tz=Etc/UTC')
src = [s for s in W['sources'] if s['observation_type'] != 'forecast' and s['distance'] <= 25000 and (elev is None or s['height'] is None or abs(s['height']-elev) <= 150)]
src.sort(key=lambda s: s['distance']); DW = None; pick = None
for c in src:
    ids = {s['id'] for s in W['sources'] if (c.get('dwd_station_id') and s.get('dwd_station_id') == c['dwd_station_id']) or s['id'] == c['id']}
    o = {w['timestamp'][:13]: w['temperature'] for w in W['weather'] if w['source_id'] in ids and w['temperature'] is not None}
    if len(o) >= 240: DW, pick = o, c; break
print('DWD-Station:', pick['station_name'], round(pick['distance']/1000,1), 'km,', len(DW), 'Stunden;', 'Uhlenhorst:', len(UH), 'Stunden')
lh = [dt.datetime.fromisoformat(t + ':00+00:00').astimezone(TZ).hour for t in T]
day = [dt.datetime.fromisoformat(t + ':00+00:00').astimezone(TZ).strftime('%Y-%m-%d') for t in T]
days = sorted(set(day)); di = {d: [i for i in range(N) if day[i] == d] for d in days}
# Ablesung plausibel? Uhlenhorst minus DWD-Station je Stunde
dd = [UH[t] - DW[t] for t in T if t in UH and t in DW]
print('Uhlenhorst − %s: Mittel %+.2f °C, Streuung %.2f, Ausreißer > 4 °C: %d von %d Stunden' % (pick['station_name'], st.mean(dd), st.pstdev(dd), sum(1 for x in dd if abs(x) > 4), len(dd)))
by_h = {}
for t in T:
    if t in UH and t in DW: by_h.setdefault(dt.datetime.fromisoformat(t + ':00+00:00').astimezone(TZ).hour // 4, []).append(UH[t] - DW[t])
print('  nach Tageszeit (0–4, 4–8 … 20–24 Uhr):', ' '.join('%+.1f' % st.mean(by_h[k]) for k in sorted(by_h)))
def bias(F, ref, d, win=30, need=None):
    a = (dt.date.fromisoformat(d) - dt.timedelta(days=win)).isoformat(); B = {}; nd = 0
    tr = [i for dd2 in days if a <= dd2 < d for i in di[dd2] if T[i] in ref]
    if need and len({day[i] for i in tr}) < need: return None
    for m in M:
        s = [0.0]*6; c = [0]*6
        for i in tr:
            f = F[m][i]
            if f is None: continue
            k = lh[i]//4; s[k] += f - ref[T[i]]; c[k] += 1
        B[m] = [s[k]/(c[k] + 12) for k in range(6)]
    return B
def cv_bias(F, ref, d):   # Uhlenhorst ohne den Prüftag (Kreuzvalidierung, zeigt das mögliche Potenzial)
    tr = [i for i in range(N) if T[i] in ref and day[i] != d]; B = {}
    for m in M:
        s = [0.0]*6; c = [0]*6
        for i in tr:
            f = F[m][i]
            if f is None: continue
            k = lh[i]//4; s[k] += f - ref[T[i]]; c[k] += 1
        B[m] = [s[k]/(c[k] + 12) for k in range(6)]
    return B
evd = [d for d in days if sum(1 for i in di[d] if T[i] in UH) >= 18]
print('Prüftage (≥ 18 Uhlenhorst-Stunden):', len(evd), evd[0], '…', evd[-1])
res = {}
for L in (1,2,3,4,5):
    F = {m: H.get(f'temperature_2m_previous_day{L}_{m}') for m in M}
    e = {'roh': [], 'DWD-Korr.': [], 'Uhl.-Korr. (nur Vortage)': [], 'Uhl.-Korr. (Kreuzval.)': []}
    for d in evd:
        Bd = bias(F, DW, d); Bu = bias(F, UH, d, need=5); Bc = cv_bias(F, UH, d)
        for i in di[d]:
            o = UH.get(T[i])
            if o is None: continue
            vals = [(m, F[m][i]) for m in M if F[m] and F[m][i] is not None]
            if len(vals) < 4: continue
            k = lh[i]//4
            e['roh'].append(abs(st.mean(v for _, v in vals) - o))
            e['DWD-Korr.'].append(abs(st.mean(v - Bd[m][k] for m, v in vals) - o))
            if Bu: e['Uhl.-Korr. (nur Vortage)'].append(abs(st.mean(v - Bu[m][k] for m, v in vals) - o))
            e['Uhl.-Korr. (Kreuzval.)'].append(abs(st.mean(v - Bc[m][k] for m, v in vals) - o))
    res[L] = {k: (round(st.mean(v), 3), len(v)) for k, v in e.items() if v}
    print(f'Vorlauf {L} Tag(e):', ' | '.join(f'{k} {v[0]:.2f}° ({v[1]} h)' for k, v in res[L].items()))
json.dump({'station': pick['station_name'], 'res': res}, open('out/hh.json', 'w'))
