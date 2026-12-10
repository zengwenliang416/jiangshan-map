'use strict';
// Study mode (考公模式): engine, bank bundle, map reference resolution and the bank's grading semantics.
// Run: node --test scripts/tests/study_mode.test.js

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..', '..');
const engine = require('../../js/study-mode/study_engine.js');
const { buildBundle, BUNDLE_REL } = require('../build_study_bundle.js');

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
  };
}

function seededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const FIXTURE_CARDS = [
  {
    id: 'geo-901',
    module: 'geo',
    type: 'locate',
    stem: '测试：请标出测试点。',
    answer: { coord: [116.4, 39.9], label: '测试答案地', modern: '测试今地', radiusKm: 50 },
    explanation: '测试解析文字甲',
    trap: '测试易错文字甲',
    examPoint: '测试/定位',
    difficulty: 1,
    map: {
      year: 1800,
      highlight: [
        { kind: 'label', ref: '黄河', when: 'before' },
        { kind: 'point', coord: [117.2, 39.1], label: '测试干扰点', role: 'distractor' },
        { kind: 'point', coord: [116.5, 39.95], label: '测试答案标注', role: 'answer' },
      ],
    },
    sources: [{ w: 'zztj', loc: '测试卷' }],
    verified: true,
  },
  {
    id: 'hist-901',
    module: 'history',
    type: 'choice',
    stem: '测试：下列哪项正确？',
    options: [
      { key: 'A', text: '测试选项一' },
      { key: 'B', text: '测试选项二' },
    ],
    answer: 'B',
    explanation: '测试解析文字乙',
    trap: '测试易错文字乙',
    examPoint: '测试/单选',
    difficulty: 1,
    map: {
      year: 755,
      highlight: [
        { kind: 'milestone', ref: 'tang:755', role: 'answer' },
        { kind: 'milestone', ref: 'xihan:-202', role: 'context', label: '测试对照都城' },
      ],
    },
    sources: [{ kind: 'official', title: '测试官方来源标题', url: 'https://example.org/a' }],
    verified: true,
  },
  {
    id: 'hist-902',
    module: 'history',
    type: 'order',
    stem: '测试：排序。',
    options: [
      { key: 'A', text: '测试事件甲', sortLabel: '前260年', ref: { kind: 'milestone', ref: 'zhanguo:-260' } },
      { key: 'B', text: '测试事件乙', sortLabel: '前403年', ref: { kind: 'milestone', ref: 'zhanguo:-403' } },
    ],
    answer: ['B', 'A'],
    explanation: '测试解析文字丙',
    trap: '测试易错文字丙',
    examPoint: '测试/排序',
    difficulty: 1,
    sources: [{ w: 'shiji', loc: '测试卷' }],
    verified: true,
  },
  {
    id: 'hist-903',
    module: 'history',
    type: 'choice',
    stem: '测试：未核实的题。',
    options: [
      { key: 'A', text: '甲' },
      { key: 'B', text: '乙' },
    ],
    answer: 'A',
    explanation: '测试解析文字丁',
    trap: '测试易错文字丁',
    examPoint: '测试/单选',
    difficulty: 1,
    map: { highlight: [{ kind: 'milestone', ref: 'ming:1421', role: 'answer' }] },
    sources: [{ w: 'mingshi', loc: '测试卷' }],
    verified: false,
    verifyNote: '测试',
  },
  {
    id: 'poe-901',
    module: 'poetry',
    type: 'match',
    stem: '测试：配对。',
    options: {
      left: [
        { key: 'L1', text: '测试左一' },
        { key: 'L2', text: '测试左二' },
      ],
      right: [
        { key: 'R1', text: '测试右一' },
        { key: 'R2', text: '测试右二' },
      ],
    },
    answer: { L1: 'R2', L2: 'R1' },
    explanation: '测试解析文字戊',
    trap: '测试易错文字戊',
    examPoint: '测试/配对',
    difficulty: 1,
    sources: [{ w: 'quantangshi', loc: '测试卷' }],
    verified: true,
  },
  {
    id: 'pol-901',
    module: 'policy',
    type: 'card',
    stem: '测试：知识卡正面。',
    explanation: '测试知识卡背面文字',
    trap: '测试易错文字己',
    examPoint: '测试/卡片',
    difficulty: 1,
    sources: [{ kind: 'official', title: '测试政策来源', url: 'https://example.org/b' }],
    verified: true,
    asOf: '2026-12',
  },
];

