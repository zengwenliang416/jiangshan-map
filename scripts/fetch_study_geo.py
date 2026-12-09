#!/usr/bin/env python3
"""Fetch the open upstream sources and derive data/study-geo/layers/*.geojson.

Maintainer step that needs network access; CI never runs it. CI runs
`node scripts/build_study_geo.js --check`, which validates data/study-geo and
the generated js/study-geo package without network or Python.

  python3 scripts/fetch_study_geo.py fetch [--cache DIR] [--relock]
  python3 scripts/fetch_study_geo.py refresh-wikidata
  python3 scripts/fetch_study_geo.py refresh-nbs
  python3 scripts/fetch_study_geo.py derive [--cache DIR]
  python3 scripts/fetch_study_geo.py all [--cache DIR] [--relock]

`fetch` downloads only what the layers need: four Natural Earth v5.1.2 files
(about 10 MB) and the few CHELSA COG overview tiles that cover curation.json
buildBbox (HTTP range requests, about 2 MB instead of the 0.5 GB rasters). Every input is pinned
in data/study-geo/inputs.lock.json; a changed upstream fails until rerun with
--relock. Raw downloads stay in the cache directory and are never committed.

Requires Python 3.10+, numpy, shapely>=2 and contourpy.
"""
import argparse
import datetime
import hashlib
import html
import json
import math
import os
import re
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

import contourpy
import numpy as np
import shapely
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, mapping, shape
from shapely.geometry.polygon import orient
from shapely.ops import nearest_points

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data', 'study-geo')
CURATION = os.path.join(DATA, 'curation.json')
LOCK = os.path.join(DATA, 'inputs.lock.json')
EXTRACTS = os.path.join(DATA, 'extracts')
LAYERS = os.path.join(DATA, 'layers')
USER_AGENT = 'study-geo-build/1.0'
WIKIDATA_API = 'https://www.wikidata.org/w/api.php'


class FetchError(Exception):
  pass


def read_json(path):
  with open(path, encoding='utf-8') as f:
    return json.load(f)


def write_json(path, value):
  os.makedirs(os.path.dirname(path), exist_ok=True)
  with open(path, 'w', encoding='utf-8') as f:
    f.write(json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + '\n')


def http(url, headers=None, attempts=6):
  for attempt in range(attempts):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT, **(headers or {})})
    try:
      with urllib.request.urlopen(req, timeout=180) as r:
        return r.read()
    except urllib.error.HTTPError as e:
      if e.code in (429, 503) and attempt < attempts - 1:
        time.sleep(10 * (attempt + 1))
        continue
      raise FetchError(f'{url}: HTTP {e.code}') from e
  raise FetchError(f'{url}: retries exhausted')


def http_range(url, start, end):
  body = http(url, {'Range': f'bytes={start}-{end}'})
  if len(body) != end - start + 1:
    raise FetchError(f'{url}: range {start}-{end} returned {len(body)} bytes')
  return body


def sha256(data):
  return hashlib.sha256(data).hexdigest()


# COG reader ------------------------------------------------------------------

TIFF_SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8, 17: 8}
TIFF_FORMATS = {1: 'B', 2: 'c', 3: 'H', 4: 'I', 11: 'f', 12: 'd', 16: 'Q', 17: 'q'}


def tiff_ifds(url):
  head = http_range(url, 0, 131071)
  big = head[:4] == b'II+\x00'
  if not big and head[:4] != b'II*\x00':
    raise FetchError(f'{url}: not a little-endian TIFF')
  off = struct.unpack('<Q', head[8:16])[0] if big else struct.unpack('<I', head[4:8])[0]
  count_fmt, count_len, entry_len, ptr_fmt, ptr_len = ('<Q', 8, 20, '<Q', 8) if big else ('<H', 2, 12, '<I', 4)
  ifds = []
  while off:
    n = struct.unpack(count_fmt, head[off:off + count_len])[0]
    tags = {}
    for i in range(n):
      e = head[off + count_len + i * entry_len: off + count_len + (i + 1) * entry_len]
      tag, typ = struct.unpack('<HH', e[:4])
      count = struct.unpack(ptr_fmt, e[4:4 + ptr_len])[0]
      size = TIFF_SIZES[typ] * count
      inline = e[4 + ptr_len:]
      if size <= len(inline):
        raw = inline[:size]
      else:
        p = struct.unpack(ptr_fmt, inline)[0]
        raw = head[p:p + size] if p + size <= len(head) else http_range(url, p, p + size - 1)
      tags[tag] = raw.decode('latin1').rstrip('\x00') if typ == 2 else struct.unpack('<' + TIFF_FORMATS[typ] * count, raw)
    ifds.append(tags)
    p = off + count_len + n * entry_len
    off = struct.unpack(ptr_fmt, head[p:p + ptr_len])[0]
  return ifds


