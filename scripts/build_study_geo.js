#!/usr/bin/env node
'use strict';

/**
 * Build and validate the study geography package.
 *
 *   node scripts/build_study_geo.js            validate data/study-geo, regenerate js/study-geo
 *   node scripts/build_study_geo.js --check    validate and fail if js/study-geo is stale
 *   node scripts/build_study_geo.js --dump-basemap   print basemap rivers and provinces as JSON
 *
 * data/study-geo/ is the only editable source; js/study-geo/ is generated.
 * Upstream data is refreshed separately by scripts/fetch_study_geo.py.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data', 'study-geo');
const OUT_DIR = path.join(ROOT, 'js', 'study-geo');
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GRADING_MODES = new Set(['region', 'proximity', 'none']);
const DERIVATIONS = new Set(['source', 'derived', 'schematic', 'reference']);
const EXTENTS = new Set(['area', 'line', 'point', 'none']);
const GEOMETRY_EXTENT = { Point: 'point', LineString: 'line', MultiLineString: 'line', Polygon: 'area', MultiPolygon: 'area' };
const REQUIRED_SOURCE_FIELDS = ['title', 'publisher', 'version', 'homepage', 'files', 'license', 'attribution', 'verifiedAt'];

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadBasemap(root = ROOT) {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js', 'china_geo_data.js'), 'utf8'), sandbox, { filename: 'china_geo_data.js' });
  const { HYDRO_DATA, PROVINCE_OUTLINES } = sandbox.window;
  const rivers = HYDRO_DATA.rivers.map((r, index) => {
    const lines = r.lines.map((l) => l.map((p) => [p[0], p[1]]));
    const appear = r.appear === undefined ? null : r.appear;
    const vanish = r.vanish === undefined ? null : r.vanish;
    return { index, name: r.name, rank: r.rank, appear, vanish, lines, fp: riverFingerprint(r.name, r.rank, appear, vanish, lines) };
  });
  const provinces = PROVINCE_OUTLINES.map((p) => ({ code: p.code, title: p.title }));
  return { rivers, provinces };
}

function riverFingerprint(name, rank, appear, vanish, lines) {
  return sha256(JSON.stringify([name, rank, appear, vanish, lines])).slice(0, 16);
}

function loadSources(dataDir = DATA_DIR) {
  const curation = readJson(path.join(dataDir, 'curation.json'));
  const layers = {};
  for (const layer of curation.layers) {
    const file = path.join(dataDir, 'layers', `${layer.id}.geojson`);
    layers[layer.id] = fs.existsSync(file) ? { text: fs.readFileSync(file, 'utf8') } : null;
  }
  const extract = (name) => {
    const file = path.join(dataDir, 'extracts', name);
    return fs.existsSync(file) ? readJson(file) : null;
  };
  const lockFile = path.join(dataDir, 'inputs.lock.json');
  return {
    curation,
    layers,
    wikidata: extract('wikidata.json'),
    nbs: extract('nbs.json'),
    lock: fs.existsSync(lockFile) ? readJson(lockFile) : null,
  };
}

class Report {
  constructor() {
    this.errors = [];
  }
  add(code, where, message) {
    this.errors.push({ code, where, message });
  }
}

function decimals(n) {
  const s = String(n);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

function ringArea2(ring) {
  let a = 0;
  for (let i = 0; i + 1 < ring.length; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
  return a;
}

function segmentsCross(p, q, r, s) {
  const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const on = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  const o1 = o(p, q, r);
  const o2 = o(p, q, s);
  const o3 = o(r, s, p);
  const o4 = o(r, s, q);
  if (o1 !== o2 && o3 !== o4) return true;
  return (o1 === 0 && on(p, q, r)) || (o2 === 0 && on(p, q, s)) || (o3 === 0 && on(r, s, p)) || (o4 === 0 && on(r, s, q));
}

function selfIntersection(rings) {
  const segs = [];
  rings.forEach((ring, ri) => {
    for (let i = 0; i + 1 < ring.length; i++) segs.push({ ri, i, n: ring.length - 1, a: ring[i], b: ring[i + 1] });
  });
  const cell = 0.5;
  const grid = new Map();
  segs.forEach((s, k) => {
    const x0 = Math.floor(Math.min(s.a[0], s.b[0]) / cell);
    const x1 = Math.floor(Math.max(s.a[0], s.b[0]) / cell);
    const y0 = Math.floor(Math.min(s.a[1], s.b[1]) / cell);
    const y1 = Math.floor(Math.max(s.a[1], s.b[1]) / cell);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const key = `${x},${y}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(k);
      }
    }
  });
  const seen = new Set();
  for (const bucket of grid.values()) {
    for (let x = 0; x < bucket.length; x++) {
      for (let y = x + 1; y < bucket.length; y++) {
        const A = segs[bucket[x]];
        const B = segs[bucket[y]];
        const pair = bucket[x] < bucket[y] ? `${bucket[x]}:${bucket[y]}` : `${bucket[y]}:${bucket[x]}`;
        if (seen.has(pair)) continue;
        seen.add(pair);
        if (A.ri === B.ri) {
          const d = Math.abs(A.i - B.i);
          if (d === 1 || d === A.n - 1) continue;
        }
        if (segmentsCross(A.a, A.b, B.a, B.b)) return [A.a, A.b, B.a, B.b];
      }
    }
  }
  return null;
}

function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function validateGeometry(geom, where, layer, curation, report) {
  const [minX, minY, maxX, maxY] = curation.studyBbox;
  const checkPos = (p) => {
    if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) {
      report.add('coord-invalid', where, `position ${JSON.stringify(p)} is not [lon, lat]`);
      return false;
    }
    if (p[0] < minX || p[0] > maxX || p[1] < minY || p[1] > maxY) {
      report.add('coord-out-of-range', where, `position ${JSON.stringify(p)} outside studyBbox ${JSON.stringify(curation.studyBbox)}`);
      return false;
    }
    if (decimals(p[0]) > layer.coordDecimals || decimals(p[1]) > layer.coordDecimals) {
      report.add('coord-precision', where, `position ${JSON.stringify(p)} has more than ${layer.coordDecimals} decimals`);
      return false;
    }
    return true;
  };
  const checkLine = (line) => {
    if (!Array.isArray(line) || line.length < 2 || !line.every(checkPos)) {
      report.add('geometry-invalid', where, 'a line needs at least two valid positions');
      return;
    }
    for (let i = 1; i < line.length; i++) {
      if (line[i][0] === line[i - 1][0] && line[i][1] === line[i - 1][1]) {
        report.add('geometry-invalid', where, `repeated position ${JSON.stringify(line[i])}`);
        return;
      }
    }
  };
  const checkPolygon = (rings) => {
    if (!Array.isArray(rings) || rings.length === 0) {
      report.add('geometry-invalid', where, 'polygon without rings');
      return false;
    }
    for (const [i, ring] of rings.entries()) {
      if (!Array.isArray(ring) || ring.length < 4 || !ring.every(checkPos)) {
        report.add('geometry-invalid', where, 'a ring needs at least four valid positions');
        return false;
      }
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        report.add('geometry-invalid', where, 'ring is not closed');
        return false;
      }
      const area = ringArea2(ring);
      if (area === 0 || (i === 0) !== area > 0) {
        report.add('ring-orientation', where, `ring ${i} must be ${i === 0 ? 'counterclockwise' : 'clockwise'} (RFC 7946)`);
        return false;
      }
    }
    const hit = selfIntersection(rings);
    if (hit) {
      report.add('self-intersection', where, `edges ${JSON.stringify(hit.slice(0, 2))} and ${JSON.stringify(hit.slice(2))} intersect`);
      return false;
    }
    return true;
  };
  switch (geom.type) {
    case 'Point':
      checkPos(geom.coordinates);
      break;
    case 'LineString':
      checkLine(geom.coordinates);
      break;
    case 'MultiLineString':
      if (!Array.isArray(geom.coordinates) || geom.coordinates.length === 0) report.add('geometry-invalid', where, 'empty MultiLineString');
      else geom.coordinates.forEach(checkLine);
      break;
    case 'Polygon':
      checkPolygon(geom.coordinates);
      break;
    case 'MultiPolygon': {
      const polys = geom.coordinates;
      if (!Array.isArray(polys) || polys.length === 0) {
        report.add('geometry-invalid', where, 'empty MultiPolygon');
        break;
      }
      if (!polys.every(checkPolygon)) break;
      const hit = selfIntersection(polys.map((p) => p[0]));
      if (hit) {
        report.add('self-intersection', where, `parts cross near ${JSON.stringify(hit[0])}`);
        break;
      }
      for (let a = 0; a < polys.length; a++) {
        for (let b = 0; b < polys.length; b++) {
          if (a === b) continue;
          const probe = polys[a][0][0];
          if (pointInRing(probe, polys[b][0]) && !polys[b].slice(1).some((h) => pointInRing(probe, h))) {
            report.add('overlapping-parts', where, `part ${a} lies inside part ${b}`);
            return;
          }
        }
      }
      break;
    }
    default:
      report.add('geometry-invalid', where, `unsupported geometry type ${geom.type}`);
  }
}

function validateCuration(curation, report) {
  if (curation.crs !== 'EPSG:4326') report.add('crs', 'curation', 'crs must be EPSG:4326');
  for (const [id, src] of Object.entries(curation.sources)) {
    for (const field of REQUIRED_SOURCE_FIELDS) {
      if (src[field] === undefined || src[field] === '' || (Array.isArray(src[field]) && src[field].length === 0)) {
        report.add('source-incomplete', `sources.${id}`, `missing ${field}`);
      }
    }
    if (src.license && !(src.license.spdx && src.license.url && src.license.terms)) {
      report.add('source-incomplete', `sources.${id}`, 'license needs spdx, url and terms');
    }
  }
  const seen = new Set();
  for (const layer of curation.layers) {
    const where = `layers.${layer.id}`;
    if (!ID_RE.test(layer.id) || seen.has(layer.id)) report.add('layer-id', where, 'layer id must be a unique lowercase slug');
    seen.add(layer.id);
    for (const field of ['label', 'visual', 'description']) {
      if (!layer[field]) report.add('layer-incomplete', where, `missing ${field}`);
    }
    if (!DERIVATIONS.has(layer.derivation)) report.add('layer-incomplete', where, `unknown derivation ${layer.derivation}`);
    if (!Array.isArray(layer.geometry) || layer.geometry.length === 0) report.add('layer-incomplete', where, 'geometry must list allowed types');
    if (!layer.grading || !GRADING_MODES.has(layer.grading.mode)) report.add('grading', where, 'unknown grading mode');
    if (!EXTENTS.has(layer.extent)) report.add('layer-incomplete', where, `extent must be one of ${[...EXTENTS].join(', ')}`);
    if ((layer.derivation === 'schematic' || layer.approximates) && layer.grading && layer.grading.mode !== 'none') {
      report.add('ungradable-layer', where, 'a schematic or approximating layer must use grading mode none');
    }
    if (!Number.isInteger(layer.coordDecimals)) report.add('layer-incomplete', where, 'missing coordDecimals');
    for (const s of layer.sources || []) {
      if (!curation.sources[s]) report.add('source-missing', where, `unknown source ${s}`);
    }
    if (!layer.sources || layer.sources.length === 0) report.add('source-missing', where, 'layer lists no sources');
  }
}

function validateFeature(f, layer, ctx, report) {
  const where = `${layer.id}:${f.id}`;
  const p = f.properties || {};
  if (f.type !== 'Feature') report.add('feature-invalid', where, 'type must be Feature');
  if (typeof f.id !== 'string' || !ID_RE.test(f.id)) report.add('feature-id', where, 'feature id must be a lowercase slug without colons');
  if (ctx.ids.has(f.id)) report.add('feature-id', where, `feature id also used by ${ctx.ids.get(f.id)}`);
  ctx.ids.set(f.id, where);
  if (typeof p.name !== 'string' || !p.name) report.add('feature-invalid', where, 'missing properties.name');
  if (typeof p.schematic !== 'boolean') report.add('feature-invalid', where, 'properties.schematic must be boolean');
  if (!DERIVATIONS.has(p.derivation)) report.add('feature-invalid', where, 'unknown properties.derivation');
  if (p.derivation === 'schematic' && p.schematic !== true) report.add('schematic', where, 'schematic derivation must set schematic: true');
  if (!p.grading || !GRADING_MODES.has(p.grading.mode)) report.add('grading', where, 'unknown grading mode');
  const geomType = f.geometry === null ? null : f.geometry && f.geometry.type;
  if (!layer.geometry.includes(geomType)) report.add('geometry-type', where, `${geomType} not allowed in layer (${layer.geometry.join(', ')})`);
  if (p.grading && p.grading.mode !== 'none') {
    if (f.geometry === null) report.add('grading', where, 'a feature without geometry must use grading mode none');
    if (p.schematic) report.add('grading', where, 'a schematic feature must use grading mode none');
    if (!(p.grading.toleranceKm > 0)) report.add('grading', where, 'graded features need toleranceKm > 0');
    if (!(p.precisionKm >= 0)) report.add('grading', where, 'graded features need precisionKm');
  }
  const extent = f.geometry ? GEOMETRY_EXTENT[f.geometry.type] : 'none';
  if (f.geometry && extent !== layer.extent) {
    const ok = p.schematic === true && p.grading && p.grading.mode === 'none' && p.representation === `${extent}-proxy`;
    if (!ok) report.add('proxy-graded', where, `${extent} geometry in a layer of extent ${layer.extent} must be representation ${extent}-proxy, schematic, grading none`);
  }
  if (layer.approximates) {
    const ok = p.schematic === true && p.grading && p.grading.mode === 'none' && p.approximates === layer.approximates;
    if (!ok) report.add('approximation-graded', where, `features approximating ${layer.approximates} must be schematic, grading none and carry approximates`);
  }
  if (f.geometry) validateGeometry(f.geometry, where, layer, ctx.curation, report);
  const src = p.source || {};
  if (!src.id || !layer.sources.includes(src.id)) report.add('source-missing', where, `source.id ${src.id} is not one of the layer sources`);
  if (!src.upstreamId) report.add('source-missing', where, 'source.upstreamId is required for traceability');
  const pinned = (src.id === 'wikidata' ? [src] : []).concat((p.anchors || []).filter((a) => a.wikidata));
  for (const w of pinned) {
    const item = ctx.wikidata && ctx.wikidata.items[w.wikidata];
    if (!item) report.add('source-missing', where, `Wikidata ${w.wikidata} not in extracts/wikidata.json`);
    else if (item.revision !== w.revision) report.add('source-stale', where, `Wikidata ${w.wikidata} revision ${w.revision} != extract ${item.revision}`);
  }
  for (const ref of p.refs || []) ctx.edges.push([where, ref]);
  if (p.receives) ctx.edges.push([where, p.receives]);
  for (const a of p.anchors || []) if (a.ref) ctx.edges.push([where, a.ref]);
  for (const h of p.hydroRefs || []) {
    const river = ctx.basemap.rivers[h.index];
    if (!river || river.name !== h.name) report.add('hydro-ref', where, `HYDRO_DATA.rivers[${h.index}] is not ${h.name}`);
    else if (river.fp !== h.fp) {
      report.add('hydro-ref', where, `HYDRO_DATA.rivers[${h.index}] (${h.name}) changed; rerun python3 scripts/fetch_study_geo.py derive`);
    }
  }
  if (p.provinceCodes) {
    const codes = new Set(ctx.basemap.provinces.map((x) => x.code));
    for (const c of p.provinceCodes) if (!codes.has(c)) report.add('province-ref', where, `province code ${c} not in PROVINCE_OUTLINES`);
  }
  if (src.id === 'nbs') {
    const text = JSON.stringify(Object.fromEntries(Object.entries(p).filter(([k]) => !['year', 'provinceCodes', 'provinces', 'source', 'precisionKm', 'grading'].includes(k))));
    const stripped = text.replaceAll(String(p.year), '');
    if (/\d/.test(stripped)) report.add('nbs-content', where, 'crop facts may not carry NBS figures; keep only ranking and original wording');
  }
}

function validateRefs(ctx, report) {
  const graph = new Map();
  for (const [from, to] of ctx.edges) {
    if (!ctx.refs.has(to)) report.add('dangling-ref', from, `reference ${to} does not resolve`);
    if (!graph.has(from)) graph.set(from, []);
    graph.get(from).push(to);
  }
  const state = new Map();
  const visit = (node, stack) => {
    if (state.get(node) === 'done') return;
    if (state.get(node) === 'open') {
      report.add('ref-cycle', node, `reference cycle ${[...stack, node].join(' -> ')}`);
      return;
    }
    state.set(node, 'open');
    for (const next of graph.get(node) || []) visit(next, [...stack, node]);
    state.set(node, 'done');
  };
  for (const node of graph.keys()) visit(node, []);
}

function validate(sources, basemap) {
  const report = new Report();
  const { curation } = sources;
  validateCuration(curation, report);
  if (!sources.lock) report.add('source-missing', 'inputs.lock.json', 'missing upstream input lock');
  else {
    for (const key of ['naturalearth']) {
      for (const url of curation.sources[key].files) {
        const item = (sources.lock[key] || []).find((x) => x.url === url);
        if (!item || !/^[0-9a-f]{64}$/.test(item.sha256)) report.add('source-missing', 'inputs.lock.json', `${url} has no sha256`);
      }
    }
    for (const url of curation.sources.chelsa.files) {
      if (!(sources.lock.chelsa || []).some((x) => x.url === url && /^[0-9a-f]{64}$/.test(x.arraySha256))) {
        report.add('source-missing', 'inputs.lock.json', `${url} has no pinned window`);
      }
    }
  }
  const ctx = { curation, basemap, wikidata: sources.wikidata, ids: new Map(), refs: new Set(), edges: [] };
  const parsed = {};
  for (const layer of curation.layers) {
    const entry = sources.layers[layer.id];
    if (!entry) {
      report.add('layer-missing', layer.id, `data/study-geo/layers/${layer.id}.geojson is missing`);
      continue;
    }
    let fc;
    try {
      fc = JSON.parse(entry.text);
    } catch (e) {
      report.add('layer-invalid', layer.id, `not JSON: ${e.message}`);
      continue;
    }
    if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features) || fc.features.length === 0) {
      report.add('layer-invalid', layer.id, 'must be a non-empty FeatureCollection');
      continue;
    }
    parsed[layer.id] = fc;
    for (const f of fc.features) ctx.refs.add(`${layer.id}:${f.id}`);
  }
  for (const layer of curation.layers) {
    if (!parsed[layer.id]) continue;
    for (const f of parsed[layer.id].features) validateFeature(f, layer, ctx, report);
  }
  validateRefs(ctx, report);
  return { report, parsed };
}

function minified(fc) {
  return JSON.stringify(fc);
}

function renderPackage(curation, parsed) {
  const files = {};
  const layerMeta = {};
  let total = 0;
  let totalGzip = 0;
  const budgetErrors = [];
  for (const layer of curation.layers) {
    const text = minified(parsed[layer.id]);
    const hash = sha256(text).slice(0, 8);
    const bytes = Buffer.byteLength(text);
    const gzipBytes = zlib.gzipSync(text, { level: 9 }).length;
    total += bytes;
    totalGzip += gzipBytes;
    if (bytes > curation.budget.layerMaxBytes) budgetErrors.push({ code: 'budget', where: layer.id, message: `${bytes} bytes > layerMaxBytes ${curation.budget.layerMaxBytes}` });
    files[`layers/${layer.id}.json`] = text;
    const features = parsed[layer.id].features;
    layerMeta[layer.id] = {
      id: layer.id,
      label: layer.label,
      description: layer.description,
      crs: curation.crs,
      geometry: layer.geometry,
      visual: layer.visual,
      derivation: layer.derivation,
      extent: layer.extent,
      approximates: layer.approximates,
      schematic: features.every((f) => f.properties.schematic),
      schematicFeatureIds: features.filter((f) => f.properties.schematic).map((f) => f.id),
      grading: layer.grading,
      precisionKm: layer.precisionKm,
      sources: layer.sources,
      featureCount: features.length,
      featureIds: features.map((f) => f.id),
      bytes,
      gzipBytes,
      url: `./layers/${layer.id}.json?v=${hash}`,
    };
  }
  if (total > curation.budget.totalMaxBytes) budgetErrors.push({ code: 'budget', where: 'total', message: `${total} bytes > totalMaxBytes ${curation.budget.totalMaxBytes}` });
  if (totalGzip > curation.budget.totalMaxGzipBytes) budgetErrors.push({ code: 'budget', where: 'total', message: `${totalGzip} gzip bytes > totalMaxGzipBytes ${curation.budget.totalMaxGzipBytes}` });
  const sources = {};
  for (const [id, s] of Object.entries(curation.sources)) {
    sources[id] = { id, title: s.title, publisher: s.publisher, version: s.version, homepage: s.homepage, license: s.license, attribution: s.attribution };
    if (s.modifications) sources[id].modifications = s.modifications;
  }
  const json = (v) => JSON.stringify(v, null, 2);
  files['index.js'] = `// Generated by scripts/build_study_geo.js from data/study-geo/; edit the sources there and rebuild.

export const sources = ${json(sources)};

const meta = ${json(layerMeta)};

export class StudyGeoLoadError extends Error {
  constructor(layerId, status) {
    super(\`study-geo layer \${layerId} failed to load (HTTP \${status})\`);
    this.name = 'StudyGeoLoadError';
    this.code = 'STUDY_GEO_LOAD_FAILED';
    this.layerId = layerId;
    this.status = status;
  }
}

async function load(layer) {
  const response = await fetch(new URL(layer.url, import.meta.url));
  if (!response.ok) throw new StudyGeoLoadError(layer.id, response.status);
  return response.json();
}

export const layers = Object.freeze(
  Object.fromEntries(
    Object.values(meta).map((layer) => [
      layer.id,
      Object.freeze({ ...layer, sources: layer.sources.map((id) => sources[id]), load: () => load(layer) }),
    ])
  )
);
`;
  return { files, layerMeta, total, totalGzip, budgetErrors };
}

function listGenerated(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listGenerated(full).map((f) => path.join(entry.name, f)));
    else out.push(entry.name);
  }
  return out.sort();
}

function build({ check = false, dataDir = DATA_DIR, outDir = OUT_DIR, root = ROOT } = {}) {
  const sources = loadSources(dataDir);
  const basemap = loadBasemap(root);
  const { report, parsed } = validate(sources, basemap);
  if (report.errors.length) return { ok: false, errors: report.errors };
  const pkg = renderPackage(sources.curation, parsed);
  if (pkg.budgetErrors.length) return { ok: false, errors: pkg.budgetErrors };
  const want = Object.keys(pkg.files).sort();
  if (check) {
    const stale = [];
    const have = listGenerated(outDir).map((f) => f.split(path.sep).join('/'));
    for (const f of want) {
      const file = path.join(outDir, f);
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== pkg.files[f]) stale.push(f);
    }
    for (const f of have) if (!want.includes(f)) stale.push(f);
    if (stale.length) {
      return { ok: false, errors: stale.map((f) => ({ code: 'stale', where: `js/study-geo/${f}`, message: 'out of date; run node scripts/build_study_geo.js' })) };
    }
  } else {
    fs.rmSync(outDir, { recursive: true, force: true });
    for (const f of want) {
      fs.mkdirSync(path.dirname(path.join(outDir, f)), { recursive: true });
      fs.writeFileSync(path.join(outDir, f), pkg.files[f]);
    }
  }
  return { ok: true, errors: [], layerMeta: pkg.layerMeta, total: pkg.total, totalGzip: pkg.totalGzip };
}

function main(argv) {
  if (argv.includes('--dump-basemap')) {
    process.stdout.write(JSON.stringify(loadBasemap()));
    return 0;
  }
  const check = argv.includes('--check');
  const result = build({ check });
  if (!result.ok) {
    for (const e of result.errors) console.error(`${e.code}  ${e.where}  ${e.message}`);
    console.error(`study-geo: ${result.errors.length} problem(s)`);
    return 1;
  }
  for (const m of Object.values(result.layerMeta)) {
    console.log(`${m.id.padEnd(18)} ${String(m.featureCount).padStart(3)} features ${String(m.bytes).padStart(7)} B  gzip ${String(m.gzipBytes).padStart(6)} B`);
  }
  console.log(`study-geo: ${check ? 'up to date' : 'built'}; ${result.total} B, gzip ${result.totalGzip} B`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { build, validate, loadSources, loadBasemap, riverFingerprint, renderPackage };
