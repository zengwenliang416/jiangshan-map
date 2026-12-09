'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const { pathToFileURL, fileURLToPath } = require('url');

const { build, validate, loadSources, loadBasemap } = require('../build_study_geo');

const ROOT = path.resolve(__dirname, '..', '..');
const INDEX = path.join(ROOT, 'js', 'study-geo', 'index.js');

const basemap = loadBasemap();

function pointInRing(pt, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function contains(geom, pt) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  return polys.some((rings) => pointInRing(pt, rings[0]) && !rings.slice(1).some((h) => pointInRing(pt, h)));
}

function distanceToPolygonDeg(geom, pt) {
  if (contains(geom, pt)) return 0;
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  let best = Infinity;
  for (const rings of polys) {
    for (const ring of rings) {
      for (let i = 0; i + 1 < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[i + 1];
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / (dx * dx + dy * dy || 1)));
        best = Math.min(best, Math.hypot(ax + t * dx - pt[0], ay + t * dy - pt[1]));
      }
    }
  }
  return best;
}

async function loadPackage() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    assert.strictEqual(u.protocol, 'file:', `package fetched a non-local URL ${url}`);
    const file = fileURLToPath(new URL(u.pathname, u));
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => null };
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  };
  try {
    const mod = await import(pathToFileURL(INDEX).href);
    const collections = {};
    for (const [id, layer] of Object.entries(mod.layers)) collections[id] = await layer.load();
    return { mod, collections };
  } finally {
    globalThis.fetch = realFetch;
  }
}

function feature(collections, ref) {
  const [layerId, featureId] = ref.split(':');
  const f = collections[layerId].features.find((x) => x.id === featureId);
  assert(f, `missing ${ref}`);
  return f;
}

function clone(sources) {
  return JSON.parse(JSON.stringify(sources));
}

function mutateLayer(sources, layerId, fn) {
  const fc = JSON.parse(sources.layers[layerId].text);
  fn(fc);
  sources.layers[layerId] = { text: JSON.stringify(fc) };
  return sources;
}

function codes(sources) {
  return new Set(validate(sources, basemap).report.errors.map((e) => e.code));
}

test('committed data validates and js/study-geo is up to date', () => {
  const result = build({ check: true });
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(result.ok, true);
});

test('ES module entry exposes every curated layer and loads it lazily', async () => {
  const { curation } = loadSources();
  const { mod, collections } = await loadPackage();
  assert.deepStrictEqual(Object.keys(mod.layers), curation.layers.map((l) => l.id));
  for (const [id, layer] of Object.entries(mod.layers)) {
    const fc = collections[id];
    assert.strictEqual(fc.type, 'FeatureCollection');
    assert.strictEqual(fc.features.length, layer.featureCount);
    assert.deepStrictEqual(fc.features.map((f) => f.id), layer.featureIds);
    assert.strictEqual(layer.crs, 'EPSG:4326');
    assert(layer.sources.every((s) => s.license && s.license.spdx && s.attribution), `${id} sources lack license or attribution`);
    assert.match(layer.url, /^\.\/layers\/[a-z0-9-]+\.json\?v=[0-9a-f]{8}$/);
    assert.strictEqual(layer.schematic, layer.schematicFeatureIds.length === layer.featureCount, id);
  }
  const zones = mod.layers['moisture-zones'];
  assert.match(zones.label, /年降水近似分区/);
  assert.deepStrictEqual(zones.grading, { mode: 'none' });
  assert.strictEqual(zones.schematic, true);
  const ranges = mod.layers['mountain-ranges'];
  assert.match(ranges.description, /代表点（非范围）/);
  assert.strictEqual(ranges.schematic, false);
  assert(ranges.schematicFeatureIds.includes('hengduanshan') && !ranges.schematicFeatureIds.includes('qinling'));
});