def lzw_decode(data):
  out = bytearray()
  table = [bytes([i]) for i in range(256)] + [b'', b'']
  width, bitpos, nbits, prev = 9, 0, len(data) * 8, None
  while bitpos + width <= nbits:
    byte = bitpos >> 3
    chunk = int.from_bytes(data[byte:byte + 3].ljust(3, b'\0'), 'big')
    code = (chunk >> (24 - width - (bitpos & 7))) & ((1 << width) - 1)
    bitpos += width
    if code == 256:
      table = table[:258]
      width, prev = 9, None
      continue
    if code == 257:
      break
    if prev is None:
      entry = table[code]
    elif code < len(table):
      entry = table[code]
      table.append(prev + entry[:1])
    else:
      entry = prev + prev[:1]
      table.append(entry)
    out += entry
    prev = entry
    if len(table) + 1 >= (1 << width) and width < 12:
      width += 1
  return bytes(out)


def cog_window(url, level, bbox):
  ifds = tiff_ifds(url)
  full, t = ifds[0], ifds[level]
  width, height = t[256][0], t[257][0]
  tw, th = t[322][0], t[323][0]
  sx = full[33550][0] * full[256][0] / width
  sy = full[33550][1] * full[257][0] / height
  x0, y0 = full[33922][3], full[33922][4]
  dtype = {(16, 1): np.uint16, (32, 2): np.int32}[(t[258][0], t[339][0])]
  compression, predictor = t[259][0], t.get(317, (1,))[0]
  lon0, lat0, lon1, lat1 = bbox
  c0, c1 = int((lon0 - x0) / sx), int(math.ceil((lon1 - x0) / sx))
  r0, r1 = int((y0 - lat1) / sy), int(math.ceil((y0 - lat0) / sy))
  tx0, tx1, ty0, ty1 = c0 // tw, (c1 - 1) // tw, r0 // th, (r1 - 1) // th
  across = (width + tw - 1) // tw
  mosaic = np.zeros(((ty1 - ty0 + 1) * th, (tx1 - tx0 + 1) * tw), dtype=dtype)
  tiles = []
  for ty in range(ty0, ty1 + 1):
    for tx in range(tx0, tx1 + 1):
      k = ty * across + tx
      off, n = t[324][k], t[325][k]
      raw = http_range(url, off, off + n - 1)
      tiles.append([k, off, n, zlib.crc32(raw)])
      if compression == 8:
        plain = zlib.decompress(raw)
      elif compression == 5:
        plain = lzw_decode(raw)
      else:
        raise FetchError(f'{url}: unsupported compression {compression}')
      a = np.frombuffer(plain, dtype=dtype)[: tw * th].reshape(th, tw)
      if predictor == 2:
        u = a.view(np.uint16 if dtype == np.uint16 else np.uint32)
        a = np.cumsum(u, axis=1, dtype=u.dtype).view(dtype)
      mosaic[(ty - ty0) * th:(ty - ty0 + 1) * th, (tx - tx0) * tw:(tx - tx0 + 1) * tw] = a
  arr = mosaic[r0 - ty0 * th: r1 - ty0 * th, c0 - tx0 * tw: c1 - tx0 * tw]
  nodata = t.get(42113, full.get(42113))
  gdal = full.get(42112, '')
  item = lambda name: re.search(rf'<Item name="{name}"[^>]*>([^<]*)</Item>', gdal)
  units = {
    'scale': float(item('SCALE').group(1)) if item('SCALE') else 1.0,
    'offset': float(item('OFFSET').group(1)) if item('OFFSET') else 0.0,
    'unit': item('variable_unit').group(1) if item('variable_unit') else None,
  }
  return arr, [x0 + c0 * sx, y0 - r0 * sy, sx, sy], tiles, int(float(nodata.split()[0])), units


# fetch -----------------------------------------------------------------------

CHELSA_VARS = ('bio12', 'tas01')
KELVIN = 273.15


def cache_path(cache, *parts):
  p = os.path.join(cache, *parts)
  os.makedirs(os.path.dirname(p), exist_ok=True)
  return p


