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
const SOURCES = ['regimes', 'persons', 'successions', 'periods', 'items', 'works', 'reviewed', 'pages'];

const PRECISIONS = new Set(['exact', 'approx', 'proposed', 'traditional']);
const INCLUSIONS = new Set(['continuous', 'selected', 'span']);
const NAMES_CHAPTER = /卷[\d一二三四五六七八九十百〇]/;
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

const WIKISOURCE_CHAPTER = /^https:\/\/zh\.wikisource\.org\/(?:wiki|zh-hans|zh-hant)\/([^/#?]+)\/([^#?]+)$/;

function citeKeyword(loc) {
  const word = loc.split(/\s+/).find((w) => !/^卷/.test(w) && !/^(本纪|列传|志|表|载记)第/.test(w) && /^[\u4e00-\u9fa5]+$/.test(w));
  return word ? word.replace(/传$/, '') : null;
}

function titleKeyword(source) {
  if (source.chapter) return source.chapter;
  const m = /《[^》·]+·([^》]+)》/.exec(source.title);
  if (m) return m[1];
  const after = /卷[^·：:（(\s]*[·：:]\s*([^（(，,·]+)/.exec(source.title);
  return after ? after[1].split(/[、与：:]/)[0].trim() || null : null;
}

function sourceClaims(src) {
  const claims = [];
  const fromCite = (where, cite) => {
    for (const c of cite || []) if (c.url) claims.push({ where, url: c.url, keyword: citeKeyword(c.loc), loc: c.loc });
  };
  for (const r of src.regimes) fromCite(`regimes.${r.id}`, r.cite);
  for (const e of src.successions) fromCite(`successions.${e.id}`, e.cite);
  for (const it of src.items) fromCite(`items.${it.id}`, it.cite);
  for (const p of src.periods) for (const s of p.sources || []) claims.push({ where: `periods.${p.id}`, url: s.url, keyword: titleKeyword(s), title: s.title });
  return claims;
}

function chapterClaims(src = loadSources()) {
  return sourceClaims(src).filter((c) => WIKISOURCE_CHAPTER.test(c.url));
}

function chapterUrls(src = loadSources()) {
  return [...new Set(chapterClaims(src).map((c) => c.url))].sort();
}

function chapterNamingFromSharedSources() {
  const seen = new Map();
  const dir = path.join(ROOT, 'data', 'sources');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    for (const url of fs.readFileSync(path.join(dir, f), 'utf8').match(/https:\/\/zh\.wikisource\.org\/[^"\s]+/g) || []) {
      const m = WIKISOURCE_CHAPTER.exec(url);
      const v = m && /^卷(\d+)[上中下]?$/.exec(m[2]);
      if (!v || Number(v[1]) >= 100) continue;
      if (!seen.has(m[1])) seen.set(m[1], new Set());
      seen.get(m[1]).add(v[1].length === 3 ? 'padded' : 'plain');
    }
  }
  const styles = new Map();
  for (const [work, set] of seen) if (set.size === 1) styles.set(work, [...set][0]);
  return styles;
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
      const [prev, next] = [dated[i - 1], dated[i]];
      if (next.start.year < prev.start.year) err(at, `${next.id} starts before ${prev.id}; order must follow time`);
      if (prev.end.year !== null && next.start.year === prev.end.year + 1 && next.start.shifted && !prev.end.calendar) {
        err(`successions.${prev.id}`, `ends in ${prev.end.year} but ${next.id} starts in ${next.start.year} by a year-end conversion; give end.calendar so both dates read in one calendar`);
      }
      if (prev.end.year !== null && next.start.year === prev.end.year - 1 && prev.end.shifted && !next.start.calendar) {
        err(`successions.${next.id}`, `starts in ${next.start.year} but ${prev.id} ends in ${prev.end.year} by a year-end conversion; give start.calendar`);
      }
    }
    const r = regimes.get(line);
    if (r && r.inclusion === 'continuous' && dated.length) {
      const spans = dated.map((e) => [e.start.year, e.end.year === null ? e.start.year : e.end.year]).sort((a, b) => a[0] - b[0]);
      if (spans[0][0] > r.start.year + 1) err(at, `continuous line starts in ${spans[0][0]}, regime starts ${r.start.year}`);
      let reach = spans[0][1];
      for (const [s, t] of spans.slice(1)) {
        if (s > reach + 1) err(at, `years ${reach}–${s} are covered by no reign on a line marked continuous`);
        reach = Math.max(reach, t);
      }
      if (reach < r.end.year - 1) err(at, `continuous line ends in ${reach}, regime ends ${r.end.year}`);
    }
  }
  for (const r of src.regimes) {
    if (r.inclusion !== 'span' && !lines.has(r.id) && !r.within) err(`regimes.${r.id}`, `inclusion ${r.inclusion} needs a succession line`);
    if (r.inclusion === 'span' && lines.has(r.id)) err(`regimes.${r.id}`, 'a span-only regime must not carry a succession line');
  }
  for (const id of persons.keys()) if (!usedPersons.has(id)) err(`persons.${id}`, 'not referenced by any succession event');
  for (const sr of src.reviewed.shortReigns) {
    const hits = (lines.get(sr.line) || []).filter((e) => e.start.year === sr.year && persons.get(e.person) && persons.get(e.person).name === sr.name);
    if (!isStr(sr.source)) err(`reviewed.shortReigns ${sr.name}`, 'source names where the short reign is recorded');
    if (hits.length !== 1) err(`reviewed.shortReigns ${sr.name}`, `${sr.year} ${sr.name} must appear once on line ${sr.line}, found ${hits.length}`);
  }
  for (const p of persons.values()) {
    const reigns = src.successions.filter((e) => e.person === p.id);
    for (const e of reigns) {
      if (e.eras === undefined) continue;
      if (!Array.isArray(e.eras) || !Array.isArray(p.eras) || e.eras.some((x) => !p.eras.includes(x))) err(`successions.${e.id}`, `eras of this reign must be among ${p.title}'s eras`);
    }
    if (reigns.length > 1 && Array.isArray(p.eras) && p.eras.length && reigns.some((e) => e.eras === undefined)) {
      err(`persons.${p.id}`, `${p.title} reigned ${reigns.length} times; give each reign its own eras`);
    }
  }
  for (const rv of src.reviewed.lines) {
    const at = `reviewed.${rv.line}`;
    const evs = lines.get(rv.line) || [];
    if (!isStr(rv.source)) err(at, 'source names what the line was checked against');
    if (evs.length !== rv.nodes.length) err(at, `${rv.nodes.length} reviewed nodes, but the line has ${evs.length}`);
    rv.nodes.forEach((n, i) => {
      const e = evs[i];
      const got = e && { year: e.start.year, name: persons.get(e.person) && persons.get(e.person).name, restoration: e.kind === 'restoration' };
      if (!got || got.year !== n.year || got.name !== n.name || got.restoration !== n.restoration) {
        err(at, `node ${i + 1} should be ${n.year} ${n.name}${n.restoration ? ' (restoration)' : ''}, found ${got ? `${got.year} ${got.name}${got.restoration ? ' (restoration)' : ''}` : 'nothing'}`);
      }
    });
  }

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
  checkDateWording(src, err);
  checkChapterPages(src, err);
  return { errors, works, citedWorks };
}

function checkDateWording(src, err) {
  const walk = (where, v) => {
    if (typeof v === 'string') {
      const preGregorian = (y) => Number(y) < 1582;
      if (v.includes('公历') && [...v.matchAll(/(前?)(\d+)年/g)].some((m) => m[1] || preGregorian(m[2]))) {
        err(where, `“公历” in “${v.slice(0, 40)}…”: before 1582 write 折算年份 for years and 儒略历 for day dates`);
      }
      for (const m of v.matchAll(/(前?)(\d+)年(\d+)月(\d+)日/g)) {
        if ((m[1] || preGregorian(m[2])) && !v.slice(Math.max(0, m.index - 3), m.index).includes('儒略历')) err(where, `day date ${m[0]} before 1582 must say 儒略历`);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(`${where}[${i}]`, x));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(`${where}.${k}`, x);
  };
  for (const name of ['regimes', 'persons', 'successions', 'periods', 'items']) for (const x of src[name]) walk(`${name}.${x.id}`, x);
}

function checkChapterPages(src, err) {
  const naming = chapterNamingFromSharedSources();
  const claims = chapterClaims(src);
  const cited = new Set(claims.map((c) => c.url));
  for (const c of claims) {
    const m = WIKISOURCE_CHAPTER.exec(c.url);
    const v = /^卷(\d+)[上中下]?$/.exec(m[2]);
    const style = naming.get(m[1]);
    if (v && Number(v[1]) < 100 && style && style !== (v[1].length === 3 ? 'padded' : 'plain')) {
      err(c.where, `${c.url}: ${m[1]} chapter pages are named ${style === 'padded' ? '卷003' : '卷3'}-style in data/sources`);
    }
    const locNum = c.loc && /卷(\d+)/.exec(c.loc);
    if (v && locNum && Number(locNum[1]) !== Number(v[1])) err(c.where, `loc ${c.loc} names 卷${locNum[1]} but the URL is ${m[2]}`);
    const page = src.pages[c.url];
    if (!page || page.status !== 200 || page.canonical !== c.url) {
      err(c.where, `${c.url} has no verified record; run NODE_USE_ENV_PROXY=1 node scripts/verify_dynasty_study_pages.js`);
    } else if (c.keyword && !(page.found || []).includes(c.keyword)) {
      err(c.where, `${c.url} was not found to contain “${c.keyword}”`);
    }
  }
  for (const url of Object.keys(src.pages)) if (!cited.has(url)) err('pages.json', `${url} is no longer cited`);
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
    periods: src.periods.map((p) => ({
      ...p,
      sources: p.sources.map((s) => (NAMES_CHAPTER.test(s.title) && !WIKISOURCE_CHAPTER.test(s.url) ? { ...s, chapterUnverified: true } : s)),
    })),
    items: src.items,
    reviewed: src.reviewed.lines,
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
  const labels = { continuous: '连续收录', selected: '择要', span: '仅起止' };
  const reviewedLines = new Set(src.reviewed.lines.map((r) => r.line));
  const totals = { items: 0, map: 0 };
  for (const p of src.periods) {
    const items = src.items.filter((i) => i.period === p.id);
    const mapped = items.filter((i) => i.map).length;
    const regs = p.regimes.map((id) => `${regimes.get(id).name}（${reviewedLines.has(id) ? '已逐一核对' : labels[regimes.get(id).inclusion]}）`);
    const evCount = p.regimes.reduce((s, id) => s + (lines.get(id) || []).length, 0);
    totals.items += items.length;
    totals.map += mapped;
    out.push(`| ${p.name} | ${regs.join('、')} | ${evCount} | ${items.length} | ${mapped} |`);
  }
  out.push(`| 合计 | ${src.regimes.length} 个政权 | ${src.successions.length}（东周在春秋、战国两期重复计） | ${totals.items} | ${totals.map} |`);
  out.push('');
  out.push(`人物 ${src.persons.length} 人；交接事件 ${src.successions.length} 条。条目正文来自整理稿，出处按分期列在 \`periods.json\` 的 \`sources\`，单条出处只在 \`cite\` 字段里有。`);
  out.push('');
  out.push('## 收录口径');
  out.push('');
  out.push('- 已逐一核对：节点名单与同年先后对照 `reviewed.json` 所列的独立校对结果，构建时逐项比对。');
  for (const rv of src.reviewed.lines) out.push(`  - ${regimes.get(rv.line).name}：${rv.nodes.length} 个节点；依据：${rv.source}`);
  out.push('- 短任名单：下列短暂在位者各有固定出处，删去任何一位构建都会失败。');
  for (const sr of src.reviewed.shortReigns) out.push(`  - ${regimes.get(sr.line).name} ${sr.year} ${sr.name}：${sr.source}`);
  out.push('- 连续收录：按通行年表收录，构建只检查各次在位的年份首尾相接、覆盖政权起止，不能证明名单没有漏掉同年内的短暂在位者，也没有逐一核对。');
  for (const r of src.regimes.filter((x) => x.inclusion !== 'continuous')) {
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
  const noChapterPage = [];
  for (const [where, cite] of [
    ...src.regimes.map((r) => [`政权 ${r.name}`, r.cite]),
    ...src.successions.map((e) => [`交接 ${e.id}`, e.cite]),
    ...src.items.map((i) => [`条目 ${i.id} ${i.title}`, i.cite || []]),
  ]) {
    for (const c of cite) if (!c.url && NAMES_CHAPTER.test(c.loc)) noChapterPage.push(`- ${where}：${c.w} ${c.loc}`);
  }
  for (const p of src.periods) for (const s of p.sources) if (NAMES_CHAPTER.test(s.title) && !WIKISOURCE_CHAPTER.test(s.url)) noChapterPage.push(`- 分期 ${p.name}：${s.title}（链接只到全书或外站，未核到该卷页）`);
  if (noChapterPage.length) {
    out.push('');
    out.push('## 卷页未核');
    out.push('');
    out.push('下列出处写明了卷次，但没有经 `scripts/verify_dynasty_study_pages.js` 核实过的卷页链接；界面上标“卷页未核”，不拿书名链接代替。');
    out.push('');
    out.push(...noChapterPage);
  }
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

module.exports = { loadSources, loadMap, validate, chapterUrls, chapterClaims };
