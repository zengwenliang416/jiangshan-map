#!/usr/bin/env node
// Zero-dependency checks for scripts/audit_study.js: node scripts/tests/audit_study.test.js
// The committed cards must pass; every rule must reject a card broken in exactly that way.
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { auditStudy, loadRepoData, readStudyDir, greatCircleKm } = require('../audit_study');

const ROOT = path.join(__dirname, '..', '..');
const STUDY = path.join(ROOT, 'data/study');
const AUDIT = path.join(ROOT, 'scripts/audit_study.js');
const TODAY = '2026-12';
const repo = loadRepoData(ROOT);
const base = readStudyDir(STUDY);
const clone = (v) => JSON.parse(JSON.stringify(v));

function run(files, today = TODAY) {
  return auditStudy(files, repo, { today });
}

// Applies `mutate(files)` to a copy of the committed data and audits it.
function mutated(mutate, today) {
  const files = clone(base);
  mutate(files);
  return run(files, today);
}

const card = (files, id) => {
  for (const list of Object.values(files)) {
    const hit = Array.isArray(list) && list.find((c) => c.id === id);
    if (hit) return hit;
  }
  throw new Error(`no card ${id}`);
};
const highlight = (c, kind, ref) => c.map.highlight.find((h) => h.kind === kind && (ref === undefined || h.ref === ref));

function expectCode(name, code, mutate, { id, today, warning = false } = {}) {
  const { errors, warnings } = mutated(mutate, today);
  const pool = warning ? warnings : errors;
  const hit = pool.find((e) => e.code === code && (id === undefined || e.id === id));
  assert(hit, `${name}: expected ${warning ? 'warning' : 'error'} [${code}]${id ? ` on ${id}` : ''}, got ${JSON.stringify(pool.map((e) => `${e.id} ${e.code}`))}`);
  if (!warning) {
    const unrelated = errors.filter((e) => e.code !== code);
    assert.deepStrictEqual(unrelated, [], `${name}: unexpected extra errors`);
  }
  return hit;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
}

// ---- the committed data ----------------------------------------------------------------------
test('committed cards pass', () => {
  for (const [k, v] of Object.entries(base)) assert(Array.isArray(v), `${k}.json did not parse: ${v}`);
  const { errors, cards } = run(base);
  assert.deepStrictEqual(errors, [], `committed data has errors:\n${errors.map((e) => `${e.id} [${e.code}] ${e.msg}`).join('\n')}`);
  for (const module of ['geo', 'history', 'poetry', 'policy']) {
    assert.strictEqual(cards.filter((c) => c.module === module).length, 40, `${module} must keep 40 cards`);
  }
});

// ---- ids and shapes --------------------------------------------------------------------------
test('duplicate id', () =>
  expectCode('duplicate id', 'id-duplicate', (f) => {
    card(f, 'geo-002').id = 'geo-001';
  }));
test('id prefix must match the module', () =>
  expectCode('id prefix', 'id-format', (f) => {
    card(f, 'hist-001').id = 'geo-901';
  }));
test('module must match the file', () =>
  expectCode('module', 'module-mismatch', (f) => {
    card(f, 'poe-001').module = 'history';
  }));
test('same stem twice', () =>
  expectCode('stem', 'stem-duplicate', (f) => {
    card(f, 'geo-006').stem = card(f, 'geo-002').stem;
  }));
test('choice answer must be an option key', () =>
  expectCode('choice', 'choice-answer', (f) => {
    card(f, 'geo-002').answer = 'E';
  }));
test('order answer must be a permutation', () =>
  expectCode('order', 'order-answer', (f) => {
    card(f, 'hist-001').answer = ['B', 'D', 'A', 'A'];
  }));
test('match answer must be a bijection', () =>
  expectCode('match', 'match-answer', (f) => {
    card(f, 'geo-003').answer.L2 = 'R3';
  }));
test('locate answer needs radiusKm', () =>
  expectCode('locate', 'locate-answer', (f) => {
    delete card(f, 'geo-010').answer.radiusKm;
  }));
test('solar term index and longitude must agree', () =>
  expectCode('term', 'term-mismatch', (f) => {
    card(f, 'poe-001').term.longitudeDeg = 0;
  }));
test('unverified cards are not playable', () =>
  expectCode('verified', 'unverified', (f) => {
    card(f, 'geo-005').verified = false;
    card(f, 'geo-005').verifyNote = '未核实';
  }));

// ---- map references and coordinates ----------------------------------------------------------
test('unknown milestone', () =>
  expectCode('milestone', 'ref-unresolved', (f) => {
    highlight(card(f, 'hist-004'), 'milestone', 'xihan:-202').ref = 'xihan:-203';
  }));
