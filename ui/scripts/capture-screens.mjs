#!/usr/bin/env node
// Review capture for the whole desktop UI: starts the real app against the running daemon (as verify-app does), visits every screen in
// English and Arabic, light and dark, at 1280x800 and at the narrow 1040 px width, and saves a screenshot of each. For every view it records
// console and page errors, horizontal overflow (and which elements cause it), buttons and links without an accessible name, images without
// alt text, focusable targets smaller than 24 px, and how long the screen took to settle. The companion window is captured too.
// Usage (after `npm run build`): node scripts/capture-screens.mjs [outDir]
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? join(uiDir, '.review'));
mkdirSync(out, { recursive: true });
const configPath = process.env.NAS_AGENT_CONFIG ?? resolve(uiDir, '..', 'data', 'config.json');
const electronBinary = join(uiDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const until = async (probe, ms) => { const end = Date.now() + ms; for (;;) { const v = await probe(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 250)); } };
const ROUTES = ['overview', 'workspace', 'tasks', 'mcp', 'bridge', 'computer', 'skills', 'memory', 'activity', 'settings', 'setup'];

const profile = mkdtempSync(join(tmpdir(), 'nas-ui-review-'));
writeFileSync(join(profile, 'ui-settings.json'), JSON.stringify({ setup: { completedAt: new Date().toISOString() } }));
const debugPort = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electronBinary, [uiDir, `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`], { cwd: uiDir, env: { ...process.env, NAS_AGENT_CONFIG: configPath }, stdio: 'ignore' });
await until(async () => { try { return (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok; } catch { return false; } }, 30_000);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
const report = [];
try {
  const pages = () => browser.contexts()[0]?.pages() ?? [];
  const win = await until(async () => pages().find((p) => p.url().startsWith('file:') && !p.url().includes('view=companion')), 30_000);
  const errors = [];
  win.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  await win.waitForSelector('.sidebar');
  const setPrefs = (theme, language) => win.evaluate(async ([theme, language]) => {
    const snap = await window.nas.getSnapshot(); await window.nas.setSettings({ ...snap.settings, theme, language });
  }, [theme, language]);
  const inspect = () => win.evaluate(() => {
    const doc = document.documentElement; const vw = doc.clientWidth;
    const wide = [...document.querySelectorAll('body *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > vw + 1 || r.left < -1); })
      .slice(0, 8).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
    const unnamed = [...document.querySelectorAll('button, a[href], [role=button]')].filter((el) => !(el.getAttribute('aria-label') || el.textContent?.trim() || el.getAttribute('title') || el.getAttribute('aria-labelledby'))).length;
    const noAlt = [...document.querySelectorAll('img')].filter((img) => !img.hasAttribute('alt')).length;
    const small = [...document.querySelectorAll('button, a[href], input, select, [role=button], [role=radio], [role=tab]')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24); }).length;
    const h1 = document.querySelector('h1')?.textContent?.trim() ?? '';
    return { dir: doc.dir, lang: doc.lang, theme: doc.dataset.theme, hOverflow: doc.scrollWidth > vw, wide, unnamed, noAlt, small, h1, buttons: document.querySelectorAll('button').length };
  });
  for (const [theme, language] of [['light', 'en'], ['dark', 'en'], ['light', 'ar'], ['dark', 'ar']]) {
    await setPrefs(theme, language);
    for (const width of [1280, 1040]) {
      await win.setViewportSize({ width, height: 800 });
      for (const route of ROUTES) {
        errors.length = 0;
        const t0 = Date.now();
        await win.evaluate((r) => { location.hash = `#/${r}`; }, route);
        await win.waitForTimeout(250);
        await win.waitForLoadState('networkidle').catch(() => undefined);
        await win.waitForTimeout(width === 1280 ? 1600 : 700);
        const settle = Date.now() - t0;
        const info = await inspect();
        const file = `${route}-${theme}-${language}-${width}.png`;
        await win.screenshot({ path: join(out, file), fullPage: width === 1280 });
        report.push({ view: `${route} ${theme} ${language} ${width}`, file, settleMs: settle, ...info, errors: [...errors] });
      }
    }
  }
  // Companion window, panel open, both languages and themes.
  const companion = pages().find((p) => p.url().includes('view=companion'));
  if (companion) {
    for (const [theme, language] of [['dark', 'en'], ['light', 'ar']]) {
      await setPrefs(theme, language);
      await companion.waitForTimeout(500);
      const opener = companion.locator('button').first();
      if (!(await companion.locator('.companion-panel, [role=dialog]').count())) await opener.click().catch(() => undefined);
      await companion.waitForTimeout(800);
      await companion.screenshot({ path: join(out, `companion-${theme}-${language}.png`) });
      report.push({ view: `companion ${theme} ${language}`, file: `companion-${theme}-${language}.png` });
    }
  } else report.push({ view: 'companion', error: 'companion window not found' });
  const perf = await win.evaluate(() => ({ heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576), nodes: document.getElementsByTagName('*').length }));
  report.push({ view: 'performance', ...perf });
} finally {
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1));
  await browser.close().catch(() => undefined);
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
}
const problems = report.filter((r) => r.hOverflow || r.unnamed || r.noAlt || (r.errors && r.errors.length));
console.log(`${report.length} views captured to ${out}; ${problems.length} with findings`);
for (const p of problems) console.log(`${p.view}: overflow=${p.hOverflow ? p.wide.join(',') : 'no'} unnamed=${p.unnamed} noAlt=${p.noAlt} errors=${(p.errors ?? []).length ? p.errors.join(' | ') : 0}`);
