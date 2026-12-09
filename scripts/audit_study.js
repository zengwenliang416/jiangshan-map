#!/usr/bin/env node
/**
 * Study-mode question audit for Jiangshan Atlas (data/study/).
 *
 * Every card in data/study/{geo,history,poetry,policy}.json is playable, so every card must pass:
 *   shape       ids, module, type-specific options/answer, poem/term, policy asOf
 *   map         every highlight and order-option ref resolves to repo data at the card's year,
 *               coordinates sit inside the map projection, nothing reveals the answer before it is given
 *   sources     works.json ids; every source carries a url, a locator (loc), an original statement of the
 *               facts it supports (note) and the date it was checked (checked); no long quotations
 *
 * Usage:
 *   node scripts/audit_study.js                    # audit data/study (exit 1 on any error)
 *   node scripts/audit_study.js --report           # also print exam-point counts per module
 *   node scripts/audit_study.js --dir <path>       # audit another directory with the same layout
 *   node scripts/audit_study.js --today=YYYY-MM    # month used for date checks (default: this month)
 *   node scripts/audit_study.js --online [id …]    # request every cited URL and report which respond;
 *                                                  # this only shows the pages exist, not that they
 *                                                  # support the cards (needs network; not for CI;
 *                                                  # behind an HTTP proxy run with NODE_USE_ENV_PROXY=1)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const MODULES = { geo: 'geo', history: 'hist', poetry: 'poe', policy: 'pol' };
const TYPES = ['locate', 'choice', 'order', 'match', 'card'];
const CARD_FIELDS = new Set([
  'id', 'module', 'type', 'stem', 'options', 'answer', 'explanation', 'trap', 'examPoint',
  'difficulty', 'map', 'sources', 'verified', 'verifyNote', 'poem', 'term', 'asOf',
]);
const MAP_FIELDS = new Set(['year', 'focus', 'highlight']);
const HIGHLIGHT_FIELDS = new Set(['kind', 'ref', 'stops', 'when', 'role', 'label', 'coord']);
const HIGHLIGHT_KINDS = new Set([
  'province', 'milestone', 'event', 'gazetteer', 'settlement', 'pass', 'journey', 'story',
  'label', 'river', 'lake', 'topic', 'point',
]);
const UNPOSITIONED_KINDS = new Set(['province', 'label', 'river', 'lake', 'topic']);
const WORK_SOURCE_FIELDS = new Set(['w', 'loc', 'url', 'note', 'checked']);
const OTHER_SOURCE_FIELDS = new Set(['kind', 'title', 'loc', 'url', 'note', 'checked']);
const SOURCE_KINDS = new Set(['official', 'textbook', 'encyclopedia', 'media', 'primary']);
const CHECKABLE_KINDS = new Set(['official', 'media', 'primary']);
const SOLAR_TERMS = [
  '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑',
  '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至', '小寒', '大寒',
];
const LOC_MAX = 60;
const NOTE_MAX = 80;
const QUOTED_MAX = 16;
const QUOTED = /“([^”]*)”|「([^」]*)」|『([^』]*)』/g;
const STALE_MONTHS = 12;
const LOCATE_RADIUS_MIN_KM = 20;

// ---- repo data -------------------------------------------------------------------------------
function projectionBounds(root) {
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  const m = /new MercatorProjector\(\s*\d+,\s*\d+,\s*\{\s*west:\s*(-?[\d.]+),\s*east:\s*(-?[\d.]+),\s*south:\s*(-?[\d.]+),\s*north:\s*(-?[\d.]+)/.exec(app);
  if (!m) throw new Error('js/app.js: cannot find the MercatorProjector bounds used by the map');
  const [west, east, south, north] = m.slice(1).map(Number);
  return { west, east, south, north };
}

function loadRepoData(root = ROOT) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  for (const f of ['china_geo_data.js', 'map_data.js', 'lore_core.js', 'lore_detail.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, 'js', f), 'utf8'), ctx, { filename: f });
  }
  const W = ctx.window;
  const L = W.ATLAS_LORE_DATA;
  const dynasties = W.DYNASTY_DATA;
  const milestones = new Map();
  const settlements = new Map();
  for (const d of dynasties) {
    for (const m of d.milestones || []) milestones.set(`${d.key}:${m.year}`, m);
    for (const s of d.settlements || []) {
      const key = `${d.key}:${s.ancient}`;
      settlements.set(key, [...(settlements.get(key) || []), s]);
    }
  }
  const byKey = (list, key) => new Map(list.map((x) => [x[key], x]));
  return {
    dynasties: new Map(dynasties.map((d) => [d.key, d])),
    bounds: projectionBounds(root),
    minYear: dynasties[0].fromYear,
    maxYear: dynasties[dynasties.length - 1].toYear,
    presentYear: dynasties[dynasties.length - 1].focusYear,
    provinces: byKey(W.PROVINCE_OUTLINES, 'code'),
    milestones,
    settlements,
    events: byKey(L.PLACE_LANDMARK_EVENTS, 'id'),
    gazetteer: byKey(L.PLACE_GAZETTEER, 'name'),
    passes: byKey(L.STRATEGIC_PASSES, 'key'),
    journeys: byKey(L.HISTORICAL_JOURNEYS, 'key'),
    stories: byKey(L.PERSON_PROFILES.filter((p) => p.isStory), 'key'),
    labels: W.HYDRO_DATA.labels,
    rivers: W.HYDRO_DATA.rivers,
    lakes: W.HYDRO_DATA.lakes,
    topics: new Set(JSON.parse(fs.readFileSync(path.join(root, 'data/topics/featured_topics.json'), 'utf8')).map((t) => t.slug)),
    works: JSON.parse(fs.readFileSync(path.join(root, 'data/sources/works.json'), 'utf8')),
  };
}

// ---- helpers ---------------------------------------------------------------------------------
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;
const squash = (s) => String(s).replace(/[\s\u200b-\u200d\ufeff]+/g, '');
const activeAt = (x, year) => (x.appear == null || x.appear <= year) && (x.vanish == null || year < x.vanish);
const yearNum = (n) => (n < 0 ? `前${-n}` : `${n}`);

// Years a dated reference stands for: milestones and events have one, story and journey stops have their own.
function refYears(h, repo) {
  if (!isObj(h)) return null;
  if (h.kind === 'milestone' && repo.milestones.has(h.ref)) return [repo.milestones.get(h.ref).year];
  if (h.kind === 'event' && repo.events.has(h.ref)) return [repo.events.get(h.ref).year];
  const group = h.kind === 'story' ? repo.stories.get(h.ref) : h.kind === 'journey' ? repo.journeys.get(h.ref) : null;
  if (!group || !Array.isArray(group.stops)) return null;
  const idx = Array.isArray(h.stops) ? h.stops : group.stops.map((_, i) => i);
  const ys = idx.filter((i) => Number.isInteger(i) && group.stops[i]).map((i) => group.stops[i].year);
  return ys.length ? ys : null;
}

// Years written in a label: “1839年”, “前230—前221年”. A digit run must end in 年, so “762米” is not a year.
function labelYears(label) {
  const out = new Set();
  const re = /(?<![0-9])(前)?(\d{1,4})(?:\s*[—–~至-]\s*(前)?(\d{1,4}))?年/g;
  for (const m of String(label).matchAll(re)) {
    out.add((m[1] ? -1 : 1) * Number(m[2]));
    if (m[4] !== undefined) out.add((m[3] ? -1 : 1) * Number(m[4]));
  }
  return out;
}

const placeTokens = (...names) =>
  names
    .filter((n) => typeof n === 'string')
    .flatMap((n) => n.split(/[\s·、，,（）()／/—-]+/))
    .map((t) => t.replace(/^今/, ''))
    .filter((t) => t.length >= 2);

// A historical name may be written in short form: “大宛” for 大宛贰师城. Modern names must be written in full.
const historicalTokens = (...names) => {
  const full = placeTokens(...names);
  return [...new Set([...full, ...full.filter((t) => t.length > 2).map((t) => t.slice(0, 2))])];
};

// What a dated reference is about: its year(s) and the place names of the record or of each listed stop.
function refRecords(h, repo) {
  if (h.kind === 'milestone' && repo.milestones.has(h.ref)) {
    const m = repo.milestones.get(h.ref);
    return { years: [m.year], groups: [historicalTokens(m.site)] };
  }
  if (h.kind === 'event' && repo.events.has(h.ref)) {
    const e = repo.events.get(h.ref);
    return { years: [e.year], groups: [historicalTokens(e.site)] };
  }
  const group = h.kind === 'story' ? repo.stories.get(h.ref) : h.kind === 'journey' ? repo.journeys.get(h.ref) : null;
  if (!group || !Array.isArray(group.stops)) return null;
  if (!Array.isArray(h.stops)) {
    return { years: group.stops.map((s) => s.year), groups: [[group.zh || group.shortZh].filter(Boolean)] };
  }
  const stops = h.stops.filter((i) => Number.isInteger(i) && group.stops[i]).map((i) => group.stops[i]);
  return stops.length ? { years: stops.map((s) => s.year), groups: stops.map((s) => [...historicalTokens(s.ancientZh), ...placeTokens(s.modernZh)]) } : null;
}

// A map shows one year. A record from another year may be drawn only with a label that names that
// record (its place, or each listed stop) and states its own year; a settlement from another period
// is labelled as a modern place or with years inside its own existence.
function checkCrossTime(h, year, repo, report) {
  const label = typeof h.label === 'string' ? h.label : '';
  const rec = refRecords(h, repo);
  if (rec && rec.years.some((y) => y !== year)) {
    const lo = Math.min(...rec.years);
    const hi = Math.max(...rec.years);
    const span = lo === hi ? `${yearNum(lo)}年` : `${yearNum(lo)}—${yearNum(hi)}年`;
    const ys = labelYears(label);
    if (!ys.has(lo) || !ys.has(hi)) {
      report('ref-cross-time', `${h.kind} ${JSON.stringify(h.ref)} is from ${span}, not the ${year} map; its label must state ${span}`);
    } else if ([...ys].some((y) => y < lo || y > hi)) {
      report('ref-cross-time', `${h.kind} ${JSON.stringify(h.ref)} label gives a year outside ${span}`);
    }
    const unnamed = rec.groups.filter((g) => !g.some((t) => label.includes(t)));
    if (unnamed.length) {
      report('ref-cross-time', `${h.kind} ${JSON.stringify(h.ref)} label must name what the record is about (${rec.groups.map((g) => g.join('/')).join('; ')})`);
    }
  }
  if (h.kind === 'settlement' && typeof h.ref === 'string') {
    const [dk, name] = h.ref.split(':');
    const d = repo.dynasties.get(dk);
    const hits = repo.settlements.get(h.ref) || [];
    if (d && hits.length === 1 && (year < d.fromYear || year > d.toYear)) {
      const s = hits[0];
      const from = Math.max(d.fromYear, s.appear ?? d.fromYear);
      const to = Math.min(d.toYear, s.vanish ?? d.toYear);
      const ys = [...labelYears(label)];
      const modern = dk === 'prc' && label.includes(`今${name}`);
      const dated = !modern && label.includes(name) && ys.length > 0 && ys.every((y) => y >= from && y <= to);
      if (!modern && !dated) {
        report('ref-cross-time', `settlement ${h.ref} is not part of the ${year} map; label it “今${name}” (modern places) or with its name and years inside ${yearNum(from)}–${yearNum(to)}`);
      }
    }
  }
}

function greatCircleKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

function isCoord(c) {
  return Array.isArray(c) && c.length === 2 && c.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function inBounds(c, b) {
  return c[0] >= b.west && c[0] <= b.east && c[1] >= b.south && c[1] <= b.north;
}

function decodedUrl(u) {
  try {
    return decodeURI(u);
  } catch (err) {
    if (err instanceof URIError) return u;
    throw err;
  }
}

function monthIndex(ym) {
  const [y, m] = ym.split('-').map(Number);
  return y * 12 + (m - 1);
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Resolves one highlight-shaped ref. Returns the positions it draws (empty for areas and links).
function resolveRef(h, year, repo, report) {
  const stopsOf = (list, label) => {
    if (h.stops === undefined) return list.map((s) => s.coord);
    if (!Array.isArray(h.stops) || !h.stops.length || !h.stops.every((i) => Number.isInteger(i) && i >= 0 && i < list.length)) {
      report('ref-stops', `${label} stops ${JSON.stringify(h.stops)} must be indices 0–${list.length - 1}`);
      return [];
    }
    return h.stops.map((i) => list[i].coord);
  };
  const missing = () => {
    report('ref-unresolved', `${h.kind} ${JSON.stringify(h.ref)} is not in the repo data`);
    return [];
  };
  if (h.stops !== undefined && h.kind !== 'journey' && h.kind !== 'story') {
    report('ref-stops', `${h.kind} highlights cannot carry stops`);
  }
  switch (h.kind) {
    case 'province':
      if (typeof h.ref !== 'number') report('ref-unresolved', `province ref must be a 6-digit number, got ${JSON.stringify(h.ref)}`);
      else if (!repo.provinces.has(h.ref)) return missing();
      return [];
    case 'milestone':
      return repo.milestones.has(h.ref) ? [repo.milestones.get(h.ref).coord] : missing();
    case 'event':
      return repo.events.has(h.ref) ? [repo.events.get(h.ref).coord] : missing();
    case 'gazetteer':
      return repo.gazetteer.has(h.ref) ? [repo.gazetteer.get(h.ref).coord] : missing();
    case 'pass': {
      const p = repo.passes.get(h.ref);
      if (!p) return missing();
      if (!activeAt(p, year)) report('ref-anachronism', `pass ${h.ref} is not on the map in ${year} (${p.appear ?? '…'}–${p.vanish ?? '…'})`);
      return [p.coord];
    }
    case 'settlement': {
      const hits = repo.settlements.get(h.ref) || [];
      if (!hits.length) return missing();
      if (hits.length > 1) {
        report('ref-ambiguous', `settlement ${h.ref} names ${hits.length} different points; pick another ref`);
        return [];
      }
      if (!activeAt(hits[0], year)) {
        report('ref-anachronism', `settlement ${h.ref} exists only from ${hits[0].appear ?? '…'} to ${hits[0].vanish ?? '…'}, not in ${year}`);
      }
      return [hits[0].coord];
    }
    case 'journey':
      return repo.journeys.has(h.ref) ? stopsOf(repo.journeys.get(h.ref).stops, `journey ${h.ref}`) : missing();
    case 'story': {
      const s = repo.stories.get(h.ref);
      return s ? stopsOf(s.stops || [], `story ${h.ref}`) : missing();
    }
    case 'label':
    case 'river':
    case 'lake': {
      const list = h.kind === 'label' ? repo.labels : h.kind === 'river' ? repo.rivers : repo.lakes;
      const named = list.filter((x) => (h.kind === 'label' ? squash(x.zh) === h.ref : x.name === h.ref));
      if (!named.length) return missing();
      if (!named.some((x) => activeAt(x, year))) {
        report('ref-expired', `${h.kind} ${JSON.stringify(h.ref)} is not on the map in ${year}`);
      }
      return [];
    }
    case 'topic':
      if (!repo.topics.has(h.ref)) return missing();
      return [];
    case 'point':
      if (h.ref !== undefined) report('ref-unresolved', 'point highlights carry coord and label, not ref');
      if (!nonEmpty(h.label)) report('field-missing', 'point highlight needs a label');
      if (!isCoord(h.coord)) {
        report('coord-shape', 'point highlight needs coord [lon, lat]');
        return [];
      }
      if (!inBounds(h.coord, repo.bounds)) {
        report('coord-range', `point ${h.label} ${JSON.stringify(h.coord)} is outside the map projection`);
        return [];
      }
      return [h.coord];
    default:
      report('ref-unresolved', `unknown highlight kind ${JSON.stringify(h.kind)}`);
      return [];
  }
}

// ---- per-card checks -------------------------------------------------------------------------
function checkOptionsAndAnswer(card, err) {
  const { type, options, answer } = card;
  const keyed = (list) =>
    Array.isArray(list) &&
    list.every((o) => isObj(o) && nonEmpty(o.key) && nonEmpty(o.text)) &&
    new Set(list.map((o) => o.key)).size === list.length;
  if (type === 'choice') {
    if (!keyed(options) || options.length < 2 || options.length > 4) {
      err('choice-options', 'choice needs 2–4 options with unique key and text');
      return;
    }
    if (new Set(options.map((o) => squash(o.text))).size !== options.length) err('choice-options', 'two options share the same text');
    if (!options.some((o) => o.key === answer)) err('choice-answer', `answer ${JSON.stringify(answer)} is not an option key`);
  } else if (type === 'order') {
    if (!keyed(options) || options.length < 3) {
      err('order-options', 'order needs at least 3 options with unique key and text');
      return;
    }
    const keys = options.map((o) => o.key).sort();
    if (!Array.isArray(answer) || answer.length !== keys.length || [...answer].sort().join('|') !== keys.join('|')) {
      err('order-answer', 'answer must list every option key exactly once');
    }
  } else if (type === 'match') {
    const { left, right } = isObj(options) ? options : {};
    if (!keyed(left) || !keyed(right) || left.length < 2 || left.length !== right.length) {
      err('match-options', 'match needs left and right lists of the same length (≥2) with unique keys');
      return;
    }
    const rightKeys = new Set(right.map((o) => o.key));
    const pairs = isObj(answer) ? Object.entries(answer) : [];
    const leftOk = pairs.length === left.length && left.every((o) => answer[o.key] !== undefined);
    const targets = pairs.map(([, r]) => r);
    if (!leftOk || !targets.every((r) => rightKeys.has(r)) || new Set(targets).size !== targets.length) {
      err('match-answer', 'answer must pair every left key with a distinct right key');
    }
  } else if (type === 'locate') {
    if (options !== undefined) err('locate-answer', 'locate cards have no options');
    if (!isObj(answer) || !isCoord(answer.coord) || !nonEmpty(answer.label) || !(typeof answer.radiusKm === 'number' && answer.radiusKm > 0)) {
      err('locate-answer', 'locate answer needs coord [lon, lat], label and radiusKm > 0');
    } else if (answer.radiusKm < LOCATE_RADIUS_MIN_KM) {
      err('locate-radius', `radiusKm ${answer.radiusKm} is below ${LOCATE_RADIUS_MIN_KM} km, too small to aim at on a phone-width map; ask a choice or match question instead`);
    }
  } else if (type === 'card') {
    if (options !== undefined || answer !== undefined) err('card-shape', 'card type has neither options nor answer');
  }
}

function checkMap(card, repo, err) {
  const { map } = card;
  const scored = card.type !== 'card';
  const answer = card.type === 'locate' && isObj(card.answer) && isCoord(card.answer.coord) ? card.answer : null;
  if (answer && !inBounds(answer.coord, repo.bounds)) {
    err('coord-range', `locate answer ${JSON.stringify(answer.coord)} is outside the map projection; answer it in the side panel as a choice instead`);
  }
  if (map === undefined) {
    if (card.type === 'locate') err('field-missing', 'locate cards need a map');
    return;
  }
  if (!isObj(map)) {
    err('field-missing', 'map must be an object');
    return;
  }
  for (const f of Object.keys(map)) if (!MAP_FIELDS.has(f)) err('field-unknown', `map.${f}`);
  if (map.year !== undefined && !(Number.isInteger(map.year) && map.year >= repo.minYear && map.year <= repo.maxYear)) {
    err('year-range', `map.year ${map.year} must be an integer within ${repo.minYear}–${repo.maxYear}`);
  }
  const year = Number.isInteger(map.year) ? map.year : repo.presentYear;
  if (map.focus !== undefined) {
    const f = map.focus;
    if (!isObj(f) || !isCoord(f.center) || typeof f.zoom !== 'number' || f.zoom < 1 || f.zoom > 8) {
      err('coord-shape', 'map.focus needs center [lon, lat] and zoom 1–8');
    } else if (!inBounds(f.center, repo.bounds)) {
      err('coord-range', `map.focus.center ${JSON.stringify(f.center)} is outside the map projection`);
    }
  }
  const highlights = map.highlight === undefined ? [] : map.highlight;
  if (!Array.isArray(highlights)) {
    err('field-missing', 'map.highlight must be an array');
    return;
  }
  const refKey = (h) => `${h.kind}|${JSON.stringify(h.ref ?? h.coord)}`;
  const answerKeys = new Set(highlights.filter((h) => isObj(h) && h.role === 'answer').map(refKey));
  const answerPoints = [];
  for (const h of highlights) {
    if (!isObj(h)) {
      err('ref-unresolved', 'highlight must be an object');
      continue;
    }
    const tag = `${h.kind} ${JSON.stringify(h.ref ?? h.label)}`;
    for (const f of Object.keys(h)) if (!HIGHLIGHT_FIELDS.has(f)) err('field-unknown', `highlight ${tag}: ${f}`);
    if (h.when !== undefined && h.when !== 'before' && h.when !== 'after') err('field-unknown', `highlight ${tag}: when must be before or after`);
    if (h.role !== undefined && !['answer', 'context', 'distractor'].includes(h.role)) err('field-unknown', `highlight ${tag}: role must be answer, context or distractor`);
    if (h.label !== undefined && !nonEmpty(h.label)) err('field-missing', `highlight ${tag}: label must be text`);
    const points = resolveRef(h, year, repo, (code, msg) => err(code, `highlight ${msg}`));
    if (h.role === 'answer') answerPoints.push(...points);
    checkCrossTime(h, year, repo, (code, msg) => err(code, `highlight ${msg}`));
    if (answer && h.role !== 'answer' && h.when !== 'before') {
      const near = points.find((p) => greatCircleKm(p, answer.coord) <= answer.radiusKm);
      if (near) {
        err('locate-crowded', `${h.role || 'context'} ${tag} is drawn ${Math.round(greatCircleKm(near, answer.coord) * 10) / 10} km from the answer, inside the ${answer.radiusKm} km full-score radius: a tap there would score as the answer; drop the marker or ask a choice question`);
      }
    }
    const before = h.when === 'before';
    if (scored && before && (h.role === 'answer' || answerKeys.has(refKey(h)))) {
      err('leak-before-answer', `highlight ${tag} shows the answer before the card is answered`);
    }
    if (answer && before && !UNPOSITIONED_KINDS.has(h.kind)) {
      const near = points.find((p) => greatCircleKm(p, answer.coord) <= answer.radiusKm);
      if (near) err('leak-near-answer', `highlight ${tag} is drawn within ${answer.radiusKm} km of the answer before it is placed`);
    }
    if (answer && before && nonEmpty(h.label)) {
      const name = answer.label.split(/[（(]/)[0];
      if (name && h.label.includes(name)) err('leak-label', `highlight ${tag} label "${h.label}" names the answer before it is placed`);
    }
    if (answer && h.role === 'answer' && points.length) {
      const km = Math.min(...points.map((p) => greatCircleKm(p, answer.coord)));
      if (km > answer.radiusKm) err('locate-mismatch', `answer highlight ${tag} is ${Math.round(km)} km from answer.coord (radius ${answer.radiusKm} km)`);
    }
  }
  if (answer) checkBaseLayerCrowding(answer, highlights, answerPoints, year, repo, err);
}

// Cities and passes of the map year are real places a player may tap. Inside the full-score radius only
// the answer's own feature may stand: the settlement or pass an answer highlight refers to by id, or a
// point at exactly the coordinate an answer highlight resolves to. A shared name is not an identity.
function checkBaseLayerCrowding(answer, highlights, answerPoints, year, repo, err) {
  const ids = new Set(
    highlights
      .filter((h) => isObj(h) && h.role === 'answer' && (h.kind === 'settlement' || h.kind === 'pass') && typeof h.ref === 'string')
      .map((h) => `${h.kind}:${h.ref}`)
  );
  const own = (id, c) => ids.has(id) || answerPoints.some((p) => p[0] === c[0] && p[1] === c[1]);
  const report = (what, coord) => {
    const km = greatCircleKm(coord, answer.coord);
    if (km <= answer.radiusKm) {
      err('locate-crowded', `base-map ${what} is ${Math.round(km * 10) / 10} km from the answer, inside the ${answer.radiusKm} km full-score radius: shrink the radius (not below ${LOCATE_RADIUS_MIN_KM} km) or ask a choice question`);
    }
  };
  for (const d of repo.dynasties.values()) {
    if (year < d.fromYear || year > d.toYear) continue;
    for (const s of d.settlements || []) {
      if (activeAt(s, year) && isCoord(s.coord) && !own(`settlement:${d.key}:${s.ancient}`, s.coord)) report(`settlement ${d.key}:${s.ancient}`, s.coord);
    }
  }
  for (const pass of repo.passes.values()) {
    if (activeAt(pass, year) && isCoord(pass.coord) && !own(`pass:${pass.key}`, pass.coord)) report(`pass ${pass.key}`, pass.coord);
  }
}

function checkOptionRefs(card, repo, err) {
  if (card.type !== 'order' || !Array.isArray(card.options)) return;
  const year = isObj(card.map) && Number.isInteger(card.map.year) ? card.map.year : repo.presentYear;
  for (const o of card.options) {
    if (!isObj(o) || o.ref === undefined) continue;
    if (!isObj(o.ref)) {
      err('ref-unresolved', `option ${o.key}: ref must be a highlight object`);
      continue;
    }
    for (const f of Object.keys(o.ref)) if (!HIGHLIGHT_FIELDS.has(f)) err('field-unknown', `option ${o.key} ref: ${f}`);
    resolveRef(o.ref, year, repo, (code, msg) => err(code, `option ${o.key} ${msg}`));
    const ys = refYears(o.ref, repo);
    const marks = nonEmpty(o.sortLabel) ? [...o.sortLabel.matchAll(/(前)?(\d{1,4})年/g)].map((m) => (m[1] ? -1 : 1) * Number(m[2])) : [];
    if (ys && marks.length) {
      const lo = Math.min(...marks);
      const hi = Math.max(...marks);
      if (ys.some((y) => y < lo || y > hi)) {
        err('order-year', `option ${o.key} is dated ${o.sortLabel} but its ref ${o.ref.kind} ${JSON.stringify(o.ref.ref)} is ${ys.map(yearNum).join(', ')}`);
      }
    }
  }
}

function checkLeaks(card, err) {
  if (card.type !== 'order' || !Array.isArray(card.options)) return;
  for (const o of card.options) {
    if (isObj(o) && nonEmpty(o.sortLabel) && nonEmpty(o.text) && squash(o.text).includes(squash(o.sortLabel))) {
      err('leak-sortlabel', `option ${o.key} text shows its own sortLabel "${o.sortLabel}" before the order is given`);
    }
  }
}

function validDate(ymd) {
  if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

function longQuotes(text) {
  return [...String(text).matchAll(QUOTED)].map((m) => m[1] ?? m[2] ?? m[3]).filter((q) => squash(q).length > QUOTED_MAX);
}

function checkSources(card, repo, opts, err) {
  const { sources } = card;
  if (!Array.isArray(sources) || !sources.length) {
    err('source-weak', 'sources must list at least one source');
    return;
  }
  let checkable = false;
  sources.forEach((s, i) => {
    const at = `sources[${i}]`;
    if (!isObj(s)) {
      err('source-shape', `${at} must be an object`);
      return;
    }
    if (s.w !== undefined) {
      for (const f of Object.keys(s)) if (!WORK_SOURCE_FIELDS.has(f)) err('source-shape', `${at} (${s.w}) cannot have "${f}"; the work title comes from works.json`);
      const work = repo.works[s.w];
      if (!work) err('source-work', `${at} cites unknown work "${s.w}"`);
      if (!nonEmpty(s.url)) err('source-shape', `${at} (${s.w}) needs url`);
      if (work && nonEmpty(work.url) && nonEmpty(s.url)) {
        const base = decodedUrl(work.url);
        const cited = decodedUrl(s.url);
        if (new URL(base).host === 'zh.wikisource.org' && cited.includes('zh.wikisource.org/wiki/') && !cited.startsWith(`${base}/`) && cited !== base) {
          err('source-work-url', `${at} url ${s.url} is not a page of ${s.w} (${work.url})`);
        }
      }
      if (nonEmpty(s.url)) checkable = true;
    } else {
      for (const f of Object.keys(s)) if (!OTHER_SOURCE_FIELDS.has(f)) err('source-shape', `${at} cannot have "${f}"`);
      if (!SOURCE_KINDS.has(s.kind)) err('source-shape', `${at} kind must be one of ${[...SOURCE_KINDS].join(', ')}`);
      if (!nonEmpty(s.title)) err('source-shape', `${at} needs title`);
      if (s.kind !== 'textbook' && !nonEmpty(s.url)) err('source-shape', `${at} (${s.kind}) needs url`);
      if (CHECKABLE_KINDS.has(s.kind) && nonEmpty(s.url)) checkable = true;
    }
    if (!nonEmpty(s.loc)) err('source-locator', `${at} needs loc: where in the source the facts are (chapter, entry date or search terms)`);
    else if (s.loc.length > LOC_MAX) err('source-locator', `${at} loc is longer than ${LOC_MAX} characters`);
    if (!nonEmpty(s.note)) err('source-note', `${at} needs note: the facts this source supports, in your own words`);
    else if (s.note.length > NOTE_MAX) err('source-note', `${at} note is longer than ${NOTE_MAX} characters`);
    for (const f of ['loc', 'note', 'title']) {
      for (const q of nonEmpty(s[f]) ? longQuotes(s[f]) : []) {
        err('source-quote', `${at} ${f} quotes ${squash(q).length} characters ("${q.slice(0, 12)}…"); keep quotations to ${QUOTED_MAX} characters and state the fact in your own words`);
      }
    }
    if (!validDate(s.checked)) err('source-checked', `${at} needs checked: the YYYY-MM-DD date the source was last read against the card`);
    else if (monthIndex(s.checked.slice(0, 7)) > monthIndex(opts.today)) err('source-checked', `${at} checked ${s.checked} is later than ${opts.today}`);
    if (s.url !== undefined) {
      let ok = false;
      try {
        ok = /^https?:$/.test(new URL(s.url).protocol);
      } catch (e) {
        if (!(e instanceof TypeError)) throw e;
      }
      if (!ok) err('source-url', `${at} url ${JSON.stringify(s.url)} is not an http(s) URL`);
    }
  });
  if (!checkable) err('source-weak', 'needs at least one work, official, media or primary source with a url');
}

function checkModuleExtensions(card, opts, err, warn) {
  if (card.poem !== undefined) {
    const p = card.poem;
    if (!isObj(p) || !['title', 'author', 'dynasty', 'text'].every((k) => nonEmpty(p[k])) || Object.keys(p).length !== 4) {
      err('poem-shape', 'poem needs exactly title, author, dynasty and text');
    }
  }
  if (card.term !== undefined) {
    const t = card.term;
    const idx = isObj(t) ? SOLAR_TERMS.indexOf(t.name) : -1;
    if (idx < 0 || t.index !== idx + 1 || t.longitudeDeg !== (315 + 15 * idx) % 360 || Object.keys(t).length !== 3) {
      err('term-mismatch', `term ${JSON.stringify(t)} does not match the 24 solar terms (立春 = 1 at 315°)`);
    }
  }
  if (card.module === 'policy' || card.asOf !== undefined) {
    if (typeof card.asOf !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(card.asOf)) {
      err('policy-asof', 'policy cards need asOf "YYYY-MM"');
    } else if (monthIndex(card.asOf) > monthIndex(opts.today)) {
      err('policy-asof', `asOf ${card.asOf} is later than ${opts.today}`);
    } else if (monthIndex(opts.today) - monthIndex(card.asOf) > STALE_MONTHS) {
      warn('policy-stale', `asOf ${card.asOf} is more than ${STALE_MONTHS} months old; re-check the facts and bump it`);
    }
  }
  if (card.module === 'policy') {
    if (!/(19|20)\d{2}/.test(`${card.stem}${card.explanation}`)) {
      err('policy-date', 'policy stem or explanation must give the year the policy or project dates from');
    }
    for (const [i, s] of (Array.isArray(card.sources) ? card.sources : []).entries()) {
      if (isObj(s) && (s.kind === 'official' || s.kind === 'media') && !/(19|20)\d{2}/.test(s.title || '')) {
        err('policy-date', `sources[${i}] title must carry its publication date`);
      }
    }
  }
}

function auditCard(card, module, repo, opts, err, warn) {
  for (const f of Object.keys(card)) if (!CARD_FIELDS.has(f)) err('field-unknown', f);
  if (card.module !== module) err('module-mismatch', `module ${JSON.stringify(card.module)} in ${module}.json`);
  if (!TYPES.includes(card.type)) {
    err('type-invalid', `type ${JSON.stringify(card.type)}`);
    return;
  }
  for (const f of ['stem', 'explanation', 'trap', 'examPoint']) if (!nonEmpty(card[f])) err('field-missing', f);
  if (nonEmpty(card.examPoint) && card.examPoint.split('/').filter(Boolean).length < 2) err('field-missing', 'examPoint needs at least two levels "a/b"');
  if (![1, 2, 3].includes(card.difficulty)) err('field-missing', 'difficulty must be 1, 2 or 3');
  if (card.verified !== true) err('unverified', 'only checked cards are playable; list unverified ones in data/study/candidates.md');
  if (card.verifyNote !== undefined && !nonEmpty(card.verifyNote)) err('field-missing', 'verifyNote must be text when present');
  checkOptionsAndAnswer(card, err);
  checkLeaks(card, err);
  checkMap(card, repo, err);
  checkOptionRefs(card, repo, err);
  checkModuleExtensions(card, opts, err, warn);
  checkSources(card, repo, opts, err);
}

/**
 * Audits study cards. `files` maps module name → parsed JSON (or a parse error message string).
 * Returns { errors, warnings, cards } where errors/warnings are { file, id, code, msg }.
 */