test('order option ref must resolve even without a map', () =>
  expectCode('option ref', 'ref-unresolved', (f) => {
    card(f, 'pol-007').options[1].ref.ref = 'prc:2099';
  }));
test('new layer kinds are rejected until the audit resolves them', () =>
  expectCode('kind', 'ref-unresolved', (f) => {
    card(f, 'geo-005').map.highlight.push({ kind: 'study-geo', ref: 'layer:feature' });
  }));
test('hydro label must exist in the card year', () =>
  expectCode('label year', 'ref-expired', (f) => {
    highlight(card(f, 'geo-002'), 'label', '黄河').ref = '黄河（夺淮故道）';
  }));
test('settlement keys shared by two points are refused', () =>
  expectCode('settlement', 'ref-ambiguous', (f) => {
    card(f, 'pol-004').map.highlight.push({ kind: 'settlement', ref: 'qing:太平府', label: '今马鞍山' });
  }));
test('journey stop index must exist', () =>
  expectCode('stops', 'ref-stops', (f) => {
    highlight(card(f, 'hist-013'), 'journey', 'zhangqian').stops = [4, 5, 6, 99];
  }));
test('points must lie inside the map projection', () =>
  expectCode('point range', 'coord-range', (f) => {
    highlight(card(f, 'pol-002'), 'point').coord = [106.85, -6.2];
  }));
test('locate answers must lie inside the map projection', () =>
  expectCode('locate range', 'coord-range', (f) => {
    const c = card(f, 'geo-010');
    c.answer.coord = [106.85, -6.2];
    c.map.highlight = c.map.highlight.filter((h) => h.role !== 'answer');
  }));
test('locate answer highlight must sit on the answer', () =>
  expectCode('locate mismatch', 'locate-mismatch', (f) => {
    highlight(card(f, 'geo-010'), 'point').coord = [90, 30];
  }));
test('a full-score radius too small to aim at is refused', () =>
  expectCode('radius', 'locate-radius', (f) => {
    card(f, 'geo-010').answer.radiusKm = 10;
  }));

// ---- locate: nothing but the answer may stand inside the full-score radius -------------------
// Turns a card back into a locate question, as it stood before it was rewritten.
function asLocate(c, answer, map) {
  c.type = 'locate';
  delete c.options;
  c.answer = clone(answer);
  c.map = clone(map);
}
function expectCrowded(name, mutate, needle) {
  const { errors } = mutated(mutate);
  assert(errors.length, `${name}: expected [locate-crowded], got no errors`);
  assert.deepStrictEqual(errors.filter((e) => e.code !== 'locate-crowded'), [], `${name}: unexpected extra errors`);
  assert(errors.some((e) => e.msg.includes(needle)), `${name}: no locate-crowded error mentions ${needle}: ${JSON.stringify(errors.map((e) => e.msg))}`);
}
const GEO008_OLD = {
  answer: { coord: [93.864, 40.354], label: '玉门关遗址（小方盘城）', modern: '甘肃敦煌市西北', radiusKm: 80 },
  map: { year: 742, highlight: [{ kind: 'pass', ref: 'yumenguan', role: 'answer' }, { kind: 'pass', ref: 'yangguan', role: 'context', label: '阳关（西域南道门户）' }] },
};
const HIST009_OLD = {
  answer: { coord: [116.35, 39.88], label: '范阳', modern: '今北京一带', radiusKm: 80 },
  map: { year: 755, highlight: [{ kind: 'story', ref: 'anshi', stops: [0], role: 'answer', label: '范阳（幽州）' }] },
};
const POE028_OLD = {
  answer: { coord: [118.35, 31.46], label: '天门山', modern: '安徽长江两岸（唐当涂县西）', radiusKm: 80 },
  map: { year: 741, highlight: [{ kind: 'gazetteer', ref: '天门山', role: 'answer' }, { kind: 'journey', ref: 'libai', stops: [11], role: 'context', label: '当涂：李白终老（762年）' }] },
};
test('a context marker inside the full-score radius is refused (old geo-008: 阳关 50 km from 玉门关)', () =>
  expectCrowded('context', (f) => asLocate(card(f, 'geo-008'), GEO008_OLD.answer, GEO008_OLD.map), 'pass "yangguan"'));
