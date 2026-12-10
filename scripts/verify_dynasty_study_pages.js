#!/usr/bin/env node
/**
 * Records which Wikisource chapter pages cited by the dynasty study really exist
 * (local tool; needs network, so it is not part of CI).
 *
 * Every zh.wikisource.org URL in data/dynasty-study/ that points below a work's top page
 * (…/wiki/新唐書/卷003) is downloaded once. The HTTP status, the page's canonical URL and its
 * title go into data/dynasty-study/pages.json, which scripts/build_dynasty_study.js reads offline:
 * a chapter URL without a 200 record there fails the build.
 *
 * Usage:
 *   node scripts/verify_dynasty_study_pages.js            # check URLs missing from pages.json
 *   node scripts/verify_dynasty_study_pages.js --all      # re-check every URL
 *   node scripts/verify_dynasty_study_pages.js <url>...   # check only these URLs (not written to pages.json unless cited)
 *
 * Behind an HTTP proxy run it with NODE_USE_ENV_PROXY=1.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { chapterUrls, chapterClaims } = require('./build_dynasty_study');

const ROOT = path.resolve(__dirname, '..');
const PAGES = path.join(ROOT, 'data', 'dynasty-study', 'pages.json');
const USER_AGENT = 'jiangshan-map-dynasty-study-pages/1.0';
const GAP_MS = 1500;

const toHans = (() => {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js', 'zh_hant.js'), 'utf8'), ctx);
  return (text) => ctx.window.ZH_HANT_CONV.toHans(text);
})();
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const today = () => new Date().toISOString().slice(0, 10);

function pick(re, html) {
  const m = re.exec(html);
  return m ? m[1] : null;
}

async function probe(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow', signal: AbortSignal.timeout(30000) });
      const html = await res.text();
      if (/<title>Wikimedia Error<\/title>/.test(html)) {
        await sleep(GAP_MS * attempt * 2);
        continue;
      }
      const canonical = pick(/<link rel="canonical" href="([^"]+)"/, html);
      const text = toHans(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ''));
      return {
        status: res.status,
        canonical: canonical ? decodeURI(canonical) : null,
        title: (pick(/<title>([^<]*)<\/title>/, html) || '').replace(/ - 维基文库.*$| - 維基文庫.*$/, ''),
        text,
      };
    } catch (error) {
      if (attempt === 3) return { error: String(error && error.message ? error.message : error) };
      await sleep(GAP_MS * attempt);
    }
  }
  return { error: 'throttled' };
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const explicit = args.filter((a) => /^https?:\/\//.test(a));
  const pages = fs.existsSync(PAGES) ? JSON.parse(fs.readFileSync(PAGES, 'utf8')) : {};
  const cited = chapterUrls();
  const targets = explicit.length ? explicit : cited.filter((u) => all || !pages[u]);
  let failed = 0;
  const claims = chapterClaims();
  for (const url of targets) {
    const r = await probe(url);
    const keywords = [...new Set(claims.filter((c) => c.url === url && c.keyword).map((c) => c.keyword))];
    const missing = r.text ? keywords.filter((k) => !r.text.includes(k)) : keywords;
    const ok = r.status === 200 && r.canonical === url && !missing.length;
    if (!ok) failed++;
    console.log(
      `${ok ? '✓' : '✗'} ${r.status || r.error} ${url}${r.canonical && r.canonical !== url ? `  → canonical ${r.canonical}` : ''}  ${r.title || ''}` +
        `${keywords.length ? `  [${keywords.map((k) => (missing.includes(k) ? `✗${k}` : k)).join(' ')}]` : ''}`
    );
    if (!r.error && cited.includes(url)) {
      pages[url] = { checked: today(), status: r.status, canonical: r.canonical, title: r.title, found: keywords.filter((k) => !missing.includes(k)) };
      if (missing.length) pages[url].missing = missing;
    }
    await sleep(GAP_MS);
  }
  if (!explicit.length) {
    const sorted = {};
    for (const u of Object.keys(pages).sort()) if (cited.includes(u)) sorted[u] = pages[u];
    fs.writeFileSync(PAGES, `${JSON.stringify(sorted, null, 1)}\n`);
  }
  console.log(`\n${targets.length - failed}/${targets.length} chapter pages resolve to themselves`);
  process.exit(failed ? 1 : 0);
}

main();
