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
// NAS_ELECTRON_BINARY: an installed app's own window program (it loads its packaged app, so no app folder is passed); default: the dev Electron.
const electronBinary = process.env.NAS_ELECTRON_BINARY ?? join(uiDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const until = async (probe, ms) => { const end = Date.now() + ms; for (;;) { const v = await probe(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 250)); } };
const ROUTES = ['overview', 'workspace', 'tasks', 'mcp', 'bridge', 'computer', 'skills', 'memory', 'activity', 'settings', 'setup'];
// Screens with a list and a detail: the first row's button, and the detail heading that must come into view and take the focus.
const DETAIL = {
  tasks: { row: '.split table .row-button', heading: '#task-detail-title' },
  bridge: { row: '.split table .row-button', heading: '#conversation-title' },
  skills: { row: '.split table .row-button', heading: '#skills-detail-title' },
};

const profile = mkdtempSync(join(tmpdir(), 'nas-ui-review-'));
writeFileSync(join(profile, 'ui-settings.json'), JSON.stringify({ setup: { completedAt: new Date().toISOString() } }));
const debugPort = 9400 + Math.floor(Math.random() * 400);
const child = spawn(electronBinary, [...(process.env.NAS_ELECTRON_BINARY ? [] : [uiDir]), `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`], { cwd: uiDir, env: { ...process.env, NAS_AGENT_CONFIG: configPath }, stdio: 'ignore' });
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
    // The window itself must never scroll: only the content area does (a visually hidden caption positioned against the page once made it taller).
    const vOverflow = doc.scrollHeight > doc.clientHeight + 1 || document.body.scrollHeight > doc.clientHeight + 1;
    return { dir: doc.dir, lang: doc.lang, theme: doc.dataset.theme, hOverflow: doc.scrollWidth > vw, vOverflow, docHeight: doc.scrollHeight, wide, unnamed, noAlt, small, h1, buttons: document.querySelectorAll('button').length };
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
        // List and detail: select the first item and record where the detail heading is (it must be in view and have the focus).
        const detail = DETAIL[route];
        if (detail && (await win.locator(detail.row).count()) > 0) {
          errors.length = 0;
          await win.locator(detail.row).first().click();
          await win.waitForTimeout(900);
          const placed = await win.evaluate((selector) => {
            const heading = document.querySelector(selector); const area = document.querySelector('.content');
            if (!heading || !area) return { found: false };
            const box = heading.getBoundingClientRect(); const view = area.getBoundingClientRect();
            return { found: true, inView: box.top >= view.top - 1 && box.bottom <= view.bottom + 1, focused: document.activeElement === heading, stacked: getComputedStyle(heading.closest('.split') ?? document.body).gridTemplateColumns.split(' ').length === 1 };
          }, detail.heading);
          const selectedFile = `${route}-selected-${theme}-${language}-${width}.png`;
          await win.screenshot({ path: join(out, selectedFile) });
          report.push({ view: `${route} selected ${theme} ${language} ${width}`, file: selectedFile, ...placed, detailProblem: !placed.found || !placed.inView || !placed.focused, ...(await inspect()), errors: [...errors] });
        }
        // Conversation bridge, Monitoring section: the monitored conversations, the live events, a message event opened, the hand-offs
        // and a real discovery of Claude Code sessions. Read-only: nothing is watched or stopped here.
        if (route === 'bridge') {
          errors.length = 0;
          await win.locator('.segmented label:has(input[value="monitoring"])').click();
          await win.waitForSelector('#monitors-title');
          await win.waitForTimeout(width === 1280 ? 1800 : 1200);
          const counts = () => win.evaluate(() => Object.fromEntries(['monitors', 'events', 'handoffs', 'discover'].map((id) => [id, document.querySelectorAll(`section[aria-labelledby="${id}-title"] tbody tr`).length])));
          const shot = async (name, extra = {}) => {
            const file = `bridge-${name}-${theme}-${language}-${width}.png`;
            await win.screenshot({ path: join(out, file), fullPage: width === 1280 && name === 'monitoring' });
            report.push({ view: `bridge ${name} ${theme} ${language} ${width}`, file, ...(await counts()), ...extra, ...(await inspect()), errors: [...errors] });
          };
          await shot('monitoring');
          // A message event opens the recorded messages of its conversation: the detail heading must be in view and have the focus.
          const message = win.locator('section[aria-labelledby="events-title"] .row-button');
          if ((await message.count()) > 0) {
            errors.length = 0;
            await message.first().click();
            await win.waitForTimeout(900);
            const placed = await win.evaluate(() => {
              const heading = document.querySelector('#monitor-conversation-title'); const area = document.querySelector('.content');
              if (!heading || !area) return { found: false };
              const box = heading.getBoundingClientRect(); const view = area.getBoundingClientRect();
              return { found: true, inView: box.top >= view.top - 1 && box.bottom <= view.bottom + 1, focused: document.activeElement === heading };
            });
            await shot('monitoring-message', { ...placed, detailProblem: !placed.found || !placed.inView || !placed.focused });
          }
          errors.length = 0;
          await win.locator('#handoffs-title').scrollIntoViewIfNeeded();
          await win.evaluate(() => document.querySelector('#handoffs-title')?.scrollIntoView({ block: 'start' }));
          await win.waitForTimeout(300);
          await shot('monitoring-handoffs');
          // Discovery for the canonical project folder (the folder of the configuration in use).
          errors.length = 0;
          await win.locator('#discover-path').fill(resolve(dirname(configPath), '..'));
          await win.locator('section[aria-labelledby="discover-title"] button[type=submit]').click();
          await win.waitForSelector('section[aria-labelledby="discover-title"] :is(tbody tr, [role=alert], .empty)', { timeout: 20_000 }).catch(() => undefined);
          await win.evaluate(() => document.querySelector('#discover-title')?.scrollIntoView({ block: 'start' }));
          await win.waitForTimeout(400);
          await shot('monitoring-discover');
        }
      }
    }
  }
  // Narrow window (860 px): the list and the detail stack; selecting a task must bring its detail into view with the focus on it.
  await setPrefs('light', 'en');
  await win.setViewportSize({ width: 860, height: 800 });
  await win.evaluate(() => { location.hash = '#/tasks'; });
  await win.waitForTimeout(1500);
  if ((await win.locator(DETAIL.tasks.row).count()) > 0) {
    await win.locator(DETAIL.tasks.row).nth(5).click().catch(() => win.locator(DETAIL.tasks.row).first().click());
    await win.waitForTimeout(1200);
    const placed = await win.evaluate((selector) => {
      const heading = document.querySelector(selector); const area = document.querySelector('.content');
      const box = heading.getBoundingClientRect(); const view = area.getBoundingClientRect();
      return { found: true, inView: box.top >= view.top - 1 && box.bottom <= view.bottom + 1, focused: document.activeElement === heading, stacked: getComputedStyle(heading.closest('.split')).gridTemplateColumns.split(' ').length === 1 };
    }, DETAIL.tasks.heading);
    await win.screenshot({ path: join(out, 'tasks-selected-light-en-860.png') });
    report.push({ view: 'tasks selected light en 860 (stacked)', file: 'tasks-selected-light-en-860.png', ...placed, detailProblem: !placed.inView || !placed.focused || !placed.stacked, ...(await inspect()) });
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
const problems = report.filter((r) => r.hOverflow || r.vOverflow || r.detailProblem || r.unnamed || r.noAlt || (r.errors && r.errors.length));
console.log(`${report.length} views captured to ${out}; ${problems.length} with findings`);
for (const p of problems) console.log(`${p.view}: overflow=${p.hOverflow ? p.wide.join(',') : 'no'} windowScroll=${p.vOverflow ? p.docHeight : 'no'} detail=${p.detailProblem ? JSON.stringify({ inView: p.inView, focused: p.focused }) : 'ok'} unnamed=${p.unnamed} noAlt=${p.noAlt} errors=${(p.errors ?? []).length ? p.errors.join(' | ') : 0}`);