def cmd_fetch(args, cur):
  cache = args.cache
  lock = {'naturalearth': [], 'chelsa': []}
  for key in ('naturalearth',):
    for url in cur['sources'][key]['files']:
      path = cache_path(cache, key, os.path.basename(url))
      if not os.path.exists(path):
        with open(path, 'wb') as f:
          f.write(http(url))
      with open(path, 'rb') as f:
        body = f.read()
      lock[key].append({'url': url, 'bytes': len(body), 'sha256': sha256(body)})
  grid = cur['climate']['grid']
  for var, url in zip(CHELSA_VARS, cur['sources']['chelsa']['files']):
    arr, transform, tiles, nodata, units = cog_window(url, grid['overviewLevel'], cur['buildBbox'])
    np.save(cache_path(cache, 'chelsa', var + '.npy'), arr)
    write_json(cache_path(cache, 'chelsa', var + '.json'), {'transform': transform, 'nodata': nodata, **units})
    lock['chelsa'].append({
      'var': var, 'url': url, 'overviewLevel': grid['overviewLevel'], 'bbox': cur['buildBbox'], **units,
      'tiles': tiles, 'bytesRead': sum(t[2] for t in tiles), 'arraySha256': sha256(arr.tobytes()),
    })
  if args.relock or not os.path.exists(LOCK):
    write_json(LOCK, lock)
    print('wrote', os.path.relpath(LOCK, ROOT))
    return
  if json.loads(json.dumps(lock)) != read_json(LOCK):
    raise FetchError('upstream inputs differ from data/study-geo/inputs.lock.json; review, then rerun with --relock')
  print('inputs match', os.path.relpath(LOCK, ROOT))


def verify_cache(cache):
  pinned = read_json(LOCK)
  for key in ('naturalearth',):
    for item in pinned[key]:
      path = os.path.join(cache, key, os.path.basename(item['url']))
      if not os.path.exists(path):
        raise FetchError(f'{item["url"]} not in cache; run fetch first')
      with open(path, 'rb') as f:
        if sha256(f.read()) != item['sha256']:
          raise FetchError(f'{item["url"]}: cached copy does not match inputs.lock.json')
  for item in pinned['chelsa']:
    arr = np.load(os.path.join(cache, 'chelsa', item['var'] + '.npy'))
    if sha256(arr.tobytes()) != item['arraySha256']:
      raise FetchError(f'CHELSA {item["var"]}: cached window does not match inputs.lock.json')


# Wikidata --------------------------------------------------------------------

def wikidata_entities(ids):
  out = {}
  for i in range(0, len(ids), 40):
    q = urllib.parse.urlencode({
      'action': 'wbgetentities', 'ids': '|'.join(ids[i:i + 40]), 'props': 'labels|claims|info',
      'languages': 'zh-cn|zh-hans|zh|en', 'format': 'json',
    })
    out.update(json.loads(http(WIKIDATA_API + '?' + q))['entities'])
    time.sleep(1)
  return out


def claim_values(entity, prop):
  claims = [c for c in entity.get('claims', {}).get(prop, []) if c['rank'] != 'deprecated' and 'datavalue' in c['mainsnak']]
  claims.sort(key=lambda c: c['rank'] != 'preferred')
  return claims


def summarize_entity(e):
  coords = []
  for c in claim_values(e, 'P625'):
    v = c['mainsnak']['datavalue']['value']
    parts = [q['datavalue']['value']['id'] for q in c.get('qualifiers', {}).get('P518', []) if 'datavalue' in q]
    coords.append({'lon': round(v['longitude'], 5), 'lat': round(v['latitude'], 5), 'rank': c['rank'], 'appliesTo': parts})
  elevations = []
  for c in claim_values(e, 'P2044'):
    v = c['mainsnak']['datavalue']['value']
    elevations.append({'amount': float(v['amount']), 'unit': v['unit'].rsplit('/', 1)[-1], 'rank': c['rank']})
  return {
    'revision': e['lastrevid'],
    'labels': {k: v['value'] for k, v in e.get('labels', {}).items()},
    'p625': coords,
    'p2044': elevations,
    'p403': [c['mainsnak']['datavalue']['value']['id'] for c in claim_values(e, 'P403')],
  }


def cmd_refresh_wikidata(args, cur):
  ids = [p['wikidata'] for p in cur['peaks']] + [r['wikidata'] for r in cur['mountainRanges']] + [r['wikidata'] for r in cur['rivers']]
  for line in cur['lines']:
    ids += [p['wikidata'] for p in line.get('points', [])]
  items = {k: summarize_entity(v) for k, v in wikidata_entities(sorted(set(ids))).items()}
  mouths = sorted({m for r in cur['rivers'] for m in items[r['wikidata']]['p403']} - set(items))
  items.update({k: summarize_entity(v) for k, v in wikidata_entities(mouths).items()})
  write_json(os.path.join(EXTRACTS, 'wikidata.json'), {
    'retrieved': datetime.date.today().isoformat(), 'api': WIKIDATA_API + '?action=wbgetentities', 'items': items,
  })
  print('wrote extracts/wikidata.json:', len(items), 'items')


# NBS -------------------------------------------------------------------------