// ---------------------------------------------------------------- engine

test('engine grades each card type right or wrong, five points each', () => {
  const [locate, choice, order, , match, card] = FIXTURE_CARDS;
  assert.deepStrictEqual(engine.grade(choice, { key: 'B' }), { graded: true, correct: true, points: 5 });
  assert.deepStrictEqual(engine.grade(choice, { key: 'A' }), { graded: true, correct: false, points: 0 });
  assert.strictEqual(engine.grade(order, { order: ['B', 'A'] }).correct, true);
  assert.strictEqual(engine.grade(order, { order: ['A', 'B'] }).points, 0);
  assert.deepStrictEqual(engine.grade(match, { pairs: { L1: 'R2', L2: 'R1' } }), { graded: true, correct: true, points: 5, hits: 2 });
  assert.deepStrictEqual(engine.grade(match, { pairs: { L1: 'R2', L2: 'R2' } }), { graded: true, correct: false, points: 0, hits: 1 });
  assert.deepStrictEqual(engine.grade(locate, { km: 50.4 }), { graded: true, correct: true, points: 5, km: 50 });
  assert.deepStrictEqual(engine.grade(locate, { km: 51 }), { graded: true, correct: false, points: 0, km: 51 });
  assert.deepStrictEqual(engine.grade(card, { rating: 'fuzzy' }), { graded: false, correct: false, points: 0, rating: 'fuzzy' });
  assert.throws(() => engine.grade(card, { rating: 'maybe' }), /Unknown card rating/);
  assert.throws(() => engine.grade({ id: 'x', type: 'essay' }, {}), /Unknown study card type/);
  assert.strictEqual(engine.attemptMissed({ graded: false, rating: 'know' }), false);
  assert.strictEqual(engine.attemptMissed({ graded: false, rating: 'fuzzy' }), true);
  assert.strictEqual(engine.attemptMissed({ graded: true, correct: false }), true);
});

test('buildDeck caps the count, puts priority cards first and alternates modules', () => {
  const cards = [];
  for (const m of engine.MODULE_KEYS) for (let i = 0; i < 5; i++) cards.push({ id: `${m}-${i}`, module: m });
  const deck = engine.buildDeck({ cards, count: 8, rng: seededRng(7) });
  assert.strictEqual(deck.length, 8);
  assert.strictEqual(new Set(deck.slice(0, 4).map((c) => c.module)).size, 4, 'each block of four covers all modules');
  const prio = engine.buildDeck({ cards, count: 3, priorityIds: ['policy-4', 'geo-2'], rng: seededRng(1) });
  assert.deepStrictEqual(new Set(prio.slice(0, 2).map((c) => c.id)), new Set(['policy-4', 'geo-2']));
  assert.strictEqual(engine.buildDeck({ cards, count: 99 }).length, cards.length);
});