function auditStudy(files, repo, { today = currentMonth() } = {}) {
  const errors = [];
  const warnings = [];
  const cards = [];
  const ids = new Map();
  const stems = new Map();
  for (const module of Object.keys(MODULES)) {
    const file = `${module}.json`;
    const data = files[module];
    if (!Array.isArray(data)) {
      errors.push({ file, id: null, code: 'json', msg: typeof data === 'string' ? data : 'must be a JSON array of cards' });
      continue;
    }
    for (const card of data) {
      const id = isObj(card) && typeof card.id === 'string' ? card.id : null;
      const err = (code, msg) => errors.push({ file, id, code, msg });
      const warn = (code, msg) => warnings.push({ file, id, code, msg });
      if (!isObj(card)) {
        err('json', 'each card must be an object');
        continue;
      }
      if (!id || !new RegExp(`^${MODULES[module]}-\\d{3}$`).test(id)) err('id-format', `id ${JSON.stringify(card.id)} must look like ${MODULES[module]}-001`);
      if (id && ids.has(id)) err('id-duplicate', `id ${id} is already used in ${ids.get(id)}`);
      else if (id) ids.set(id, file);
      if (nonEmpty(card.stem)) {
        const s = squash(card.stem);
        if (stems.has(s)) err('stem-duplicate', `same stem as ${stems.get(s)}`);
        else stems.set(s, id);
      }
      auditCard(card, module, repo, { today }, err, warn);
      cards.push(card);
    }
  }
  return { errors, warnings, cards };
}