def parse_html_tables(text):
  tables = []
  for tb in re.findall(r'<table.*?</table>', text, re.S | re.I):
    rows = []
    for r in re.findall(r'<tr.*?</tr>', tb, re.S | re.I):
      rows.append([re.sub(r'\s+', '', html.unescape(re.sub(r'<[^>]+>', '', c))) for c in re.findall(r'<t[dh].*?</t[dh]>', r, re.S | re.I)])
    tables.append(rows)
  return tables


def cmd_refresh_nbs(args, cur):
  """Keep only the province ranking and a fingerprint of each NBS table, never its numbers."""
  provinces = basemap()['provinces']
  out = {'retrieved': datetime.date.today().isoformat(), 'crops': {}}
  for crop in cur['crops']:
    table = parse_html_tables(http(crop['page']).decode('utf-8', 'replace'))[crop['tableIndex']]
    header = next(r for r in table if any(crop['column'] in c for c in r))
    col = next(i for i, c in enumerate(header) if crop['column'] in c)
    rows = []
    for r in table:
      if len(r) != len(header) or not r[0] or r[0].startswith('全国'):
        continue
      try:
        rows.append((r[0], float(r[col])))
      except ValueError:
        continue
    if len(rows) < crop['top']:
      raise FetchError(f'{crop["page"]}: parsed only {len(rows)} province rows')
    rows.sort(key=lambda x: -x[1])
    names = [n for n, _ in rows[:crop['top']]]
    for n in names:
      if not any(p['title'].startswith(n) for p in provinces):
        raise FetchError(f'{crop["page"]}: province {n} not in PROVINCE_OUTLINES')
    out['crops'][crop['id']] = {
      'page': crop['page'], 'table': crop['table'], 'topProvinces': names,
      'tableSha256': sha256(json.dumps(table, ensure_ascii=False).encode()),
    }
  write_json(os.path.join(EXTRACTS, 'nbs.json'), out)
  print('wrote extracts/nbs.json')


# basemap ---------------------------------------------------------------------

_BASEMAP = []


def basemap():
  if not _BASEMAP:
    out = subprocess.run(['node', os.path.join(ROOT, 'scripts', 'build_study_geo.js'), '--dump-basemap'],
                         check=True, capture_output=True, text=True).stdout
    _BASEMAP.append(json.loads(out))
  return _BASEMAP[0]


# geometry --------------------------------------------------------------------

def polygons_of(g):
  if g.is_empty:
    return []
  if isinstance(g, Polygon):
    return [g]
  return [p for part in getattr(g, 'geoms', []) for p in polygons_of(part)]


def clean_polygonal(g, tol, min_area):
  g = shapely.set_precision(shapely.make_valid(g).simplify(tol, preserve_topology=True), 0.01)
  polys = sorted((orient(p, 1.0) for p in polygons_of(g) if p.area >= min_area), key=lambda p: -p.area)
  if not polys:
    raise FetchError('polygon vanished after simplification')
  out = polys[0] if len(polys) == 1 else MultiPolygon(polys)
  if not out.is_valid:
    raise FetchError('invalid polygon after snapping')
  return out


def clean_lines(lines, tol, min_len):
  kept = []
  for ln in lines:
    if ln.length < min_len:
      continue
    s = shapely.set_precision(ln.simplify(tol), 0.01)
    kept += [p for p in getattr(s, 'geoms', [s]) if isinstance(p, LineString) and len(p.coords) >= 2]
  if not kept:
    raise FetchError('isoline vanished after filtering')
  return MultiLineString(kept)


def rounded(geom, decimals):
  def r(c):
    if c and isinstance(c[0], (int, float)):
      return [round(float(v), decimals) for v in c[:2]]
    return [r(x) for x in c]
  m = mapping(geom)
  return {'type': m['type'], 'coordinates': r(m['coordinates'])}


def anchor_point(geom, where):
  if isinstance(geom, Point):
    return geom.x, geom.y
  if where == 'center':
    p = geom.representative_point()
    return p.x, p.y
  pts = [c for poly in polygons_of(geom) for c in poly.exterior.coords]
  key = {'north': lambda c: c[1], 'south': lambda c: -c[1], 'east': lambda c: c[0], 'west': lambda c: -c[0]}[where]
  return max(pts, key=key)


MOUTH = 'Q1233637'
CHINESE_NUMERALS = dict(enumerate('零一二三四五六七八九十'))


def nearest_xy(geom, pt):
  q = nearest_points(geom, pt)[0]
  return q.x, q.y


def km(a, b):
  lat = math.radians((a[1] + b[1]) / 2)
  return math.hypot((a[0] - b[0]) * math.cos(lat), a[1] - b[1]) * 111.32


# readers ---------------------------------------------------------------------

def ne_features(cache, name):
  d = read_json(os.path.join(cache, 'naturalearth', name))
  out = {}
  for f in d['features']:
    p = {k.lower(): v for k, v in f['properties'].items()}
    out[int(p['ne_id'])] = (p, shape(f['geometry']))
  return out


