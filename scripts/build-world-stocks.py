"""Rebuild assets/world-stocks.json.gz from FinanceDatabase (MIT license, Jeroen Bouma).

Run from the project folder:  python3 scripts/build-world-stocks.py
"""
import bz2, csv, gzip, io, json, urllib.request

URL = "https://raw.githubusercontent.com/JerBouma/FinanceDatabase/main/compression/equities.bz2"
raw = bz2.decompress(urllib.request.urlopen(URL).read()).decode("utf-8")
rows, seen = [], set()
for r in csv.DictReader(io.StringIO(raw)):
    if (r.get("delisted") or "").strip().lower() in ("true", "1", "yes"):
        continue
    sym, name = r["symbol"].strip(), (r["name"] or "").strip()
    if not sym or not name or sym in seen:
        continue
    seen.add(sym)
    rows.append([sym, name, r["country"] or "", r["exchange"] or ""])
data = json.dumps(rows, separators=(",", ":")).encode()
with open("assets/world-stocks.json.gz", "wb") as f:
    f.write(gzip.compress(data, 9))
print(f"Wrote {len(rows)} stocks")
