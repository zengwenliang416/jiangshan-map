/**
 * Study mode (考公模式): the map + side-board exam practice and the 朝代脉络 panel host.
 * Attaches its methods onto HistoricalAtlasController.prototype. A running board sets
 * `this.challenge` to a session with `variant: 'study'`, so the timeline lock, hidden search
 * and pin input of the pinpoint quiz (js/atlas_quiz.js) apply unchanged.
 */
(function () {
  'use strict';

  let Ctrl = null;
  let escHtml = null;

  const BOUNDS = { west: 66, east: 142, south: 14, north: 55 };
  const ENGINE_ASSET = ['js/study-mode/study_engine.js', 'vStudyEngine'];
  const BANK_ASSET = ['js/study-mode/study_bank.js', 'vStudyBank'];
  const CSS_ASSET = ['js/study-mode/study_mode.css', 'vStudyCss'];
  const DYNASTY_ENTRY = ['js/dynasty-study/index.js', 'vDynastyStudy'];
  const GEO_ENTRY = ['js/study-geo/index.js', 'vStudyGeo'];
  const COUNT_CHOICES = [10, 20, 40];
  const MODULE_SHORT = { geo: '地理', history: '历史', poetry: '诗词', policy: '政策' };
  const SOURCE_TAGS = {
    official: '官方',
    textbook: '教材',
    encyclopedia: '百科',
    media: '媒体',
    primary: '史料',
  };
  const RATING_LABELS = { know: '认识', fuzzy: '模糊', unknown: '不会' };
  const POINT_KINDS = new Set(['milestone', 'event', 'gazetteer', 'settlement', 'pass', 'point']);
  // Cross-border parts of these study-geo layers are hidden by clipping them to the modern outline.
  const GEO_CLIP_LAYERS = new Set(['terrain-regions', 'mountain-ranges', 'moisture-zones', 'climate-isolines']);
  const SOLAR_TERMS = [
    '立春', '雨水', '惊蛰', '春分', '清明', '谷雨', '立夏', '小满', '芒种', '夏至', '小暑', '大暑',
    '立秋', '处暑', '白露', '秋分', '寒露', '霜降', '立冬', '小雪', '大雪', '冬至', '小寒', '大寒',
  ];

  function inBounds(coord) {
    return (
      Array.isArray(coord) &&
      Number.isFinite(coord[0]) &&
      Number.isFinite(coord[1]) &&
      coord[0] >= BOUNDS.west &&
      coord[0] <= BOUNDS.east &&
      coord[1] >= BOUNDS.south &&
      coord[1] <= BOUNDS.north
    );
  }

  function fmtClock(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  function fmtPct(x) {
    return x === null || x === undefined ? '—' : `${Math.round(x * 100)}%`;
  }

  function fmtDay(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${String(d.getDate()).padStart(2, '0')}`;
  }

  function yearLabel(y) {
    return y <= 0 ? `前${-y}年` : `${y}年`;
  }

  function absoluteUrl(rel) {
    return new URL(rel, document.baseURI).href;
  }

  function safeLocalStorage() {
    try {
      const ls = window.localStorage;
      if (ls) return ls;
    } catch (_) {
      // Storage access throws when the browser blocks it; the store then reports 'unavailable'.
    }
    return {
      getItem() {
        throw new Error('localStorage unavailable');
      },
      setItem() {
        throw new Error('localStorage unavailable');
      },
    };
  }

  function optionText(card, key) {
    const o = (card.options || []).find((x) => x.key === key);
    return o ? o.text : key;
  }

  function matchSide(card, side, key) {
    const o = card.options[side].find((x) => x.key === key);
    return o ? o.text : key;
  }

  // Verified story stops that tie one card to a dynasty. A link counts only while the card still
  // answers with that stop and the stop still belongs to that dynasty in the atlas data.
  const STORY_PRACTICE_LINKS = [{ cardId: 'hist-009', story: 'anshi', stop: 0, dynasty: 'tang' }];

  // References that carry the tested fact: answer highlights and the events being ordered.
  // Context and distractor highlights are comparisons, often from another period.
  function factRefs(card) {
    const out = ((card.map && card.map.highlight) || []).filter((h) => h.role === 'answer');
    if (card.type === 'order') {
      for (const o of card.options) if (o.ref) out.push(o.ref);
    }
    return out;
  }

  class AtlasStudyMixin {
    // ---------------------------------------------------------------- loading

    _studyLoadCss() {
      if (this._studyCssPromise) return this._studyCssPromise;
      this._studyCssPromise = new Promise((resolve) => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = this._lazyAssetUrl(...CSS_ASSET);
        link.onload = () => resolve(true);
        link.onerror = () => {
          link.remove();
          this._studyCssPromise = null;
          resolve(false);
        };
        document.head.appendChild(link);
      });
      return this._studyCssPromise;
    }

    _studyLoadGlobal(asset, read) {
      if (read()) return Promise.resolve(true);
      return this._loadScriptOnce(this._lazyAssetUrl(...asset)).then(() => Boolean(read()));
    }

    _studyEnsureAssets() {
      if (this._studyAssetsPromise) return this._studyAssetsPromise;
      const lore =
        typeof this._isLoreDetailLoaded === 'function' && !this._isLoreDetailLoaded()
          ? this._ensureLoreDetail().then(() => this._isLoreDetailLoaded())
          : Promise.resolve(true);
      this._studyAssetsPromise = Promise.all([
        this._studyLoadCss(),
        this._studyLoadGlobal(ENGINE_ASSET, () => window.JiangshanStudyEngine),
        this._studyLoadGlobal(BANK_ASSET, () => window.JIANGSHAN_STUDY_BANK),
        lore,
      ]).then((oks) => {
        const ok = oks.every(Boolean);
        if (!ok) {
          this._studyAssetsPromise = null;
          return false;
        }
        this._studyInitData();
        return true;
      });
      return this._studyAssetsPromise;
    }

    _studyInitData() {
      if (this._studyBank) return;
      const raw = window.JIANGSHAN_STUDY_BANK;
      const engine = window.JiangshanStudyEngine;
      this._studyEngine = engine;
      this._studyBank = {
        cards: raw.cards,
        byId: new Map(raw.cards.map((c) => [c.id, c])),
        works: raw.works,
        topics: raw.topics,
      };
      this._studyStore = engine.createProgressStore(safeLocalStorage());
      this._studyDynastyIndex = this._studyBuildDynastyIndex();
    }

    // ---------------------------------------------------------------- entry / exit

    // Called by _openStudy (js/app.js) with its mode intent. opts.dynastyId starts a history round of
    // the cards tied to that dynasty; opts.panel === 'dynasty' opens the 朝代脉络 panel instead.
    // Nothing on screen changes until everything is loaded and _commitModeIntent agrees.
    openStudy(opts, intent) {
      if (opts.panel === 'dynasty') return this.openDynastyStudy(opts, intent);
      return this._studyEnsureAssets().then((ok) => {
        if (!this._isModeIntent(intent)) return false;
        if (!ok) return !this._settleModeIntent(intent, true);
        return this._commitModeIntent(intent, () => this._studyEnter(opts));
      });
    }

    _studyEnter(opts) {
      this.closeDynastyStudy();
      let back = null;
      if (this.challenge && this.challenge.variant !== 'study') {
        back = this._preChallengeView;
        this.stopChallenge(true);
      }
      if (!this.challenge) this._studyBegin(back);
      if (opts.dynastyId) {
        this._studyStartRun({ choice: 'history', count: 40, dynastyId: opts.dynastyId });
      } else {
        this._studyShow('start');
      }
    }

    // `back` is the map to return to on exit: the one saved before 舆图小试 when switching from it.
    _studyBegin(back = null) {
      this._recordGestureClick();
      this.stopAutoplay();
      if (typeof this._closeMobileYearEditor === 'function') this._closeMobileYearEditor();
      if (typeof this.stopNarrator === 'function') this.stopNarrator();
      if (typeof this.clearCustomRoute === 'function') this.clearCustomRoute();
      this.closeMilestoneBalloon();
      this.closeGenealogyCard();
      const sb = this._id('map-search-box');
      if (sb) sb.classList.add('is-hidden');
      const vf = this._id('viewport-frame');
      if (vf) {
        vf.classList.add('has-active-challenge', 'is-study-active');
        vf.classList.remove('is-challenge-answered', 'is-challenge-finished');
      }
      this._preChallengeView = back || { year: this.year, camera: { ...this.camera } };
      this.challenge = {
        variant: 'study',
        screen: 'start',
        answered: true,
        finished: false,
        pendingGuess: null,
        deck: [],
        index: 0,
        run: null,
        ui: null,
        setup: { choice: 'mixed', count: 20, priority: false },
        reviewFilter: 'all',
        detailId: null,
      };
      this._syncChallengeScrubberState(true);
      const body = this._id('workspace-body');
      if (body) body.classList.add('is-study-active');
      this._syncImmersivePaneState();
      this._syncChallengeTriggerUi();
      this.grpChallenge.innerHTML = '';
      this._studyGroup().innerHTML = '';
      const board = this._id('study-board');
      board.classList.remove('is-hidden');
      board.onclick = (e) => this._studyOnClick(e);
      board.onkeydown = (e) => this._studyOnKeyDown(e);
      board.onpointerdown = (e) => this._studyOnPointerDown(e);
      board.onpointerover = (e) => this._studyOnHover(e, true);
      board.onpointerout = (e) => this._studyOnHover(e, false);
      board.onfocusin = (e) => this._studyOnHover(e, true);
      board.onfocusout = (e) => this._studyOnHover(e, false);
      this._studyClockTimer = setInterval(() => this._studyTickClock(), 1000);
      this._studyMapOverlay(true);
      this._syncStudyGeoOverlay();
    }

    // Called by stopChallenge (js/atlas_quiz.js) after it has unlocked the map.
    _studyTeardown(session) {
      const run = session && session.screen === 'question' ? session.run : null;
      const saved = this._studyStore.session;
      if (run && !run.done && saved && saved.sid === run.sid) {
        this._studyPauseClock(run);
        this._studyStore.saveSession(this._studySessionRecord(run));
      }
      clearInterval(this._studyClockTimer);
      this._studyClockTimer = null;
      const board = this._id('study-board');
      if (board) {
        board.classList.add('is-hidden');
        board.innerHTML = '';
        board.onclick = board.onkeydown = board.onpointerdown = null;
        board.onpointerover = board.onpointerout = board.onfocusin = board.onfocusout = null;
        board.removeAttribute('data-snap');
      }
      const body = this._id('workspace-body');
      if (body) body.classList.remove('is-study-active');
      const vf = this._id('viewport-frame');
      if (vf) vf.classList.remove('is-study-active', 'is-study-blind');
      this._studyGroup().innerHTML = '';
      this._studyMapOverlay(false);
      this._studyRestoreLayers();
      this._syncStudyGeoOverlay();
      const nextBtn = this._id('act-next-round');
      if (nextBtn) nextBtn.onclick = null;
    }

    // applyLocale re-renders the board and the map text in the new script.
    _studyRefresh() {
      this._studyRender();
      const q = this.challenge;
      if (q.screen === 'question' && q.ui) this._studyRedrawMap();
    }

    // ---------------------------------------------------------------- screens

    _studyShow(screen, extra = {}) {
      const q = this.challenge;
      if (q.screen === 'question' && q.run && screen !== 'question') this._studyPauseClock(q.run);
      q.screen = screen;
      Object.assign(q, extra);
      q.answered = true;
      q.pendingGuess = null;
      q.ui = null;
      this.grpChallenge.innerHTML = '';
      this._studyGroup().innerHTML = '';
      this._studyRestoreLayers();
      this._studySetPrimaryHotkey(true);
      this._studySetSnap('full');
      this._studyRender();
      if (screen === 'review') this._studyDrawReviewPins();
      this._studyFocusTitle();
    }

    _studySetPrimaryHotkey(on) {
      const nextBtn = this._id('act-next-round');
      if (nextBtn) nextBtn.onclick = on ? () => this._studyPrimary() : null;
    }

    _studyRender() {
      const q = this.challenge;
      const board = this._id('study-board');
      if (!q || q.variant !== 'study' || !board) return;
      const focusKey = document.activeElement && board.contains(document.activeElement)
        ? document.activeElement.getAttribute('data-focus')
        : null;
      const render = {
        start: () => this._studyRenderStart(),
        question: () => this._studyRenderQuestion(),
        finish: () => this._studyRenderFinish(),
        review: () => this._studyRenderReview(),
        detail: () => this._studyRenderDetail(),
      }[q.screen];
      board.innerHTML =
        '<button type="button" class="sb-grab" data-act="snap" aria-label="展开或收起题板"><span></span></button>' +
        render() +
        '<div class="sb-live" aria-live="polite"></div>';
      if (this.locale === 'zh-tw') this._applyZhHantDom(board);
      if (focusKey) {
        const el = board.querySelector(`[data-focus="${focusKey}"]`);
        if (el) el.focus({ preventScroll: true });
      }
    }

    _studyFocusTitle() {
      const t = this._id('study-board') && this._id('study-board').querySelector('.sb-title');
      if (t) t.focus({ preventScroll: true });
    }

    _studyAnnounce(text) {
      const live = this._id('study-board') && this._id('study-board').querySelector('.sb-live');
      if (live) live.textContent = this.locale === 'zh-tw' ? this._zh(text) : text;
    }

    _studyHead(kicker, right) {
      return (
        '<header class="sb-head"><div class="sb-head-row">' +
        '<span class="sb-pill is-solid">考公模式</span>' +
        (kicker ? `<span class="sb-pill">${kicker}</span>` : '') +
        `<span class="sb-head-right">${right || ''}</span>` +
        '<button type="button" class="sb-close" data-act="close" aria-label="退出考公模式" title="退出考公模式（Esc）">' +
        '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
        '</button></div>'
      );
    }

    _studyStorageNote() {
      const st = this._studyStore;
      if (st.loadError === 'invalid') return '<p class="sb-warn" role="status">本机记录无法读取，已另存一份备份（jiangshan.kaogong.v1.unreadable）并从空白开始。</p>';
      if (st.loadError === 'partial') return `<p class="sb-warn" role="status">本机有 ${st.droppedRecords} 条记录无法识别，已跳过，其余记录照常使用；原始记录另存为 jiangshan.kaogong.v1.unreadable。</p>`;
      if (st.loadError === 'unavailable' || st.saveError) return '<p class="sb-warn" role="status">浏览器禁止了本机存储，本次作答不会保存。</p>';
      return '';
    }

    _studyRenderStart() {
      const q = this.challenge;
      const engine = this._studyEngine;
      const stats = this._studyStore.moduleStats();
      const counts = {};
      for (const m of engine.MODULE_KEYS) counts[m] = this._studyBank.cards.filter((c) => c.module === m).length;
      const total = this._studyBank.cards.length;
      const pool = this._studyPool(q.setup.choice);
      const wrong = this._studyWrongIds(q.setup.choice);
      const n = Math.min(q.setup.count, pool.length);
      const rows = engine.MODULES.map((m) => {
        const s = stats[m.key];
        const disabled = counts[m.key] === 0;
        return this._studyModuleRow(m.key, m.title, m.sub, disabled ? '暂无题目' : s.accuracy === null ? '未练' : fmtPct(s.accuracy), s.accuracy === null ? '' : '本机正确率', disabled, s.accuracy !== null && s.accuracy < 0.65);
      });
      rows.push(this._studyModuleRow('mixed', '四类混合', '按四类均衡随机出题', total ? '' : '暂无题目', '', total === 0, false));
      const saved = this._studyResumable();
      const resume = saved
        ? `<button type="button" class="sb-resume" data-act="resume" data-focus="resume"><span>继续上一局</span><span class="sb-muted">${escHtml(this._studyChoiceTitle(saved.choice))} · 第 ${Math.min(saved.index + 1, saved.ids.length)} / ${saved.ids.length} 题</span><span aria-hidden="true">›</span></button>`
        : '';
      const countBtns = COUNT_CHOICES.map(
        (c) => `<button type="button" class="sb-seg${q.setup.count === c ? ' is-on' : ''}" data-act="count" data-count="${c}" aria-pressed="${q.setup.count === c}" data-focus="count-${c}">${c}</button>`
      ).join('');
      return (
        this._studyHead('开局设置', '') +
        '</header><div class="sb-body">' +
        '<div class="sb-title-row"><h2 class="sb-title" tabindex="-1">行测常识</h2><span class="sb-type">地图题板 · 四类</span></div>' +
        '<p class="sb-lead">以地图为题板，练常识判断里的地理、历史、诗词与区域政策。每题作答后即出解析与出处，答错自动收进本机错题本。</p>' +
        this._studyStorageNote() +
        (total ? '' : '<p class="sb-warn" role="status">题库尚未收录题目。</p>') +
        resume +
        '<div class="sb-label" id="sb-module-label">题型</div>' +
        `<div class="sb-modules" role="radiogroup" aria-labelledby="sb-module-label">${rows.join('')}</div>` +
        '<div class="sb-label">题量</div>' +
        `<div class="sb-count-row"><div class="sb-segs" role="group" aria-label="题量">${countBtns}</div>` +
        `<span class="sb-muted">约 ${Math.max(1, Math.round(n * 0.6))} 分钟 · 每题 ${engine.POINTS_PER_QUESTION} 分</span></div>` +
        `<div class="sb-chips"><button type="button" class="sb-chip${q.setup.priority ? ' is-on' : ''}" data-act="priority" aria-pressed="${q.setup.priority}" data-focus="priority"${wrong.length ? '' : ' disabled'}>${q.setup.priority ? '✓ ' : ''}优先出错题 · ${wrong.length}</button></div>` +
        '<button type="button" class="sb-link" data-act="review" data-focus="review">错题本与正确率 ›</button>' +
        '</div>' +
        '<footer class="sb-foot"><span class="sb-muted sb-local">记录仅存本机</span>' +
        `<button type="button" class="sb-primary" data-act="primary" data-focus="primary"${n ? '' : ' disabled'}>开始 ${n} 题 <span aria-hidden="true">›</span></button>` +
        '</footer>'
      );
    }

    _studyModuleRow(key, title, sub, stat, statSub, disabled, weak) {
      const on = this.challenge.setup.choice === key;
      return (
        `<button type="button" role="radio" aria-checked="${on}" class="sb-module${on ? ' is-on' : ''}${weak ? ' is-weak' : ''}" data-act="choice-module" data-module="${key}" data-focus="module-${key}"${disabled ? ' disabled' : ''}>` +
        '<span class="sb-radio" aria-hidden="true"></span>' +
        `<span class="sb-module-text"><b>${title}</b><span>${sub}</span></span>` +
        `<span class="sb-module-stat"><b>${stat}</b>${statSub ? `<span>${statSub}</span>` : ''}</span>` +
        '</button>'
      );
    }

    _studyChoiceTitle(choice) {
      if (choice === 'mixed') return '四类混合';
      if (choice === 'redo') return '错题重练';
      if (String(choice).startsWith('dynasty:')) return `${this._studyDynastyTitle(choice.slice(8))} · 历史练习`;
      const m = this._studyEngine.MODULES.find((x) => x.key === choice);
      return m ? m.title : choice;
    }

    _studyDynastyTitle(key) {
      const d = this.dynasties.find((x) => x.key === key);
      return d ? d.title : key;
    }

    _studyPool(choice) {
      const cards = this._studyBank.cards;
      if (choice === 'mixed') return cards;
      return cards.filter((c) => c.module === choice);
    }

    _studyWrongIds(choice) {
      return this._studyStore
        .wrongbook()
        .filter((e) => this._studyBank.byId.has(e.id) && (choice === 'mixed' || e.module === choice))
        .map((e) => e.id);
    }

    _studyResumable() {
      const s = this._studyStore.session;
      if (!s || !Array.isArray(s.ids) || !s.ids.length) return null;
      if (!s.ids.every((id) => this._studyBank.byId.has(id))) return null;
      return s;
    }

    // ---------------------------------------------------------------- runs

    _studyStartRun({ choice, count, priority = false, ids = null, dynastyId = null }) {
      const engine = this._studyEngine;
      let deckIds;
      let label = choice;
      if (ids) {
        deckIds = ids.filter((id) => this._studyBank.byId.has(id));
      } else if (dynastyId) {
        label = `dynasty:${dynastyId}`;
        const owned = this._studyDynastyIndex.get(dynastyId) || [];
        deckIds = engine
          .buildDeck({ cards: owned.map((id) => this._studyBank.byId.get(id)), count })
          .map((c) => c.id);
      } else {
        deckIds = engine
          .buildDeck({
            cards: this._studyPool(choice),
            count,
            priorityIds: priority ? this._studyWrongIds(choice) : [],
          })
          .map((c) => c.id);
      }
      if (!deckIds.length) {
        this._studyShow('start');
        return;
      }
      const run = {
        sid: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        choice: label,
        ids: deckIds,
        index: 0,
        results: {},
        activeMs: 0,
        resumedAt: null,
        done: false,
      };
      this._studyStore.saveSession(this._studySessionRecord(run));
      this._studyPresent(run);
    }

    _studySessionRecord(run) {
      return { sid: run.sid, choice: run.choice, ids: run.ids, index: run.index, activeMs: run.activeMs };
    }

    _studyResume() {
      const s = this._studyResumable();
      if (!s) return;
      const results = {};
      for (const a of this._studyStore.attemptsForSession(s.sid)) results[a.id] = a;
      const run = { ...s, results, resumedAt: null, done: false };
      run.index = run.ids.findIndex((id) => !results[id]);
      if (run.index < 0) {
        run.index = run.ids.length;
        this._studyFinish(run);
        return;
      }
      this._studyPresent(run);
    }

    _studyPresent(run) {
      const q = this.challenge;
      q.run = run;
      q.screen = 'question';
      q.deck = run.ids;
      q.index = run.index;
      const card = this._studyBank.byId.get(run.ids[run.index]);
      q.ui = {
        card,
        revealed: false,
        result: null,
        order: card.type === 'order' ? card.options.map((o) => o.key) : null,
        grabbed: null,
        pairs: {},
        pickLeft: null,
        flipped: false,
        guess: null,
      };
      q.answered = false;
      q.pendingGuess = null;
      this._studySetPrimaryHotkey(false);
      this._studyResumeClock(run);
      this.grpChallenge.innerHTML = '';
      this._studyGroup().innerHTML = '';
      const vf = this._id('viewport-frame');
      if (vf) vf.classList.remove('is-challenge-answered');
      this._studyApplyLayers(card, false);
      this._studyMoveMap(card);
      this._studyDrawHighlights(card, 'before');
      this._studySetSnap({ locate: 'peek', order: 'full', match: 'full' }[card.type] || 'mid');
      this._studyRender();
      this._studyFocusTitle();
      this._studyStore.saveSession(this._studySessionRecord(run));
    }


    _studyAcceptsPin() {
      const q = this.challenge;
      return Boolean(q && q.screen === 'question' && q.ui && !q.ui.revealed && q.ui.card.type === 'locate');
    }

    _studySubmit(response) {
      const q = this.challenge;
      const ui = q.ui;
      if (!ui || ui.revealed) return;
      const card = ui.card;
      const result = this._studyEngine.grade(card, response);
      ui.revealed = true;
      ui.result = result;
      q.answered = true;
      q.pendingGuess = null;
      const run = q.run;
      const attempt = {
        sid: run.sid,
        id: card.id,
        module: card.module,
        type: card.type,
        graded: result.graded,
        correct: result.correct,
        points: result.points,
        resp: response,
      };
      if (result.rating) attempt.rating = result.rating;
      this._studyPauseClock(run);
      this._studyStore.recordAttempt(attempt);
      run.results[card.id] = attempt;
      run.index = q.index + 1;
      this._studyStore.saveSession(this._studySessionRecord(run));
      this._studyResumeClock(run);
      const vf = this._id('viewport-frame');
      if (vf) vf.classList.add('is-challenge-answered');
      this._studyApplyLayers(card, true);
      this._studyDrawHighlights(card, 'after');
      this._studySetPrimaryHotkey(true);
      this._studySetSnap('full');
      this._studyRender();
      this._studyAnnounce(this._studyVerdictText(card, result));
      const focusEl = this._id('study-board').querySelector('.sb-verdict');
      if (focusEl) focusEl.focus({ preventScroll: true });
    }

    _studyNext() {
      const q = this.challenge;
      const run = q.run;
      if (run.index >= run.ids.length) {
        this._studyFinish(run);
      } else {
        this._studyPresent(run);
      }
    }

    _studyFinish(run) {
      this._studyPauseClock(run);
      run.done = true;
      this._studyStore.saveSession(null);
      this.challenge.finished = true;
      this._studyShow('finish', { run });
    }

    _studyPrimary() {
      const q = this.challenge;
      if (!q || q.variant !== 'study') return;
      if (q.screen === 'start') {
        this._studyStartRun({ choice: q.setup.choice, count: q.setup.count, priority: q.setup.priority });
        return;
      }
      if (q.screen === 'finish') {
        const wrong = this._studyRunWrongIds(q.run);
        if (wrong.length) this._studyStartRun({ choice: 'redo', ids: wrong });
        else this._studyShow('start', { finished: false });
        return;
      }
      if (q.screen === 'review') {
        const ids = this._studyReviewEntries().map((e) => e.id);
        if (ids.length) this._studyStartRun({ choice: 'redo', ids });
        return;
      }
      if (q.screen === 'detail') {
        this._studyShow('review');
        return;
      }
      const ui = q.ui;
      if (!ui) return;
      if (ui.revealed) {
        this._studyNext();
        return;
      }
      const card = ui.card;
      if (card.type === 'locate') {
        if (q.pendingGuess) this._studyConfirmPin(q.pendingGuess[0], q.pendingGuess[1]);
      } else if (card.type === 'order') {
        this._studySubmit({ order: ui.order.slice() });
      } else if (card.type === 'match') {
        if (Object.keys(ui.pairs).length === card.options.left.length) this._studySubmit({ pairs: { ...ui.pairs } });
      } else if (card.type === 'card') {
        if (!ui.flipped) this._studyFlip();
      }
    }

    _studyRunWrongIds(run) {
      return run.ids.filter((id) => run.results[id] && this._studyEngine.attemptMissed(run.results[id]));
    }

    // ---------------------------------------------------------------- clock

    _studyResumeClock(run) {
      if (run.resumedAt === null) run.resumedAt = performance.now();
    }

    _studyPauseClock(run) {
      if (run.resumedAt !== null) {
        run.activeMs += performance.now() - run.resumedAt;
        run.resumedAt = null;
      }
    }

    _studyElapsed(run) {
      return run.activeMs + (run.resumedAt === null ? 0 : performance.now() - run.resumedAt);
    }

    _studyTickClock() {
      const q = this.challenge;
      if (!q || q.variant !== 'study' || q.screen !== 'question') return;
      const el = this._id('study-board') && this._id('study-board').querySelector('.sb-clock');
      if (el) el.textContent = fmtClock(this._studyElapsed(q.run));
    }

    // ---------------------------------------------------------------- question screen

    _studyRunStats(run) {
      let graded = 0;
      let correct = 0;
      let points = 0;
      for (const id of run.ids) {
        const r = run.results[id];
        if (!r || !r.graded) continue;
        graded++;
        if (r.correct) correct++;
        points += r.points;
      }
      return { graded, correct, points };
    }

    _studyProgressBar(run, currentIdx) {
      const segs = run.ids
        .map((id, i) => {
          const r = run.results[id];
          let cls = '';
          if (r) cls = !r.graded ? (r.rating === 'know' ? 'is-known' : 'is-fuzzy') : r.correct ? 'is-right' : 'is-wrong';
          if (i === currentIdx) cls += ' is-current';
          return `<li class="${cls.trim()}"></li>`;
        })
        .join('');
      return `<ol class="sb-progress" aria-hidden="true">${segs}</ol>`;
    }

    _studyRenderQuestion() {
      const q = this.challenge;
      const run = q.run;
      const ui = q.ui;
      const card = ui.card;
      const stats = this._studyRunStats(run);
      const head =
        this._studyHead(`第 ${q.index + 1} / ${run.ids.length} 题`, `得分 <b>${stats.points}</b>`) +
        this._studyProgressBar(run, q.index) +
        `<div class="sb-meta"><span>正确率 <b>${fmtPct(stats.graded ? stats.correct / stats.graded : null)}</b>（${stats.correct}/${stats.graded}）</span>` +
        `<span>用时 <b class="sb-clock">${fmtClock(this._studyElapsed(run))}</b></span></div></header>`;
      return (
        head +
        '<div class="sb-body">' +
        this._studyQuestionBody(card, ui) +
        '</div>' +
        this._studyQuestionFoot(card, ui)
      );
    }

    _studyQuestionBody(card, ui) {
      const engine = this._studyEngine;
      const mod = engine.MODULES.find((m) => m.key === card.module);
      let html =
        `<div class="sb-title-row"><h2 class="sb-title" tabindex="-1">${escHtml(mod.title)}</h2>` +
        `<span class="sb-type">${engine.TYPE_LABELS[card.type]}${card.verified ? '' : ' · <span class="sb-unverified">待核实</span>'}</span></div>`;
      if (card.poem) {
        const p = card.poem;
        html +=
          `<figure class="sb-poem"><blockquote>${escHtml(p.text)}</blockquote>` +
          `<figcaption>${escHtml(p.dynasty)} · ${escHtml(p.author)}《${escHtml(p.title)}》</figcaption></figure>`;
      }
      html += `<p class="sb-stem">${escHtml(card.stem)}</p>`;
      html += this._studyHint(card, ui);
      html += this._studyAnswerArea(card, ui);
      if (ui.revealed) html += this._studyReveal(card, ui.result, ui);
      return html;
    }

    _studyHint(card, ui) {
      if (ui.revealed) return '';
      const touch = typeof this._isMobileViewport === 'function' && this._isMobileViewport();
      const hints = {
        locate: () =>
          `${touch ? '轻点' : '点击'}地图落针，只需标出粗略位置，可再点微调；落在答案 ${card.answer.radiusKm} km 判定圈内算对。已隐去地名与省界。`,
        choice: () => '单选，选中即判分；也可按 A–D 作答。',
        order: () => '拖动卡片调整顺序；键盘：Tab 选中卡片，空格拿起，↑ ↓ 移动，再按空格放下。',
        match: () => '先点左侧一项，再点右侧对应项；点已配对的项可取消。全部配好再提交。',
        card: () => '先回忆，再翻面对照，最后自评。',
      };
      return `<p class="sb-hint">${hints[card.type]()}</p>`;
    }

    _studyAnswerArea(card, ui) {
      if (card.type === 'choice') return this._studyChoiceList(card, ui);
      if (card.type === 'order') return this._studyOrderList(card, ui);
      if (card.type === 'match') return this._studyMatchArea(card, ui);
      if (card.type === 'card') return this._studyCardArea(card, ui);
      return '';
    }

    _studyChoiceList(card, ui) {
      const picked = ui.revealed ? this.challenge.run.results[card.id].resp.key : null;
      const items = card.options
        .map((o) => {
          let cls = '';
          let tag = '';
          if (ui.revealed) {
            if (o.key === card.answer) {
              cls = ' is-right';
              tag = '<span class="sb-opt-tag">✓ 正确</span>';
            } else if (o.key === picked) {
              cls = ' is-wrong';
              tag = '<span class="sb-opt-tag">✗ 你的选择</span>';
            }
          }
          return (
            `<li><button type="button" class="sb-option${cls}" data-act="choice" data-key="${escHtml(o.key)}" data-focus="opt-${escHtml(o.key)}"${ui.revealed ? ' disabled' : ''}>` +
            `<span class="sb-opt-key">${escHtml(o.key)}</span><span class="sb-opt-text">${escHtml(o.text)}</span>${tag}</button></li>`
          );
        })
        .join('');
      return `<ul class="sb-options" role="list">${items}</ul>`;
    }

    _studyOrderList(card, ui) {
      if (ui.revealed) {
        const mine = this.challenge.run.results[card.id].resp.order;
        const rows = card.answer
          .map((key, i) => {
            const o = card.options.find((x) => x.key === key);
            const ok = mine[i] === key;
            const yours = mine.indexOf(key) + 1;
            return (
              `<li class="sb-order-item is-revealed ${ok ? 'is-right' : 'is-wrong'}">` +
              `<span class="sb-order-num">${i + 1}</span>` +
              `<span class="sb-order-text">${escHtml(o.text)}${o.sortLabel ? `<span class="sb-sortlabel">${escHtml(o.sortLabel)}</span>` : ''}</span>` +
              `<span class="sb-order-mark">${ok ? '✓' : `你排第 ${yours}`}</span>` +
              (o.ref && this._studyRefResolvable(o.ref, card)
                ? `<button type="button" class="sb-mini" data-act="order-ref" data-key="${escHtml(key)}" data-focus="ref-${escHtml(key)}">在地图上看</button>`
                : '') +
              '</li>'
            );
          })
          .join('');
        return `<p class="sb-label">正确顺序（由早到晚）</p><ol class="sb-order sb-timeline">${rows}</ol>`;
      }
      const rows = ui.order
        .map((key, i) => {
          const o = card.options.find((x) => x.key === key);
          const grabbed = ui.grabbed === key;
          return (
            `<li class="sb-order-item${grabbed ? ' is-grabbed' : ''}" tabindex="0" data-order-key="${escHtml(key)}" data-focus="ord-${escHtml(key)}" ` +
            `aria-roledescription="可排序项" aria-label="${escHtml(o.text)}，第 ${i + 1} 位${grabbed ? '，已拿起' : ''}">` +
            '<span class="sb-drag" aria-hidden="true">⠿</span>' +
            `<span class="sb-order-num">${i + 1}</span><span class="sb-order-text">${escHtml(o.text)}</span></li>`
          );
        })
        .join('');
      return `<ol class="sb-order" aria-label="可排序列表">${rows}</ol>`;
    }

    _studyMatchArea(card, ui) {
      const resp = ui.revealed ? this.challenge.run.results[card.id].resp.pairs : ui.pairs;
      const rightIndex = new Map(card.options.right.map((r, i) => [r.key, i + 1]));
      const leftOf = {};
      for (const [l, r] of Object.entries(resp)) leftOf[r] = l;
      const left = card.options.left
        .map((o, i) => {
          const r = resp[o.key];
          let cls = '';
          let badge = r ? `<span class="sb-pair-badge">${rightIndex.get(r)}</span>` : '';
          if (ui.revealed) {
            const ok = card.answer[o.key] === r;
            cls = ok ? ' is-right' : ' is-wrong';
            badge = ok
              ? `<span class="sb-pair-badge">✓ ${rightIndex.get(r)}</span>`
              : `<span class="sb-pair-badge">✗ 应配 ${rightIndex.get(card.answer[o.key])}</span>`;
          } else if (ui.pickLeft === o.key) {
            cls = ' is-picked';
          }
          return (
            `<li><button type="button" class="sb-match-item${cls}" data-act="match-left" data-key="${escHtml(o.key)}" data-focus="ml-${escHtml(o.key)}"${ui.revealed ? ' disabled' : ''} aria-pressed="${ui.pickLeft === o.key}">` +
            `<span class="sb-opt-key">${String.fromCharCode(65 + i)}</span><span class="sb-opt-text">${escHtml(o.text)}</span>${badge}</button></li>`
          );
        })
        .join('');
      const right = card.options.right
        .map((o, i) => {
          const paired = leftOf[o.key];
          const leftIdx = paired ? card.options.left.findIndex((x) => x.key === paired) : -1;
          return (
            `<li><button type="button" class="sb-match-item is-right-col${paired ? ' is-paired' : ''}" data-act="match-right" data-key="${escHtml(o.key)}" data-focus="mr-${escHtml(o.key)}"${ui.revealed ? ' disabled' : ''}>` +
            `<span class="sb-opt-key">${i + 1}</span><span class="sb-opt-text">${escHtml(o.text)}</span>` +
            (paired ? `<span class="sb-pair-badge">${String.fromCharCode(65 + leftIdx)}</span>` : '') +
            '</button></li>'
          );
        })
        .join('');
      return (
        '<div class="sb-match">' +
        `<ul class="sb-match-col" aria-label="左列">${left}</ul>` +
        `<ul class="sb-match-col" aria-label="右列">${right}</ul>` +
        '</div>'
      );
    }

    _studyCardArea(card, ui) {
      if (!ui.flipped) return '<div class="sb-flash is-front"><p>想好后翻面，看背面的要点。</p></div>';
      const rated = ui.revealed ? this.challenge.run.results[card.id].rating : null;
      const btns = this._studyEngine.CARD_RATINGS.map(
        (r, i) =>
          `<button type="button" class="sb-rate${rated === r ? ' is-on' : ''}" data-act="rate" data-rating="${r}" data-focus="rate-${r}"${ui.revealed ? ' disabled' : ''}>${RATING_LABELS[r]}<kbd>${i + 1}</kbd></button>`
      ).join('');
      return (
        `<div class="sb-flash is-back"><p>${escHtml(card.explanation)}</p></div>` +
        (ui.revealed ? '' : `<div class="sb-rate-row" role="group" aria-label="自评">${btns}</div>`)
      );
    }

    _studyVerdictText(card, result) {
      if (card.type === 'card') return `已记为「${RATING_LABELS[result.rating]}」`;
      if (card.type === 'locate') return `${result.correct ? '答对' : '答错'} · 偏差 ${result.km} km`;
      if (card.type === 'match') return `${result.correct ? '答对' : '答错'} · 配对 ${result.hits}/${card.options.left.length}`;
      return result.correct ? '答对' : '答错';
    }

    _studyReveal(card, result, ui) {
      let verdict = '';
      if (card.type !== 'card') {
        let detail = '';
        if (card.type === 'locate') {
          detail = `正确位置：<b>${escHtml(card.answer.label)}</b>${card.answer.modern ? `（${escHtml(card.answer.modern)}）` : ''}。只按 ${card.answer.radiusKm} km 判定圈计分，图上其他标注只作对照。`;
        } else if (card.type === 'choice') {
          detail = `正确答案：<b>${escHtml(card.answer)}</b>　${escHtml(optionText(card, card.answer))}`;
        } else if (card.type === 'order') {
          detail = `正确顺序：<b>${card.answer.map((k) => escHtml(k)).join(' → ')}</b>`;
        } else if (card.type === 'match') {
          detail = '每组配对见上方标记。';
        }
        verdict =
          `<div class="sb-verdict ${result.correct ? 'is-right' : 'is-wrong'}" tabindex="-1" role="status" data-focus="verdict">` +
          `<span class="sb-verdict-ico" aria-hidden="true">${result.correct ? '✓' : '✗'}</span>` +
          `<div><b>${escHtml(this._studyVerdictText(card, result))}</b>　+${result.points} 分<p>${detail}</p></div></div>`;
      } else {
        verdict = `<div class="sb-verdict is-card" tabindex="-1" role="status" data-focus="verdict"><b>${escHtml(this._studyVerdictText(card, result))}</b></div>`;
      }
      let html = verdict;
      if (card.type !== 'card') html += `<h3 class="sb-sub">解析</h3><p class="sb-text">${escHtml(card.explanation)}</p>`;
      if (card.term) html += this._studyTermWheel(card.term);
      html += `<div class="sb-trap"><span class="sb-tag">易错</span><p>${escHtml(card.trap)}</p></div>`;
      if (card.verifyNote) html += `<div class="sb-note"><span class="sb-tag is-muted">保留</span><p>${escHtml(card.verifyNote)}</p></div>`;
      html += `<p class="sb-exam-point"><span class="sb-tag is-muted">考点</span>${escHtml(card.examPoint)}${card.asOf ? `<span class="sb-asof">核对于 ${escHtml(card.asOf)}</span>` : ''}</p>`;
      html += this._studyMapLinks(card, ui);
      html += this._studySources(card);
      return html;
    }

    _studyMapLinks(card, ui) {
      const drawn = ui ? ui.drawnCount || 0 : 0;
      const topics = ((card.map && card.map.highlight) || []).filter((h) => h.kind === 'topic' && this._studyBank.topics[h.ref]);
      let html = '';
      if (drawn) {
        html += `<div class="sb-maprow"><span>图上已标出 ${drawn} 处</span><button type="button" class="sb-mini" data-act="view-map" data-focus="view-map">在地图上看</button></div>`;
        const roleTag = { answer: '答案', context: '对照', distractor: '干扰' };
        const marks = (ui.drawnLabels || [])
          .map((m) => `<li class="role-${m.role}"><span class="sb-mark-role">${roleTag[m.role] || '对照'}</span>${escHtml(m.label)}</li>`)
          .join('');
        if (marks) html += `<ul class="sb-marks" aria-label="图上标注，均不参与计分">${marks}</ul>`;
      }
      if (ui && ui.geoLayers && ui.geoLayers.size) {
        const layers = [];
        const sources = new Map();
        for (const geo of ui.geoLayers.values()) {
          layers.push(geo.schematic ? `${geo.layer}（示意，不作精确判分）` : geo.layer);
          for (const src of geo.sources || []) sources.set(src.id, src);
        }
        const srcText = Array.from(sources.values())
          .map((src) => {
            const name = escHtml(src.attribution || src.title);
            return src.homepage && /^https?:/.test(src.homepage)
              ? `<a href="${escHtml(src.homepage)}" target="_blank" rel="noopener noreferrer">${name}</a>`
              : name;
          })
          .join(' ');
        html += `<p class="sb-geo-sources">地理图层：${escHtml(layers.join('、'))}。来源：${srcText}</p>`;
      }
      for (const t of topics) {
        html += `<a class="sb-topic" href="topics/${encodeURIComponent(t.ref)}.html" target="_blank" rel="noopener">相关专题：${escHtml(this._studyBank.topics[t.ref])} ↗</a>`;
      }
      return html;
    }

    _studySources(card) {
      const items = (card.sources || [])
        .map((s) => {
          const work = s.w ? this._studyBank.works[s.w] : null;
          const title = work ? work.zh : s.title;
          const url = s.url || (work && work.url) || '';
          const tag = s.w ? '典籍' : SOURCE_TAGS[s.kind] || '资料';
          const text = `${escHtml(title)}${s.loc ? ` · ${escHtml(s.loc)}` : ''}`;
          return (
            `<li><span class="sb-tag is-muted">${tag}</span>` +
            (url ? `<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>` : `<span>${text}</span>`) +
            (s.note || s.checked
              ? `<span class="sb-source-note">${s.note ? escHtml(s.note) : ''}${s.checked ? `${s.note ? ' · ' : ''}核对于 ${escHtml(s.checked)}` : ''}</span>`
              : '') +
            '</li>'
          );
        })
        .join('');
      return `<h3 class="sb-sub">出处</h3><ul class="sb-sources">${items}</ul>`;
    }

    _studyTermWheel(term) {
      const r = 46;
      const ticks = SOLAR_TERMS.map((name, i) => {
        const deg = (i * 15 + 315) % 360;
        const a = ((90 - deg) * Math.PI) / 180;
        const x = 60 + Math.cos(a) * r;
        const y = 60 - Math.sin(a) * r;
        const on = i + 1 === term.index;
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${on ? 4.6 : 2}" class="${on ? 'is-on' : ''}"><title>${name}</title></circle>`;
      }).join('');
      return (
        '<div class="sb-term">' +
        `<svg viewBox="0 0 120 120" width="96" height="96" role="img" aria-label="二十四节气轮：${escHtml(term.name)}，黄经 ${term.longitudeDeg}°">` +
        `<circle cx="60" cy="60" r="${r}" class="sb-term-ring"/>${ticks}` +
        `<text x="60" y="64" text-anchor="middle">${escHtml(term.name)}</text></svg>` +
        `<p>${escHtml(term.name)}：二十四节气第 ${term.index} 个，太阳到达黄经 ${term.longitudeDeg}°。</p></div>`
      );
    }

    _studyQuestionFoot(card, ui) {
      const q = this.challenge;
      const flagged = this._studyStore.isFlagged(card.id);
      let left = '<span class="sb-muted sb-local">记录仅存本机</span>';
      let primary = '';
      if (ui.revealed) {
        const missed = this._studyEngine.attemptMissed(q.run.results[card.id]);
        left = missed ? '<span class="sb-status">✓ 已收入错题本</span>' : '<span class="sb-status is-muted">本题已记录</span>';
        left += `<button type="button" class="sb-flag${flagged ? ' is-on' : ''}" data-act="flag" aria-pressed="${flagged}" data-focus="flag" title="标记题目本身可能有误">⚑ 存疑</button>`;
        const last = q.run.index >= q.run.ids.length;
        primary = `<button type="button" class="sb-primary" data-act="primary" data-focus="primary">${last ? '查看成绩' : '下一题'} <span aria-hidden="true">›</span><kbd>Enter</kbd></button>`;
      } else if (card.type === 'locate') {
        primary = `<button type="button" class="sb-primary" data-act="primary" data-focus="primary"${q.pendingGuess ? '' : ' disabled'}>确认落点<kbd>Enter</kbd></button>`;
      } else if (card.type === 'order') {
        left = `<span class="sb-muted">已排 ${ui.order.length} / ${ui.order.length}</span>`;
        primary = '<button type="button" class="sb-primary" data-act="primary" data-focus="primary">提交顺序<kbd>Enter</kbd></button>';
      } else if (card.type === 'match') {
        const n = Object.keys(ui.pairs).length;
        left = `<span class="sb-muted">已配 ${n} / ${card.options.left.length}</span>`;
        primary = `<button type="button" class="sb-primary" data-act="primary" data-focus="primary"${n === card.options.left.length ? '' : ' disabled'}>提交配对<kbd>Enter</kbd></button>`;
      } else if (card.type === 'card' && !ui.flipped) {
        primary = '<button type="button" class="sb-primary" data-act="primary" data-focus="primary">翻面<kbd>Enter</kbd></button>';
      } else if (card.type === 'card') {
        left = '<span class="sb-muted">自评后进入下一题</span>';
      }
      return `<footer class="sb-foot">${left}${primary}</footer>`;
    }

    // Keep the confirm button in step with the pin preview drawn by js/atlas_quiz.js.
    _studySyncPin() {
      const q = this.challenge;
      if (!q || q.screen !== 'question' || !q.ui || q.ui.revealed) return;
      const btn = this._id('study-board').querySelector('.sb-primary');
      if (btn) btn.disabled = !q.pendingGuess;
      if (q.pendingGuess) this._studyAnnounce('已落针，按 Enter 或再点一次确认');
    }

    // Called from _evaluateLocateClick (js/atlas_quiz.js) for study sessions.
    _studyConfirmPin(svgX, svgY) {
      const q = this.challenge;
      if (!this._studyAcceptsPin()) return;
      const card = q.ui.card;
      const guess = this.projector.toGeo(svgX, svgY);
      const km = this.projector.greatCircleKm(guess, card.answer.coord);
      q.ui.guess = [svgX, svgY];
      this.grpChallenge.innerHTML = '';
      this._studyDrawLocateReveal(card, [svgX, svgY], km);
      this._studySubmit({ km: Math.round(km), guess: guess.map((v) => Math.round(v * 1000) / 1000) });
    }

    _studyDrawLocateReveal(card, guessSvg, km) {
      const [lng0, lat0] = card.answer.coord;
      const [ax, ay] = this.projector.toScreen(lng0, lat0);
      const r = card.answer.radiusKm;
      const [ex] = this.projector.toScreen(lng0 + r / (111 * Math.cos((lat0 * Math.PI) / 180)), lat0);
      const [, ny] = this.projector.toScreen(lng0, lat0 + r / 111);
      const rx = Math.abs(ex - ax);
      const ry = Math.abs(ay - ny);
      this._svgNode(
        'ellipse',
        { class: `score-ring${km <= r ? ' is-hit' : ''}`, cx: ax.toFixed(1), cy: ay.toFixed(1), rx: rx.toFixed(1), ry: ry.toFixed(1) },
        this.grpChallenge
      );
      const tag = this._svgNode(
        'g',
        { 'data-x': (ax - rx * Math.SQRT1_2).toFixed(1), 'data-y': (ay - ry * Math.SQRT1_2).toFixed(1) },
        this.grpChallenge
      );
      this._svgNode('text', { class: 'score-ring-label', x: -2, y: -2 }, tag).textContent = `${r} km 判定圈`;
      this._svgNode(
        'line',
        { class: 'error-line', x1: guessSvg[0].toFixed(1), y1: guessSvg[1].toFixed(1), x2: ax.toFixed(1), y2: ay.toFixed(1) },
        this.grpChallenge
      );
      const aPin = this._svgNode('g', { 'data-x': ax.toFixed(1), 'data-y': ay.toFixed(1) }, this.grpChallenge);
      this._svgNode('circle', { class: 'answer-ink', r: 7.5, transform: 'rotate(-35)' }, aPin);
      this._svgNode('circle', { class: 'answer-dot', r: 1.8 }, aPin);
      const label = this._svgNode('text', { class: 'answer-label study-answer-label', x: 10, y: 3.4 }, aPin);
      const modern = card.answer.modern ? card.answer.modern.replace(/^今/, '') : '';
      label.textContent = this._mapText(modern ? `${card.answer.label}（今${modern}）` : card.answer.label);
      this._drawQuizMark(guessSvg[0], guessSvg[1], true);
      const mark = this.grpChallenge.querySelector('.quiz-mark');
      if (mark) {
        const t = this._svgNode('text', { class: 'study-guess-label', x: 7, y: -6 }, mark);
        t.textContent = this._mapText(`偏差 ${Math.round(km)} km`);
      }
      this._rescaleSvgTypography();
    }

    _studyFlip() {
      const ui = this.challenge.ui;
      ui.flipped = true;
      this._studyApplyLayers(ui.card, true);
      this._studyDrawHighlights(ui.card, 'after');
      this._studySetSnap('full');
      this._studyRender();
      const first = this._id('study-board').querySelector('.sb-rate');
      if (first) first.focus({ preventScroll: true });
    }

    // ---------------------------------------------------------------- finish screen

    _studyRenderFinish() {
      const q = this.challenge;
      const run = q.run;
      const engine = this._studyEngine;
      const stats = this._studyRunStats(run);
      const max = stats.graded * engine.POINTS_PER_QUESTION;
      const byModule = engine.MODULES.map((m) => {
        const ids = run.ids.filter((id) => this._studyBank.byId.get(id).module === m.key);
        if (!ids.length) return '';
        const graded = ids.filter((id) => run.results[id] && run.results[id].graded);
        const right = graded.filter((id) => run.results[id].correct).length;
        return `<tr><th scope="row">${m.title}</th><td>${ids.length}</td><td>${graded.length ? fmtPct(right / graded.length) : '—'}</td></tr>`;
      }).join('');
      const wrong = this._studyRunWrongIds(run);
      const wrongList = wrong
        .map((id) => {
          const c = this._studyBank.byId.get(id);
          return `<li><span class="sb-tag is-muted">${MODULE_SHORT[c.module]}·${engine.TYPE_LABELS[c.type]}</span>${escHtml(c.stem)}</li>`;
        })
        .join('');
      return (
        this._studyHead('本局成绩', '') +
        '</header><div class="sb-body">' +
        `<div class="sb-title-row"><h2 class="sb-title" tabindex="-1">${escHtml(this._studyChoiceTitle(run.choice))}</h2><span class="sb-type">共 ${run.ids.length} 题</span></div>` +
        '<div class="sb-scoreboard">' +
        `<div><span>得分</span><b>${stats.points}</b><small>/ ${max}</small></div>` +
        `<div><span>正确率</span><b>${fmtPct(stats.graded ? stats.correct / stats.graded : null)}</b><small>${stats.correct}/${stats.graded}</small></div>` +
        `<div><span>用时</span><b>${fmtClock(run.activeMs)}</b></div></div>` +
        `<table class="sb-table"><thead><tr><th>题型</th><th>题数</th><th>正确率</th></tr></thead><tbody>${byModule}</tbody></table>` +
        (wrong.length
          ? `<h3 class="sb-sub">本局错题 · ${wrong.length}</h3><ul class="sb-wronglist">${wrongList}</ul>`
          : '<p class="sb-lead">本局没有错题。</p>') +
        '</div><footer class="sb-foot">' +
        '<button type="button" class="sb-ghost" data-act="again" data-focus="again">再来一局</button>' +
        '<button type="button" class="sb-ghost" data-act="review" data-focus="review">错题本</button>' +
        (wrong.length
          ? `<button type="button" class="sb-primary" data-act="primary" data-focus="primary">错题重练 ${wrong.length} 题 <span aria-hidden="true">›</span></button>`
          : '<button type="button" class="sb-primary" data-act="primary" data-focus="primary">返回开局 <span aria-hidden="true">›</span></button>') +
        '</footer>'
      );
    }

    // ---------------------------------------------------------------- wrongbook

    _studyReviewEntries() {
      const f = this.challenge.reviewFilter;
      return this._studyStore
        .wrongbook()
        .filter((e) => this._studyBank.byId.has(e.id) && (f === 'all' || e.module === f));
    }

    // `type` is the card type when the answer was recorded; a card that has since changed type
    // cannot be read with the old response.
    _studyRespSummary(card, resp, type = card.type) {
      if (type !== card.type) return '这道题已改版，旧作答不再显示';
      if (card.type === 'locate') return `你点：偏差 <b>${Math.round(Number(resp.km))} km</b>　正确：<b class="is-right">${escHtml(card.answer.label)}</b>`;
      if (card.type === 'choice') return `你选：<b>${escHtml(resp.key)}</b>　正确：<b class="is-right">${escHtml(card.answer)}　${escHtml(optionText(card, card.answer))}</b>`;
      if (card.type === 'order') return `你排：<b>${escHtml(resp.order.join('→'))}</b>　正确：<b class="is-right">${escHtml(card.answer.join('→'))}</b>`;
      if (card.type === 'match') {
        const hits = card.options.left.filter((l) => resp.pairs[l.key] === card.answer[l.key]).length;
        return `配对：<b>对 ${hits}/${card.options.left.length}</b>`;
      }
      return `自评：<b>${RATING_LABELS[resp.rating] || ''}</b>`;
    }

    _studyRenderReview() {
      const engine = this._studyEngine;
      const store = this._studyStore;
      const stats = store.moduleStats();
      const book = store.wrongbook().filter((e) => this._studyBank.byId.has(e.id));
      const wrongBy = {};
      for (const e of book) wrongBy[e.module] = (wrongBy[e.module] || 0) + 1;
      let totA = 0;
      let totC = 0;
      const rows = engine.MODULES.map((m) => {
        const s = stats[m.key];
        totA += s.answered;
        totC += s.correct;
        const pct = s.accuracy === null ? 0 : Math.round(s.accuracy * 100);
        return (
          `<tr><th scope="row">${m.title}</th><td>${s.answered}</td>` +
          `<td><span class="sb-bar${s.accuracy !== null && s.accuracy < 0.65 ? ' is-weak' : ''}"><i style="width:${pct}%"></i></span>${fmtPct(s.accuracy)}</td>` +
          `<td>${wrongBy[m.key] || 0}</td></tr>`
        );
      }).join('');
      const sessions = store.sessionSummaries().slice(-10);
      const bars = sessions
        .map((s, i) => {
          const h = s.accuracy === null ? 4 : Math.max(4, Math.round(s.accuracy * 28));
          return `<i class="${i === sessions.length - 1 ? 'is-last' : ''}" style="height:${h}px" title="${fmtPct(s.accuracy)}"></i>`;
        })
        .join('');
      const recentAvg = (() => {
        const g = sessions.reduce((a, s) => a + s.graded, 0);
        const c = sessions.reduce((a, s) => a + s.correct, 0);
        return g ? c / g : null;
      })();
      const f = this.challenge.reviewFilter;
      const chips = [['all', `全部 ${book.length}`]]
        .concat(engine.MODULE_KEYS.map((m) => [m, `${MODULE_SHORT[m]} ${wrongBy[m] || 0}`]))
        .map(([k, label]) => `<button type="button" class="sb-chip${f === k ? ' is-on' : ''}" data-act="review-filter" data-filter="${k}" aria-pressed="${f === k}" data-focus="rf-${k}">${label}</button>`)
        .join('');
      const entries = this._studyReviewEntries();
      const list = entries
        .map((e) => {
          const c = this._studyBank.byId.get(e.id);
          return (
            `<li class="sb-wrong" data-wrong-id="${escHtml(e.id)}">` +
            `<div class="sb-wrong-top"><span class="sb-tag is-muted">${engine.MODULES.find((m) => m.key === c.module).title} · ${engine.TYPE_LABELS[c.type]}</span>` +
            `<span class="sb-wrong-count">错 ${e.wrongCount} 次</span><span class="sb-muted">${fmtDay(e.lastWrongAt)}</span>` +
            `<span class="sb-wrong-acts"><button type="button" class="sb-mini" data-act="redo-one" data-id="${escHtml(e.id)}" data-focus="redo-${escHtml(e.id)}">重做</button>` +
            `<button type="button" class="sb-mini" data-act="detail" data-id="${escHtml(e.id)}" data-focus="detail-${escHtml(e.id)}">看解析</button>` +
            `<button type="button" class="sb-mini is-muted" data-act="remove" data-id="${escHtml(e.id)}" data-focus="rm-${escHtml(e.id)}">移出</button></span></div>` +
            `<p class="sb-wrong-stem">${escHtml(c.stem)}</p>` +
            `<p class="sb-wrong-resp">${this._studyRespSummary(c, e.lastResp, e.type)}</p>` +
            `<p class="sb-wrong-trap"><span class="sb-tag">易错</span>${escHtml(c.trap)}</p></li>`
          );
        })
        .join('');
      return (
        this._studyHead('复盘', `累计 ${store.totalAnswered()} 题`) +
        '</header><div class="sb-body">' +
        `<div class="sb-title-row"><h2 class="sb-title" tabindex="-1">错题本</h2><span class="sb-type">${book.length} 题待复习</span></div>` +
        this._studyStorageNote() +
        `<table class="sb-table"><thead><tr><th>题型</th><th>已答</th><th>正确率</th><th>错题</th></tr></thead><tbody>${rows}` +
        `<tr class="is-total"><th scope="row">合计</th><td>${totA}</td><td>${fmtPct(totA ? totC / totA : null)}</td><td>${book.length}</td></tr></tbody></table>` +
        (sessions.length
          ? `<div class="sb-recent"><span>近 ${sessions.length} 局<b>${fmtPct(recentAvg)}</b></span><span class="sb-bars" aria-hidden="true">${bars}</span><span>最近一局<b>${fmtPct(sessions[sessions.length - 1].accuracy)}</b></span></div>`
          : '') +
        `<div class="sb-chips" role="group" aria-label="按题型筛选">${chips}</div>` +
        (entries.length ? `<ul class="sb-wrongbook">${list}</ul>` : '<p class="sb-lead">这里还没有错题。</p>') +
        '<div class="sb-data-row"><button type="button" class="sb-link" data-act="export" data-focus="export">导出 JSON</button>' +
        `<button type="button" class="sb-link is-danger" data-act="clear" data-focus="clear">${this.challenge.confirmClear ? '再点一次确认清空' : '清空记录'}</button></div>` +
        '</div><footer class="sb-foot">' +
        '<button type="button" class="sb-ghost" data-act="back-start" data-focus="back-start">‹ 开局</button>' +
        `<button type="button" class="sb-primary" data-act="primary" data-focus="primary"${entries.length ? '' : ' disabled'}>错题重练 ${entries.length} 题 <span aria-hidden="true">›</span></button>` +
        '</footer>'
      );
    }

    _studyRenderDetail() {
      const q = this.challenge;
      const card = this._studyBank.byId.get(q.detailId);
      const entry = this._studyStore.wrongbook().find((e) => e.id === card.id);
      const engine = this._studyEngine;
      const mod = engine.MODULES.find((m) => m.key === card.module);
      let answer = '';
      if (card.type === 'choice') answer = `正确答案：<b>${escHtml(card.answer)}</b>　${escHtml(optionText(card, card.answer))}`;
      else if (card.type === 'locate') answer = `正确位置：<b>${escHtml(card.answer.label)}</b>${card.answer.modern ? `（${escHtml(card.answer.modern)}）` : ''}`;
      else if (card.type === 'order') answer = `正确顺序：${card.answer.map((k) => escHtml(optionText(card, k))).join(' → ')}`;
      else if (card.type === 'match') answer = card.options.left.map((l) => `${escHtml(l.text)} — ${escHtml(matchSide(card, 'right', card.answer[l.key]))}`).join('<br>');
      return (
        this._studyHead('看解析', '') +
        '</header><div class="sb-body">' +
        `<div class="sb-title-row"><h2 class="sb-title" tabindex="-1">${escHtml(mod.title)}</h2><span class="sb-type">${engine.TYPE_LABELS[card.type]}</span></div>` +
        (card.poem ? `<figure class="sb-poem"><blockquote>${escHtml(card.poem.text)}</blockquote><figcaption>${escHtml(card.poem.dynasty)} · ${escHtml(card.poem.author)}《${escHtml(card.poem.title)}》</figcaption></figure>` : '') +
        `<p class="sb-stem">${escHtml(card.stem)}</p>` +
        (entry ? `<p class="sb-wrong-resp">${this._studyRespSummary(card, entry.lastResp, entry.type)}</p>` : '') +
        (answer ? `<div class="sb-verdict is-card"><p>${answer}</p></div>` : '') +
        `<h3 class="sb-sub">${card.type === 'card' ? '背面' : '解析'}</h3><p class="sb-text">${escHtml(card.explanation)}</p>` +
        `<div class="sb-trap"><span class="sb-tag">易错</span><p>${escHtml(card.trap)}</p></div>` +
        (card.verifyNote ? `<div class="sb-note"><span class="sb-tag is-muted">保留</span><p>${escHtml(card.verifyNote)}</p></div>` : '') +
        this._studyMapLinks(card, q.detailUi) +
        this._studySources(card) +
        '</div><footer class="sb-foot">' +
        `<button type="button" class="sb-ghost" data-act="redo-one" data-id="${escHtml(card.id)}" data-focus="redo">重做此题</button>` +
        '<button type="button" class="sb-primary" data-act="primary" data-focus="primary">‹ 返回错题本</button></footer>'
      );
    }

    _studyOpenDetail(id) {
      const card = this._studyBank.byId.get(id);
      const q = this.challenge;
      q.detailUi = { card, drawnCount: 0 };
      this._studyShow('detail', { detailId: id });
      this._studyGroup().innerHTML = '';
      this._studyMoveMap(card);
      this._studyDrawHighlights(card, 'after', q.detailUi);
      if (card.type === 'locate') this._studyDrawPin(card.answer.coord, card.answer.label, 'answer');
    }

    _studyExport() {
      const blob = new Blob([this._studyStore.exportJson()], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `jiangshan-kaogong-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }

    // ---------------------------------------------------------------- input

    _studyOnClick(e) {
      const btn = e.target.closest('[data-act]');
      if (!btn || btn.disabled) return;
      const q = this.challenge;
      if (!q || q.variant !== 'study') return;
      const act = btn.getAttribute('data-act');
      const key = btn.getAttribute('data-key');
      const ui = q.ui;
      switch (act) {
        case 'close':
          this.stopChallenge();
          return;
        case 'snap':
          if (!this._studyGrabMoved) this._studyCycleSnap();
          return;
        case 'primary':
          this._studyPrimary();
          return;
        case 'choice-module':
          q.setup.choice = btn.getAttribute('data-module');
          q.setup.priority = q.setup.priority && this._studyWrongIds(q.setup.choice).length > 0;
          this._studyRender();
          return;
        case 'count':
          q.setup.count = Number(btn.getAttribute('data-count'));
          this._studyRender();
          return;
        case 'priority':
          q.setup.priority = !q.setup.priority;
          this._studyRender();
          return;
        case 'resume':
          this._studyResume();
          return;
        case 'review':
          q.confirmClear = false;
          this._studyShow('review');
          return;
        case 'back-start':
          this._studyShow('start', { finished: false });
          return;
        case 'again':
          this._studyShow('start', { finished: false });
          return;
        case 'review-filter':
          q.reviewFilter = btn.getAttribute('data-filter');
          this._studyRender();
          this._studyDrawReviewPins();
          return;
        case 'redo-one':
          this._studyStartRun({ choice: 'redo', ids: [btn.getAttribute('data-id')] });
          return;
        case 'detail':
          this._studyOpenDetail(btn.getAttribute('data-id'));
          return;
        case 'remove':
          this._studyStore.removeFromWrongbook(btn.getAttribute('data-id'));
          this._studyRender();
          this._studyDrawReviewPins();
          return;
        case 'export':
          this._studyExport();
          return;
        case 'clear':
          if (!q.confirmClear) {
            q.confirmClear = true;
            this._studyRender();
            return;
          }
          q.confirmClear = false;
          this._studyStore.clear();
          this._studyRender();
          this._studyDrawReviewPins();
          return;
        case 'choice':
          if (ui && !ui.revealed) this._studySubmit({ key });
          return;
        case 'match-left':
          this._studyMatchPickLeft(key);
          return;
        case 'match-right':
          this._studyMatchPickRight(key);
          return;
        case 'rate':
          if (ui && !ui.revealed) this._studySubmit({ rating: btn.getAttribute('data-rating') });
          return;
        case 'flag':
          this._studyStore.toggleFlag(ui.card.id);
          this._studyRender();
          return;
        case 'view-map':
          this._studyFrameDrawn();
          return;
        case 'order-ref':
          this._studyFlyToRef(ui.card.options.find((o) => o.key === key).ref, ui.card);
          return;
        default:
          return;
      }
    }

    _studyMatchPickLeft(key) {
      const ui = this.challenge.ui;
      if (!ui || ui.revealed) return;
      if (ui.pairs[key] && ui.pickLeft !== key) {
        delete ui.pairs[key];
        ui.pickLeft = key;
      } else {
        ui.pickLeft = ui.pickLeft === key ? null : key;
      }
      this._studyRender();
    }

    _studyMatchPickRight(key) {
      const ui = this.challenge.ui;
      if (!ui || ui.revealed) return;
      const owner = Object.keys(ui.pairs).find((l) => ui.pairs[l] === key);
      if (!ui.pickLeft) {
        if (owner) {
          delete ui.pairs[owner];
          this._studyRender();
        }
        return;
      }
      if (owner) delete ui.pairs[owner];
      ui.pairs[ui.pickLeft] = key;
      const card = ui.card;
      const next = card.options.left.find((l) => !ui.pairs[l.key]);
      ui.pickLeft = null;
      this._studyRender();
      const focusTo = next
        ? this._id('study-board').querySelector(`[data-focus="ml-${next.key}"]`)
        : this._id('study-board').querySelector('.sb-primary');
      if (focusTo) focusTo.focus({ preventScroll: true });
      this._studyAnnounce(`已配对 ${Object.keys(ui.pairs).length} / ${card.options.left.length}`);
    }

    _studyOnKeyDown(e) {
      const q = this.challenge;
      if (!q || q.variant !== 'study' || e.isComposing) return;
      const ui = q.ui;
      const target = e.target;
      const item = target.closest && target.closest('.sb-order-item');
      if (item && ui && !ui.revealed) {
        this._studyOrderKey(e, item.getAttribute('data-order-key'));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.stopChallenge();
        return;
      }
      const onControl = target.closest && target.closest('button, a, input, select, textarea');
      if (e.key === 'Enter' && !onControl) {
        e.preventDefault();
        this._studyPrimary();
        return;
      }
      if (!ui || ui.revealed || e.metaKey || e.ctrlKey || e.altKey) return;
      const card = ui.card;
      if (card.type === 'choice') {
        const k = e.key.toUpperCase();
        const idx = /^[1-9]$/.test(k) ? Number(k) - 1 : k.length === 1 ? k.charCodeAt(0) - 65 : -1;
        const opt = card.options[idx];
        if (opt) {
          e.preventDefault();
          this._studySubmit({ key: opt.key });
        }
      } else if (card.type === 'card' && ui.flipped && /^[1-3]$/.test(e.key)) {
        e.preventDefault();
        this._studySubmit({ rating: this._studyEngine.CARD_RATINGS[Number(e.key) - 1] });
      }
    }

    _studyOrderKey(e, key) {
      const ui = this.challenge.ui;
      const idx = ui.order.indexOf(key);
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        if (ui.grabbed === key) {
          ui.grabbed = null;
          this._studyAnnounce(`已放下，位于第 ${idx + 1} 位`);
        } else {
          ui.grabbed = key;
          ui.grabStart = idx;
          this._studyAnnounce(`已拿起，当前第 ${idx + 1} 位，用 ↑ ↓ 移动，空格放下`);
        }
        this._studyRender();
        return;
      }
      if (e.key === 'Escape' && ui.grabbed === key) {
        e.preventDefault();
        ui.order.splice(idx, 1);
        ui.order.splice(ui.grabStart, 0, key);
        ui.grabbed = null;
        this._studyRender();
        this._studyAnnounce(`已取消，回到第 ${ui.grabStart + 1} 位`);
        return;
      }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && ui.grabbed === key) {
        e.preventDefault();
        const to = idx + (e.key === 'ArrowUp' ? -1 : 1);
        if (to < 0 || to >= ui.order.length) return;
        ui.order.splice(idx, 1);
        ui.order.splice(to, 0, key);
        this._studyRender();
        this._studyAnnounce(`第 ${to + 1} 位`);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const to = idx + (e.key === 'ArrowUp' ? -1 : 1);
        const el = this._id('study-board').querySelector(`[data-focus="ord-${ui.order[to]}"]`);
        if (el) el.focus();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        this.stopChallenge();
      }
    }

    // Pointer drag for order items; keyboard reordering lives in _studyOrderKey.
    _studyOnPointerDown(e) {
      const q = this.challenge;
      if (!q || q.variant !== 'study') return;
      const grab = e.target.closest('.sb-grab');
      if (grab) {
        this._studyStartSnapDrag(e, grab);
        return;
      }
      const item = e.target.closest('.sb-order-item');
      if (!item || !q.ui || q.ui.revealed || item.classList.contains('is-revealed') || e.button !== 0) return;
      const list = item.parentElement;
      const key = item.getAttribute('data-order-key');
      const startY = e.clientY;
      let moved = false;
      e.preventDefault();
      // Listen on window: moving the dragged node in the DOM drops any pointer capture on it.
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!moved && Math.abs(ev.clientY - startY) < 4) return;
        if (!moved) {
          moved = true;
          item.classList.add('is-dragging');
          this._studyHoverRef(key, true);
        }
        let before = null;
        for (const s of list.children) {
          if (s === item) continue;
          const r = s.getBoundingClientRect();
          if (ev.clientY < r.top + r.height / 2) {
            before = s;
            break;
          }
        }
        if (before !== item.nextSibling && before !== item) list.insertBefore(item, before);
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!moved) {
          item.focus();
          return;
        }
        this._studyHoverRef(key, false);
        q.ui.order = Array.from(list.children).map((n) => n.getAttribute('data-order-key'));
        this._studyRender();
        const el = this._id('study-board').querySelector(`[data-focus="ord-${key}"]`);
        if (el) el.focus({ preventScroll: true });
        this._studyAnnounce(`已放到第 ${q.ui.order.indexOf(key) + 1} 位`);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    }

    _studyOnHover(e, on) {
      const item = e.target.closest && e.target.closest('.sb-order-item');
      if (!item || item.classList.contains('is-dragging')) return;
      const ui = this.challenge && this.challenge.ui;
      if (!ui || ui.card.type !== 'order') return;
      this._studyHoverRef(item.getAttribute('data-order-key'), on);
    }

    // While ordering, hovering an event lights its place without naming it or giving the year.
    _studyHoverRef(key, on) {
      const g = this._studyGroup();
      const old = g.querySelector('.study-hover');
      if (old) old.remove();
      if (!on) return;
      const ui = this.challenge.ui;
      const opt = ui.card.options.find((o) => o.key === key);
      if (!opt || !opt.ref) return;
      const r = this._studyResolveSync(opt.ref, this._studyCardYear(ui.card));
      const pt = r && r.points.find(inBounds);
      if (!pt) return;
      const [x, y] = this.projector.toScreen(pt[0], pt[1]);
      const pin = this._svgNode('g', { class: 'study-hover', 'data-x': x.toFixed(1), 'data-y': y.toFixed(1) }, g);
      this._svgNode('circle', { r: 7, class: 'study-hover-ring' }, pin);
      this._svgNode('circle', { r: 1.8, class: 'study-hover-dot' }, pin);
      this._rescaleSvgTypography();
    }

    // ---------------------------------------------------------------- mobile drawer

    _studySetSnap(snap) {
      const board = this._id('study-board');
      if (board) {
        board.setAttribute('data-snap', snap);
        board.style.height = '';
      }
    }

    _studyCycleSnap() {
      const board = this._id('study-board');
      const order = ['peek', 'mid', 'full'];
      const cur = order.indexOf(board.getAttribute('data-snap'));
      this._studySetSnap(order[(cur + 1) % order.length]);
    }

    _studyStartSnapDrag(e, grab) {
      const board = this._id('study-board');
      const startY = e.clientY;
      const startH = board.getBoundingClientRect().height;
      this._studyGrabMoved = false;
      grab.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dy = ev.clientY - startY;
        if (Math.abs(dy) > 6) this._studyGrabMoved = true;
        if (this._studyGrabMoved) board.style.height = `${Math.max(120, startH - dy)}px`;
      };
      const up = () => {
        grab.removeEventListener('pointermove', move);
        grab.removeEventListener('pointerup', up);
        grab.removeEventListener('pointercancel', up);
        if (!this._studyGrabMoved) return;
        const h = board.getBoundingClientRect().height;
        const vh = window.innerHeight;
        const targets = { peek: 150, mid: Math.min(vh * 0.5, 440), full: Math.min(vh * 0.72, 600) };
        let best = 'mid';
        for (const k of Object.keys(targets)) if (Math.abs(targets[k] - h) < Math.abs(targets[best] - h)) best = k;
        this._studySetSnap(best);
      };
      grab.addEventListener('pointermove', move);
      grab.addEventListener('pointerup', up);
      grab.addEventListener('pointercancel', up);
    }

    // ---------------------------------------------------------------- map: layers & camera

    _studyGroup() {
      if (!this._grpStudy) this._grpStudy = this._id('grp-study');
      return this._grpStudy;
    }

    _studyMapOverlay(on) {
      const vf = this._id('viewport-frame');
      let el = this._id('study-map-chip');
      if (!on) {
        if (el) el.remove();
        return;
      }
      if (!el && vf) {
        el = document.createElement('div');
        el.id = 'study-map-chip';
        el.className = 'is-hidden';
        el.setAttribute('aria-live', 'polite');
        vf.appendChild(el);
      }
    }

    _studySetMapChip(text) {
      const el = this._id('study-map-chip');
      if (!el) return;
      el.textContent = text ? (this.locale === 'zh-tw' ? this._zh(text) : text) : '';
      el.classList.toggle('is-hidden', !text);
    }

    _studyApplyLayers(card, revealed) {
      const vf = this._id('viewport-frame');
      const blind = card.type === 'locate' && !revealed;
      if (vf) vf.classList.toggle('is-study-blind', blind);
      this.grpSettlements.classList.toggle('is-hidden', !revealed || !this._studyChecked('chk-settlements'));
      if (this.grpMilestones) this.grpMilestones.classList.toggle('is-hidden', !revealed || !this._studyChecked('chk-milestones'));
      const prov = this._id('grp-provinces');
      if (prov) prov.classList.toggle('is-hidden', blind || !this._studyChecked('chk-provinces'));
      if (!revealed) this._studySetMapChip(blind ? '盲图：已隐去地名、省界与搜索' : card.map ? '作答中：地名已隐去' : '');
      else this._studySetMapChip('');
    }

    _studyRestoreLayers() {
      const vf = this._id('viewport-frame');
      if (vf) vf.classList.remove('is-study-blind');
      if (this.challenge && this.challenge.variant === 'study') {
        this.grpSettlements.classList.add('is-hidden');
      } else {
        this.grpSettlements.classList.toggle('is-hidden', !this._studyChecked('chk-settlements'));
      }
      if (this.grpMilestones) this.grpMilestones.classList.toggle('is-hidden', !this._studyChecked('chk-milestones'));
      const prov = this._id('grp-provinces');
      if (prov) prov.classList.toggle('is-hidden', !this._studyChecked('chk-provinces'));
      this._studySetMapChip('');
    }

    _studyChecked(id) {
      const el = this._id(id);
      return !el || el.checked;
    }

    _studyPrcYear() {
      const prc = this.dynasties.find((d) => d.key === 'prc');
      return prc ? prc.focusYear : this.maxYear;
    }

    _studyCardYear(card) {
      return card.map && Number.isFinite(card.map.year) ? card.map.year : this._studyPrcYear();
    }

    _studyMoveMap(card) {
      if (!card.map) return;
      const year = this._studyCardYear(card);
      this.jumpToYear(Math.max(this.minYear, Math.min(this.maxYear, year)));
      const f = card.map.focus;
      if (f && inBounds(f.center) && Number.isFinite(f.zoom)) {
        this._studyCameraTo(f.center, Math.max(1, Math.min(8, f.zoom)));
      } else if (card.type === 'locate') {
        this.resetCamera();
      }
    }

    // The map area left visible by the board: the whole frame on desktop, above the drawer on phones.
    _studyVisibleFrac() {
      const vf = this._id('viewport-frame');
      const board = this._id('study-board');
      if (!vf || !board || !this._isMobileViewport()) return { top: 0, bottom: 1 };
      const vr = vf.getBoundingClientRect();
      const br = board.getBoundingClientRect();
      if (!vr.height || br.top >= vr.bottom) return { top: 0, bottom: 1 };
      return { top: 0.04, bottom: Math.max(0.3, (br.top - vr.top - 12) / vr.height) };
    }

    _studyAspect() {
      return typeof this._getViewportAspect === 'function' ? this._getViewportAspect() : 0.7;
    }

    _studyCameraTo(center, zoom) {
      const [cx, cy] = this.projector.toScreen(center[0], center[1]);
      const w = 1000 / zoom;
      const h = w * this._studyAspect();
      const frac = this._studyVisibleFrac();
      const mid = (frac.top + frac.bottom) / 2;
      this._animateCameraTo({ x: cx - w / 2, y: cy - h * mid, w, h, zoom });
    }

    _studyFitScreenPoints(pts, { onlyIfHidden = false, maxZoom = 6 } = {}) {
      if (!pts.length) return false;
      const frac = this._studyVisibleFrac();
      const aspect = this._studyAspect();
      const cam = this._cameraTarget || this.camera;
      if (onlyIfHidden) {
        const allVisible = pts.every(
          ([x, y]) =>
            x > cam.x + cam.w * 0.06 &&
            x < cam.x + cam.w * 0.94 &&
            y > cam.y + cam.h * (frac.top + 0.04) &&
            y < cam.y + cam.h * (frac.bottom - 0.04)
        );
        if (allVisible) return false;
      }
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const usableH = Math.max(0.25, frac.bottom - frac.top) * 0.8;
      let w = Math.max((maxX - minX) / 0.76, (maxY - minY) / (aspect * usableH), 1000 / maxZoom);
      w = Math.min(w, 1150);
      const h = w * aspect;
      const mid = (frac.top + frac.bottom) / 2;
      this._animateCameraTo({ x: (minX + maxX) / 2 - w / 2, y: (minY + maxY) / 2 - h * mid, w, h, zoom: 1000 / w });
      return true;
    }

    _studyFrameAfterReveal(card) {
      const pts = [];
      const ui = this.challenge.ui;
      if (ui.guess) pts.push(ui.guess);
      if (card.type === 'locate') pts.push(this.projector.toScreen(...card.answer.coord));
      for (const p of ui.drawnPoints || []) pts.push(p);
      this._studyFitScreenPoints(pts, { onlyIfHidden: true });
    }

    _studyFrameDrawn() {
      const q = this.challenge;
      const ui = q.screen === 'detail' ? q.detailUi : q.ui;
      if (!ui) return;
      const pts = (ui.drawnPoints || []).slice();
      if (ui.guess) pts.push(ui.guess);
      if (ui.card.type === 'locate') pts.push(this.projector.toScreen(...ui.card.answer.coord));
      if (this._isMobileViewport()) this._studySetSnap('peek');
      this._studyFitScreenPoints(pts);
    }

    _studyFlyToRef(ref, card) {
      const r = this._studyResolveSync(ref, this._studyCardYear(card));
      if (!r) return;
      if (Number.isFinite(r.year)) this.jumpToYear(Math.max(this.minYear, Math.min(this.maxYear, r.year)));
      const pts = r.points.filter(inBounds).map((p) => this.projector.toScreen(p[0], p[1]));
      if (this._isMobileViewport()) this._studySetSnap('peek');
      this._studyFitScreenPoints(pts, { maxZoom: 4 });
    }

    // ---------------------------------------------------------------- map: reference resolution

    _studyRefResolvable(ref, card) {
      const r = this._studyResolveSync(ref, this._studyCardYear(card));
      return Boolean(r && r.points.some(inBounds));
    }

    // Resolves a highlight reference ({kind, ref, ...}) against the map data loaded on the page.
    // Returns null when the reference does not resolve; study-geo refs resolve asynchronously.
    _studyResolveSync(h, year) {
      const P = Ctrl;
      switch (h.kind) {
        case 'province': {
          const p = this.provinces.find((x) => x.code === h.ref);
          if (!p) return null;
          return { label: p.title, points: [p.hub], lines: [], areas: p.rings.flat() };
        }
        case 'milestone': {
          const [dk, yr] = String(h.ref).split(':');
          const d = this.dynasties.find((x) => x.key === dk);
          const m = d && d.milestones.find((x) => x.year === Number(yr));
          if (!m) return null;
          return { label: `${yearLabel(m.year)} ${m.site}`, points: [m.coord], lines: [], areas: [], year: m.year };
        }
        case 'event': {
          const ev = (P.PLACE_LANDMARK_EVENTS || []).find((x) => x.id === h.ref);
          if (!ev) return null;
          return { label: `${yearLabel(ev.year)} ${ev.site}`, points: [ev.coord], lines: [], areas: [], year: ev.year };
        }
        case 'gazetteer': {
          const g = (P.PLACE_GAZETTEER || []).find((x) => x.name === h.ref);
          return g ? { label: g.name, points: [g.coord], lines: [], areas: [] } : null;
        }
        case 'settlement': {
          const i = String(h.ref).indexOf(':');
          const d = this.dynasties.find((x) => x.key === String(h.ref).slice(0, i));
          const s = d && d.settlements.find((x) => x.ancient === String(h.ref).slice(i + 1));
          return s ? { label: s.ancient, points: [s.coord], lines: [], areas: [] } : null;
        }
        case 'pass': {
          const p = (P.STRATEGIC_PASSES || []).find((x) => x.key === h.ref);
          return p ? { label: p.ancientZh, points: [p.coord], lines: [], areas: [] } : null;
        }
        case 'journey':
        case 'story': {
          const src =
            h.kind === 'journey'
              ? (P.HISTORICAL_JOURNEYS || []).find((x) => x.key === h.ref)
              : (P.PERSON_PROFILES || []).find((x) => x.key === h.ref && x.isStory);
          if (!src || !Array.isArray(src.stops)) return null;
          const idxs = Array.isArray(h.stops) ? h.stops : src.stops.map((_, i) => i);
          const stops = idxs.map((i) => src.stops[i]).filter((s) => s && Array.isArray(s.coord));
          if (!stops.length) return null;
          return {
            label: src.shortZh || src.zh,
            points: stops.map((s) => s.coord),
            pointLabels: stops.map((s) => s.ancientZh || s.titleZh || ''),
            numbered: true,
            lines: stops.length > 1 ? [stops.map((s) => s.coord)] : [],
            areas: [],
            year: stops.length === 1 && Number.isFinite(stops[0].year) ? stops[0].year : undefined,
          };
        }
        case 'label': {
          const labels = ((this.hydroData && this.hydroData.labels) || []).filter(
            (l) => String(l.zh).replace(/\s+/g, '') === h.ref && this._isHydroVisible(l, year)
          );
          if (!labels.length) return null;
          return { label: h.ref, points: labels.map((l) => l.coord), lines: [], areas: [], textOnly: true };
        }
        case 'river': {
          const rivers = ((this.hydroData && this.hydroData.rivers) || []).filter((r) => r.name === h.ref && this._isHydroVisible(r, year));
          if (!rivers.length) return null;
          return { label: null, points: [], lines: rivers.flatMap((r) => r.lines), areas: [] };
        }
        case 'lake': {
          const lakes = ((this.hydroData && this.hydroData.lakes) || []).filter((l) => l.name === h.ref && this._isHydroVisible(l, year));
          if (!lakes.length) return null;
          return { label: null, points: [], lines: [], areas: lakes.flatMap((l) => l.rings) };
        }
        case 'point':
          return Array.isArray(h.coord) ? { label: h.label || '', points: [h.coord], lines: [], areas: [] } : null;
        default:
          return null;
      }
    }

    _studyResolve(h, year, depth = 0) {
      if (h.kind !== 'study-geo') return Promise.resolve(this._studyResolveSync(h, year));
      return this._studyResolveGeo(h, year, depth).catch(() => null);
    }

    _studyGeoModule() {
      if (!this._studyGeoPromise) {
        this._studyGeoPromise = this._studyImport(GEO_ENTRY).then(
          (m) => m.layers,
          (err) => {
            this._studyGeoPromise = null;
            throw err;
          }
        );
      }
      return this._studyGeoPromise;
    }

    _studyGeoLayer(layerId) {
      this._studyGeoLayers = this._studyGeoLayers || new Map();
      if (!this._studyGeoLayers.has(layerId)) {
        const p = this._studyGeoModule().then((layers) => {
          const layer = layers[layerId];
          if (!layer) {
            const err = new Error(`Unknown study-geo layer ${layerId}`);
            err.code = 'STUDY_GEO_UNKNOWN_LAYER';
            throw err;
          }
          return layer.load().then((fc) => ({ layer, fc }));
        });
        p.catch(() => this._studyGeoLayers.delete(layerId));
        this._studyGeoLayers.set(layerId, p);
      }
      return this._studyGeoLayers.get(layerId);
    }

    _studyResolveGeo(h, year, depth) {
      const ref = String(h.ref);
      const i = ref.indexOf(':');
      const layerId = ref.slice(0, i);
      const featureId = ref.slice(i + 1);
      return this._studyGeoLayer(layerId).then(({ layer, fc }) => {
        const f = (fc.features || []).find((x) => x.id === featureId);
        if (!f) return null;
        const props = f.properties || {};
        const out = {
          label: h.label || props.name || '',
          points: [],
          lines: [],
          areas: [],
          schematic: Boolean(props.schematic),
          clip: GEO_CLIP_LAYERS.has(layerId),
          geo: { layer: layer.label, schematic: Boolean(props.schematic), sources: layer.sources },
        };
        const g = f.geometry;
        if (g) {
          if (g.type === 'Point') out.points.push(g.coordinates);
          else if (g.type === 'MultiPoint') out.points.push(...g.coordinates);
          else if (g.type === 'LineString') out.lines.push(g.coordinates);
          else if (g.type === 'MultiLineString') out.lines.push(...g.coordinates);
          else if (g.type === 'Polygon') out.areas.push(...g.coordinates);
          else if (g.type === 'MultiPolygon') out.areas.push(...g.coordinates.flat());
        }
        const rivers = (this.hydroData && this.hydroData.rivers) || [];
        out.missing = 0;
        for (const hr of props.hydroRefs || []) {
          const r = rivers[hr.index];
          if (!r || r.name !== hr.name) out.missing++;
          else if (this._isHydroVisible(r, year)) out.lines.push(...r.lines);
        }
        for (const code of props.provinceCodes || []) {
          const p = this.provinces.find((x) => x.code === code);
          if (p) out.areas.push(...p.rings.flat());
          else out.missing++;
        }
        // A dependency that fails to load rejects, so the caller can offer a retry; a reference that
        // loads but names nothing stays a counted gap.
        const nested =
          depth < 2
            ? (props.refs || []).map((r) =>
                this._studyResolveGeo({ kind: 'study-geo', ref: r }, year, depth + 1).catch((err) => {
                  if (err && err.code === 'STUDY_GEO_UNKNOWN_LAYER') return null;
                  throw err;
                })
              )
            : [];
        return Promise.all(nested).then((parts) => {
          for (const p of parts) {
            if (!p) {
              out.missing++;
              continue;
            }
            out.missing += p.missing || 0;
            out.points.push(...p.points);
            out.lines.push(...p.lines);
            out.areas.push(...p.areas);
          }
          return out.points.length || out.lines.length || out.areas.length ? out : null;
        });
      });
    }

    // ---------------------------------------------------------------- map: drawing

    _studyDrawHighlights(card, phase, target) {
      const ui = target || this.challenge.ui;
      const year = this._studyCardYear(card);
      const hs = ((card.map && card.map.highlight) || []).filter(
        (h) => h.kind !== 'topic' && (phase === 'after' ? true : h.when === 'before')
      );
      const token = (this._studyDrawToken = (this._studyDrawToken || 0) + 1);
      if (phase === 'after') this._studyGroup().innerHTML = '';
      ui.drawnPoints = [];
      ui.drawnCount = 0;
      ui.drawnLabels = [];
      ui.geoLayers = null;
      ui.year = card.map ? year : undefined;
      return Promise.all(hs.map((h) => this._studyResolve(h, year))).then((resolved) => {
        if (token !== this._studyDrawToken) return;
        resolved.forEach((r, i) => {
          if (!r) return;
          const h = hs[i];
          const role = phase === 'before' && card.type !== 'card' ? 'context' : h.role || 'context';
          if (this._studyDrawResolved(r, h, role, ui)) ui.drawnCount++;
        });
        this._rescaleSvgTypography();
        if (this.locale === 'zh-tw') this._applyZhHantDom(this._studyGroup());
        if (phase === 'after' && ui === this.challenge.ui) {
          this._studySetMapChip(
            card.type === 'locate'
              ? '判定圈内算对 · 其他标注只作对照，不计分'
              : ui.drawnCount
                ? '图上标注为解析对照，不参与计分'
                : ''
          );
          this._studyFrameAfterReveal(card);
          const link = this._id('study-board').querySelector('.sb-maprow');
          if (!link && ui.drawnCount) this._studyRender();
        } else if (phase === 'after' && ui === this.challenge.detailUi) {
          this._studyRender();
          this._studyFitScreenPoints(ui.drawnPoints, { onlyIfHidden: true });
        }
      });
    }

    _studyRedrawMap() {
      const q = this.challenge;
      const ui = q.ui;
      this._studyGroup().innerHTML = '';
      this._studyDrawHighlights(ui.card, ui.revealed || ui.flipped ? 'after' : 'before');
    }

    _studyDrawResolved(r, h, role, ui, g = this._studyGroup()) {
      if (r.geo) {
        ui.geoLayers = ui.geoLayers || new Map();
        ui.geoLayers.set(r.geo.layer, r.geo);
      }
      const cls = `role-${role}${r.schematic ? ' is-schematic' : ''}`;
      let drew = false;
      const clip = r.clip ? this._studyChinaClip() : null;
      if (r.areas.length) {
        const d = r.areas.map((ring) => this.projector.ringToSvgPath(ring)).join('');
        const attrs = { class: `study-area ${cls}`, d, 'fill-rule': 'evenodd' };
        if (clip) attrs['clip-path'] = `url(#${clip})`;
        this._svgNode('path', attrs, g);
        drew = true;
      }
      for (const line of r.lines) {
        if (!Array.isArray(line) || line.length < 2) continue;
        const d = line
          .map((c, i) => {
            const [x, y] = this.projector.toScreen(c[0], c[1]);
            return `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
          })
          .join('');
        const attrs = { class: `study-line ${cls}${r.numbered ? ' is-route' : ''}`, d };
        if (clip) attrs['clip-path'] = `url(#${clip})`;
        this._svgNode('path', attrs, g);
        drew = true;
      }
      const label = this._studyCrossTimeLabel(h.label || r.label, h, r, ui.year);
      const pts = r.points.filter(inBounds);
      if (ui.drawnLabels && label && (pts.length || r.areas.length || r.lines.length)) {
        ui.drawnLabels.push({ role, label: r.schematic ? `${label}（示意）` : label });
      }
      pts.forEach((c, i) => {
        const [x, y] = this.projector.toScreen(c[0], c[1]);
        ui.drawnPoints.push([x, y]);
        const pin = this._svgNode('g', { class: `study-pin ${cls}${r.textOnly ? ' is-text' : ''}`, 'data-x': x.toFixed(1), 'data-y': y.toFixed(1) }, g);
        if (!r.textOnly) {
          this._svgNode('circle', { class: 'study-pin-ring', r: role === 'answer' ? 4.6 : 3.4 }, pin);
          this._svgNode('circle', { class: 'study-pin-dot', r: role === 'answer' ? 1.8 : 1.3 }, pin);
        }
        let text = '';
        if (r.numbered && h.label) text = i === 0 ? label : `${i + 1} ${r.pointLabels[i] || ''}`.trim();
        else if (r.numbered) text = `${i + 1} ${r.pointLabels[i] || ''}`.trim();
        else if (i === 0) text = label || '';
        if (r.schematic && i === 0) text = `${text}（示意）`;
        if (text) {
          const t = this._svgNode('text', { class: 'study-pin-label', x: r.textOnly ? 0 : 6.5, y: 3.2 }, pin);
          t.textContent = this._mapText(text);
        }
        drew = true;
      });
      if (!pts.length && (r.areas.length || r.lines.length) && label) {
        const anchor = this._studyAreaAnchor(r);
        if (anchor) {
          const [x, y] = this.projector.toScreen(anchor[0], anchor[1]);
          ui.drawnPoints.push([x, y]);
          const pin = this._svgNode('g', { class: `study-pin is-text ${cls}`, 'data-x': x.toFixed(1), 'data-y': y.toFixed(1) }, g);
          const t = this._svgNode('text', { class: 'study-pin-label', x: 0, y: 4 }, pin);
          t.textContent = this._mapText(r.schematic ? `${label}（示意）` : label);
        }
      } else if (!pts.length) {
        const anchor = this._studyAreaAnchor(r);
        if (anchor) ui.drawnPoints.push(this.projector.toScreen(anchor[0], anchor[1]));
      }
      return drew;
    }

    // A reference from another period is labelled with its own year or dynasty, so a
    // comparison is not read as part of the period the map shows.
    _studyCrossTimeLabel(label, h, r, year) {
      if (!label || year === undefined) return label;
      if (Number.isFinite(r.year) && r.year !== year && !label.includes(String(Math.abs(r.year)))) {
        return `${label}（${yearLabel(r.year)}）`;
      }
      if (h.kind === 'settlement') {
        const dk = String(h.ref).split(':')[0];
        const shown = this.dynasties[this._findDynastyIndex(year)];
        if (shown && dk !== shown.key) {
          if (dk === 'prc') return label.includes('今') ? label : `今${label}`;
          const d = this.dynasties.find((x) => x.key === dk);
          if (d && !label.includes(d.title)) return `${label}（${d.title}）`;
        }
      }
      return label;
    }

    _studyAreaAnchor(r) {
      const coords = r.areas.length ? r.areas.reduce((a, b) => (b.length > a.length ? b : a)) : r.lines[0];
      if (!coords || !coords.length) return null;
      const inside = coords.filter(inBounds);
      if (!inside.length) return null;
      const lng = inside.reduce((s, c) => s + c[0], 0) / inside.length;
      const lat = inside.reduce((s, c) => s + c[1], 0) / inside.length;
      return [lng, lat];
    }

    _studyDrawPin(coord, label, role) {
      if (!inBounds(coord)) return;
      const ui = this.challenge.detailUi;
      this._studyDrawResolved({ label, points: [coord], lines: [], areas: [] }, { label }, role, ui);
      ui.drawnCount++;
      this._rescaleSvgTypography();
    }

    // Built once from the modern province outlines already on the page.
    _studyChinaClip() {
      if (this._studyClipId) return this._studyClipId;
      const defs = this.svg.querySelector('defs');
      if (!defs) return null;
      const clip = this._svgNode('clipPath', { id: 'study-china-clip', clipPathUnits: 'userSpaceOnUse' }, defs);
      const d = this.provinces.map((p) => p.rings.flat().map((ring) => this.projector.ringToSvgPath(ring)).join('')).join('');
      this._svgNode('path', { d }, clip);
      this._studyClipId = 'study-china-clip';
      return this._studyClipId;
    }

    _studyDrawReviewPins() {
      const g = this._studyGroup();
      g.innerHTML = '';
      const entries = this._studyReviewEntries();
      const pts = [];
      for (const e of entries) {
        const card = this._studyBank.byId.get(e.id);
        let coord = null;
        let label = '';
        if (card.type === 'locate') {
          coord = card.answer.coord;
          label = card.answer.label;
        } else {
          const ans = ((card.map && card.map.highlight) || []).find((h) => h.role === 'answer' && POINT_KINDS.has(h.kind));
          const r = ans && this._studyResolveSync(ans, this._studyCardYear(card));
          if (r && r.points.length) {
            coord = r.points[0];
            label = ans.label || r.label;
          }
        }
        if (!inBounds(coord)) continue;
        const [x, y] = this.projector.toScreen(coord[0], coord[1]);
        pts.push([x, y]);
        const pin = this._svgNode('g', { class: `study-pin role-wrong${e.wrongCount > 1 ? ' is-repeat' : ''}`, 'data-x': x.toFixed(1), 'data-y': y.toFixed(1), 'data-wrong-id': e.id }, g);
        this._svgNode('circle', { class: 'study-pin-ring', r: 4.6 }, pin);
        this._svgNode('circle', { class: 'study-pin-dot', r: 1.6 }, pin);
        const t = this._svgNode('text', { class: 'study-pin-label', x: 6.5, y: 3.2 }, pin);
        t.textContent = this._mapText(e.wrongCount > 1 ? `${label} ×${e.wrongCount}` : label);
      }
      this._rescaleSvgTypography();
      if (this.locale === 'zh-tw') this._applyZhHantDom(g);
      this._studySetMapChip(pts.length ? '复盘：圆圈为答错题目的正确位置' : '');
    }

    // ---------------------------------------------------------------- 开放地理图层 (layers menu)

    renderStudyGeoMenu() {
      const list = this._id('study-geo-layer-list');
      const note = this._id('study-geo-layer-note');
      return Promise.all([this._studyLoadCss(), this._studyGeoModule()])
        .then(([cssOk, layers]) => {
          if (!cssOk) throw new Error('study_mode.css failed to load');
          const current = this._geoLayerChoice || '';
          const chip = (value, label) =>
            `<label class="layer-chip"><input type="radio" name="study-geo-layer" value="${escHtml(value)}"${value === current ? ' checked' : ''} /><span>${escHtml(label)}</span></label>`;
          list.innerHTML = chip('', '不显示') + Object.values(layers).map((l) => chip(l.id, l.label)).join('');
          list.onchange = (e) => {
            if (e.target.name === 'study-geo-layer') this.setStudyGeoLayer(e.target.value || null);
          };
          note.onclick = (e) => {
            if (e.target.closest('[data-geo-retry]')) this._drawStudyGeoLayer();
          };
          this._setStudyGeoNote(current ? null : '');
          if (current) this._drawStudyGeoLayer();
          if (this.locale === 'zh-tw') this._applyZhHantDom(list.parentElement);
          const checked = list.querySelector('input:checked');
          if (checked) checked.focus();
          return true;
        })
        .catch(() => {
          this._setStudyGeoNote(escHtml('图层目录加载失败，可能是网络或服务器暂时不可用。再点「选择图层…」重试。'));
          return false;
        });
    }

    // html === '' hides the note; null leaves it as it is.
    _setStudyGeoNote(html) {
      const note = this._id('study-geo-layer-note');
      if (html === null) return;
      note.innerHTML = html;
      note.classList.toggle('is-hidden', !html);
      if (html && this.locale === 'zh-tw') this._applyZhHantDom(note);
    }

    _studyGeoNoteHtml(layer, missing) {
      const ungraded = layer.schematic || !layer.grading || layer.grading.mode === 'none';
      const sources = layer.sources
        .map((s) =>
          s.homepage && /^https?:/.test(s.homepage)
            ? `<a href="${escHtml(s.homepage)}" target="_blank" rel="noopener noreferrer">${escHtml(s.attribution || s.title)}</a>`
            : escHtml(s.attribution || s.title)
        )
        .join(' ');
      return (
        `<b>${escHtml(layer.label)}</b>：${escHtml(layer.description)}` +
        `<br>${ungraded ? '示意图层，不作精确判分。' : `仅供看图，不在此处判分；精度约 ${escHtml(String(layer.precisionKm))} km。`}` +
        (missing ? `<br><b>有 ${missing} 处引用的数据没有找到，这些要素没有画出。</b>` : '') +
        `<br>来源：${sources}`
      );
    }

    setStudyGeoLayer(id) {
      this._geoLayerChoice = id;
      return this._drawStudyGeoLayer();
    }

    // Answering hides the chosen layer so it cannot hint at the answer; it comes back afterwards.
    _syncStudyGeoOverlay() {
      const g = this._id('grp-study-geo');
      if (g) g.classList.toggle('is-hidden', Boolean(this.challenge));
    }

    // Only the latest request for the chosen layer may draw or set the note.
    _drawStudyGeoLayer() {
      const g = this._id('grp-study-geo');
      const id = this._geoLayerChoice;
      const token = (this._geoDrawToken = (this._geoDrawToken || 0) + 1);
      const current = () => token === this._geoDrawToken;
      g.innerHTML = '';
      this._syncStudyGeoOverlay();
      if (!id) {
        this._setStudyGeoNote('');
        return Promise.resolve(0);
      }
      const year = this.year;
      return this._studyGeoModule()
        .then((layers) => {
          const layer = layers[id];
          if (current()) this._setStudyGeoNote(`正在加载「${escHtml(layer.label)}」…`);
          return this._studyGeoLayer(id).then(({ fc }) => {
            const features = fc.features || [];
            return Promise.all(features.map((f) => this._studyResolveGeo({ kind: 'study-geo', ref: `${id}:${f.id}` }, year, 0))).then(
              (resolved) => {
                if (!current()) return 0;
                const sink = { drawnPoints: [], drawnCount: 0, year };
                let drawn = 0;
                let missing = 0;
                for (const r of resolved) {
                  if (!r) missing++;
                  else {
                    missing += r.missing || 0;
                    if (this._studyDrawResolved(r, {}, 'context', sink, g)) drawn++;
                  }
                }
                this._rescaleSvgTypography();
                if (this.locale === 'zh-tw') this._applyZhHantDom(g);
                this._setStudyGeoNote(this._studyGeoNoteHtml(layer, missing));
                return drawn;
              }
            );
          });
        })
        .catch(() => {
          if (!current()) return 0;
          g.innerHTML = '';
          this._setStudyGeoNote(
            `${escHtml('这一层加载失败，可能是网络或服务器暂时不可用。')}<button type="button" class="layers-pop-retry" data-geo-retry>重试</button>`
          );
          return 0;
        });
    }

    // ---------------------------------------------------------------- 朝代脉络 host

    _studyBuildDynastyIndex() {
      const keys = new Set(this.dynasties.map((d) => d.key));
      const events = new Map((Ctrl.PLACE_LANDMARK_EVENTS || []).map((e) => [e.id, e]));
      const index = new Map();
      for (const card of this._studyBank.cards) {
        if (card.module !== 'history' || card.verified !== true) continue;
        const owners = new Set();
        for (const h of factRefs(card)) {
          if (h.kind === 'milestone' && this._studyResolveSync(h, 0)) owners.add(String(h.ref).split(':')[0]);
          if (h.kind === 'event' && events.has(h.ref)) owners.add(events.get(h.ref).dynastyKey);
        }
        for (const k of owners) {
          if (!keys.has(k)) continue;
          if (!index.has(k)) index.set(k, []);
          index.get(k).push(card.id);
        }
      }
      for (const link of STORY_PRACTICE_LINKS) {
        const card = this._studyBank.byId.get(link.cardId);
        if (!card || card.module !== 'history' || card.verified !== true || !keys.has(link.dynasty)) continue;
        const cites = ((card.map && card.map.highlight) || []).some(
          (h) => h.kind === 'story' && h.ref === link.story && h.role === 'answer' && Array.isArray(h.stops) && h.stops.includes(link.stop)
        );
        const story = (Ctrl.PERSON_PROFILES || []).find((p) => p.key === link.story && p.isStory);
        const stop = story && Array.isArray(story.stops) ? story.stops[link.stop] : null;
        if (!cites || !stop || (stop.dynastyKey || story.dynastyKey) !== link.dynasty) continue;
        if (!index.has(link.dynasty)) index.set(link.dynasty, []);
        if (!index.get(link.dynasty).includes(card.id)) index.get(link.dynasty).push(card.id);
      }
      return index;
    }

    openDynastyStudy(opts, intent) {
      const fail = () => !this._settleModeIntent(intent, true);
      if (this._dynastyHost) {
        this._settleModeIntent(intent, false);
        return Promise.resolve(true);
      }
      return Promise.all([this._studyEnsureAssets(), this._studyImport(DYNASTY_ENTRY)]).then(
        ([ok, mod]) => {
          if (!this._isModeIntent(intent)) return false;
          if (!ok || typeof mod.mountDynastyStudy !== 'function') return fail();
          const view = this._prepareDynastyView(mod, opts);
          intent.release = () => this._discardDynastyView(view);
          return view.ready.then(
            () => {
              if (this._commitModeIntent(intent, () => this._revealDynastyView(view))) return true;
              this._discardDynastyView(view);
              return false;
            },
            () => {
              this._discardDynastyView(view);
              return this._isModeIntent(intent) ? fail() : false;
            }
          );
        },
        () => (this._isModeIntent(intent) ? fail() : false)
      );
    }

    // A failed dynamic import stays failed for that URL, so a retry asks for a fresh one.
    _studyImport([rel, key]) {
      this._studyImportFailures = this._studyImportFailures || {};
      const failures = this._studyImportFailures[rel] || 0;
      const url = absoluteUrl(this._lazyAssetUrl(rel, key));
      return import(failures ? `${url}${url.includes('?') ? '&' : '?'}retry=${failures}` : url).catch((err) => {
        this._studyImportFailures[rel] = failures + 1;
        throw err;
      });
    }

    // The view mounts in its own box while the host is laid out but invisible, so the current
    // screen stays usable until its data and styles have loaded.
    _prepareDynastyView(mod, opts) {
      const host = this._id('dynasty-study-host');
      const cur = this.dynasties[this.dynastyIdx];
      const box = document.createElement('div');
      box.className = 'dynasty-mount is-preparing';
      host.appendChild(box);
      host.classList.remove('is-hidden');
      host.classList.add('is-preparing');
      let dispose = null;
      try {
        dispose = mod.mountDynastyStudy({
          container: box,
          initialDynastyId: opts.initialDynastyId || (cur && cur.key),
          onMapFocus: (target) => this._dynastyMapFocus(target),
          onPractice: ({ dynastyId }) => {
            if (this.canPracticeDynasty(dynastyId)) this._openStudy({ dynastyId });
          },
          canPractice: (dynastyId) => this.canPracticeDynasty(dynastyId),
        });
      } catch (err) {
        return { box, dispose: null, ready: Promise.reject(err) };
      }
      const ready =
        dispose.ready && typeof dispose.ready.then === 'function'
          ? dispose.ready
          : Promise.reject(new Error('mountDynastyStudy returned no dispose.ready'));
      return { box, dispose, ready };
    }

    _discardDynastyView(view) {
      if (view.discarded) return;
      view.discarded = true;
      if (view.dispose) view.dispose();
      view.box.remove();
      const host = this._id('dynasty-study-host');
      if (!this._dynastyHost && !host.querySelector('.dynasty-mount')) {
        host.classList.add('is-hidden');
        host.classList.remove('is-preparing');
      }
    }

    _revealDynastyView(view) {
      if (this.challenge) this.stopChallenge();
      const host = this._id('dynasty-study-host');
      host.classList.remove('is-hidden', 'is-preparing');
      view.box.classList.remove('is-preparing');
      const body = this._id('workspace-body');
      if (body) body.classList.add('is-dynasty-open');
      host.onkeydown = (e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.target.matches('input, textarea, select')) {
          e.preventDefault();
          this.closeDynastyStudy();
        }
      };
      this._dynastyHost = view;
      this._id('act-dynasty-return').onclick = () => this.returnToDynastyStudy();
      this._syncDynastyTriggerUi();
    }

    canPracticeDynasty(dynastyId) {
      return Boolean(this._studyDynastyIndex && (this._studyDynastyIndex.get(dynastyId) || []).length);
    }

    // onMapFocus for the 朝代脉络 module: { year?, refs?: [{kind, ref}] }. Resolves once the map shows
    // the target; rejects with code MAP_FOCUS_UNRESOLVED, leaving the panel open, when nothing real
    // can be shown (the module reports a rejection inline).
    _dynastyMapFocus(target) {
      const year = target && Number.isFinite(target.year) && target.year >= this.minYear && target.year <= this.maxYear ? target.year : null;
      const refs = (target && Array.isArray(target.refs) ? target.refs : []).filter((h) => h && h.kind !== 'topic');
      const atYear = year === null ? this.year : year;
      return Promise.all(refs.map((h) => this._studyResolve(h, atYear))).then((resolved) => {
        const hits = resolved
          .map((r, i) => ({ r, h: refs[i] }))
          .filter(({ r }) => r && (r.points.some(inBounds) || r.lines.length || r.areas.length));
        if (!this._dynastyHost) return false;
        if (year === null && !hits.length) {
          const err = new Error('这条记录没有可在地图上显示的年份或位置');
          err.code = 'MAP_FOCUS_UNRESOLVED';
          throw err;
        }
        if (year !== null) this.jumpToYear(year);
        const g = this._studyGroup();
        g.innerHTML = '';
        const sink = { drawnPoints: [], drawnCount: 0, year: atYear };
        for (const { r, h } of hits) this._studyDrawResolved(r, h, 'answer', sink);
        this._rescaleSvgTypography();
        if (this.locale === 'zh-tw') this._applyZhHantDom(g);
        this._id('dynasty-study-host').classList.add('is-hidden');
        const body = this._id('workspace-body');
        if (body) body.classList.remove('is-dynasty-open');
        this._id('act-dynasty-return').classList.remove('is-hidden');
        this._studyFitScreenPoints(sink.drawnPoints, { maxZoom: 4 });
        return true;
      });
    }

    returnToDynastyStudy() {
      if (!this._dynastyHost) return;
      this._studyGroup().innerHTML = '';
      this._id('act-dynasty-return').classList.add('is-hidden');
      this._id('dynasty-study-host').classList.remove('is-hidden');
      const body = this._id('workspace-body');
      if (body) body.classList.add('is-dynasty-open');
    }

    closeDynastyStudy() {
      if (!this._dynastyHost) return false;
      const view = this._dynastyHost;
      this._dynastyHost = null;
      view.dispose();
      view.box.remove();
      const el = this._id('dynasty-study-host');
      el.onkeydown = null;
      el.classList.add(el.querySelector('.dynasty-mount') ? 'is-preparing' : 'is-hidden');
      const ret = this._id('act-dynasty-return');
      ret.classList.add('is-hidden');
      ret.onclick = null;
      const body = this._id('workspace-body');
      if (body) body.classList.remove('is-dynasty-open');
      this._studyGroup().innerHTML = '';
      this._syncDynastyTriggerUi();
      return true;
    }

    _syncDynastyTriggerUi() {
      const btn = this._id('act-dynasty-study');
      if (!btn) return;
      const on = Boolean(this._dynastyHost);
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function install(C) {
    Ctrl = C;
    escHtml = C._escHtml;
    C._extendPrototype(AtlasStudyMixin);
  }

  if (typeof window === 'undefined') return;
  const readyCtrl = window.HistoricalAtlasController;
  if (readyCtrl && typeof readyCtrl._extendPrototype === 'function') {
    install(readyCtrl);
  } else {
    (window.__ATLAS_MIXINS = window.__ATLAS_MIXINS || []).push(install);
  }
})();
