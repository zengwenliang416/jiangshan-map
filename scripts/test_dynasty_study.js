#!/usr/bin/env node
/**
 * Behavior tests for the dynasty study view (js/dynasty-study/).
 *
 * Zero npm dependencies: data checks run in Node; UI checks drive headless Chrome/Chromium over a
 * DevTools pipe (works on Node 20) against a local static server of this repository.
 *
 * Usage:
 *   node scripts/test_dynasty_study.js                 # all checks
 *   node scripts/test_dynasty_study.js --shots <dir>   # also save screenshots for visual review
 *   CHROME_BIN=/path/to/chrome node scripts/test_dynasty_study.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { loadSources, loadMap, validate } = require('./build_dynasty_study');

const ROOT = path.resolve(__dirname, '..');
const shotsArg = process.argv.indexOf('--shots');
const SHOTS_DIR = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;
const TANG_NODES = [
  '唐高祖', '唐太宗', '唐高宗', '唐中宗', '唐睿宗', '武则天', '唐中宗·复位', '唐少帝', '唐睿宗·复位', '唐玄宗',
  '唐肃宗', '唐代宗', '唐德宗', '唐顺宗', '唐宪宗', '唐穆宗', '唐敬宗', '唐文宗', '唐武宗', '唐宣宗',
  '唐懿宗', '唐僖宗', '唐昭宗', '德王李裕', '唐昭宗·复位', '唐哀帝',
];

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    const where = String((error && error.stack) || '').split('\n').find((l) => l.trim().startsWith('at ')) || '';
    console.log(`  ✗ ${name}\n      ${String(error && error.message ? error.message : error).split('\n').join('\n      ')}\n      ${where.trim()}`);
  }
}

async function dataChecks() {
  console.log('data');
  const src = loadSources();
  const map = loadMap();
  const clone = () => JSON.parse(JSON.stringify(src));

  await check('source data validates without errors', () => {
    const { errors } = validate(src, map);
    assert.deepStrictEqual(errors, []);
  });

  await check('Tang line has the 26 reviewed nodes in explicit order, with 武周 and three restorations', () => {
    const tang = src.successions.filter((e) => e.line === 'tang');
    assert.strictEqual(tang.length, 26);
    const persons = new Map(src.persons.map((p) => [p.id, p]));
    const labels = tang.map((e) => {
      const base = e.label || persons.get(e.person).title;
      return e.kind === 'restoration' ? `${base}·复位` : base;
    });
    assert.deepStrictEqual(labels, TANG_NODES);
    assert.deepStrictEqual(tang.map((e) => e.order), tang.map((_, i) => i + 1));
    assert.deepStrictEqual(tang.filter((e) => e.kind === 'restoration').map((e) => persons.get(e.person).name), ['李显', '李旦', '李晔']);
    assert.strictEqual(tang[5].regime, 'wuzhou');
    assert.strictEqual(tang[23].kind, 'irregular');
    const sameYear = tang.filter((e) => e.start.year === 684).map((e) => persons.get(e.person).name);
    assert.deepStrictEqual(sameYear, ['李显', '李旦']);
  });

  await check('the year-coverage guard rejects a Tang line with a missing reign', () => {
    const broken = clone();
    const drop = broken.successions.findIndex((e) => e.id === 'tang:12');
    broken.successions.splice(drop, 1);
    broken.successions.filter((e) => e.line === 'tang').forEach((e, i) => {
      e.order = i + 1;
      e.id = `tang:${String(i + 1).padStart(2, '0')}`;
    });
    const { errors } = validate(broken, map);
    assert(errors.some((e) => /line tang: years 762–779 are covered by no reign/.test(e)), errors.join('\n'));
  });

  await check('the independent Tang expectation rejects a swapped same-year order', () => {
    const broken = clone();
    const [a, b] = [broken.successions.find((e) => e.id === 'tang:04'), broken.successions.find((e) => e.id === 'tang:05')];
    [a.person, b.person] = [b.person, a.person];
    const { errors } = validate(broken, map);
    assert(errors.some((e) => e.startsWith('reviewed.tang: node 4 should be 684 李显')), errors.join('\n'));
  });

  await check('the calendar guard rejects 683/684 without the year-end dates', () => {
    const broken = clone();
    delete broken.successions.find((e) => e.id === 'tang:03').end.calendar;
    const { errors } = validate(broken, map);
    assert(errors.some((e) => e.startsWith('successions.tang:03: ends in 683 but tang:04 starts in 684')), errors.join('\n'));
  });

  await check('chapter URLs follow the shared naming and need a verified page record', () => {
    const broken = clone();
    broken.successions.find((e) => e.id === 'tang:03').cite[0].url = 'https://zh.wikisource.org/wiki/新唐書/卷3';
    const { errors } = validate(broken, map);
    assert(errors.some((e) => e.includes('新唐書 chapter pages are named 卷003-style')), errors.join('\n'));
    assert(errors.some((e) => e.includes('新唐書/卷3 has no verified record')), errors.join('\n'));
    const urls = new Set(src.successions.flatMap((e) => e.cite.map((c) => c.url)).filter(Boolean));
    for (const n of ['001', '002', '003', '004', '005', '006', '007', '008', '009', '010']) assert(urls.has(`https://zh.wikisource.org/wiki/新唐書/卷${n}`), n);
    for (const url of urls) assert.strictEqual(src.pages[url].status, 200, url);
  });

  await check('deleting any one of the reported short reigns fails the build', () => {
    const reported = [
      ['tang', '李重茂'], ['tang', '李诵'], ['tang', '李裕'], ['nansong', '赵旉'], ['jin', '完颜承麟'], ['beiwei', '元姑娘'], ['ming', '朱常洛'],
      ['beiliao', '耶律淳'], ['beiliao', '萧普贤女'], ['beiwei', '元颢'], ['liang', '萧正德'], ['houjing-han', '侯景'],
    ];
    for (const [line, name] of reported) {
      const broken = clone();
      const names = new Map(broken.persons.map((p) => [p.id, p.name]));
      const victim = broken.successions.find((e) => e.line === line && names.get(e.person) === name);
      assert(victim, `${line} ${name} missing from the data`);
      broken.successions.splice(broken.successions.indexOf(victim), 1);
      if (!broken.successions.some((e) => e.person === victim.person)) broken.persons = broken.persons.filter((p) => p.id !== victim.person);
      broken.successions.filter((e) => e.line === line).forEach((e, i) => {
        e.order = i + 1;
        e.id = `${line}:${String(i + 1).padStart(2, '0')}`;
      });
      const { errors } = validate(broken, map);
      assert(errors.some((e) => e.startsWith(`reviewed.shortReigns ${name}:`)), `${name}: ${errors.join(' | ')}`);
    }
  });

  await check('the date-wording guard rejects 公历 and an unlabelled pre-1582 day date', () => {
    const broken = clone();
    broken.successions.find((e) => e.id === 'tang:04').note = '中宗于684年1月3日即位，公历已入684年。';
    const { errors } = validate(broken, map);
    assert(errors.some((e) => e.startsWith('successions.tang:04.note: “公历”')), errors.join('\n'));
    assert(errors.some((e) => e.includes('day date 684年1月3日 before 1582 must say 儒略历')), errors.join('\n'));
  });

  await check('reviewed findings are fixed in the data', () => {
    const ev = (person) => src.successions.filter((e) => e.person === person);
    const person = (id) => src.persons.find((p) => p.id === id);
    assert.strictEqual(ev('liang.houjing')[0].regime, 'houjing-han');
    assert.strictEqual(ev('liao.yelvchun')[0].regime, 'beiliao');
    assert(person('liao.yelvchun').temple.startsWith('宣宗') && person('liao.yelvchun').posthumous.startsWith('孝章皇帝'));
    assert.deepStrictEqual(ev('beiliao.xiaodefei').map((e) => e.kind), ['regency']);
    const xz = ev('beiwei.xiaozhuang')[0];
    assert.strictEqual(xz.end.year, 531);
    assert(!/同年被/.test(xz.note), xz.note);
    assert(!/并立约四十日/.test(ev('nanming.shaowu')[0].note));
    assert.strictEqual(ev('nanming.luwang')[0].kind, 'regency');
    const liao = src.regimes.find((r) => r.id === 'liao');
    assert(liao.start.year === 907 && liao.start.label.includes('916'));
    assert.deepStrictEqual(ev('qing.hongtaiji').map((e) => e.eras), [['天聪'], ['崇德']]);
    assert.deepStrictEqual(ev('tang.zhongzong').map((e) => e.eras), [['嗣圣'], ['神龙', '景龙']]);
    assert(ev('liang.xiaozhengde').length === 1 && ev('beiwei.yuanhao').length === 1);
    assert.strictEqual(ev('beiwei.yuanhao')[0].role, '梁军援立，睢阳称帝，后入洛');
  });

  await check('the map-ref guard rejects a settlement that is not on the map', () => {
    const broken = clone();
    const it = broken.items.find((i) => i.map && i.map.refs[0].kind === 'settlement');
    it.map.refs[0].ref = 'tang:不存在的城';
    const { errors } = validate(broken, map);
    assert(errors.some((e) => e.includes('settlement tang:不存在的城 resolves to 0 points')), errors.join('\n'));
  });

  await check('乌台诗案 is an event under 北宋, not an idiom', () => {
    const hits = src.items.filter((i) => i.title === '乌台诗案');
    assert.strictEqual(hits.length, 1);
    assert.strictEqual(hits[0].branch, 'battle');
    assert.strictEqual(hits[0].period, 'beisong');
    assert.strictEqual(hits[0].time.year, 1079);
    assert(hits[0].cite && hits[0].cite.length);
  });

  await check('parallel regimes keep their own ids; only explicit map keys are set', () => {
    const byId = new Map(src.regimes.map((r) => [r.id, r]));
    for (const id of ['liao', 'xixia', 'jin', 'caowei', 'shuhan', 'sunwu', 'beiwei', 'nanming']) assert.strictEqual(byId.get(id).mapKey, undefined, id);
    assert.strictEqual(byId.get('tang').mapKey, 'tang');
    const periodKeys = src.periods.filter((p) => p.mapKey).map((p) => p.mapKey);
    assert.strictEqual(new Set(periodKeys).size, periodKeys.length);
    for (const id of ['liao', 'xixia', 'jin', 'xia', 'shang', 'xizhou', 'chunqiu']) assert.strictEqual(src.periods.find((p) => p.id === id).mapKey, undefined, id);
  });

  await check('Xia and Shang do not pretend to have dated king lists', () => {
    for (const line of ['xia', 'shang']) {
      const evs = src.successions.filter((e) => e.line === line);
      assert(evs.length > 0);
      assert(evs.every((e) => e.start.year === null && e.start.precision === 'traditional'), line);
      assert.notStrictEqual(src.regimes.find((r) => r.id === line).inclusion, 'continuous');
    }
  });
}

function findChrome() {
  const candidates = [process.env.CHROME_BIN || ''];
  for (const base of [process.env.PLAYWRIGHT_BROWSERS_PATH, path.join(os.homedir(), '.cache', 'ms-playwright'), path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')]) {
    if (!base || !fs.existsSync(base)) continue;
    for (const dir of fs.readdirSync(base).sort().reverse()) {
      for (const rel of ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell', 'chrome-linux/chrome']) {
        candidates.push(path.join(base, dir, rel));
      }
    }
  }
  for (const name of ['chrome-headless-shell', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable']) {
    try {
      candidates.push(execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
    } catch (_) {
      // `which` exits non-zero when the name is not installed; the next candidate is tried.
    }
  }
  candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  return candidates.find((c) => c && fs.existsSync(c)) || null;
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

const HARNESS = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/css/style.css"></head>
<body style="margin:0"><div id="host" style="width:1280px;height:820px"></div>
<script type="module">
const mod = await import('/js/dynasty-study/index.js');
window.__ds = { mapCalls: [], practiceCalls: [], dispose: null };
window.__dsMount = (o = {}) => {
  if (window.__ds.dispose) window.__ds.dispose();
  window.__ds.mapCalls = [];
  window.__ds.practiceCalls = [];
  const host = document.getElementById('host');
  host.style.width = (o.width || 1280) + 'px';
  host.style.height = (o.height || 820) + 'px';
  const opts = { container: host };
  if (o.initial !== undefined) opts.initialDynastyId = o.initial;
  if (o.map !== 'none') opts.onMapFocus = (t) => {
    window.__ds.mapCalls.push(t);
    if (o.map === 'reject') return Promise.reject(new Error('适配层拒绝'));
    if (o.map === 'throw') throw new Error('适配层异常');
    return undefined;
  };
  if (o.practice) {
    opts.onPractice = (p) => window.__ds.practiceCalls.push(p);
    opts.canPractice = (key) => o.practice.includes(key);
  }
  window.__ds.dispose = mod.mountDynastyStudy(opts);
  return true;
};
window.__dsReady = true;
</script></body></html>`;

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__ds_harness.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(HARNESS);
    }
    const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const CHROME_EXIT_MS = 5000;

function settleWithin(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

class Browser {
  constructor(bin) {
    this.profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-chrome-'));
    const args = ['--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--mute-audio', `--user-data-dir=${this.profile}`, 'about:blank'];
    if (!/headless-shell/.test(bin)) args.unshift('--headless=new');
    if (process.platform === 'linux') args.unshift('--no-sandbox');
    this.proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    this.out = this.proc.stdio[3];
    this.seq = 0;
    this.pending = new Map();
    this.gone = null;
    this.exited = new Promise((resolve) => {
      this.proc.once('exit', (code, signal) => {
        this.abandon(new Error(`Chrome exited (${signal || code})`));
        resolve({ code, signal });
      });
      this.proc.on('error', (error) => {
        this.abandon(error);
        if (this.proc.pid === undefined) resolve({ code: null, signal: null });
      });
    });
    const replies = this.proc.stdio[4];
    this.out.on('error', (error) => this.abandon(error));
    this.out.on('close', () => this.abandon(new Error('CDP command pipe closed')));
    replies.on('error', (error) => this.abandon(error));
    replies.on('end', () => this.abandon(new Error('CDP reply pipe ended')));
    replies.on('close', () => this.abandon(new Error('CDP reply pipe closed')));
    let buf = Buffer.alloc(0);
    replies.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      let i;
      while ((i = buf.indexOf(0)) >= 0) {
        const msg = JSON.parse(buf.subarray(0, i).toString('utf8'));
        buf = buf.subarray(i + 1);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data || ''}`));
          else resolve(msg.result);
        }
      }
    });
  }
  abandon(cause) {
    if (!this.gone) this.gone = cause;
    for (const { method, reject } of this.pending.values()) reject(new Error(`${method}: ${this.gone.message}`));
    this.pending.clear();
  }
  send(method, params = {}, sessionId) {
    if (this.gone) return Promise.reject(new Error(`${method}: ${this.gone.message}`));
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    const reply = new Promise((resolve, reject) => this.pending.set(id, { method, resolve, reject }));
    this.out.write(`${JSON.stringify(msg)}\0`, (error) => {
      if (error) this.abandon(error);
    });
    return reply;
  }
  async page(width, height) {
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this, sessionId);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.viewport(width, height);
    return page;
  }
  async close() {
    const reply = this.send('Browser.close').then(() => 'acknowledged', (error) => error.message);
    if (!(await settleWithin(this.exited, CHROME_EXIT_MS))) {
      const answer = (await settleWithin(reply, 0)) || 'no reply';
      console.warn(`Chrome pid ${this.proc.pid} did not exit within ${CHROME_EXIT_MS} ms of Browser.close (${answer}); sending SIGKILL`);
      this.proc.kill('SIGKILL');
      if (!(await settleWithin(this.exited, CHROME_EXIT_MS))) {
        throw new Error(`Chrome pid ${this.proc.pid} still runs ${CHROME_EXIT_MS} ms after SIGKILL; profile ${this.profile} left in place`);
      }
    }
    fs.rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

class Page {
  constructor(browser, sessionId) {
    this.browser = browser;
    this.sessionId = sessionId;
  }
  send(method, params) {
    return this.browser.send(method, params, this.sessionId);
  }
  async viewport(width, height) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
    await this.send('Emulation.setTouchEmulationEnabled', width < 700 ? { enabled: true, maxTouchPoints: 1 } : { enabled: false });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.text} ${r.exceptionDetails.exception ? r.exceptionDetails.exception.description : ''}`);
    return r.result.value;
  }
  async waitFor(expression, timeoutMs = 15000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const v = await this.eval(expression).catch(() => false);
      if (v) return v;
      if (Date.now() > until) throw new Error(`timed out waiting for: ${expression}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  async goto(url) {
    await this.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"');
  }
  async target(selector, part, at = 'centre') {
    const t = await this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return { missing: true };
      const aim = ${JSON.stringify(part || null)} ? el.querySelector(${JSON.stringify(part || '')}) || el : el;
      aim.scrollIntoView({ block: 'center', inline: 'center' });
      const r = aim.getBoundingClientRect();
      const at = ${JSON.stringify(at)};
      const x = at === 'left' ? r.left + 2 : at === 'right' ? r.right - 2 : r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      const describe = (n) => n ? n.tagName.toLowerCase() + (n.className ? '.' + String(n.className).split(' ').join('.') : '') + (n.dataset && n.dataset.regime ? '[' + n.dataset.regime + ']' : '') : 'nothing';
      return { x, y, ok: Boolean(hit && (hit === el || el.contains(hit))), hit: describe(hit) };
    })()`);
    assert(!t.missing, `no element for ${selector}`);
    assert(t.ok, `${selector}${part ? ` ${part}` : ''} is covered by ${t.hit} at its ${at}`);
    return t;
  }
  async click(selector, part, at) {
    const { x, y } = await this.target(selector, part, at);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
  async tap(selector, part, at) {
    const { x, y } = await this.target(selector, part, at);
    await this.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await this.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  async key(key, modifiers = 0) {
    const map = { Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, Tab: { code: 'Tab', windowsVirtualKeyCode: 9 }, Escape: { code: 'Escape', windowsVirtualKeyCode: 27 } };
    const k = map[key];
    await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', key, modifiers, ...k });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers, ...k, text: undefined });
  }
  async shot(name) {
    if (!SHOTS_DIR) return;
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.writeFileSync(path.join(SHOTS_DIR, `${name}.png`), Buffer.from(data, 'base64'));
  }
}

const READY = `document.querySelector('.ds-root') && document.querySelector('.ds-root').dataset.state === 'ready'`;

async function mount(page, opts) {
  await page.eval(`window.__dsMount(${JSON.stringify(opts)})`);
  await page.waitFor(READY);
}

const axisNodes = (line) => `[...document.querySelectorAll('.ds-node[data-line="${line}"]')].map(n => ({ label: n.querySelector('.ds-node-label').textContent, year: +n.dataset.year, order: +n.dataset.order, left: parseFloat(n.style.left), hf: n.classList.contains('is-hf'), visible: n.getBoundingClientRect().height > 0 }))`;
const labelOverlaps = () => `(() => { const r = [...document.querySelectorAll('.ds-node .ds-node-label')].map(l => l.getBoundingClientRect()); let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i], b = r[j]; if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) n++; } return n; })()`;
const bar = (id) => `(() => { const b = document.querySelector('.ds-bar[data-regime="${id}"]'); if (!b) return null; const lane = b.closest('.ds-lane'); return { left: parseFloat(b.style.left), width: parseFloat(b.style.width), start: +b.dataset.start, end: +b.dataset.end, top: parseFloat(lane.style.top) }; })()`;

async function moduleChecks(page, base) {
  console.log('module (harness page)');
  await page.goto(`${base}/__ds_harness.html`);
  await page.waitFor('window.__dsReady === true');

  await check('opens 唐 and shows all 26 succession nodes on the axis and in the panel', async () => {
    await mount(page, { initial: 'tang', practice: ['tang'] });
    const nodes = await page.eval(axisNodes('tang'));
    assert.deepStrictEqual(nodes.map((n) => n.label), TANG_NODES);
    assert.deepStrictEqual(nodes.map((n) => n.order), TANG_NODES.map((_, i) => i + 1));
    assert(nodes.every((n) => n.visible));
    assert.strictEqual(await page.eval(labelOverlaps()), 0, 'node labels overlap');
    const listed = await page.eval(`[...document.querySelectorAll('.ds-succession[data-regime="tang"] .ds-succ-item')].length`);
    assert.strictEqual(listed, 26);
    await page.shot('desktop-tang');
  });

  await check('every 唐 name label is the top hit at its centre and a real mouse click opens it', async () => {
    for (let i = 1; i <= 26; i++) {
      for (const at of ['left', 'right']) await page.target(`.ds-node[data-event="tang:${String(i).padStart(2, '0')}"]`, '.ds-node-label', at);
    }
    await page.click('.ds-node[data-event="tang:06"]', '.ds-node-label');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="event"][data-id="tang:06"]')`);
    await page.click('[data-action="back"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
  });

  await check('axis positions are linear in real years (nodes and regime bars)', async () => {
    const nodes = await page.eval(axisNodes('tang'));
    const [a, b] = [nodes[0], nodes[nodes.length - 1]];
    const slope = (b.left - a.left) / (b.year - a.year);
    assert(slope > 0);
    for (const n of nodes) assert(Math.abs(a.left + (n.year - a.year) * slope - n.left) < 0.5, `${n.label} off the linear scale`);
    const tang = await page.eval(bar('tang'));
    assert(Math.abs(tang.width / (tang.end - tang.start) - slope) < 0.01, 'bar width is not proportional to duration');
    const axis = await page.eval(`(() => { const a = document.querySelector('.ds-axis'); return { from: +a.dataset.from, to: +a.dataset.to, width: +a.dataset.width }; })()`);
    assert(Math.abs(axis.width / (axis.to - axis.from) - slope) < 0.01);
    assert(Math.abs(tang.left - (tang.start - axis.from) * slope) < 0.5);
  });

  await check('高频 highlights nodes without removing any', async () => {
    await page.click('[data-action="toggle-hf"]');
    await page.waitFor(`document.querySelector('.ds-root').classList.contains('ds-hf-on')`);
    const nodes = await page.eval(axisNodes('tang'));
    assert.strictEqual(nodes.length, 26);
    const hf = nodes.filter((n) => n.hf).map((n) => n.label);
    assert(hf.includes('唐太宗') && hf.includes('武则天') && hf.length < 26, hf.join(','));
    const color = await page.eval(`getComputedStyle(document.querySelector('.ds-node.is-hf .ds-node-dot')).backgroundColor`);
    assert.notStrictEqual(color, await page.eval(`getComputedStyle(document.querySelector('.ds-node:not(.is-hf) .ds-node-dot')).backgroundColor`));
    assert.strictEqual(await page.eval(`document.querySelectorAll('.ds-succession[data-regime="tang"] .ds-succ-item').length`), 26);
    await page.shot('desktop-tang-hf');
    await page.click('[data-action="toggle-hf"]');
  });

  await check('clicking a node opens its detail with temple name, eras and readable sources', async () => {
    await page.click('.ds-node[data-event="tang:24"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="event"][data-id="tang:24"]')`);
    const detail = await page.eval(`(() => { const d = document.querySelector('.ds-detail'); return { text: d.textContent, links: [...d.querySelectorAll('.ds-source-link')].map(a => ({ href: a.href, text: a.textContent })), locs: [...d.querySelectorAll('.ds-sources .ds-source')].map(s => s.textContent) }; })()`);
    assert(detail.text.includes('李裕') && detail.text.includes('短暂拥立'));
    assert(detail.locs.some((l) => l.includes('卷262')));
    assert(detail.links.some((l) => l.href.startsWith('https://zh.wikisource.org/') && l.text.includes('资治通鉴')));
    await page.click('.ds-node[data-event="tang:02"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:02"]')`);
    const facts = await page.eval(`document.querySelector('.ds-facts').textContent`);
    assert(facts.includes('庙号太宗') && facts.includes('年号贞观') && facts.includes('本次在位626—649'), facts);
    await page.shot('desktop-tang-detail');
    await page.click('.ds-node[data-event="tang:07"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:07"]')`);
    const reigns = await page.eval(`[...document.querySelectorAll('.ds-reigns li')].map(li => li.textContent)`);
    assert.strictEqual(reigns.length, 2);
    assert(reigns[1].includes('复位'));
  });

  await check('宋辽西夏金 run on separate, overlapping tracks of one axis', async () => {
    await page.click('[data-action="period"][data-period="beisong"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="beisong"]')`);
    const bars = {};
    for (const id of ['beisong', 'liao', 'xixia', 'jin']) bars[id] = await page.eval(bar(id));
    for (const id of Object.keys(bars)) assert(bars[id], `${id} bar missing`);
    const overlaps = (p, q) => p.left < q.left + q.width && q.left < p.left + p.width;
    assert(overlaps(bars.beisong, bars.liao) && overlaps(bars.beisong, bars.xixia) && overlaps(bars.beisong, bars.jin));
    assert.strictEqual(new Set(Object.values(bars).map((b) => b.top)).size, 4, 'each regime needs its own track');
    assert.strictEqual(await page.eval(labelOverlaps()), 0, 'node labels overlap');
    const axis = await page.eval(`(() => { const a = document.querySelector('.ds-axis'); return { from: +a.dataset.from, to: +a.dataset.to, width: +a.dataset.width }; })()`);
    const slope = axis.width / (axis.to - axis.from);
    for (const [id, b] of Object.entries(bars)) {
      const start = Math.max(b.start, axis.from);
      const end = Math.min(b.end, axis.to);
      assert(Math.abs(b.left - (start - axis.from) * slope) < 0.5, `${id} left is off the shared year scale`);
      assert(Math.abs(b.width - (end - start) * slope) < 0.5, `${id} width is off the shared year scale`);
    }
    await page.shot('desktop-beisong');
  });

  await check('南北朝 and 明清 overlaps are drawn on separate tracks', async () => {
    await page.click('[data-action="period"][data-period="nanbei"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="nanbei"]')`);
    const [song, wei] = [await page.eval(bar('liusong')), await page.eval(bar('beiwei'))];
    assert(song.left < wei.left + wei.width && wei.left < song.left + song.width && song.top !== wei.top);
    await page.click('[data-action="period"][data-period="ming"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="ming"]')`);
    const [ming, qing, nanming] = [await page.eval(bar('ming')), await page.eval(bar('qing')), await page.eval(bar('nanming'))];
    assert(qing && nanming, 'qing and nanming must be visible in the Ming window');
    assert(qing.left < ming.left + ming.width && qing.top !== ming.top);
    assert(nanming.top !== qing.top);
    const mingNodes = await page.eval(axisNodes('ming'));
    assert.deepStrictEqual(mingNodes.filter((n) => n.label.startsWith('明英宗')).map((n) => n.label), ['明英宗', '明英宗·复位']);
  });

  await check('periods and regimes are selectable (chip, track, nested 武周)', async () => {
    await page.click('[data-action="period"][data-period="sanguo"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="sanguo"]')`);
    const lists = await page.eval(`[...document.querySelectorAll('.ds-detail .ds-succession')].map(s => s.dataset.regime)`);
    assert.deepStrictEqual(lists, ['caowei', 'shuhan', 'sunwu']);
    await page.click('[data-action="period"][data-period="beisong"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="beisong"]')`);
    await page.click('.ds-bar[data-regime="liao"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="liao"]')`);
  });

  await check('唐 overview lists the 26 nodes once and no empty succession list', async () => {
    await page.click('[data-action="period"][data-period="tang"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
    const lists = await page.eval(`[...document.querySelectorAll('.ds-detail .ds-succession')].map(s => ({ regime: s.dataset.regime, n: s.querySelectorAll('.ds-succ-item').length, head: s.querySelector('h4').textContent }))`);
    assert.deepStrictEqual(lists.map((l) => [l.regime, l.n]), [['tang', 26]], JSON.stringify(lists));
    assert(lists[0].head.includes('已逐一核对 26 个节点'), lists[0].head);
    for (const p of await page.eval(`[...document.querySelectorAll('.ds-chip')].map(c => c.dataset.period)`)) {
      await page.click(`[data-action="period"][data-period="${p}"]`);
      await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="${p}"]')`);
      const empty = await page.eval(`[...document.querySelectorAll('.ds-detail .ds-succession')].filter(s => s.dataset.inclusion !== 'span' && !s.querySelector('.ds-succ-item')).map(s => s.dataset.regime)`);
      assert.deepStrictEqual(empty, [], `${p} shows an empty succession list`);
    }
  });

  await check('clicking 武周 lists only 武则天, in Tang-line order, and 高频 keeps it', async () => {
    await page.click('[data-action="period"][data-period="tang"]');
    await page.click('.ds-bar[data-regime="wuzhou"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="wuzhou"]')`);
    const read = `({ title: document.querySelector('.ds-detail-title').textContent, items: [...document.querySelectorAll('.ds-detail .ds-succ-item')].map(b => ({ event: b.dataset.event, order: b.dataset.order, text: b.textContent, hf: b.classList.contains('is-hf') })) })`;
    const got = await page.eval(read);
    assert.strictEqual(got.title, '武周');
    assert.deepStrictEqual(got.items.map((i) => [i.event, i.order]), [['tang:06', '6']]);
    assert((await page.eval(`document.querySelector('.ds-detail .ds-succession h4').textContent`)).includes('1 个节点已随唐—武周交接脉络逐一核对'));
    assert(got.items[0].text.includes('武则天'));
    await page.click('[data-action="toggle-hf"]');
    const hf = await page.eval(read);
    assert.strictEqual(hf.items.length, 1);
    assert(hf.items[0].hf);
    assert.strictEqual(await page.eval(axisNodes('tang') + '.length'), 26);
    await page.click('[data-action="toggle-hf"]');
  });

  await check('the 武周 interval is printed on the axis and in the list, not only in a tooltip', async () => {
    await page.click('[data-action="period"][data-period="tang"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
    const axis = await page.eval(`(() => { const b = document.querySelector('.ds-bar[data-regime="wuzhou"]'); const l = b && b.querySelector('.ds-within-text'); if (!l) return null; const r = l.getBoundingClientRect(); const a = document.querySelector('.ds-axis').dataset; const k = +a.width / (+a.to - +a.from); return { text: l.textContent, full: l.scrollWidth <= Math.ceil(r.width) + 1, shown: r.height > 0, barWidth: parseFloat(b.style.width), trueWidth: (705 - 690) * k }; })()`);
    assert(axis && axis.text === '武周 690—705' && axis.full && axis.shown, JSON.stringify(axis));
    assert(Math.abs(axis.barWidth - axis.trueWidth) < 0.5, `武周 bar is ${axis.barWidth}px, its years span ${axis.trueWidth}px`);
    for (const [part, at] of [['.ds-within-fill', 'centre'], ['.ds-within-text', 'left'], ['.ds-within-text', 'right']]) {
      await page.click('.ds-bar[data-regime="wuzhou"]', part, at);
      await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="wuzhou"]')`);
      await page.click('[data-action="back"]');
      await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
    }
    const divider = await page.eval(`(() => { const d = document.querySelector('.ds-succession[data-regime="tang"] .ds-succ-divider'); return d && d.textContent; })()`);
    assert.strictEqual(divider, '武周 690—705');
    await page.shot('desktop-tang-wuzhou');
  });

  await check('both ends of the visible “武周 690—705” text belong to the 武周 bar (1280, mouse)', async () => {
    await page.click('[data-action="period"][data-period="tang"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
    const hits = await page.eval(`(() => {
      const text = [...document.querySelectorAll('.ds-axis *')].find((n) => n.children.length === 0 && n.textContent === '武周 690—705');
      if (!text) return null;
      text.scrollIntoView({ block: 'center', inline: 'center' });
      const r = text.getBoundingClientRect();
      return ['left', 'right'].map((at) => {
        const hit = document.elementFromPoint(at === 'left' ? r.left + 2 : r.right - 2, r.top + r.height / 2);
        const b = hit && hit.closest('[data-action]');
        return b ? b.dataset.action + ':' + (b.dataset.regime || b.dataset.event) : 'none';
      });
    })()`);
    assert.deepStrictEqual(hits, ['regime:wuzhou', 'regime:wuzhou']);
  });

  await check('高宗 683 and 中宗 684 read in one calendar with the dates shown', async () => {
    await page.click('.ds-node[data-event="tang:03"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:03"]')`);
    const gaozong = await page.eval(`document.querySelector('.ds-facts').textContent`);
    assert(gaozong.includes('终了历日弘道元年十二月丁巳（儒略历683年12月27日）'), gaozong);
    const link = await page.eval(`[...document.querySelectorAll('.ds-detail .ds-source-link')].map(a => decodeURI(a.href))`);
    assert.deepStrictEqual(link, ['https://zh.wikisource.org/wiki/新唐書/卷003']);
    await page.click('.ds-node[data-event="tang:04"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:04"]')`);
    const zhongzong = await page.eval(`document.querySelector('.ds-facts').textContent`);
    assert(zhongzong.includes('起始历日弘道元年十二月甲子（儒略历684年1月3日）；农历岁末，折算年份为684'), zhongzong);
    assert(!zhongzong.includes('公历'));
  });

  await check('乌台诗案 links its verified chapter; an unverified chapter is marked and the book link is labelled', async () => {
    await page.click('[data-action="period"][data-period="beisong"]');
    await page.eval(`document.querySelector('.ds-branch[data-branch="battle"]').open = true`);
    const id = await page.eval(`[...document.querySelectorAll('.ds-item')].find(b => b.textContent.includes('乌台诗案')).dataset.item`);
    await page.click(`[data-action="item"][data-item="${id}"]`);
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="item"]')`);
    assert.deepStrictEqual(await page.eval(`[...document.querySelectorAll('.ds-detail .ds-source-link')].map(a => decodeURI(a.href))`), ['https://zh.wikisource.org/wiki/宋史/卷338']);
    await page.click('[data-action="period"][data-period="nanbei"]');
    await page.click('.ds-bar[data-regime="xiwei"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="xiwei"]')`);
    const src = await page.eval(`(() => { const li = document.querySelector('.ds-detail .ds-sources .ds-source'); return { text: li.textContent, chapterLinks: li.querySelectorAll('.ds-source-link').length, book: [...li.querySelectorAll('.ds-source-book')].map(a => ({ text: a.textContent, href: decodeURI(a.href) })) }; })()`);
    assert(src.text.includes('卷5') && src.text.includes('卷页未核'), src.text);
    assert.strictEqual(src.chapterLinks, 0);
    assert.deepStrictEqual(src.book, [{ text: '全书目录', href: 'https://zh.wikisource.org/wiki/北史' }]);
  });

  await check('map button calls onMapFocus once with validated refs and keeps the panel open', async () => {
    await page.click('[data-action="period"][data-period="tang"]');
    await page.eval(`document.querySelector('.ds-branch[data-branch="battle"]').open = true`);
    const id = await page.eval(`[...document.querySelectorAll('.ds-item')].find(b => b.textContent.includes('玄武门之变')).dataset.item`);
    assert.strictEqual(await page.eval('window.__ds.mapCalls.length'), 0);
    await page.click(`[data-action="item"][data-item="${id}"]`);
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="item"]')`);
    assert.strictEqual(await page.eval('window.__ds.mapCalls.length'), 0, 'opening an item must not call the map');
    await page.click('.ds-map-btn');
    await page.waitFor(`document.querySelector('.ds-map-status.is-ok')`);
    assert.deepStrictEqual(await page.eval('window.__ds.mapCalls'), [{ year: 626, refs: [{ kind: 'milestone', ref: 'tang:626' }] }]);
    assert(await page.eval(`Boolean(document.querySelector('.ds-detail[data-kind="item"]'))`));
  });

  await check('items without a verified map target get no map button', async () => {
    await page.click('[data-action="back"]');
    await page.eval(`document.querySelector('.ds-branch[data-branch="idiom"]').open = true`);
    await page.click('.ds-branch[data-branch="idiom"] .ds-item');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="item"]')`);
    assert.strictEqual(await page.eval(`document.querySelectorAll('.ds-map-btn').length`), 0);
  });

  await check('a failing map adapter is reported inline and the panel stays', async () => {
    for (const mode of ['reject', 'throw']) {
      await mount(page, { initial: 'tang', map: mode });
      await page.eval(`document.querySelector('.ds-branch[data-branch="capital"]').open = true`);
      await page.click('.ds-branch[data-branch="capital"] .ds-item');
      await page.click('.ds-map-btn');
      await page.waitFor(`document.querySelector('.ds-map-status.is-error')`);
      assert(await page.eval(`Boolean(document.querySelector('.ds-detail[data-kind="item"]'))`), mode);
      assert.strictEqual(await page.eval('window.__ds.mapCalls.length'), 1);
    }
  });

  await check('practice appears only for a mapped period that canPractice approves', async () => {
    await mount(page, { initial: 'tang', practice: ['tang'] });
    await page.click('[data-action="practice"]');
    assert.deepStrictEqual(await page.eval('window.__ds.practiceCalls'), [{ dynastyId: 'tang' }]);
    await page.click('[data-action="period"][data-period="liao"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="liao"]')`);
    assert.strictEqual(await page.eval(`document.querySelectorAll('[data-action="practice"]').length`), 0);
    await page.click('[data-action="period"][data-period="ming"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="ming"]')`);
    assert.strictEqual(await page.eval(`document.querySelectorAll('[data-action="practice"]').length`), 0);
  });

  await check('initialDynastyId accepts a period, a regime or an explicit map key', async () => {
    const cases = [
      ['nanbei', 'nanbei', 'period'],
      ['beiwei', 'nanbei', 'regime'],
      ['liao', 'liao', 'period'],
      ['xihan', 'xihan', 'period'],
      ['prc', 'tang', 'unmatched'],
    ];
    for (const [initial, period, matched] of cases) {
      await mount(page, { initial });
      const got = await page.eval(`({ chip: document.querySelector('.ds-chip.is-active').dataset.period, matched: document.querySelector('.ds-root').dataset.initial })`);
      assert.deepStrictEqual(got, { chip: period, matched }, initial);
    }
    await mount(page, { initial: 'wudai' });
    assert.strictEqual(await page.eval(`document.querySelector('.ds-chip.is-active').dataset.period`), 'wudai');
  });

  await check('search finds an emperor by era name and opens him', async () => {
    await mount(page, { initial: 'qing' });
    await page.eval(`(() => { const i = document.querySelector('.ds-search-input'); i.value = '贞观'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await page.waitFor(`!document.querySelector('.ds-search-results').hidden`);
    const first = await page.eval(`document.querySelector('.ds-result').textContent`);
    assert(first.includes('唐太宗'), first);
    await page.click('.ds-result');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:02"]')`);
    assert.strictEqual(await page.eval(`document.querySelector('.ds-chip.is-active').dataset.period`), 'tang');
  });

  await check('横向比较 lines up every period for one dimension', async () => {
    await page.click('[data-action="view"][data-view="compare"]');
    await page.click('[data-action="compare-key"][data-key="system"]');
    const cols = await page.eval(`[...document.querySelectorAll('.ds-compare-col')].map(c => ({ id: c.dataset.period, n: c.querySelectorAll('.ds-compare-item').length }))`);
    assert.strictEqual(cols.length, 23);
    assert(cols.find((c) => c.id === 'tang').n > 0 && cols.find((c) => c.id === 'qing').n > 0);
    await page.shot('desktop-compare');
    await page.click('[data-action="view"][data-view="timeline"]');
  });

  await check('narrow container switches to the stacked layout and stays readable', async () => {
    try {
      await page.viewport(390, 844);
      await mount(page, { initial: 'tang', width: 390, height: 844 });
      const m = await page.eval(`(() => { const r = document.querySelector('.ds-root'); return { narrow: r.classList.contains('ds-narrow'), rootOverflow: r.scrollWidth - r.clientWidth, font: parseFloat(getComputedStyle(document.querySelector('.ds-succ-name')).fontSize), panelWidth: document.querySelector('.ds-panel').getBoundingClientRect().width }; })()`);
      assert(m.narrow);
      assert(m.rootOverflow <= 1, `root overflows horizontally by ${m.rootOverflow}px`);
      assert.strictEqual(await page.eval(labelOverlaps()), 0, 'node labels overlap at narrow width');
      assert(m.font >= 13);
      assert(m.panelWidth >= 360);
      assert.strictEqual((await page.eval(axisNodes('tang'))).length, 26);
      for (let i = 1; i <= 26; i++) {
        for (const at of ['left', 'right']) await page.target(`.ds-node[data-event="tang:${String(i).padStart(2, '0')}"]`, '.ds-node-label', at);
      }
      for (const [part, at] of [['.ds-within-fill', 'centre'], ['.ds-within-text', 'left'], ['.ds-within-text', 'right']]) {
        await page.tap('.ds-bar[data-regime="wuzhou"]', part, at);
        await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="wuzhou"]')`);
        await page.tap('[data-action="back"]');
        await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
      }
      await page.shot('narrow-tang');
      await mount(page, { initial: 'liao', width: 390, height: 844 });
      for (const at of ['left', 'right']) await page.target('.ds-bar[data-regime="beiliao"]', '.ds-bar-label', at);
      await page.tap('.ds-bar[data-regime="beiliao"]', '.ds-bar-label', 'right');
      await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="beiliao"]')`);
      await page.shot('narrow-liao');
      await mount(page, { initial: 'tang', width: 390, height: 844 });
      await page.tap('.ds-node[data-event="tang:06"]', '.ds-node-label');
      await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:06"]')`);
      await page.tap('[data-action="back"]');
      await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="tang"]')`);
      await page.tap('.ds-node[data-event="tang:24"]', '.ds-node-label');
      await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:24"]')`);
      await page.shot('narrow-detail');
    } finally {
      await page.viewport(1280, 820);
    }
  });

  await check('keyboard: Enter keeps focus on the period, opens a node, and 返回 restores focus', async () => {
    await mount(page, { initial: 'tang' });
    await page.eval(`document.querySelector('.ds-chip[data-period="beisong"]').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="beisong"]')`);
    assert(await page.eval(`document.activeElement.matches('.ds-chip[data-period="beisong"]')`), await page.eval('document.activeElement.outerHTML.slice(0, 80)'));
    await page.key('Tab');
    assert(await page.eval(`document.activeElement.matches('.ds-chip[data-period="xixia"]')`));
    await page.eval(`document.querySelector('.ds-node[data-event="beisong:01"]').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.activeElement && document.activeElement.matches('.ds-detail[data-id="beisong:01"] .ds-detail-title')`);
    await page.key('Tab', 8);
    assert(await page.eval(`document.activeElement.matches('.ds-back')`));
    await page.key('Enter');
    await page.waitFor(`document.activeElement && document.activeElement.matches('.ds-axis .ds-node[data-event="beisong:01"]')`);
  });

  await check('keyboard: 北宋 → 战役·事件 → 乌台诗案 → 返回 keeps the branch open and focus on the item', async () => {
    await mount(page, { initial: 'beisong' });
    await page.eval(`document.querySelector('.ds-branch[data-branch="battle"] > summary').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.ds-branch[data-branch="battle"]').open`);
    const id = await page.eval(`[...document.querySelectorAll('.ds-branch[data-branch="battle"] .ds-item')].find(b => b.textContent.includes('乌台诗案')).dataset.item`);
    await page.eval(`document.querySelector('[data-action="item"][data-item="${id}"]').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.activeElement && document.activeElement.matches('.ds-detail[data-kind="item"][data-id="${id}"] .ds-detail-title')`);
    await page.key('Tab', 8);
    assert(await page.eval(`document.activeElement.matches('.ds-back')`));
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="beisong"]')`);
    const after = await page.eval(`({ open: document.querySelector('.ds-branch[data-branch="battle"]').open, focus: document.activeElement.matches('.ds-panel [data-action="item"][data-item="${id}"]'), tag: document.activeElement.tagName })`);
    assert.deepStrictEqual(after, { open: true, focus: true, tag: 'BUTTON' });
  });

  await check('keyboard: plain Tab from a detail title reaches 返回 at the end of the detail', async () => {
    await mount(page, { initial: 'beisong' });
    await page.eval(`document.querySelector('.ds-branch[data-branch="battle"] > summary').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.ds-branch[data-branch="battle"]').open`);
    const id = await page.eval(`[...document.querySelectorAll('.ds-branch[data-branch="battle"] .ds-item')].find(b => b.textContent.includes('乌台诗案')).dataset.item`);
    await page.eval(`document.querySelector('[data-action="item"][data-item="${id}"]').focus()`);
    await page.key('Enter');
    await page.waitFor(`document.activeElement && document.activeElement.matches('.ds-detail[data-kind="item"][data-id="${id}"] .ds-detail-title')`);
    let reached = false;
    for (let i = 0; i < 12 && !reached; i++) {
      await page.key('Tab');
      assert(await page.eval(`Boolean(document.activeElement.closest('.ds-detail'))`), 'Tab left the detail before reaching 返回');
      reached = await page.eval(`document.activeElement.matches('.ds-detail-foot .ds-back')`);
    }
    assert(reached, 'Tab never reached the closing 返回');
    await page.key('Enter');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="period"][data-id="beisong"]')`);
    assert(await page.eval(`document.activeElement.matches('.ds-panel [data-action="item"][data-item="${id}"]')`));
  });

  await check('侯景, 北辽 and 皇太极 show their own regime, titles and per-reign eras', async () => {
    await mount(page, { initial: 'nanbei' });
    for (const at of ['left', 'right']) await page.target('.ds-bar[data-regime="houjing-han"]', '.ds-bar-label', at);
    await page.click('.ds-bar[data-regime="houjing-han"]', '.ds-bar-label', 'right');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="houjing-han"]')`);
    assert.deepStrictEqual(await page.eval(`[...document.querySelectorAll('.ds-detail .ds-succ-item')].map(b => b.dataset.event)`), ['houjing-han:01']);
    await page.click('.ds-detail .ds-succ-item');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="event"][data-id="houjing-han:01"]')`);
    assert((await page.eval(`document.querySelector('.ds-facts').textContent`)).includes('政权汉（侯景）'));
    await mount(page, { initial: 'liao' });
    for (const at of ['left', 'right']) await page.target('.ds-bar[data-regime="beiliao"]', '.ds-bar-label', at);
    await page.click('.ds-node[data-event="beiliao:01"]', '.ds-node-label');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="beiliao:01"]')`);
    const chun = await page.eval(`document.querySelector('.ds-facts').textContent`);
    assert(chun.includes('政权北辽') && chun.includes('庙号宣宗（北辽所上，辽廷未承认）') && chun.includes('谥号孝章皇帝（北辽所上，辽廷未承认）'), chun);
    await mount(page, { initial: 'qing' });
    await page.click('.ds-node[data-event="houjin-qing:02"]', '.ds-node-label');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="houjin-qing:02"]')`);
    const hong = await page.eval(`document.querySelector('.ds-facts').textContent`);
    assert(hong.includes('本次年号天聪此人历用年号天聪、崇德'), hong);
  });

  await check('dispose removes the view, stylesheet and listeners', async () => {
    await mount(page, { initial: 'tang' });
    const before = await page.eval(`document.querySelectorAll('link[href*="dynasty-study/style.css"]').length`);
    assert.strictEqual(before, 1);
    await page.eval('window.__ds.dispose()');
    const after = await page.eval(`({ root: document.querySelectorAll('.ds-root').length, link: document.querySelectorAll('link[href*="dynasty-study/style.css"]').length, host: document.getElementById('host').childElementCount })`);
    assert.deepStrictEqual(after, { root: 0, link: 0, host: 0 });
  });
}

async function siteChecks(page, base) {
  console.log('site (real map through an adapter)');
  await check('a capital map target moves the real atlas to that year and place', async () => {
    await page.viewport(1440, 900);
    await page.goto(`${base}/index.html`);
    await page.waitFor('window.atlasApp && window.atlasAPI && window.atlasApp.projector', 30000);
    await page.eval(`(async () => {
      const mod = await import('/js/dynasty-study/index.js');
      const resolve = (ref) => {
        const [key, rest] = [ref.ref.slice(0, ref.ref.indexOf(':')), ref.ref.slice(ref.ref.indexOf(':') + 1)];
        const dyn = window.DYNASTY_DATA.find((d) => d.key === key);
        if (ref.kind === 'settlement') return dyn.settlements.find((s) => s.ancient === rest).coord;
        if (ref.kind === 'milestone') return dyn.milestones.find((m) => String(m.year) === rest).coord;
        throw new Error('adapter has no resolver for ' + ref.kind);
      };
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;right:0;top:60px;width:560px;height:760px;z-index:9999';
      document.body.append(host);
      window.__siteCalls = [];
      window.__siteDispose = mod.mountDynastyStudy({
        container: host,
        initialDynastyId: 'tang',
        onMapFocus: ({ year, refs }) => {
          const [lng, lat] = resolve(refs[0]);
          window.__siteCalls.push({ year, lng, lat });
          return Promise.resolve(window.atlasAPI.locate({ year, lng, lat, zoom: 4 }));
        },
      });
    })()`);
    await page.waitFor(READY);
    await page.eval(`document.querySelector('.ds-branch[data-branch="capital"]').open = true`);
    await page.click('.ds-branch[data-branch="capital"] .ds-item');
    await page.click('.ds-map-btn');
    await page.waitFor(`document.querySelector('.ds-map-status.is-ok') || document.querySelector('.ds-map-status.is-error')`, 30000);
    const status = await page.eval(`document.querySelector('.ds-map-status').textContent`);
    assert(!status.includes('失败'), status);
    const s = await page.eval(`(() => { const c = window.__siteCalls[0]; const app = window.atlasApp; const [x, y] = app.projector.toScreen(c.lng, c.lat); const cam = app.camera; return { call: c, year: app.year, inside: x >= cam.x && x <= cam.x + cam.w && y >= cam.y && y <= cam.y + cam.h, zoom: cam.zoom }; })()`);
    assert.strictEqual(s.call.year, 618);
    assert.strictEqual(s.year, 618);
    assert(s.inside, 'the capital is not inside the camera after the jump');
    assert(s.zoom >= 3.9);
    await page.shot('site-jump');
    await page.eval('window.__siteDispose()');
  });
}

async function main() {
  await dataChecks();
  const bin = findChrome();
  if (!bin) {
    console.log('\n✗ no Chrome/Chromium found (set CHROME_BIN); UI checks could not run');
    process.exit(1);
  }
  const server = await startServer();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = new Browser(bin);
    try {
      const { product } = await browser.send('Browser.getVersion');
      console.log(`browser ${product} (${bin})`);
      const page = await browser.page(1280, 820);
      await moduleChecks(page, base);
      await siteChecks(page, base);
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