def chelsa_grid(cache, var):
  meta = read_json(os.path.join(cache, 'chelsa', var + '.json'))
  arr = np.load(os.path.join(cache, 'chelsa', var + '.npy'))
  z = np.where(arr == meta['nodata'], np.nan, arr.astype(np.float64) * meta['scale'] + meta['offset'])
  if meta['unit'] == 'K':
    z -= KELVIN
  elif meta['unit'] != 'kg m-2 year-1':
    raise FetchError(f'CHELSA {var}: unexpected unit {meta["unit"]}')
  x0, y0, sx, sy = meta['transform']
  return x0 + (np.arange(z.shape[1]) + 0.5) * sx, y0 - (np.arange(z.shape[0]) + 0.5) * sy, z


def gaussian_nan(z, sigma):
  r = int(math.ceil(3 * sigma))
  k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
  k /= k.sum()
  valid = ~np.isnan(z)

  def blur(a):
    a = np.apply_along_axis(lambda v: np.convolve(v, k, mode='same'), 1, a)
    return np.apply_along_axis(lambda v: np.convolve(v, k, mode='same'), 0, a)

  num, den = blur(np.where(valid, z, 0.0)), blur(valid.astype(np.float64))
  with np.errstate(invalid='ignore', divide='ignore'):
    out = num / den
  out[~valid] = np.nan
  return out


# derive ----------------------------------------------------------------------

def wikidata_point(item, qid):
  pts = [c for c in item['p625'] if not c['appliesTo']] or item['p625']
  if not pts:
    raise FetchError(f'{qid}: no coordinate (P625)')
  return pts[0]['lon'], pts[0]['lat']


def elevation_m(item):
  metres = [e for e in item['p2044'] if e['unit'] == 'Q11573']
  return round(metres[0]['amount']) if metres else None


def label(item, *langs):
  return next((item['labels'][l] for l in langs if l in item['labels']), None)


class Builder:
  def __init__(self, cur):
    self.meta = {l['id']: l for l in cur['layers']}
    self.layers = {l['id']: [] for l in cur['layers']}
    self.geoms = {}

  def props(self, layer_id, kind, source, **extra):
    m = self.meta[layer_id]
    p = {'kind': kind, 'schematic': m['derivation'] == 'schematic' or 'approximates' in m, 'derivation': m['derivation'],
         'grading': m['grading'], 'precisionKm': m.get('precisionKm'), 'approximates': m.get('approximates'), 'source': source}
    p.update(extra)
    return {k: v for k, v in p.items() if v is not None}

  def put(self, layer_id, fid, geom, props):
    decimals = self.meta[layer_id]['coordDecimals']
    self.layers[layer_id].append({'type': 'Feature', 'id': fid,
                                  'geometry': None if geom is None else rounded(geom, decimals), 'properties': props})
    self.geoms[f'{layer_id}:{fid}'] = geom


def derive_hydro(b, cur, wd, bm):
  hydro = bm['rivers']

  def select(sel):
    hits = []
    for r in hydro:
      if r['name'] != sel['name'] or ('rank' in sel and r['rank'] != sel['rank']):
        continue
      if r.get('appear') != sel.get('appear') or r.get('vanish') != sel.get('vanish'):
        continue
      if 'within' in sel:
        x0, y0, x1, y1 = sel['within']
        if not all(x0 <= x <= x1 and y0 <= y <= y1 for ln in r['lines'] for x, y in ln):
          continue
      hits.append(r)
    if not hits:
      raise FetchError(f'no HYDRO_DATA river matches {sel}')
    return hits

  segments = {rv['id']: [r for sel in rv['hydro'] for r in select(sel)] for rv in cur['rivers']}
  for rv in cur['rivers']:
    item = wd[rv['wikidata']]
    segs = segments[rv['id']]
    mouth, receives = None, rv.get('receives')
    if rv['outflow'] in ('sea', 'river'):
      layer_id, target_id = receives.split(':', 1)
      target = b.geoms[receives] if layer_id == 'seas' else MultiLineString([ln for r in segments[target_id] for ln in r['lines']])
      ends = [Point(ln[i]) for r in segs for ln in r['lines'] for i in (0, -1)]
      mouth = min(ends, key=lambda p: p.distance(target))
      if mouth.distance(target) > 0.75:
        raise FetchError(f'{rv["id"]}: nearest basemap endpoint is {mouth.distance(target):.2f}° from {receives}')
      gap_km = round(km((mouth.x, mouth.y), nearest_xy(target, mouth)))
      wd_mouth = [c for c in item['p625'] if MOUTH in c['appliesTo']]
      if wd_mouth and km((mouth.x, mouth.y), (wd_mouth[0]['lon'], wd_mouth[0]['lat'])) > 150:
        raise FetchError(f'{rv["id"]}: basemap mouth is far from the Wikidata river mouth')
    props = b.props('rivers', 'river', {'id': 'basemap', 'upstreamId': 'HYDRO_DATA.rivers', 'wikidata': rv['wikidata'], 'revision': item['revision']},
                    name=rv['zh'], nameEn=label(item, 'en'), outflow=rv['outflow'], receives=receives,
                    mouthOf=[{'wikidata': q, 'name': label(wd[q], 'zh-cn', 'zh-hans', 'zh', 'en') if q in wd else None} for q in item['p403']] or None,
                    hydroRefs=[{'index': r['index'], 'name': r['name'], 'appear': r.get('appear'), 'vanish': r.get('vanish'), 'fp': r['fp']} for r in segs])
    if mouth is None:
      props['grading'] = {'mode': 'none'}
      del props['precisionKm']
    else:
      props['mouthGapKm'] = gap_km
      props['grading'] = {'mode': 'proximity', 'toleranceKm': props['grading']['toleranceKm'] + gap_km}
    b.put('rivers', rv['id'], mouth, props)