function readStudyDir(dir) {
  const files = {};
  for (const module of Object.keys(MODULES)) {
    const p = path.join(dir, `${module}.json`);
    try {
      files[module] = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
      files[module] = `${path.relative(ROOT, p)}: ${e.message}`;
    }
  }
  return files;
}

// ---- report ----------------------------------------------------------------------------------
function summarize(cards) {
  const lines = [];
  for (const module of Object.keys(MODULES)) {
    const list = cards.filter((c) => c.module === module);
    const types = TYPES.map((t) => `${t} ${list.filter((c) => c.type === t).length}`).join(' · ');
    const diff = [1, 2, 3].map((d) => `d${d} ${list.filter((c) => c.difficulty === d).length}`).join(' ');
    const mapped = list.filter((c) => c.map !== undefined).length;
    const keys = ['A', 'B', 'C', 'D'].map((k) => `${k}${list.filter((c) => c.type === 'choice' && c.answer === k).length}`).join(' ');
    lines.push(`  ${module.padEnd(8)} ${String(list.length).padStart(3)} cards | ${types} | ${diff} | choice keys ${keys} | map ${mapped}`);
  }
  return lines;
}

function examPointTable(cards) {
  const lines = [];
  for (const module of Object.keys(MODULES)) {
    const counts = new Map();
    for (const c of cards.filter((x) => x.module === module)) {
      const k = String(c.examPoint).split('/').slice(0, 2).join('/');
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    lines.push(`  ${module}: ${[...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')}`);
  }
  return lines;
}

// ---- online existence check --------------------------------------------------------------
// Shows that cited pages still answer. It does not read them, so it cannot tell whether a page
// supports the card: that takes a person reading the page against the card's statements.
async function urlStatus(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; study-source-check)', 'Accept-Language': 'zh-CN,zh;q=0.9' },
  });
  await res.body?.cancel();
  return res.status;
}