test('a missing layer file surfaces a typed load error', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => null });
  try {
    const mod = await import(pathToFileURL(INDEX).href);
    await assert.rejects(mod.layers.peaks.load(), (e) => e instanceof mod.StudyGeoLoadError && e.code === 'STUDY_GEO_LOAD_FAILED' && e.layerId === 'peaks' && e.status === 404);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('real samples land where the geography is', async () => {
  const { collections } = await loadPackage();
  const at = (ref) => feature(collections, ref);

  const everest = at('peaks:zhumulangma');
  assert(Math.abs(everest.geometry.coordinates[0] - 86.93) < 0.05 && Math.abs(everest.geometry.coordinates[1] - 27.99) < 0.05);
  assert(everest.properties.elevationM >= 8840);

  assert(contains(at('terrain-regions:sichuan-pendi').geometry, [104.07, 30.67]), 'Chengdu lies in the Sichuan Basin');
  assert(contains(at('terrain-regions:qingzang-gaoyuan').geometry, [91.11, 29.65]), 'Lhasa lies on the Tibetan Plateau');
  assert(contains(at('terrain-regions:talimu-pendi').geometry, [83.0, 39.0]), 'the Taklimakan interior lies in the Tarim Basin');
  assert(contains(at('mountain-ranges:qinling').geometry, at('peaks:taibaishan').geometry.coordinates), 'Taibai Shan lies in the Qinling');
  assert(contains(at('mountain-ranges:tianshan').geometry, at('peaks:bogeda').geometry.coordinates), 'Bogda Feng lies in the Tian Shan');

  const huanghe = at('rivers:huanghe');
  assert(distanceToPolygonDeg(at('seas:bohai').geometry, huanghe.geometry.coordinates) < 0.1, 'Yellow River mouth meets the Bohai');
  assert(huanghe.properties.hydroRefs.length > 0);
  for (const h of huanghe.properties.hydroRefs) assert.strictEqual(basemap.rivers[h.index].fp, h.fp);
  const changjiang = at('rivers:changjiang');
  const estuaryGapDeg = distanceToPolygonDeg(at('seas:donghai').geometry, changjiang.geometry.coordinates);
  assert(estuaryGapDeg > 0.3 && estuaryGapDeg < 0.75, 'the basemap Yangtze stops inside its estuary, short of the East China Sea polygon');
  assert(changjiang.properties.mouthGapKm > 30, 'the estuary gap is reported');
  assert(changjiang.properties.grading.toleranceKm >= changjiang.properties.mouthGapKm + 30, 'the estuary gap widens the grading tolerance');
  assert.strictEqual(at('rivers:lancangjiang').geometry, null);
  assert.strictEqual(at('rivers:lancangjiang').properties.grading.mode, 'none');

  assert(contains(at('moisture-zones:shirun').geometry, [113.3, 23.1]), 'Guangzhou is humid');
  assert(contains(at('moisture-zones:banshirun').geometry, [116.4, 39.9]), 'Beijing is semi-humid');
  assert(contains(at('moisture-zones:ganhan').geometry, [79.92, 37.11]), 'Hotan is arid');

  const proxies = collections['mountain-ranges'].features.filter((f) => f.geometry.type === 'Point');
  assert.strictEqual(proxies.length, 16);
  assert(proxies.some((f) => f.id === 'hengduanshan'));
  for (const f of proxies) {
    assert.strictEqual(f.properties.representation, 'point-proxy', f.id);
    assert.strictEqual(f.properties.schematic, true, f.id);
    assert.deepStrictEqual(f.properties.grading, { mode: 'none' }, f.id);
    assert(f.properties.note.startsWith('代表点（非范围）'), f.id);
  }
  const qinling = at('mountain-ranges:qinling').properties;
  assert.strictEqual(qinling.schematic, false);
  assert.deepStrictEqual(qinling.grading, { mode: 'region', toleranceKm: 50 });
  for (const f of collections['moisture-zones'].features) {
    assert.strictEqual(f.properties.schematic, true, f.id);
    assert.deepStrictEqual(f.properties.grading, { mode: 'none' }, f.id);
    assert(f.properties.note.startsWith('年降水近似分区'), f.id);
  }
  for (const f of collections.peaks.features) assert.strictEqual(f.properties.grading.mode, 'proximity', f.id);

  const crosses = (ref, lonMin, lonMax, latMin, latMax) =>
    at(ref).geometry.coordinates.some((line) => line.some(([x, y]) => x >= lonMin && x <= lonMax && y >= latMin && y <= latMax));
  assert(crosses('climate-isolines:isohyet-800', 112.5, 115, 30.6, 34.75), '800 mm isohyet passes between Wuhan and Zhengzhou');
  assert(crosses('climate-isolines:isotherm-jan-0', 110, 118, 31.5, 35.5), 'January 0 °C isotherm runs near the Qinling–Huaihe line');

  for (const f of collections['boundary-lines'].features) {
    assert.strictEqual(f.properties.schematic, true, f.id);
    assert.strictEqual(f.properties.grading.mode, 'none', f.id);
  }
  const grain = at('crop-facts:grain-2025');
  assert(grain.properties.provinceCodes.includes(230000), 'Heilongjiang leads grain output');
  assert.strictEqual(at('crop-facts:cotton-2025').properties.provinceCodes[0], 650000);
  for (const f of collections['crop-facts'].features) {
    assert.strictEqual(f.geometry, null);
    assert.doesNotMatch(f.properties.statement.replaceAll(String(f.properties.year), ''), /\d/);
  }
});

test('validator rejects each class of bad data', () => {
  const base = loadSources();
  const cases = [
    ['coord-out-of-range', (s) => mutateLayer(s, 'peaks', (fc) => { fc.features[0].geometry.coordinates = [170, 10]; })],
    ['coord-precision', (s) => mutateLayer(s, 'seas', (fc) => { fc.features[0].geometry.coordinates[0][0][0] += 0.0001; })],
    ['self-intersection', (s) => mutateLayer(s, 'terrain-regions', (fc) => {
      fc.features[0].geometry = { type: 'Polygon', coordinates: [[[100, 30], [103, 30], [103, 33], [101, 29], [100, 32], [100, 30]]] };
    })],
    ['ring-orientation', (s) => mutateLayer(s, 'terrain-regions', (fc) => {
      fc.features[0].geometry = { type: 'Polygon', coordinates: [[[100, 30], [100, 32], [102, 32], [102, 30], [100, 30]]] };
    })],
    ['feature-id', (s) => mutateLayer(s, 'peaks', (fc) => { fc.features[1].id = fc.features[0].id; })],
    ['dangling-ref', (s) => mutateLayer(s, 'boundary-lines', (fc) => { fc.features.find((f) => f.id === 'qinling-huaihe').properties.refs.push('mountain-ranges:nowhere'); })],
    ['ref-cycle', (s) => mutateLayer(s, 'boundary-lines', (fc) => { fc.features.find((f) => f.id === 'qinling-huaihe').properties.refs.push('boundary-lines:qinling-huaihe'); })],
    ['grading', (s) => mutateLayer(s, 'crop-facts', (fc) => { fc.features[0].properties.grading = { mode: 'region', toleranceKm: 10 }; })],
    ['nbs-content', (s) => mutateLayer(s, 'crop-facts', (fc) => { fc.features[0].properties.statement += '产量 8001.7 万吨'; })],
    ['hydro-ref', (s) => mutateLayer(s, 'rivers', (fc) => { fc.features[0].properties.hydroRefs[0].fp = '0000000000000000'; })],
    ['province-ref', (s) => mutateLayer(s, 'crop-facts', (fc) => { fc.features[0].properties.provinceCodes.push(999999); })],
    ['source-incomplete', (s) => { delete s.curation.sources.naturalearth.license; return s; }],
    ['source-missing', (s) => mutateLayer(s, 'peaks', (fc) => { fc.features[0].properties.source.id = 'nbs'; })],
    ['geometry-type', (s) => mutateLayer(s, 'peaks', (fc) => { fc.features[0].geometry = null; })],
    ['proxy-graded', (s) => mutateLayer(s, 'mountain-ranges', (fc) => { Object.assign(fc.features.find((f) => f.id === 'hengduanshan').properties, { schematic: false, grading: { mode: 'proximity', toleranceKm: 80 }, precisionKm: 50 }); })],
    ['proxy-graded', (s) => mutateLayer(s, 'mountain-ranges', (fc) => { delete fc.features.find((f) => f.id === 'hengduanshan').properties.representation; })],
    ['approximation-graded', (s) => mutateLayer(s, 'moisture-zones', (fc) => { Object.assign(fc.features.find((f) => f.id === 'ganhan').properties, { schematic: false, grading: { mode: 'region', toleranceKm: 100 }, precisionKm: 50 }); })],
    ['approximation-graded', (s) => mutateLayer(s, 'moisture-zones', (fc) => { delete fc.features.find((f) => f.id === 'ganhan').properties.approximates; })],
    ['ungradable-layer', (s) => { s.curation.layers.find((l) => l.id === 'moisture-zones').grading = { mode: 'region', toleranceKm: 100 }; return s; }],
  ];
  assert.deepStrictEqual(validate(clone(base), basemap).report.errors, []);
  for (const [code, mutate] of cases) {
    assert(codes(mutate(clone(base))).has(code), `expected ${code}`);
  }
});

test('--check reports a stale or extra generated file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'study-geo-'));
  try {
    fs.cpSync(path.join(ROOT, 'js', 'study-geo'), tmp, { recursive: true });
    assert.strictEqual(build({ check: true, outDir: tmp }).ok, true);
    fs.appendFileSync(path.join(tmp, 'index.js'), '\n');
    fs.writeFileSync(path.join(tmp, 'layers', 'extra.json'), '{}');
    const where = build({ check: true, outDir: tmp }).errors.filter((e) => e.code === 'stale').map((e) => e.where);
    assert.deepStrictEqual(where.sort(), ['js/study-geo/index.js', 'js/study-geo/layers/extra.json']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