test('a marker without a role is refused too (范阳县/涿州 inside a 范阳郡 circle)', () =>
  expectCrowded('no role', (f) => {
    asLocate(card(f, 'hist-009'), HIST009_OLD.answer, HIST009_OLD.map);
    card(f, 'hist-009').map.highlight.push({ kind: 'point', coord: [115.974, 39.486], label: '涿州（唐范阳县）' });
  }, 'point "涿州（唐范阳县）"'));
test('a journey stop from another life event is refused (old poe-028: 李白终老当涂)', () =>
  expectCrowded('journey', (f) => asLocate(card(f, 'poe-028'), POE028_OLD.answer, POE028_OLD.map), 'journey "libai"'));
for (const role of ['context', 'distractor', undefined]) {
  test(`role ${role || 'omitted'}: any point marker inside the radius is refused`, () =>
    expectCrowded(role || 'omitted', (f) => {
      card(f, 'geo-010').map.highlight.push({ kind: 'point', coord: [89.271, 42.79], label: '洼地北缘', ...(role ? { role } : {}) });
    }, 'point "洼地北缘"'));
}
test('a modern city inside the radius is refused (灵渠 and 今桂林, 54 km)', () =>
  expectCrowded('今桂林', (f) => {
    const c = card(f, 'geo-032');
    c.answer.radiusKm = 80;
    c.map.highlight.push({ kind: 'settlement', ref: 'prc:桂林', role: 'context', label: '今桂林' });
  }, 'settlement "prc:桂林"'));
test('a city of the map year inside the radius is refused even when the card does not draw it', () =>
  expectCrowded('base map', (f) => {
    card(f, 'geo-032').answer.radiusKm = 80;
  }, 'base-map settlement qin:桂林'));
const HIST011_OLD = {
  answer: { coord: [113.06, 22.19], label: '崖山', modern: '今广东江门新会崖门一带', radiusKm: 80 },
  map: { year: 1279, highlight: [{ kind: 'gazetteer', ref: '崖山', role: 'answer' }] },
};
test('a same-name city at another coordinate is not the answer (two 崖山 points, 29 km apart)', () =>
  expectCrowded('same name', (f) => asLocate(card(f, 'hist-011'), HIST011_OLD.answer, HIST011_OLD.map), 'base-map settlement nansong:崖山'));
test('a same-name gazetteer answer does not cover the city 0.5 km away (潮州)', () =>
  expectCrowded('gazetteer name', (f) => {
    asLocate(card(f, 'poe-006'), { coord: [116.62, 23.66], label: '潮州', radiusKm: 80 },
      { year: 819, highlight: [{ kind: 'gazetteer', ref: '潮州', role: 'answer' }] });
  }, 'base-map settlement tang:潮州'));
test('answer.label naming the city exempts nothing (灵渠 labelled 桂林)', () =>
  expectCrowded('label', (f) => {
    const c = card(f, 'geo-032');
    c.answer.radiusKm = 80;
    c.answer.label = '桂林';
  }, 'base-map settlement qin:桂林'));
test('the same coordinate means exactly the same: a point 80 m from 乌垒城 is another place', () =>
  expectCrowded('coordinate', (f) => {
    const c = card(f, 'hist-003');
    c.map.highlight = c.map.highlight.filter((h) => h.role !== 'answer');
    c.map.highlight.push({ kind: 'point', coord: [84.252, 41.781], label: '乌垒城', role: 'answer' });
  }, 'base-map settlement xihan:乌垒城'));

// Wrong answers found by review that are on no map layer, so no gate can see them. A card that asks
// for one of these targets must not give them full marks; asking a choice question is the way out.
const REVIEWED_WRONG_POINTS = [
  { id: 'poe-006', coord: [117.1749, 23.70535], what: '诏安县治（福建，复旦 CHGIS hvd_40342），56 km from tang:潮州' },
  { id: 'geo-012', coord: [86.934167, 27.9625], what: '洛子峰峰顶（尼泊尔旅游局），3 km from 珠峰' },
];
const wrongPointsScoring = (files) =>
  REVIEWED_WRONG_POINTS.filter(({ id, coord }) => {
    const c = card(files, id);
    return c.type === 'locate' && greatCircleKm(coord, c.answer.coord) <= c.answer.radiusKm;
  }).map((w) => w.id);
test('reviewed wrong points do not score on the committed cards (诏安 for 潮州, 洛子峰 for 珠峰)', () =>
  assert.deepStrictEqual(wrongPointsScoring(base), []));