def derive_climate(b, cur, cache):
  grid = cur['climate']['grid']
  raw = {v: chelsa_grid(cache, v) for v in CHELSA_VARS}
  for s in cur['climate']['sanity']:
    lon, lat, z = raw[s['var']]
    v = z[int(np.argmin(abs(lat - s['lat']))), int(np.argmin(abs(lon - s['lon'])))]
    if not s['min'] <= v <= s['max']:
      raise FetchError(f'CHELSA {s["var"]} at {s["place"]} = {v:.1f}, outside [{s["min"]}, {s["max"]}]')
  smooth = {v: (lon, lat, gaussian_nan(z, grid['smoothSigmaPx'])) for v, (lon, lat, z) in raw.items()}
  land = land_mask(cache, cur['buildBbox'], grid['simplifyDeg'])
  for iso in cur['climate']['isolines']:
    lon, lat, z = smooth[iso['var']]
    gen = contourpy.contour_generator(lon, lat, np.ma.masked_invalid(z), line_type=contourpy.LineType.Separate)
    lines = [LineString(a) for a in gen.lines(iso['level']) if len(a) >= 2]
    lines = [p for ln in lines for p in getattr(ln.intersection(land), 'geoms', [ln.intersection(land)]) if isinstance(p, LineString) and not p.is_empty]
    unit = 'mm' if iso['var'] == 'bio12' else '°C'
    b.put('climate-isolines', iso['id'], clean_lines(lines, grid['simplifyDeg'], grid['minLineLengthDeg']), b.props(
      'climate-isolines', 'isohyet' if iso['var'] == 'bio12' else 'isotherm',
      {'id': 'chelsa', 'upstreamId': 'bio12' if iso['var'] == 'bio12' else 'tas_01'},
      name=iso['zh'], level=iso['level'], unit=unit, period='1981-2010', textbookNote=iso['textbookNote'],
      method=f'CHELSA V2.1 overview level {grid["overviewLevel"]} (1/15°), NaN-aware Gaussian smoothing σ={grid["smoothSigmaPx"]} px, '
             f'contour at {iso["level"]} {unit}, pieces shorter than {grid["minLineLengthDeg"]}° dropped, simplified {grid["simplifyDeg"]}°.'))
  lon, lat, z = smooth['bio12']
  gen = contourpy.contour_generator(lon, lat, np.ma.masked_invalid(z), fill_type=contourpy.FillType.OuterOffset)
  zones = cur['climate']['moistureZones']
  min_area = grid['minPolygonAreaDeg2']

  def at_least(level):
    polys = []
    for pts, off in zip(*gen.filled(level, 1e9)):
      polys += polygons_of(shapely.make_valid(Polygon(pts[off[0]:off[1]], [pts[a:c] for a, c in zip(off[1:-1], off[2:])])))
    return shapely.make_valid(drop_specks(shapely.union_all(polys), min_area).simplify(grid['simplifyDeg'], preserve_topology=True))

  land = shapely.intersection(land, at_least(-1.0))
  cumulative = {}
  region = land
  for level in sorted({z[k] for z in zones for k in ('min', 'max') if z[k] is not None}):
    region = shapely.intersection(region, at_least(level))
    cumulative[level] = region
  shapes = []
  for zone in zones:
    g = land if zone['min'] is None else cumulative[zone['min']]
    if zone['max'] is not None:
      g = shapely.difference(g, cumulative[zone['max']])
    shapes.append(g)
  overlap = sum(shapely.intersection(a, c).area for i, a in enumerate(shapes) for c in shapes[i + 1:])
  if overlap > 1e-6 or abs(shapely.union_all(shapes).area - land.area) > 1e-3 * land.area:
    raise FetchError('moisture zones do not partition the land')
  for zone, geom in zip(zones, shapes):
    b.put('moisture-zones', zone['id'], clean_polygonal(geom, 0, 0.01), b.props(
      'moisture-zones', 'moisture-zone', {'id': 'chelsa', 'upstreamId': 'bio12'},
      name=zone['zh'], minMm=zone['min'], maxMm=zone['max'], period='1981-2010',
      note='年降水近似分区：只按年降水阈值划分，不是教材按降水量与蒸发量对比确定的干湿分类，只作示意，不判分。',
      method=f'Smoothed CHELSA annual precipitation thresholded at {zone["min"]}–{zone["max"]} mm (null = open); '
             f'islands and holes under {min_area} deg² removed before the zones were cut from one another, '
             f'each threshold area simplified ({grid["simplifyDeg"]}°) before the cuts, so neighbouring zones share borders.'))