async function checkOnline(cards, ids) {
  const unknown = ids.filter((id) => !cards.some((c) => c.id === id));
  if (unknown.length) {
    console.error(`✗ --online: no card with id ${unknown.join(', ')}`);
    return 1;
  }
  const byUrl = new Map();
  for (const c of cards) {
    if (ids.length && !ids.includes(c.id)) continue;
    for (const s of Array.isArray(c.sources) ? c.sources : []) {
      if (!isObj(s) || !nonEmpty(s.url)) continue;
      if (!byUrl.has(s.url)) byUrl.set(s.url, []);
      byUrl.get(s.url).push(c.id);
    }
  }
  const urls = [...byUrl.keys()];
  if (!urls.length) {
    console.error('✗ --online: the selected cards cite no URLs');
    return 1;
  }
  const results = new Map();
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < urls.length) {
        const u = urls[next++];
        try {
          results.set(u, await urlStatus(u));
        } catch (e) {
          results.set(u, e.message);
        }
      }
    })
  );
  let failed = 0;
  for (const u of urls) {
    const st = results.get(u);
    const ok = typeof st === 'number' && st >= 200 && st < 400;
    if (!ok) failed++;
    console.log(`${ok ? '✓' : '✗'} ${st} ${u} (${byUrl.get(u).join(', ')})`);
  }
  console.log(`${urls.length - failed}/${urls.length} cited URLs respond. Existence only: this does not check that a page supports the card.`);
  return failed;
}