test('the old locate versions of poe-006 and geo-012 gave those wrong points full marks', () => {
  const f = clone(base);
  asLocate(card(f, 'poe-006'), { coord: [116.623, 23.657], label: '潮州', radiusKm: 80 },
    { year: 819, highlight: [{ kind: 'settlement', ref: 'tang:潮州', role: 'answer' }] });
  asLocate(card(f, 'geo-012'), { coord: [86.925, 27.988], label: '珠穆朗玛峰', radiusKm: 80 },
    { highlight: [{ kind: 'point', coord: [86.925, 27.988], label: '珠穆朗玛峰', role: 'answer' }] });
  assert.deepStrictEqual(wrongPointsScoring(f), ['poe-006', 'geo-012']);
});

// ---- time: what the map shows must exist in the map year, or say when it is from -------------
test('a settlement drawn before it existed is refused', () =>
  expectCode('anachronism', 'ref-anachronism', (f) => {
    card(f, 'hist-029').map.highlight.push({ kind: 'settlement', ref: 'qing:台湾府', role: 'context', label: '台湾府' });
  }));
test('an event from another year needs a label that says when', () =>
  expectCode('cross-time event', 'ref-cross-time', (f) => {
    card(f, 'hist-025').map.highlight.push({ kind: 'event', ref: 'ming:1411', role: 'context', label: '占城' });
  }));
test('a settlement from another period needs a label that says so', () =>
  expectCode('cross-time settlement', 'ref-cross-time', (f) => {
    delete highlight(card(f, 'geo-036'), 'settlement', 'sanguo:建业').label;
  }));
test('a settlement label must give years inside its own period (建业 is 220–280, not 317)', () =>
  expectCode('settlement period', 'ref-cross-time', (f) => {
    highlight(card(f, 'geo-036'), 'settlement', 'sanguo:建业').label = '建业（317年）';
  }));
test('a number that is not a year does not count (1080米)', () =>
  expectCode('not a year', 'ref-cross-time', (f) => {
    highlight(card(f, 'poe-029'), 'journey', 'sushi').label = '黄州：苏轼贬居（1080米）';
  }));
test('the group name alone does not name the stops drawn (河西 stops, 漠北 is 前119)', () =>
  expectCode('group name', 'ref-cross-time', (f) => {
    highlight(card(f, 'hist-014'), 'journey', 'huoqubing').label = '霍去病河西漠北（前121年）';
  }));
test('a label must name the place of the record it is bound to', () =>
  expectCode('wrong place', 'ref-cross-time', (f) => {
    highlight(card(f, 'hist-004'), 'milestone', 'nansong:1138').label = '开封（1138年）';
  }));
test('a label must give the year of the record it is bound to', () =>
  expectCode('wrong year', 'ref-cross-time', (f) => {
    highlight(card(f, 'hist-004'), 'milestone', 'nansong:1138').label = '临安（1127年）';
  }));
test('an order option must point at a record of its own date', () =>
  expectCode('order year', 'order-year', (f) => {
    card(f, 'hist-020').options[1].ref = { kind: 'story', ref: 'jingkang', stops: [2] };
  }));

// ---- no answer before answering --------------------------------------------------------------
test('answer highlight shown before answering', () =>
  expectCode('leak answer', 'leak-before-answer', (f) => {
    highlight(card(f, 'geo-005'), 'lake', 'Poyang Hu').when = 'before';
  }));
test('the answer ref repeated as a before-context', () =>
  expectCode('leak duplicate', 'leak-before-answer', (f) => {
    card(f, 'hist-002').map.highlight.push({ kind: 'gazetteer', ref: '澶渊', when: 'before' });
  }));
test('locate: anything drawn next to the answer before placing', () =>
  expectCode('leak near', 'leak-near-answer', (f) => {
    card(f, 'geo-010').map.highlight.push({ kind: 'point', coord: [89.271, 42.79], label: '洼地北缘', when: 'before' });
  }));
test('locate: a before-label naming the answer', () =>
  expectCode('leak label', 'leak-label', (f) => {
    highlight(card(f, 'geo-010'), 'label', '天山').label = '艾丁湖洼地以北的天山';
  }));
test('order options must not print their own date', () =>
  expectCode('leak sortLabel', 'leak-sortlabel', (f) => {
    card(f, 'hist-001').options[0].text = '前307年 赵武灵王推行“胡服骑射”';
  }));

// ---- sources: url, locator, original statement, check date -----------------------------------
test('work id must be registered', () =>
  expectCode('work', 'source-work', (f) => {
    card(f, 'hist-002').sources[0].w = 'songshi_typo';
  }));
test('a work url must point into that work', () =>
  expectCode('work url', 'source-work-url', (f) => {
    card(f, 'hist-002').sources[0].url = 'https://zh.wikisource.org/wiki/遼史/卷014';
  }));