def land_mask(cache, bbox, tol):
  d = read_json(os.path.join(cache, 'naturalearth', 'ne_50m_land.geojson'))
  land = shapely.union_all([shapely.make_valid(shape(f['geometry'])) for f in d['features']])
  return shapely.make_valid(shapely.clip_by_rect(land, *bbox).simplify(tol, preserve_topology=True))


def drop_specks(g, min_area):
  keep = []
  for p in polygons_of(g):
    if p.area >= min_area:
      keep.append(Polygon(p.exterior, [h for h in p.interiors if Polygon(h).area >= min_area]))
  return shapely.union_all(keep)


def cmd_derive(args, cur):
  cache = args.cache
  verify_cache(cache)
  wd = read_json(os.path.join(EXTRACTS, 'wikidata.json'))['items']
  nbs = read_json(os.path.join(EXTRACTS, 'nbs.json'))['crops']
  bm = basemap()
  regions = ne_features(cache, 'ne_10m_geography_regions_polys.geojson')
  marine = ne_features(cache, 'ne_10m_geography_marine_polys.geojson')
  ne_peaks = {p['wikidataid']: g for p, g in ne_features(cache, 'ne_10m_geography_regions_elevation_points.geojson').values() if p.get('wikidataid')}
  b = Builder(cur)

  for t in cur['terrainRegions']:
    p, g = regions[t['ne']]
    b.put('terrain-regions', t['id'], clean_polygonal(g, 0.02, 0.05), b.props(
      'terrain-regions', t['kind'], {'id': 'naturalearth', 'upstreamId': f'ne_id:{t["ne"]}', 'wikidata': p.get('wikidataid')},
      name=t['zh'], nameEn=p['name_en'], aliases=t.get('aliases'), note=t.get('note')))

  for r in cur['mountainRanges']:
    item = wd[r['wikidata']]
    if 'ne' in r:
      p, g = regions[r['ne']]
      src = {'id': 'naturalearth', 'upstreamId': f'ne_id:{r["ne"]}', 'wikidata': p.get('wikidataid') or r['wikidata']}
      geom, grading, precision = clean_polygonal(g, 0.02, 0.02), {'mode': 'region', 'toleranceKm': 50}, 50
    else:
      src = {'id': 'wikidata', 'upstreamId': r['wikidata'], 'wikidata': r['wikidata'], 'revision': item['revision']}
      geom, grading, precision = Point(wikidata_point(item, r['wikidata'])), {'mode': 'none'}, None
    if src['wikidata'] != r['wikidata']:
      raise FetchError(f'{r["id"]}: upstream links {src["wikidata"]}, curation says {r["wikidata"]}')
    proxy = isinstance(geom, Point)
    note = '代表点（非范围）：Wikidata 坐标只示意山脉的大致位置，不代表山脉范围，不判分。' if proxy else None
    props = b.props('mountain-ranges', 'range', src, name=r['zh'], nameEn=label(item, 'en'),
                    representation='point-proxy' if proxy else 'extent',
                    note=' '.join(x for x in (note, r.get('note')) if x) or None,
                    schematic=proxy, grading=grading, precisionKm=precision)
    b.put('mountain-ranges', r['id'], geom, props)

  for pk in cur['peaks']:
    item = wd[pk['wikidata']]
    xy = wikidata_point(item, pk['wikidata'])
    if pk['wikidata'] in ne_peaks:
      g = ne_peaks[pk['wikidata']]
      if km(xy, (g.x, g.y)) > 20:
        raise FetchError(f'{pk["id"]}: Wikidata and Natural Earth disagree by {km(xy, (g.x, g.y)):.1f} km')
    b.put('peaks', pk['id'], Point(xy), b.props(
      'peaks', 'peak', {'id': 'wikidata', 'upstreamId': pk['wikidata'], 'wikidata': pk['wikidata'], 'revision': item['revision']},
      name=pk['zh'], nameEn=label(item, 'en'), elevationM=elevation_m(item), group=pk.get('group')))

  for s in cur['seas']:
    p, g = marine[s['ne']]
    b.put('seas', s['id'], clean_polygonal(g, 0.02, 0.01), b.props(
      'seas', p['featurecla'].lower(), {'id': 'naturalearth', 'upstreamId': f'ne_id:{s["ne"]}', 'wikidata': p.get('wikidataid')},
      name=s['zh'], nameEn=p['name_en']))

  derive_hydro(b, cur, wd, bm)
  derive_climate(b, cur, cache)

  for ln in cur['lines']:
    if ln['derivation'] == 'reference':
      props = b.props('boundary-lines', 'boundary-line', {'id': 'jiangshan', 'upstreamId': 'refs to existing study-geo features'}, name=ln['zh'], refs=ln['refs'], method=ln['method'])
      props.update({'derivation': 'reference', 'schematic': True, 'precisionKm': ln['precisionKm']})
      b.put('boundary-lines', ln['id'], None, props)
      continue
    if 'anchors' in ln:
      pts = [anchor_point(b.geoms[ref], where) for ref, where in ln['anchors']]
      pts = [p for i, p in enumerate(pts) if i == 0 or km(p, pts[i - 1]) > 1]
      anchors = [{'ref': ref, 'at': where} for ref, where in ln['anchors']]
      src = {'id': 'jiangshan', 'upstreamId': 'polyline through anchor points of mountain-ranges features'}
    else:
      pts = [wikidata_point(wd[p['wikidata']], p['wikidata']) for p in ln['points']]
      anchors = [{'wikidata': p['wikidata'], 'name': p['zh'], 'revision': wd[p['wikidata']]['revision']} for p in ln['points']]
      src = {'id': 'jiangshan', 'upstreamId': 'straight line between Wikidata coordinates of ' + ' and '.join(p['wikidata'] for p in ln['points'])}
    props = b.props('boundary-lines', 'boundary-line', src, name=ln['zh'], anchors=anchors, method=ln['method'])
    props['precisionKm'] = ln['precisionKm']
    b.put('boundary-lines', ln['id'], LineString(pts), props)

  codes = [(p['title'], p['code']) for p in bm['provinces']]
  for crop in cur['crops']:
    names = nbs[crop['id']]['topProvinces']
    year = crop['year']
    provinces = [{'code': next(c for t, c in codes if t.startswith(n)), 'name': n, 'rank': i + 1} for i, n in enumerate(names)]
    statement = f'{year}年{crop["zh"]}产量居前{CHINESE_NUMERALS[len(names)]}位的省级行政区依次为' + '、'.join(names) + '。' + crop.get('caveat', '')
    props = b.props('crop-facts', 'crop-fact', {'id': 'nbs', 'upstreamId': crop['page'], 'table': crop['table']},
                    name=f'{crop["zh"]}主产省（{year}年）', crop=crop['zh'], year=year, statement=statement,
                    provinceCodes=[p['code'] for p in provinces], provinces=provinces,
                    method='依据国家统计局公告分省表的产量排序，由本项目改写为文字；包内不收录公告数值或表格原文。')
    props['schematic'] = True
    b.put('crop-facts', crop['id'], None, props)

  os.makedirs(LAYERS, exist_ok=True)
  for layer in cur['layers']:
    feats = b.layers[layer['id']]
    path = os.path.join(LAYERS, layer['id'] + '.geojson')
    with open(path, 'w', encoding='utf-8') as f:
      f.write('{"type":"FeatureCollection","features":[\n')
      f.write(',\n'.join(json.dumps(ft, ensure_ascii=False, separators=(',', ':'), sort_keys=True) for ft in feats))
      f.write('\n]}\n')
    print(f'{layer["id"]:18s} {len(feats):3d} features {os.path.getsize(path):8d} bytes')


def main():
  ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument('command', choices=['fetch', 'refresh-wikidata', 'refresh-nbs', 'derive', 'all'])
  ap.add_argument('--cache', default=os.path.join(os.path.expanduser('~'), '.cache', 'jiangshan-study-geo'))
  ap.add_argument('--relock', action='store_true')
  args = ap.parse_args()
  cur = read_json(CURATION)
  steps = {'fetch': cmd_fetch, 'refresh-wikidata': cmd_refresh_wikidata, 'refresh-nbs': cmd_refresh_nbs, 'derive': cmd_derive}
  for name in (list(steps) if args.command == 'all' else [args.command]):
    steps[name](args, cur)


if __name__ == '__main__':
  try:
    main()
  except FetchError as e:
    print('error:', e, file=sys.stderr)
    sys.exit(1)
