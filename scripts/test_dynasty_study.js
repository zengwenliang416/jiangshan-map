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
    console.log(`  ✗ ${name}\n      ${String(error && error.stack ? error.stack : error).split('\n').slice(0, 4).join('\n      ')}`);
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

  await check('the completeness guard rejects a Tang line with a missing ruler', () => {
    const broken = clone();
    const drop = broken.successions.findIndex((e) => e.id === 'tang:12');
    broken.successions.splice(drop, 1);
    broken.successions.filter((e) => e.line === 'tang').forEach((e, i) => {
      e.order = i + 1;
      e.id = `tang:${String(i + 1).padStart(2, '0')}`;
    });
    const { errors } = validate(broken, map);
    assert(errors.some((e) => /line tang: gap 762–779/.test(e)), errors.join('\n'));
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
      assert.notStrictEqual(src.regimes.find((r) => r.id === line).inclusion, 'complete');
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
    let buf = Buffer.alloc(0);
    this.proc.stdio[4].on('data', (chunk) => {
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
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    this.out.write(`${JSON.stringify(msg)}\0`);
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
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
    const exited = new Promise((resolve) => this.proc.once('exit', resolve));
    this.proc.kill();
    await exited;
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
  viewport(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 700 });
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
  async click(selector) {
    const ok = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({block:'center', inline:'center'}); el.click(); return true; })()`);
    assert(ok, `no element for ${selector}`);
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
    const detail = await page.eval(`(() => { const d = document.querySelector('.ds-detail'); return { text: d.textContent, links: [...d.querySelectorAll('.ds-source-link')].map(a => ({ href: a.href, text: a.textContent })), locs: [...d.querySelectorAll('.ds-source-loc')].map(s => s.textContent) }; })()`);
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
    await page.click('[data-action="period"][data-period="tang"]');
    await page.click('.ds-bar[data-regime="wuzhou"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-kind="regime"][data-id="wuzhou"]')`);
    assert.strictEqual(await page.eval(`document.querySelectorAll('.ds-detail .ds-succ-item').length`), 26);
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
    await page.viewport(390, 844);
    await mount(page, { initial: 'tang', width: 390, height: 844 });
    const m = await page.eval(`(() => { const r = document.querySelector('.ds-root'); return { narrow: r.classList.contains('ds-narrow'), rootOverflow: r.scrollWidth - r.clientWidth, font: parseFloat(getComputedStyle(document.querySelector('.ds-succ-name')).fontSize), panelWidth: document.querySelector('.ds-panel').getBoundingClientRect().width }; })()`);
    assert(m.narrow);
    assert(m.rootOverflow <= 1, `root overflows horizontally by ${m.rootOverflow}px`);
    assert.strictEqual(await page.eval(labelOverlaps()), 0, 'node labels overlap at narrow width');
    assert(m.font >= 13);
    assert(m.panelWidth >= 360);
    assert.strictEqual((await page.eval(axisNodes('tang'))).length, 26);
    await page.shot('narrow-tang');
    await page.click('.ds-node[data-event="tang:24"]');
    await page.waitFor(`document.querySelector('.ds-detail[data-id="tang:24"]')`);
    await page.shot('narrow-detail');
    await page.viewport(1280, 820);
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
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = new Browser(bin);
  try {
    const page = await browser.page(1280, 820);
    await moduleChecks(page, base);
    await siteChecks(page, base);
  } finally {
    await browser.close();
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