// ---- CLI -------------------------------------------------------------------------------------
async function main(argv) {
  const value = (name) => {
    const i = argv.findIndex((a) => a === name || a.startsWith(`${name}=`));
    if (i < 0) return undefined;
    return argv[i].includes('=') ? argv[i].slice(name.length + 1) : argv[i + 1];
  };
  const dir = path.resolve(value('--dir') || path.join(ROOT, 'data/study'));
  const today = value('--today') || currentMonth();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(today)) throw new Error(`--today must be YYYY-MM, got ${today}`);
  const files = readStudyDir(dir);
  if (argv.includes('--online')) {
    const ids = argv.slice(argv.indexOf('--online') + 1).filter((a) => !a.startsWith('--'));
    const cards = Object.values(files).filter(Array.isArray).flat();
    return (await checkOnline(cards, ids)) ? 1 : 0;
  }
  const repo = loadRepoData(ROOT);
  const { errors, warnings, cards } = auditStudy(files, repo, { today });
  console.log(`Study cards (${path.relative(ROOT, dir).startsWith('..') ? dir : path.relative(ROOT, dir)})`);
  for (const line of summarize(cards)) console.log(line);
  if (argv.includes('--report')) {
    console.log('Exam points');
    for (const line of examPointTable(cards)) console.log(line);
  }
  const fmt = (x) => `${x.file}${x.id ? ` ${x.id}` : ''} [${x.code}] ${x.msg}`;
  for (const w of warnings) console.log(`  ⚠ ${fmt(w)}`);
  for (const e of errors) console.error(`✗ ${fmt(e)}`);
  if (errors.length) {
    console.error(`✗ ${errors.length} error(s)`);
    return 1;
  }
  const sources = cards.reduce((n, c) => n + (Array.isArray(c.sources) ? c.sources.length : 0), 0);
  console.log(`✓ Study cards OK (${cards.length} cards, ${sources} sources with locator, note and check date)`);
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    }
  );
}

module.exports = { auditStudy, loadRepoData, readStudyDir, greatCircleKm, MODULES };
