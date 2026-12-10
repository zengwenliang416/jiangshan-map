/**
 * Study mode (考公模式) engine: grading, deck building and the local progress store.
 * Pure logic with no DOM or map access, shared by js/study-mode/study_mode.js and the tests.
 */
(function (root) {
  'use strict';

  const MODULES = [
    { key: 'geo', title: '现代地理', sub: '盲图点选 · 单选' },
    { key: 'history', title: '历史时空卡', sub: '事件↔地点配对 · 年代排序' },
    { key: 'poetry', title: '诗词与节令', sub: '名句出处 · 节气物候' },
    { key: 'policy', title: '区域政策卡', sub: '国家战略区域 · 规划纲要' },
  ];
  const MODULE_KEYS = MODULES.map((m) => m.key);
  const TYPE_LABELS = {
    locate: '盲图点选',
    choice: '单选',
    order: '年代排序',
    match: '配对',
    card: '知识卡',
  };
  const CARD_RATINGS = ['know', 'fuzzy', 'unknown'];
  const POINTS_PER_QUESTION = 5;
  const STORAGE_KEY = 'jiangshan.kaogong.v1';
  const MAX_ATTEMPTS = 3000;
  const GRADUATE_STREAK = 2;

  // A pin within the card's radius is right; the exam scores right or wrong, POINTS_PER_QUESTION each.
  function gradeLocate(card, response) {
    const km = Math.round(response.km);
    const correct = km <= card.answer.radiusKm;
    return { graded: true, correct, points: correct ? POINTS_PER_QUESTION : 0, km };
  }

  function gradeChoice(card, response) {
    const correct = response.key === card.answer;
    return { graded: true, correct, points: correct ? POINTS_PER_QUESTION : 0 };
  }

  function gradeOrder(card, response) {
    const correct =
      response.order.length === card.answer.length &&
      response.order.every((key, i) => key === card.answer[i]);
    return { graded: true, correct, points: correct ? POINTS_PER_QUESTION : 0 };
  }

  function gradeMatch(card, response) {
    const leftKeys = card.options.left.map((o) => o.key);
    const hits = leftKeys.filter((k) => response.pairs[k] === card.answer[k]).length;
    const correct = hits === leftKeys.length;
    return { graded: true, correct, points: correct ? POINTS_PER_QUESTION : 0, hits };
  }

  function rateCard(card, response) {
    if (!CARD_RATINGS.includes(response.rating)) {
      throw new Error(`Unknown card rating "${response.rating}" for ${card.id}`);
    }
    return { graded: false, correct: response.rating === 'know', points: 0, rating: response.rating };
  }

  const GRADERS = {
    locate: gradeLocate,
    choice: gradeChoice,
    order: gradeOrder,
    match: gradeMatch,
    card: rateCard,
  };

  function grade(card, response) {
    const grader = GRADERS[card.type];
    if (!grader) throw new Error(`Unknown study card type "${card.type}" for ${card.id}`);
    return grader(card, response);
  }

  // A card attempt counts against the wrongbook unless the reader knew it.
  function attemptMissed(a) {
    return a.graded ? !a.correct : a.rating !== 'know';
  }

  function shuffled(list, rng) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  // Mixed decks alternate modules so a short round still touches every module.
  function interleaveByModule(cards, rng) {
    const pools = MODULE_KEYS.map((m) => shuffled(cards.filter((c) => c.module === m), rng)).filter(
      (p) => p.length
    );
    const out = [];
    while (pools.some((p) => p.length)) {
      for (const p of shuffled(pools, rng)) {
        if (p.length) out.push(p.shift());
      }
    }
    return out;
  }

  function buildDeck({ cards, count, priorityIds = [], rng = Math.random }) {
    const priority = new Set(priorityIds);
    const first = interleaveByModule(cards.filter((c) => priority.has(c.id)), rng);
    const rest = interleaveByModule(cards.filter((c) => !priority.has(c.id)), rng);
    return first.concat(rest).slice(0, Math.max(0, count));
  }

  function freshState() {
    return { v: 1, attempts: [], removed: {}, flags: {}, session: null };
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  const isKeyList = (v) => Array.isArray(v) && v.every((k) => typeof k === 'string');
  const RESPONSE_SHAPES = {
    locate: (r) =>
      Number.isFinite(r.km) &&
      (r.guess === undefined || (Array.isArray(r.guess) && r.guess.length === 2 && r.guess.every(Number.isFinite))),
    choice: (r) => typeof r.key === 'string',
    order: (r) => isKeyList(r.order),
    match: (r) => isPlainObject(r.pairs) && Object.values(r.pairs).every((k) => typeof k === 'string'),
    card: (r) => CARD_RATINGS.includes(r.rating),
  };

  function isValidAttempt(a) {
    return (
      isPlainObject(a) &&
      typeof a.id === 'string' &&
      typeof a.sid === 'string' &&
      MODULE_KEYS.includes(a.module) &&
      Object.prototype.hasOwnProperty.call(RESPONSE_SHAPES, a.type) &&
      typeof a.graded === 'boolean' &&
      typeof a.correct === 'boolean' &&
      Number.isFinite(a.points) &&
      Number.isFinite(a.at) &&
      isPlainObject(a.resp) &&
      RESPONSE_SHAPES[a.type](a.resp)
    );
  }

  function isValidSession(s) {
    return (
      isPlainObject(s) &&
      typeof s.sid === 'string' &&
      typeof s.choice === 'string' &&
      isKeyList(s.ids) &&
      Number.isInteger(s.index) &&
      s.index >= 0 &&
      Number.isFinite(s.activeMs)
    );
  }

  function timestampMap(m) {
    const out = {};
    for (const [k, v] of Object.entries(m)) if (Number.isFinite(v)) out[k] = v;
    return out;
  }

  // Keeps every well-formed record and reports how many were dropped; null when the
  // whole document is not a v1 progress record.
  function sanitizeState(s) {
    if (!isPlainObject(s) || s.v !== 1 || !Array.isArray(s.attempts) || !isPlainObject(s.removed) || !isPlainObject(s.flags)) {
      return null;
    }
    const attempts = s.attempts.filter(isValidAttempt);
    const removed = timestampMap(s.removed);
    const flags = timestampMap(s.flags);
    const session = s.session === null || isValidSession(s.session) ? s.session : null;
    const dropped =
      s.attempts.length -
      attempts.length +
      Object.keys(s.removed).length -
      Object.keys(removed).length +
      Object.keys(s.flags).length -
      Object.keys(flags).length +
      (session === s.session ? 0 : 1);
    return { state: { v: 1, attempts, removed, flags, session }, dropped };
  }

  function wrongbookFrom(state) {
    const byId = new Map();
    for (const a of state.attempts) {
      let e = byId.get(a.id);
      if (!e) {
        e = { id: a.id, wrongCount: 0, inBook: false, streak: 0, lastWrong: null };
        byId.set(a.id, e);
      }
      if (attemptMissed(a)) {
        e.wrongCount++;
        e.inBook = true;
        e.streak = 0;
        e.lastWrong = a;
      } else if (e.inBook) {
        e.streak++;
        if (e.streak >= GRADUATE_STREAK) e.inBook = false;
      }
    }
    const out = [];
    for (const e of byId.values()) {
      const removedAt = state.removed[e.id];
      if (!e.inBook || (removedAt !== undefined && removedAt >= e.lastWrong.at)) continue;
      out.push({
        id: e.id,
        module: e.lastWrong.module,
        type: e.lastWrong.type,
        wrongCount: e.wrongCount,
        lastWrongAt: e.lastWrong.at,
        lastResp: e.lastWrong.resp,
      });
    }
    out.sort((a, b) => b.lastWrongAt - a.lastWrongAt);
    return out;
  }

  function moduleStatsFrom(state) {
    const stats = {};
    for (const m of MODULE_KEYS) stats[m] = { answered: 0, correct: 0, accuracy: null };
    for (const a of state.attempts) {
      const s = stats[a.module];
      if (!s || !a.graded) continue;
      s.answered++;
      if (a.correct) s.correct++;
    }
    for (const m of MODULE_KEYS) {
      const s = stats[m];
      s.accuracy = s.answered ? s.correct / s.answered : null;
    }
    return stats;
  }

  function sessionSummariesFrom(state) {
    const bySid = new Map();
    for (const a of state.attempts) {
      let s = bySid.get(a.sid);
      if (!s) {
        s = { sid: a.sid, startedAt: a.at, answered: 0, graded: 0, correct: 0, points: 0 };
        bySid.set(a.sid, s);
      }
      s.answered++;
      if (a.graded) {
        s.graded++;
        if (a.correct) s.correct++;
        s.points += a.points;
      }
    }
    return Array.from(bySid.values()).map((s) => ({
      ...s,
      accuracy: s.graded ? s.correct / s.graded : null,
    }));
  }

  // Storage is a boundary: unreadable or foreign data is reported, never silently trusted.
  function createProgressStore(storage, { now = () => Date.now() } = {}) {
    let state = freshState();
    let loadError = null;
    let saveError = null;
    let dropped = 0;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw !== null) {
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
        }
        const clean = sanitizeState(parsed);
        if (clean) {
          state = clean.state;
          dropped = clean.dropped;
        }
        if (!clean || dropped) {
          loadError = clean ? 'partial' : 'invalid';
          storage.setItem(`${STORAGE_KEY}.unreadable`, raw);
        }
      }
    } catch (err) {
      loadError = 'unavailable';
    }

    function persist() {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(state));
        saveError = null;
        return true;
      } catch (err) {
        saveError = 'unavailable';
        return false;
      }
    }

    return {
      get loadError() {
        return loadError;
      },
      get droppedRecords() {
        return dropped;
      },
      get saveError() {
        return saveError;
      },
      recordAttempt(attempt) {
        state.attempts.push({ ...attempt, at: now() });
        if (state.attempts.length > MAX_ATTEMPTS) {
          state.attempts.splice(0, state.attempts.length - MAX_ATTEMPTS);
        }
        return persist();
      },
      attemptsForSession(sid) {
        return state.attempts.filter((a) => a.sid === sid);
      },
      saveSession(session) {
        state.session = session;
        return persist();
      },
      get session() {
        return state.session;
      },
      removeFromWrongbook(id) {
        state.removed[id] = now();
        return persist();
      },
      toggleFlag(id) {
        if (state.flags[id] !== undefined) delete state.flags[id];
        else state.flags[id] = now();
        persist();
        return state.flags[id] !== undefined;
      },
      isFlagged(id) {
        return state.flags[id] !== undefined;
      },
      wrongbook() {
        return wrongbookFrom(state);
      },
      moduleStats() {
        return moduleStatsFrom(state);
      },
      sessionSummaries() {
        return sessionSummariesFrom(state);
      },
      totalAnswered() {
        return state.attempts.length;
      },
      exportJson() {
        return JSON.stringify(state, null, 2);
      },
      clear() {
        state = freshState();
        loadError = null;
        return persist();
      },
    };
  }

  const api = {
    MODULES,
    MODULE_KEYS,
    TYPE_LABELS,
    CARD_RATINGS,
    POINTS_PER_QUESTION,
    STORAGE_KEY,
    GRADUATE_STREAK,
    grade,
    attemptMissed,
    buildDeck,
    createProgressStore,
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.JiangshanStudyEngine = api;
  }
})(typeof window !== 'undefined' ? window : this);