test('progress store persists attempts, sessions, flags and the wrongbook', () => {
  let t = 1000;
  const storage = memoryStorage();
  const store = engine.createProgressStore(storage, { now: () => ++t });
  assert.strictEqual(store.loadError, null);
  const base = { sid: 's1', module: 'geo', type: 'choice', graded: true, points: 0, resp: { key: 'A' } };
  store.recordAttempt({ ...base, id: 'geo-1', correct: false });
  store.recordAttempt({ ...base, id: 'geo-2', correct: true, points: 5 });
  store.recordAttempt({ ...base, id: 'pol-1', module: 'policy', type: 'card', graded: false, correct: false, rating: 'unknown', resp: { rating: 'unknown' } });
  store.saveSession({ sid: 's1', choice: 'mixed', ids: ['geo-1', 'geo-2', 'pol-1', 'geo-3'], index: 3, activeMs: 4200 });
  assert.strictEqual(store.toggleFlag('geo-2'), true);

  const reloaded = engine.createProgressStore(memoryStorage(storage.data), { now: () => ++t });
  assert.deepStrictEqual(reloaded.wrongbook().map((e) => e.id).sort(), ['geo-1', 'pol-1']);
  assert.strictEqual(reloaded.session.index, 3);
  assert.strictEqual(reloaded.attemptsForSession('s1').length, 3);
  assert.strictEqual(reloaded.isFlagged('geo-2'), true);
  const stats = reloaded.moduleStats();
  assert.deepStrictEqual([stats.geo.answered, stats.geo.correct, stats.policy.answered], [2, 1, 0], 'cards do not count as graded');

  reloaded.recordAttempt({ ...base, sid: 's2', id: 'geo-1', correct: true, points: 5 });
  assert.ok(reloaded.wrongbook().some((e) => e.id === 'geo-1'), 'one right answer keeps the card in the book');
  reloaded.recordAttempt({ ...base, sid: 's3', id: 'geo-1', correct: true, points: 5 });
  assert.ok(!reloaded.wrongbook().some((e) => e.id === 'geo-1'), `${engine.GRADUATE_STREAK} right answers in a row graduate it`);

  reloaded.removeFromWrongbook('pol-1');
  assert.ok(!reloaded.wrongbook().some((e) => e.id === 'pol-1'), 'removed entries leave the book');
  reloaded.recordAttempt({ ...base, sid: 's4', id: 'pol-1', module: 'policy', type: 'card', graded: false, correct: false, rating: 'fuzzy', resp: { rating: 'fuzzy' } });
  assert.ok(reloaded.wrongbook().some((e) => e.id === 'pol-1'), 'a later miss brings it back');
  assert.deepStrictEqual(reloaded.sessionSummaries().map((s) => s.sid), ['s1', 's2', 's3', 's4']);
});

test('progress store keeps well-formed records and sets aside malformed ones', () => {
  const good = { sid: 's1', id: 'hist-1', module: 'history', type: 'order', graded: true, correct: false, points: 0, resp: { order: ['B', 'A'] }, at: 5 };
  const raw = JSON.stringify({
    v: 1,
    attempts: [
      good,
      { ...good, id: 'hist-2', resp: null },
      { ...good, id: 'hist-3', type: 'essay' },
      { ...good, id: 'hist-4', resp: { order: 'B,A' } },
      { ...good, id: 'hist-5', type: 'card', resp: { rating: 'maybe' } },
    ],
    removed: { 'hist-9': 'yesterday' },
    flags: {},
    session: { sid: 's1', ids: 'hist-1' },
  });
  const storage = memoryStorage({ [engine.STORAGE_KEY]: raw });
  const store = engine.createProgressStore(storage);
  assert.strictEqual(store.loadError, 'partial');
  assert.strictEqual(store.droppedRecords, 6);
  assert.deepStrictEqual(store.wrongbook().map((e) => e.id), ['hist-1']);
  assert.strictEqual(store.session, null);
  assert.strictEqual(storage.data[`${engine.STORAGE_KEY}.unreadable`], raw);
});

test('the wrongbook reports the type the card had when it was answered', () => {
  let t = 0;
  const store = engine.createProgressStore(memoryStorage(), { now: () => ++t });
  store.recordAttempt({ sid: 's', id: 'hist-9', module: 'history', type: 'locate', graded: true, correct: false, points: 0, resp: { km: 300 } });
  store.recordAttempt({ sid: 't', id: 'hist-9', module: 'history', type: 'choice', graded: true, correct: false, points: 0, resp: { key: 'A' } });
  assert.strictEqual(store.wrongbook()[0].type, 'choice');
});

test('progress store reports unreadable or blocked storage instead of trusting it', () => {
  const badStorage = memoryStorage({ [engine.STORAGE_KEY]: '{not json' });
  const bad = engine.createProgressStore(badStorage);
  assert.strictEqual(bad.loadError, 'invalid');
  assert.strictEqual(bad.totalAnswered(), 0);
  assert.strictEqual(badStorage.data[`${engine.STORAGE_KEY}.unreadable`], '{not json', 'the unreadable record is kept aside before anything overwrites it');
  const foreign = engine.createProgressStore(memoryStorage({ [engine.STORAGE_KEY]: '{"v":2,"attempts":[]}' }));
  assert.strictEqual(foreign.loadError, 'invalid');
  const blocked = engine.createProgressStore({
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('SecurityError');
    },
  });
  assert.strictEqual(blocked.loadError, 'unavailable');
  assert.strictEqual(blocked.recordAttempt({ sid: 's', id: 'a', module: 'geo', type: 'choice', graded: true, correct: true, points: 5 }), false);
  assert.strictEqual(blocked.saveError, 'unavailable');
});

