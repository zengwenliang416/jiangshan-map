#!/usr/bin/env node
/**
 * Dynasty study (朝代脉络) data build.
 *
 * data/dynasty-study/*.json is the only editable source. This script validates it against the
 * shared source registry (data/sources/works.json) and the live map data (js/map_data.js,
 * js/lore_core.js, js/lore_detail.js), then writes:
 *   js/dynasty-study/data.json   runtime bundle loaded lazily by js/dynasty-study/index.js
 *   js/dynasty-study/index.js    ASSET_VERSIONS line (content hashes of data.json and style.css)
 *   data/dynasty-study/REVIEW.md coverage table and the list of entries awaiting verification
 *
 * Usage:
 *   node scripts/build_dynasty_study.js           # validate and write the outputs
 *   node scripts/build_dynasty_study.js --check   # validate; exit 1 if any output is stale
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data', 'dynasty-study');
const OUT = path.join(ROOT, 'js', 'dynasty-study');
const SOURCES = ['regimes', 'persons', 'successions', 'periods', 'items', 'works'];

const PRECISIONS = new Set(['exact', 'approx', 'proposed', 'traditional']);
const INCLUSIONS = new Set(['complete', 'selected', 'span']);
const EVENT_KINDS = new Set(['accession', 'restoration', 'proclaim', 'irregular', 'regency']);
const BRANCHES = new Set(['capital', 'reform', 'person', 'battle', 'system', 'culture', 'book', 'idiom', 'point', 'trap']);
const SUBS = {
  system: new Set(['central', 'local', 'selection', 'economy']),
  culture: new Set(['thought', 'literature', 'art', 'science', 'religion']),
};
const REF_KINDS = new Set(['settlement', 'milestone', 'event', 'gazetteer', 'pass']);
const ID_RE = /^[a-z][a-z0-9.-]*[a-z0-9]$/;
const VERSION_LINE_RE = /^const ASSET_VERSIONS = .*;$/m;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function hash8(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);
}

function loadSources() {
  const src = {};
  for (const name of SOURCES) src[name] = readJson(path.join(SRC, `${name}.json`));
  src.sharedWorks = readJson(path.join(ROOT, 'data', 'sources', 'works.json'));
  return src;
}

function loadMap() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  for (const f of ['map_data.js', 'lore_core.js', 'lore_detail.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), ctx, { filename: f });
  }
  const W = ctx.window;
  const L = W.ATLAS_LORE_DATA;
  const dynasties = new Map(W.DYNASTY_DATA.map((d) => [d.key, d]));
  const settlements = new Map();
  const milestones = new Map();
  for (const d of W.DYNASTY_DATA) {
    for (const s of d.settlements || []) {
      const key = `${d.key}:${s.ancient}`;
      settlements.set(key, [...(settlements.get(key) || []), s]);
    }
    for (const m of d.milestones || []) milestones.set(`${d.key}:${m.year}`, m);
  }
  return {
    dynasties,
    minYear: W.DYNASTY_DATA[0].fromYear,
    maxYear: W.DYNASTY_DATA[W.DYNASTY_DATA.length - 1].toYear,
    settlements,
    milestones,
    events: new Map(L.PLACE_LANDMARK_EVENTS.map((e) => [e.id, e])),
    gazetteer: new Map(L.PLACE_GAZETTEER.map((g) => [g.name, g])),
    passes: new Map(L.STRATEGIC_PASSES.map((p) => [p.key, p])),
  };
}

function validate(src, map) {
  const errors = [];
  const err = (where, msg) => errors.push(`${where}: ${msg}`);
  const isInt = (v) => Number.isInteger(v);
  const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

  const works = { ...src.sharedWorks };
  for (const [id, w] of Object.entries(src.works)) {
    if (src.sharedWorks[id]) err(`works.${id}`, 'already registered in data/sources/works.json; cite that entry instead');
    if (!isStr(w.zh) || !['primary', 'secondary', 'dataset', 'web'].includes(w.kind)) err(`works.${id}`, 'needs zh and kind');
    works[id] = w;
  }
  const citedWorks = new Set();
  const checkCite = (where, cite, required) => {
    if (cite === undefined && !required) return;
    if (!Array.isArray(cite) || (required && cite.length === 0)) return err(where, 'cite must be a non-empty array');
    for (const c of cite) {
      if (!c || !works[c.w]) err(where, `cite work ${JSON.stringify(c && c.w)} is not registered`);
      else citedWorks.add(c.w);
      if (c && !isStr(c.loc)) err(where, 'cite needs loc');
      for (const k of Object.keys(c || {})) if (!['w', 'loc', 'url', 'note'].includes(k)) err(where, `cite field ${k}`);
    }
  };
  const checkDate = (where, d, { allowNull }) => {
    if (!d || typeof d !== 'object') return err(where, 'date must be an object');
    if (!PRECISIONS.has(d.precision)) err(where, `precision ${JSON.stringify(d.precision)}`);
    if (d.year === null) {
      if (!allowNull) err(where, 'year is required');
      else if (d.precision !== 'traditional') err(where, 'a date without a year must have precision "traditional"');
    } else if (!isInt(d.year) || d.year === 0) err(where, `year ${JSON.stringify(d.year)} must be a non-zero integer`);
  };

  // regimes
  const regimes = new Map();
  for (const r of src.regimes) {
    const at = `regimes.${r.id}`;
    if (!ID_RE.test(r.id || '') || regimes.has(r.id)) err(at, 'id must be unique, lower-case');
    regimes.set(r.id, r);
    if (!isStr(r.name)) err(at, 'name');
    checkDate(`${at}.start`, r.start, { allowNull: false });
    checkDate(`${at}.end`, r.end, { allowNull: false });
    if (r.start && r.end && r.start.year > r.end.year) err(at, 'start after end');
    if (!INCLUSIONS.has(r.inclusion)) err(at, `inclusion ${JSON.stringify(r.inclusion)}`);
    if (!isStr(r.inclusionNote)) err(at, 'inclusionNote states what the list includes');
    if (!isStr(r.calendar)) err(at, 'calendar states the dating convention');
    checkCite(at, r.cite, true);
  }
  for (const r of src.regimes) {
    const at = `regimes.${r.id}`;
    for (const k of ['after', 'within']) if (r[k] !== undefined && !regimes.has(r[k])) err(at, `${k} ${r[k]} is unknown`);
    if (r.within) {
      const p = regimes.get(r.within);
      if (p && (r.start.year < p.start.year || r.end.year > p.end.year)) err(at, `must lie within ${r.within}`);
    }
    if (r.mapKey !== undefined && !map.dynasties.has(r.mapKey)) err(at, `mapKey ${r.mapKey} is not a DYNASTY_DATA key`);
  }

  // persons
  const persons = new Map();
  for (const p of src.persons) {
    const at = `persons.${p.id}`;
    if (!ID_RE.test(p.id || '') || persons.has(p.id)) err(at, 'id must be unique, lower-case');
    persons.set(p.id, p);
    for (const k of ['name', 'title', 'deeds']) if (!isStr(p[k])) err(at, `${k} is required`);
    for (const k of ['temple', 'posthumous']) if (p[k] !== null && !isStr(p[k])) err(at, `${k} must be text or null`);
    if (p.eras !== null && !(Array.isArray(p.eras) && p.eras.every(isStr))) err(at, 'eras must be null (before era names) or a list');
    if (!Array.isArray(p.aliases) || !p.aliases.every(isStr)) err(at, 'aliases must be a list');
    if (![1, 2, 3].includes(p.exam)) err(at, 'exam must be 1, 2 or 3');
  }

  // successions
  const lines = new Map();
  const usedPersons = new Set();
  const eventIds = new Set();
  for (const e of src.successions) {
    const at = `successions.${e.id}`;
    if (eventIds.has(e.id)) err(at, 'duplicate id');
    eventIds.add(e.id);
    if (!regimes.has(e.regime)) err(at, `regime ${e.regime} is unknown`);
    if (!regimes.has(e.line)) err(at, `line ${e.line} is unknown`);
    if (!persons.has(e.person)) err(at, `person ${e.person} is unknown`);
    usedPersons.add(e.person);
    if (!EVENT_KINDS.has(e.kind)) err(at, `kind ${JSON.stringify(e.kind)}`);
    if (!isStr(e.role)) err(at, 'role is required');
    if (e.id !== `${e.line}:${String(e.order).padStart(2, '0')}`) err(at, 'id must be <line>:<order>');
    checkDate(`${at}.start`, e.start, { allowNull: true });
    checkDate(`${at}.end`, e.end, { allowNull: true });
    if (e.start && e.end && e.start.year !== null && e.end.year !== null && e.end.year < e.start.year) err(at, 'ends before it starts');
    if (![1, 2, 3].includes(e.exam)) err(at, 'exam must be 1, 2 or 3');
    checkCite(at, e.cite, true);
    const r = regimes.get(e.regime);
    if (r && e.start && e.start.year !== null && (e.start.year < r.start.year - 1 || e.start.year > r.end.year)) {
      err(at, `starts in ${e.start.year}, outside ${e.regime} ${r.start.year}–${r.end.year}`);
    }
    if (!lines.has(e.line)) lines.set(e.line, []);
    lines.get(e.line).push(e);
  }
  for (const [line, evs] of lines) {
    const at = `successions line ${line}`;
    evs.forEach((e, i) => {
      if (e.order !== i + 1) err(at, `orders must run 1..n in file order (found ${e.order} at position ${i + 1})`);
      if (e.kind === 'restoration' && !evs.slice(0, i).some((p) => p.person === e.person)) {
        err(`successions.${e.id}`, 'a restoration needs an earlier reign of the same person on this line');
      }
    });
    const dated = evs.filter((e) => e.start.year !== null);
    if (dated.length && dated.length !== evs.length) err(at, 'either every event on a line has a year or none has');
    for (let i = 1; i < dated.length; i++) {
      if (dated[i].start.year < dated[i - 1].start.year) err(at, `${dated[i].id} starts before ${dated[i - 1].id}; order must follow time`);
    }
    const r = regimes.get(line);
    if (r && r.inclusion === 'complete' && dated.length) {
      const spans = dated.map((e) => [e.start.year, e.end.year === null ? e.start.year : e.end.year]).sort((a, b) => a[0] - b[0]);
      if (spans[0][0] > r.start.year + 1) err(at, `complete line starts in ${spans[0][0]}, regime starts ${r.start.year}`);
      let reach = spans[0][1];
      for (const [s, t] of spans.slice(1)) {
        if (s > reach + 1) err(at, `gap ${reach}–${s}: a ruler is missing from a line marked complete`);
        reach = Math.max(reach, t);
      }
      if (reach < r.end.year - 1) err(at, `complete line ends in ${reach}, regime ends ${r.end.year}`);
    }
  }
  for (const r of src.regimes) {
    if (r.inclusion !== 'span' && !lines.has(r.id) && !r.within) err(`regimes.${r.id}`, `inclusion ${r.inclusion} needs a succession line`);
    if (r.inclusion === 'span' && lines.has(r.id)) err(`regimes.${r.id}`, 'a span-only regime must not carry a succession line');
  }
  for (const id of persons.keys()) if (!usedPersons.has(id)) err(`persons.${id}`, 'not referenced by any succession event');

  // periods
  const periods = new Map();
  const mapKeys = new Map();
  const inPeriod = new Set();
  for (const p of src.periods) {
    const at = `periods.${p.id}`;
    if (!ID_RE.test(p.id || '') || periods.has(p.id)) err(at, 'id must be unique');
    periods.set(p.id, p);
    if (!isStr(p.name) || !isStr(p.summary)) err(at, 'name and summary are required');
    if (!Array.isArray(p.regimes) || !p.regimes.length) err(at, 'regimes must be a non-empty list');
    for (const id of p.regimes || []) {
      if (!regimes.has(id)) err(at, `regime ${id} is unknown`);
      inPeriod.add(id);
    }
    if (p.primary !== (p.regimes || [])[0]) err(at, 'primary must be the first regime');
    const span = p.span || {};
    if (!isInt(span.start) || !isInt(span.end) || span.start >= span.end || !isStr(span.label)) err(at, 'span needs start < end and a label');
    if (p.mapKey !== undefined) {
      if (!map.dynasties.has(p.mapKey)) err(at, `mapKey ${p.mapKey} is not a DYNASTY_DATA key`);
      if (mapKeys.has(p.mapKey)) err(at, `mapKey ${p.mapKey} is already used by ${mapKeys.get(p.mapKey)}`);
      mapKeys.set(p.mapKey, p.id);
    }
    for (const s of p.sources || []) if (!isStr(s.title) || !/^https?:\/\//.test(s.url || '')) err(at, 'sources need title and http(s) url');
    if (!Array.isArray(p.verify)) err(at, 'verify must be a list');
  }
  for (const id of regimes.keys()) if (!inPeriod.has(id)) err(`regimes.${id}`, 'not listed in any period');

  // items
  const itemIds = new Set();
  for (const it of src.items) {
    const at = `items.${it.id}`;
    if (itemIds.has(it.id)) err(at, 'duplicate id');
    itemIds.add(it.id);
    const per = periods.get(it.period);
    if (!per) err(at, `period ${it.period} is unknown`);
    if (!BRANCHES.has(it.branch)) err(at, `branch ${it.branch}`);
    if (SUBS[it.branch] ? !SUBS[it.branch].has(it.sub) : it.sub !== undefined) err(at, `sub ${JSON.stringify(it.sub)} for ${it.branch}`);
    if (!isStr(it.title)) err(at, 'title is required');
    if (![1, 2, 3].includes(it.exam)) err(at, 'exam must be 1, 2 or 3');
    for (const [k, v] of Object.entries(it.fields || {})) if (!isStr(v)) err(at, `field ${k} must be text`);
    if (it.time !== undefined) {
      const t = it.time;
      if (t.year === null) {
        if (!isStr(t.text)) err(at, 'a time without a year keeps the original text');
      } else {
        if (!isInt(t.year) || t.year === 0) err(at, 'time.year must be a non-zero integer');
        if (!['exact', 'approx'].includes(t.precision)) err(at, 'time.precision');
        if (t.end !== undefined && !(isInt(t.end) && t.end > t.year)) err(at, 'time.end must be after time.year');
      }
    }
    checkCite(at, it.cite, false);
    if (it.map !== undefined) checkMapTarget(at, it.map, map, err);
  }
  for (const id of Object.keys(src.works)) if (!citedWorks.has(id)) err(`works.${id}`, 'registered here but never cited');
  return { errors, works, citedWorks };
}

function checkMapTarget(at, target, map, err) {
  if (!Number.isInteger(target.year) || target.year < map.minYear || target.year > map.maxYear) {
    return err(at, `map.year ${target.year} is outside the map (${map.minYear}–${map.maxYear})`);
  }
  if (!Array.isArray(target.refs) || !target.refs.length) return err(at, 'map.refs must be a non-empty list');
  for (const ref of target.refs) {
    if (!REF_KINDS.has(ref.kind) || typeof ref.ref !== 'string') {
      err(at, `map ref ${JSON.stringify(ref)} is not a supported kind`);
      continue;
    }
    const key = ref.ref.split(':')[0];
    const dyn = map.dynasties.get(key);
    const inDyn = dyn && target.year >= dyn.fromYear && target.year <= dyn.toYear;
    if (ref.kind === 'settlement') {
      const hits = map.settlements.get(ref.ref) || [];
      if (hits.length !== 1) err(at, `settlement ${ref.ref} resolves to ${hits.length} points`);
      else {
        const s = hits[0];
        const active = (s.appear == null || s.appear <= target.year) && (s.vanish == null || target.year < s.vanish);
        if (!active || !inDyn) err(at, `settlement ${ref.ref} is not on the map in ${target.year}`);
      }
    } else if (ref.kind === 'milestone') {
      if (!map.milestones.has(ref.ref)) err(at, `milestone ${ref.ref} is not in DYNASTY_DATA`);
      else if (map.milestones.get(ref.ref).year !== target.year) err(at, `milestone ${ref.ref} is not in ${target.year}`);
    } else if (ref.kind === 'event') {
      const e = map.events.get(ref.ref);
      if (!e) err(at, `event ${ref.ref} is not in PLACE_LANDMARK_EVENTS`);
      else if (e.year !== target.year) err(at, `event ${ref.ref} is not in ${target.year}`);
    } else if (ref.kind === 'gazetteer') {
      if (!map.gazetteer.has(ref.ref)) err(at, `gazetteer ${ref.ref} is unknown`);
    } else if (ref.kind === 'pass') {
      if (!map.passes.has(ref.ref)) err(at, `pass ${ref.ref} is unknown`);
    }
  }
}

function buildBundle(src, works, citedWorks) {
  const usedWorks = {};
  for (const id of [...citedWorks].sort()) {
    const w = works[id];
    usedWorks[id] = { zh: w.zh, kind: w.kind, ...(w.url ? { url: w.url } : {}) };
  }
  return {
    works: usedWorks,
    regimes: src.regimes,
    persons: src.persons,
    successions: src.successions,
    periods: src.periods,
    items: src.items,
  };
}

function fmtYear(y) {
  return y < 0 ? `前${-y}` : String(y);
}

function buildReview(src) {
  const regimes = new Map(src.regimes.map((r) => [r.id, r]));
  const persons = new Map(src.persons.map((p) => [p.id, p]));
  const lines = new Map();
  for (const e of src.successions) lines.set(e.line, [...(lines.get(e.line) || []), e]);
  const out = [];
  out.push('# 朝代脉络：数据覆盖与待核清单');
  out.push('');
  out.push('由 `node scripts/build_dynasty_study.js` 从 `data/dynasty-study/*.json` 生成，请勿手改。');
  out.push('');
  out.push('## 覆盖');
  out.push('');
  out.push('| 分期 | 政权（收录口径） | 交接节点 | 条目 | 可跳图 |');
  out.push('| --- | --- | --- | --- | --- |');
  const labels = { complete: '完整', selected: '择要', span: '仅起止' };
  const totals = { items: 0, map: 0 };
  for (const p of src.periods) {
    const items = src.items.filter((i) => i.period === p.id);
    const mapped = items.filter((i) => i.map).length;
    const regs = p.regimes.map((id) => `${regimes.get(id).name}（${labels[regimes.get(id).inclusion]}）`);
    const evCount = p.regimes.reduce((s, id) => s + (lines.get(id) || []).length, 0);
    totals.items += items.length;
    totals.map += mapped;
    out.push(`| ${p.name} | ${regs.join('、')} | ${evCount} | ${items.length} | ${mapped} |`);
  }
  out.push(`| 合计 | ${src.regimes.length} 个政权 | ${src.successions.length}（东周在春秋、战国两期重复计） | ${totals.items} | ${totals.map} |`);
  out.push('');
  out.push(`人物 ${src.persons.length} 人；交接事件 ${src.successions.length} 条。条目正文来自整理稿，出处按分期列在 \`periods.json\` 的 \`sources\`，单条出处只在 \`cite\` 字段里有。`);
  out.push('');
  out.push('## 收录口径（非完整帝系）');
  out.push('');
  for (const r of src.regimes.filter((x) => x.inclusion !== 'complete')) {
    out.push(`- ${r.name}（${labels[r.inclusion]}）：${r.inclusionNote}`);
  }
  out.push('');
  out.push('## 待核');
  out.push('');
  for (const r of src.regimes.filter((x) => x.verify)) out.push(`- 政权 ${r.name}：${r.verify}`);
  for (const e of src.successions.filter((x) => x.verify)) {
    const p = persons.get(e.person);
    out.push(`- 交接 ${e.id} ${e.label || p.title}（${e.start.year === null ? '年不详' : fmtYear(e.start.year)}）：${e.verify}`);
  }
  for (const p of src.persons.filter((x) => x.verify)) out.push(`- 人物 ${p.title}：${p.verify}`);
  for (const p of src.periods) for (const v of p.verify) out.push(`- ${p.name}：${v}`);
  const undated = src.items.filter((i) => ['reform', 'battle'].includes(i.branch) && (!i.time || i.time.year === null));
  if (undated.length) {
    out.push('');
    out.push('## 改革、战役中年代未定的条目');
    out.push('');
    for (const i of undated) out.push(`- ${i.id} ${i.title}${i.time ? `（原文：${i.time.text}）` : ''}`);
  }
  out.push('');
  return out.join('\n');
}

function outputs(src, works, citedWorks) {
  const bundle = JSON.stringify(buildBundle(src, works, citedWorks));
  const css = fs.readFileSync(path.join(OUT, 'style.css'), 'utf8');
  const versions = { 'data.json': hash8(bundle), 'style.css': hash8(css) };
  const indexPath = path.join(OUT, 'index.js');
  const index = fs.readFileSync(indexPath, 'utf8');
  if (!VERSION_LINE_RE.test(index)) throw new Error('js/dynasty-study/index.js has no `const ASSET_VERSIONS = …;` line');
  const nextIndex = index.replace(VERSION_LINE_RE, `const ASSET_VERSIONS = ${JSON.stringify(versions)};`);
  return [
    { file: path.join(OUT, 'data.json'), text: `${bundle}\n` },
    { file: indexPath, text: nextIndex },
    { file: path.join(SRC, 'REVIEW.md'), text: buildReview(src) },
  ];
}

function main() {
  const check = process.argv.includes('--check');
  const src = loadSources();
  const map = loadMap();
  const { errors, works, citedWorks } = validate(src, map);
  if (errors.length) {
    for (const e of errors) console.error(`✗ ${e}`);
    console.error(`\n${errors.length} problem(s) in data/dynasty-study/`);
    process.exit(1);
  }
  const stale = [];
  for (const o of outputs(src, works, citedWorks)) {
    const current = fs.existsSync(o.file) ? fs.readFileSync(o.file, 'utf8') : null;
    if (current === o.text) continue;
    if (check) stale.push(path.relative(ROOT, o.file));
    else fs.writeFileSync(o.file, o.text);
  }
  if (stale.length) {
    console.error(`✗ stale: ${stale.join(', ')}\n  run: node scripts/build_dynasty_study.js`);
    process.exit(1);
  }
  const size = fs.statSync(path.join(OUT, 'data.json')).size;
  console.log(
    `✓ dynasty study: ${src.regimes.length} regimes, ${src.persons.length} persons, ${src.successions.length} successions, ` +
      `${src.items.length} items; data.json ${(size / 1024).toFixed(1)} KB${check ? ' (up to date)' : ''}`
  );
}

if (require.main === module) main();

module.exports = { loadSources, loadMap, validate };