test('every source needs a locator', () =>
  expectCode('loc', 'source-locator', (f) => {
    delete card(f, 'geo-006').sources[0].loc;
  }));
test('textbook sources need a locator too', () =>
  expectCode('textbook', 'source-locator', (f) => {
    card(f, 'geo-006').sources.push({ kind: 'textbook', title: '人民教育出版社《地理》八年级上册', note: '黄河流经省区', checked: '2026-12-10' });
  }));
test('every source needs an original statement of what it supports', () =>
  expectCode('note', 'source-note', (f) => {
    delete card(f, 'geo-006').sources[0].note;
  }));
test('notes stay short', () =>
  expectCode('note length', 'source-note', (f) => {
    card(f, 'geo-006').sources[0].note = '黄'.repeat(81);
  }));
test('sources cannot carry long quotations', () =>
  expectCode('quote', 'source-quote', (f) => {
    card(f, 'geo-006').sources[0].note = '原文写道“流经青海、四川、甘肃、宁夏、内蒙古、山西”';
  }));
test('every source needs the date it was checked', () =>
  expectCode('checked', 'source-checked', (f) => {
    delete card(f, 'geo-006').sources[0].checked;
  }));
test('check dates must be real dates', () =>
  expectCode('checked date', 'source-checked', (f) => {
    card(f, 'geo-006').sources[0].checked = '2026-02-30';
  }));
test('check dates cannot be in the future', () =>
  expectCode('checked future', 'source-checked', (f) => {
    card(f, 'geo-006').sources[0].checked = '2027-01-05';
  }));
test('encyclopedia-only cards are refused', () =>
  expectCode('weak', 'source-weak', (f) => {
    const c = card(f, 'pol-002');
    c.sources = c.sources.filter((s) => s.kind === 'encyclopedia');
  }));

// ---- policy dates ----------------------------------------------------------------------------
test('policy cards need asOf', () =>
  expectCode('asOf', 'policy-asof', (f) => {
    delete card(f, 'pol-001').asOf;
  }));
test('asOf cannot be in the future', () =>
  expectCode('asOf future', 'policy-asof', (f) => {
    card(f, 'pol-001').asOf = '2027-01';
  }));
test('policy stem or explanation must carry a year', () =>
  expectCode('policy year', 'policy-date', (f) => {
    const c = card(f, 'pol-008');
    c.stem = '黄河流域生态保护和高质量发展座谈会强调，要（ ），让黄河成为造福人民的幸福河。';
    c.explanation = '黄河：座谈会强调“共同抓好大保护，协同推进大治理”。长江：座谈会提出“共抓大保护、不搞大开发”。';
  }));
test('official policy sources carry their date', () =>
  expectCode('source date', 'policy-date', (f) => {
    card(f, 'pol-002').sources[0].title = '中国政府网《习近平同老挝人民革命党中央总书记、国家主席通伦共同出席中老铁路通车仪式》';
  }));
test('policy cards older than 12 months warn', () =>
  expectCode('stale', 'policy-stale', () => {}, { today: '2028-01', warning: true }));

// ---- CLI -------------------------------------------------------------------------------------
test('CLI exits 1 on a broken directory and 0 on the committed one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-audit-'));
  try {
    for (const m of ['geo', 'history', 'poetry', 'policy']) fs.writeFileSync(path.join(dir, `${m}.json`), JSON.stringify(base[m]));
    const ok = spawnSync(process.execPath, [AUDIT, '--dir', dir, `--today=${TODAY}`], { encoding: 'utf8' });
    assert.strictEqual(ok.status, 0, ok.stderr);
    const broken = clone(base.geo);
    broken[1].answer = 'Z';
    fs.writeFileSync(path.join(dir, 'geo.json'), JSON.stringify(broken));
    const bad = spawnSync(process.execPath, [AUDIT, '--dir', dir, `--today=${TODAY}`], { encoding: 'utf8' });
    assert.strictEqual(bad.status, 1);
    assert(/choice-answer/.test(bad.stderr), bad.stderr);
    fs.writeFileSync(path.join(dir, 'policy.json'), '[{');
    const json = spawnSync(process.execPath, [AUDIT, '--dir', dir, `--today=${TODAY}`], { encoding: 'utf8' });
    assert.strictEqual(json.status, 1);
    assert(/\[json\]/.test(json.stderr), json.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--online with an unknown card id fails instead of reporting 0/0', () => {
  const r = spawnSync(process.execPath, [AUDIT, '--online', 'zzz-999'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert(/no card with id zzz-999/.test(r.stderr), r.stderr);
});

console.log(`✓ audit_study: ${passed} checks passed`);