// ---------------------------------------------------------------- bank bundle

function bundleFrom(cardsByModule) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-bank-'));
  for (const [m, cards] of Object.entries(cardsByModule)) fs.writeFileSync(path.join(dir, `${m}.json`), JSON.stringify(cards));
  try {
    return buildBundle({ srcDir: dir });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('bank bundle carries the cards with the works and topics they cite', () => {
  const geo = [{ ...FIXTURE_CARDS[0], map: { ...FIXTURE_CARDS[0].map, highlight: [...FIXTURE_CARDS[0].map.highlight, { kind: 'topic', ref: 'hanyu-languan' }] } }];
  const { text, errors, count } = bundleFrom({ geo, history: [FIXTURE_CARDS[1]] });
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(count, 2);
  const sandbox = { window: {} };
  vm.runInNewContext(text, sandbox);
  const bank = sandbox.window.JIANGSHAN_STUDY_BANK;
  assert.deepStrictEqual(Array.from(bank.cards, (c) => c.id), ['geo-901', 'hist-901']);
  assert.ok(bank.works.zztj && bank.works.zztj.zh, 'cited works are resolved to titles');
  assert.ok(bank.topics['hanyu-languan'], 'cited topics are resolved to titles');
});

test('bank bundle rejects cards the board cannot play', () => {
  const bad = (patch) => ({ ...FIXTURE_CARDS[1], ...patch });
  const { errors } = bundleFrom({
    history: [
      bad({ id: 'hist-a', answer: 'C' }),
      bad({ id: 'hist-b', module: 'geo' }),
      bad({ id: 'hist-c', sources: [{ w: 'not-a-work', loc: 'x' }] }),
      bad({ id: 'hist-c' }),
      { ...FIXTURE_CARDS[2], id: 'hist-d', answer: ['A', 'A'] },
      { ...FIXTURE_CARDS[4], id: 'hist-e', module: 'history', answer: { L1: 'R1', L2: 'R1' } },
      { ...FIXTURE_CARDS[0], id: 'hist-f', module: 'history', answer: { coord: [110, 5], label: 'x', radiusKm: 80 } },
      bad({ id: 'hist-g', map: { highlight: [{ kind: 'topic', ref: 'no-such-topic' }] } }),
      bad({ id: 'hist-h', type: 'essay' }),
    ],
  });
  const expect = [
    /hist-a: answer is not one of the option keys/,
    /hist-b: module "geo" does not match/,
    /hist-c: source work "not-a-work"/,
    /hist-c: duplicate id/,
    /hist-d: answer is not a permutation/,
    /hist-e: answer is not a one-to-one pairing/,
    /hist-f: answer.coord is missing or outside the map projection/,
    /hist-g: topic "no-such-topic"/,
    /hist-h: unknown type "essay"/,
  ];
  for (const re of expect) assert.ok(errors.some((e) => re.test(e)), `expected an error matching ${re}\n${errors.join('\n')}`);
});

test('committed bank bundle matches data/study', () => {
  const { text, errors } = buildBundle();
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(fs.readFileSync(path.join(ROOT, BUNDLE_REL), 'utf8'), text, 'run: node scripts/build_study_bundle.js');
});

// ---------------------------------------------------------------- map side, against the real atlas data

function fakeNode(tag = 'div') {
  const node = {
    tag,
    attrs: {},
    children: [],
    innerHTML: '',
    textContent: '',
    classList: {
      set: new Set(),
      add(...c) {
        c.forEach((x) => this.set.add(x));
      },
      remove(...c) {
        c.forEach((x) => this.set.delete(x));
      },
      toggle(c, on) {
        if (on === undefined ? !this.set.has(c) : on) this.set.add(c);
        else this.set.delete(c);
      },
      contains(c) {
        return this.set.has(c);
      },
    },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return this.attrs[k];
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
  return node;
}

let studyCtx = null;
function loadStudyController() {
  if (studyCtx) return studyCtx;
  const sandbox = { window: {}, URLSearchParams, setTimeout, clearTimeout, console, performance };
  sandbox.window.addEventListener = () => {};
  sandbox.location = { search: '', origin: 'https://example.org', pathname: '/' };
  sandbox.window.location = sandbox.location;
  vm.createContext(sandbox);
  for (const f of ['china_geo_data.js', 'map_data.js', 'lore_core.js', 'lore_detail.js', 'app.js', 'atlas_quiz.js', 'study-mode/study_engine.js', 'study-mode/study_mode.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', f), 'utf8'), sandbox, { filename: f });
  }
  const W = sandbox.window;
  const Ctrl = W.HistoricalAtlasController;
  const els = new Map();
  const ctrl = Object.create(Ctrl.prototype);
  Object.assign(ctrl, {
    dynasties: W.DYNASTY_DATA,
    provinces: W.PROVINCE_OUTLINES,
    hydroData: W.HYDRO_DATA,
    projector: new W.MercatorProjector(1000, 700, { west: 66, east: 142, south: 14, north: 55 }),
    minYear: W.DYNASTY_DATA[0].fromYear,
    maxYear: W.DYNASTY_DATA[W.DYNASTY_DATA.length - 1].toYear,
    locale: 'zh',
    year: 2026,
    camera: { x: 0, y: 0, w: 1000, h: 700, zoom: 1 },
    _id: (id) => {
      if (!els.has(id)) els.set(id, fakeNode());
      return els.get(id);
    },
    _svgNode: (tag, attrs = {}, parent = null) => {
      const n = fakeNode(tag);
      Object.assign(n.attrs, attrs);
      if (parent) parent.appendChild(n);
      return n;
    },
    _rescaleSvgTypography: () => {},
    _applyZhHantDom: () => {},
    _isMobileViewport: () => false,
    _animateCameraTo: (cam) => {
      ctrl.lastCamera = cam;
    },
    jumpToYear: (y) => {
      ctrl.year = y;
    },
  });
  studyCtx = { sandbox, W, Ctrl, ctrl, els, engine: W.JiangshanStudyEngine };
  return studyCtx;
}

function useBank(ctx, cards) {
  ctx.W.JIANGSHAN_STUDY_BANK = { cards, works: { zztj: { zh: '司马光《资治通鉴》' } }, topics: {} };
  ctx.W.localStorage = memoryStorage();
  delete ctx.ctrl._studyBank;
  ctx.ctrl._studyInitData();
}

test('highlight references resolve against the atlas data and fail closed', () => {
  const { ctrl } = loadStudyController();
  const r = (kind, ref, extra = {}, year = 2026) => ctrl._studyResolveSync({ kind, ref, ...extra }, year);
  assert.deepStrictEqual(r('milestone', 'qing:1855').year, 1855);
  assert.strictEqual(r('event', 'prc:2018').points.length, 1);
  assert.strictEqual(r('gazetteer', '澶渊').label, '澶渊');
  assert.strictEqual(r('settlement', 'prc:朝阳').label, '朝阳');
  assert.ok(r('pass', 'yumenguan').points[0][0] > 90);
  const journey = r('journey', 'libai', { stops: [4, 5] });
  assert.strictEqual(journey.points.length, 2);
  assert.strictEqual(journey.lines.length, 1);
  assert.strictEqual(r('story', 'changzheng', { stops: [2] }).points.length, 1);
  assert.strictEqual(r('label', '黄河', {}, 2026).points.length, 2, 'both Yellow River labels show after 1855');
  assert.strictEqual(r('label', '黄河', {}, 1800).points.length, 1, 'the post-1855 label is not valid in 1800');
  assert.ok(r('river', 'Han').lines.length > 0);
  assert.ok(r('lake', 'Poyang Hu').areas.length > 0);
  assert.strictEqual(r('province', 620000).label, '甘肃省');
  for (const [kind, ref] of [
    ['milestone', 'qing:1643'],
    ['event', 'prc:1'],
    ['gazetteer', '不存在'],
    ['settlement', 'prc:不存在'],
    ['pass', 'nope'],
    ['journey', 'nope'],
    ['story', 'libai'],
    ['label', '不存在'],
    ['river', 'Nope'],
    ['lake', 'Nope'],
    ['province', 1],
    ['topic', 'hanyu-languan'],
  ]) {
    assert.strictEqual(r(kind, ref), null, `${kind}:${ref} must not resolve`);
  }
});

test('the map shows only in-projection points and labels cross-period references', () => {
  const ctx = loadStudyController();
  const { ctrl } = ctx;
  useBank(ctx, []);
  ctrl._grpStudy = fakeNode('g');
  const sink = { drawnPoints: [], drawnCount: 0, year: 937 };
  const drew = ctrl._studyDrawResolved({ label: '雅加达', points: [[106.8, -6.2]], lines: [], areas: [] }, {}, 'answer', sink);
  assert.strictEqual(drew, false, 'a point south of the projection is not drawn');
  assert.deepStrictEqual(sink.drawnPoints, []);
  const ms = ctrl._studyResolveSync({ kind: 'milestone', ref: 'dongjin:317' }, 937);
  if (ms) {
    assert.match(ctrl._studyCrossTimeLabel('建康', { kind: 'milestone' }, ms, 937), /（317年）$/);
  }
  assert.match(ctrl._studyCrossTimeLabel('龙城', { kind: 'settlement', ref: 'dongjin:龙城' }, {}, 742), /^龙城（东晋/);
  assert.strictEqual(ctrl._studyCrossTimeLabel('朝阳', { kind: 'settlement', ref: 'prc:朝阳' }, {}, 742), '今朝阳');
  assert.strictEqual(ctrl._studyCrossTimeLabel('营州（今朝阳）', { kind: 'settlement', ref: 'prc:朝阳' }, {}, 742), '营州（今朝阳）');
});

test('practice is offered only for dynasties a verified card explicitly tests', () => {
  const ctx = loadStudyController();
  useBank(ctx, FIXTURE_CARDS);
  const { ctrl } = ctx;
  assert.strictEqual(ctrl.canPracticeDynasty('tang'), true, 'answer-role milestone tang:755');
  assert.strictEqual(ctrl.canPracticeDynasty('zhanguo'), true, 'ordered events');
  assert.strictEqual(ctrl.canPracticeDynasty('xihan'), false, 'a context comparison does not make it a 西汉 card');
  assert.strictEqual(ctrl.canPracticeDynasty('ming'), false, 'unverified cards are not offered');
  assert.strictEqual(ctrl.canPracticeDynasty('wuzhou'), false, 'not a map dynasty key');
  assert.deepStrictEqual(Array.from(ctrl._studyDynastyIndex.get('tang')), ['hist-901']);
});

test('a checked story-stop link offers 唐 practice only while card and stop still agree', () => {
  const ctx = loadStudyController();
  const linked = {
    ...FIXTURE_CARDS[1],
    id: 'hist-009',
    map: { year: 755, highlight: [{ kind: 'story', ref: 'anshi', stops: [0], role: 'answer', label: '范阳' }] },
  };
  useBank(ctx, [linked]);
  assert.strictEqual(ctx.ctrl.canPracticeDynasty('tang'), true);
  useBank(ctx, [{ ...linked, map: { year: 755, highlight: [{ kind: 'story', ref: 'anshi', stops: [1], role: 'answer' }] } }]);
  assert.strictEqual(ctx.ctrl.canPracticeDynasty('tang'), false, 'another stop is not the checked link');
  useBank(ctx, [{ ...linked, map: { year: 755, highlight: [{ kind: 'story', ref: 'anshi', stops: [0], role: 'context' }] } }]);
  assert.strictEqual(ctx.ctrl.canPracticeDynasty('tang'), false, 'a comparison mark is not the checked link');
  useBank(ctx, [{ ...linked, verified: false }]);
  assert.strictEqual(ctx.ctrl.canPracticeDynasty('tang'), false, 'unverified cards are not offered');
});

test('dynasty map focus rejects targets with nothing real to show', async () => {
  const ctx = loadStudyController();
  useBank(ctx, []);
  const { ctrl } = ctx;
  ctrl._grpStudy = fakeNode('g');
  ctrl._dynastyHost = { dispose() {} };
  await assert.rejects(ctrl._dynastyMapFocus({ refs: [{ kind: 'gazetteer', ref: '不存在' }] }), (err) => err.code === 'MAP_FOCUS_UNRESOLVED');
  await assert.rejects(ctrl._dynastyMapFocus({ year: 99999 }), (err) => err.code === 'MAP_FOCUS_UNRESOLVED');
  const host = ctx.els.get('dynasty-study-host');
  assert.ok(!(host && host.classList.contains('is-hidden')), 'panel stays open');
  assert.strictEqual(await ctrl._dynastyMapFocus({ year: 755, refs: [{ kind: 'milestone', ref: 'tang:755' }] }), true);
  assert.strictEqual(ctrl.year, 755);
  assert.ok(ctx.els.get('dynasty-study-host').classList.contains('is-hidden'), 'panel folds away once the map shows the target');
  assert.ok(ctrl.lastCamera, 'camera frames the target');
  ctrl._dynastyHost = null;
});

test('the board does not reveal answers before the reader answers', () => {
  const ctx = loadStudyController();
  useBank(ctx, FIXTURE_CARDS);
  const { ctrl } = ctx;
  for (const card of FIXTURE_CARDS) {
    const ui = { card, revealed: false, order: card.type === 'order' ? card.options.map((o) => o.key) : null, pairs: {}, flipped: false };
    const html = ctrl._studyQuestionBody(card, ui);
    for (const secret of [card.explanation, card.trap, ...card.sources.map((s) => s.title || s.loc)]) {
      assert.ok(!html.includes(secret), `${card.id} leaks "${secret}" before the answer`);
    }
    assert.ok(!/sb-opt-tag|sb-sortlabel|sb-verdict|[✓✗]|\bis-(?:right|wrong)\b(?!-)/.test(html), `${card.id} shows a verdict or order labels before the answer`);
    if (card.type === 'locate') assert.ok(!html.includes(card.answer.label), `${card.id} leaks the answer label`);
  }
});

test('stored answers are rendered as text and never with a stale card type', () => {
  const ctx = loadStudyController();
  useBank(ctx, FIXTURE_CARDS);
  const { ctrl } = ctx;
  const probe = '<i data-probe="1">B</i>';
  const order = ctrl._studyRespSummary(FIXTURE_CARDS[2], { order: [probe, 'A'] }, 'order');
  assert.ok(!order.includes('<i data-probe'), order);
  assert.ok(order.includes('&lt;i data-probe'), order);
  const choice = ctrl._studyRespSummary(FIXTURE_CARDS[1], { key: probe }, 'choice');
  assert.ok(!choice.includes('<i data-probe'), choice);
  assert.strictEqual(ctrl._studyRespSummary(FIXTURE_CARDS[1], { order: ['A'] }, 'order'), '这道题已改版，旧作答不再显示');
});

// ---------------------------------------------------------------- grading semantics over the shipped bank

test('every locate card in the bank scores its answer and never scores a marked wrong place', () => {
  const ctx = loadStudyController();
  vm.runInContext(fs.readFileSync(path.join(ROOT, BUNDLE_REL), 'utf8'), ctx.sandbox);
  const bank = ctx.W.JIANGSHAN_STUDY_BANK;
  const { ctrl } = ctx;
  const failures = [];
  for (const card of bank.cards.filter((c) => c.type === 'locate')) {
    if (!engine.grade(card, { km: 0 }).correct) failures.push(`${card.id}: the answer point itself does not score`);
    const year = card.map && Number.isFinite(card.map.year) ? card.map.year : 2026;
    for (const h of (card.map && card.map.highlight) || []) {
      if (h.role !== 'distractor') continue;
      const r = ctrl._studyResolveSync(h, year);
      for (const p of r ? r.points : []) {
        const km = ctrl.projector.greatCircleKm(p, card.answer.coord);
        if (engine.grade(card, { km }).correct) failures.push(`${card.id}: wrong place ${h.label || h.ref} (${Math.round(km)} km) scores inside ${card.answer.radiusKm} km`);
      }
    }
  }
  assert.deepStrictEqual(failures, []);
});
