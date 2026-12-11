// Permanent in-repo HTTP + Playwright QA suite for the NAS Agent Pro (2NAS) portal and relay metadata.
// Usage: node test/portal-qa.mjs [port]   (from relay/)
// Boots a local `wrangler dev --local` instance with throwaway state and PUBLIC_ORIGIN bound to loopback
// (note: @cloudflare/workers-oauth-provider serves /.well-known/oauth-protected-resource/mcp only when
// the incoming request origin matches the configured resource origin; passing PUBLIC_ORIGIN=http://127.0.0.1:<port>
// exercises the exact RFC 9728 path locally as production does on https://agent.nascw.net).
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const { console, fetch, setTimeout } = globalThis;
const port = Number(process.argv[2] ?? 8811);
const origin = `http://127.0.0.1:${port}`;
const sha = (text) => createHash('sha256').update(text).digest('hex');

const results = [];
const check = (name, pass, detail = '') => {
  results.push(Boolean(pass));
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 220)})` : ''}`);
};

function startWorker() {
  const state = mkdtempSync(join(tmpdir(), 'nas-portal-qa-'));
  const ownerToken = randomBytes(32).toString('hex');
  const child = spawn(
    process.execPath,
    [
      'node_modules/wrangler/bin/wrangler.js',
      'dev',
      '--local',
      '--ip', '127.0.0.1',
      '--port', String(port),
      '--host', `127.0.0.1:${port}`,
      '--persist-to', state,
      '--var', `PUBLIC_ORIGIN:${origin}`,
      '--var', `DEVICE_TOKEN_SHA256:${sha(ownerToken)}`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let log = '';
  child.stdout.on('data', (chunk) => { log += chunk; });
  child.stderr.on('data', (chunk) => { log += chunk; });

  const stop = async () => {
    await new Promise((done) => {
      child.once('exit', done);
      try { child.kill(); } catch { done(); }
      setTimeout(done, 3000);
    });
    try { rmSync(state, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  };
  process.on('exit', () => { try { child.kill(); } catch { /* already gone */ } });
  return { child, stop, log: () => log };
}

async function waitForReady(logFn) {
  for (let i = 0; i < 90; i += 1) {
    await new Promise((done) => setTimeout(done, 1000));
    try {
      const res = await fetch(`${origin}/health`);
      if (res.ok) return true;
    } catch { /* booting */ }
  }
  console.error('Worker did not start:\n' + logFn().slice(-1500));
  return false;
}

function parseCsp(header) {
  const directives = new Map();
  for (const rawPart of (header ?? '').split(';')) {
    const part = rawPart.trim();
    if (!part) continue;
    const [name, ...values] = part.split(/\s+/);
    directives.set(name.toLowerCase(), values.join(' '));
  }
  return directives;
}

function findBrowserExecutable(chromium) {
  const candidates = [
    process.env.PLAYWRIGHT_BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  try {
    const bundled = chromium.executablePath();
    if (bundled && existsSync(bundled)) return bundled;
  } catch { /* no bundled binary */ }
  return null;
}

async function runHttpChecks() {
  console.log('\n== HTTP, Security Headers & OAuth Metadata Checks ==');
  const htmlRoutes = [
    '/',
    '/?lang=en',
    '/?lang=ar',
    '/downloads',
    '/activate',
    '/activate?code=ABCD-EFGH',
    '/connect',
    '/devices',
    '/permissions',
    '/privacy',
    '/terms',
    '/support',
  ];

  for (const route of htmlRoutes) {
    const res = await fetch(`${origin}${route}`);
    const html = await res.text();
    const ct = res.headers.get('content-type') ?? '';
    const vary = (res.headers.get('vary') ?? '').toLowerCase();
    const nosniff = (res.headers.get('x-content-type-options') ?? '').toLowerCase();
    const csp = parseCsp(res.headers.get('content-security-policy') ?? '');
    const scriptSrc = csp.get('script-src') ?? '';
    const manifestSrc = csp.get('manifest-src') ?? '';
    const formAction = csp.get('form-action') ?? '';
    const ok = res.status === 200
      && ct.includes('text/html')
      && vary.includes('accept-language')
      && nosniff === 'nosniff'
      && manifestSrc.includes("'self'")
      && formAction.includes("'self'")
      && !scriptSrc.includes("'unsafe-inline'")
      && html.includes('<main id="main-content">');
    check(
      `HTML ${route} returns 200 with Vary, nosniff, and strict CSP`,
      ok,
      ok ? '' : `status=${res.status} vary=${vary} nosniff=${nosniff} script-src=${scriptSrc} manifest-src=${manifestSrc} form-action=${formAction}`,
    );
  }

  // Verify key content polish on /
  const homeEn = await (await fetch(`${origin}/?lang=en`)).text();
  check('Home EN includes Features section (#features)', homeEn.includes('id="features"'));
  check('Home EN includes hero a11y tabpanel wiring', homeEn.includes('aria-controls="demo-console-panel"') && homeEn.includes('id="demo-console-panel" role="tabpanel"'));
  check('Home EN clarifies nascw.net and agent.nascw.net relationship', homeEn.includes('https://nascw.net') && homeEn.includes('agent.nascw.net'));
  check('Home EN links to Documentation and Changelog', homeEn.includes('PUBLIC_INSTALLATION_GUIDE.md') && homeEn.includes('CHANGELOG.md'));

  // Verify /authorize page branding & icons
  const authRes = await fetch(`${origin}/authorize`);
  const authHtml = await authRes.text();
  check(
    '/authorize includes canonical favicon/icon links and 32x32 badge',
    authRes.status === 200
      && authHtml.includes('href="/favicon.ico"')
      && authHtml.includes('href="/icon.png"')
      && authHtml.includes('<img src="/icon.png" alt="NAS Agent Pro" width="32" height="32">'),
    `status=${authRes.status}`,
  );

  // Static assets
  const assetRoutes = [
    ['/favicon.ico', 'image/x-icon'],
    ['/favicon.png', 'image/png'],
    ['/icon.png', 'image/png'],
    ['/apple-touch-icon.png', 'image/png'],
    ['/icon.svg', 'image/svg+xml'],
    ['/og-image.png', 'image/png'],
    ['/assets/proof-en.jpg', 'image/jpeg'],
    ['/assets/proof-ar.jpg', 'image/jpeg'],
    ['/assets/gsap.min.js', 'application/javascript'],
    ['/assets/portal.js', 'application/javascript'],
    ['/site.webmanifest', 'application/manifest+json'],
  ];

  for (const [route, expectedCt] of assetRoutes) {
    const res = await fetch(`${origin}${route}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const ct = res.headers.get('content-type') ?? '';
    const nosniff = (res.headers.get('x-content-type-options') ?? '').toLowerCase();
    const ok = res.status === 200 && buf.byteLength > 0 && ct.includes(expectedCt) && nosniff === 'nosniff';
    check(`Asset ${route} returns 200, ${expectedCt}, nosniff`, ok, ok ? `${buf.byteLength} B` : `status=${res.status} ct=${ct} nosniff=${nosniff}`);
  }

  // Operational JSON & OAuth discovery endpoints
  const healthRes = await fetch(`${origin}/health`);
  const healthJson = await healthRes.json();
  check('GET /health returns 200 ok JSON', healthRes.status === 200 && healthJson.ok === true && healthJson.service === 'nas-agent-relay', JSON.stringify(healthJson));

  const updatesRes = await fetch(`${origin}/updates`);
  const updatesJson = await updatesRes.json();
  check('GET /updates returns 200 JSON manifest index', updatesRes.status === 200 && updatesJson.service === 'nas-agent-pro-updates', JSON.stringify(updatesJson.latestRelease));

  const asMetaRes = await fetch(`${origin}/.well-known/oauth-authorization-server`);
  const asMeta = await asMetaRes.json();
  check(
    'GET /.well-known/oauth-authorization-server returns 200 with issuer and endpoints',
    asMetaRes.status === 200 && asMeta.issuer === origin && asMeta.authorization_endpoint === `${origin}/authorize` && asMeta.token_endpoint === `${origin}/token`,
    JSON.stringify({ status: asMetaRes.status, issuer: asMeta.issuer }),
  );

  const prmRes = await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`);
  const prm = await prmRes.json().catch(() => ({}));
  check(
    'GET /.well-known/oauth-protected-resource/mcp returns 200 with resource_name and scopes_supported',
    prmRes.status === 200
      && prm.resource === `${origin}/mcp`
      && prm.resource_name === 'NAS Agent Pro (2NAS)'
      && Array.isArray(prm.scopes_supported)
      && prm.scopes_supported.includes('mcp:use'),
    JSON.stringify({ status: prmRes.status, resource_name: prm.resource_name, scopes_supported: prm.scopes_supported }),
  );

  // Negative security checks
  const regRes = await fetch(`${origin}/device/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deviceId: 'a'.repeat(32), tokenSha256: 'b'.repeat(64), enroll: 'guess' }),
  });
  check('POST /device/register returns 403 when legacy enrollment key is unset', regRes.status === 403, `status=${regRes.status}`);

  const badChannelRes = await fetch(`${origin}/updates/channel-invalid/update-stable.json`);
  check('GET /updates/channel-invalid/... returns 400', badChannelRes.status === 400, `status=${badChannelRes.status}`);

  const badFileRes = await fetch(`${origin}/updates/channel-stable/evil.sh`);
  check('GET /updates/channel-stable/evil.sh returns 400', badFileRes.status === 400, `status=${badFileRes.status}`);
}

async function runBrowserChecks() {
  console.log('\n== Playwright Browser QA Checks ==');
  let chromium;
  try {
    ({ chromium } = await import('playwright-core'));
  } catch (err) {
    console.log(`SKIP  playwright-core not available (${err instanceof Error ? err.message : String(err)})`);
    return;
  }

  const executablePath = findBrowserExecutable(chromium);
  if (!executablePath) {
    console.log('SKIP  no local Edge/Chrome/Chromium binary found on this runner');
    return;
  }
  console.log(`Using browser: ${executablePath}`);

  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    // 1. Crawl all portal routes in EN and AR: 0 console errors, 0 page errors, 0 CSP violations, 0 broken images
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const attachErrorCollectors = (p) => {
      const errors = [];
      const cspViolations = [];
      p.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      p.on('console', (msg) => {
        if (msg.type() === 'error') {
          const text = msg.text();
          // Ignore optional Google Fonts offline errors if a runner has no external internet
          if (text.includes('fonts.googleapis.com') || text.includes('fonts.gstatic.com')) return;
          errors.push(`console.error: ${text}`);
        }
      });
      return {
        errors,
        cspViolations,
        async armCsp() {
          await p.addInitScript(() => {
            globalThis.__cspViolations = [];
            document.addEventListener('securitypolicyviolation', (ev) => {
              globalThis.__cspViolations.push(`${ev.violatedDirective}: ${ev.blockedURI || ev.disposition}`);
            });
          });
        },
        async readCsp() {
          const list = await p.evaluate(() => globalThis.__cspViolations || []);
          cspViolations.push(...list);
          return list;
        },
      };
    };

    const collector = attachErrorCollectors(page);
    await collector.armCsp();

    const crawlPaths = ['/', '/downloads', '/activate', '/connect', '/devices', '/permissions', '/privacy', '/terms', '/support'];
    let totalBrokenImages = 0;
    const brokenDetails = [];
    for (const lang of ['en', 'ar']) {
      for (const path of crawlPaths) {
        await page.goto(`${origin}${path}?lang=${lang}`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(120);
        await collector.readCsp();
        const broken = await page.evaluate(() =>
          Array.from(document.images)
            .filter((img) => !img.complete || img.naturalWidth === 0)
            .map((img) => img.getAttribute('src')),
        );
        if (broken.length > 0) {
          totalBrokenImages += broken.length;
          brokenDetails.push(`${path}?lang=${lang}: ${broken.join(',')}`);
        }
      }
    }
    check('All portal routes (EN + AR) have 0 console/page errors', collector.errors.length === 0, collector.errors.join(' | '));
    check('All portal routes (EN + AR) have 0 CSP violations', collector.cspViolations.length === 0, collector.cspViolations.join(' | '));
    check('All portal routes (EN + AR) have 0 broken images', totalBrokenImages === 0, brokenDetails.join(' | '));

    // 2. Zero horizontal overflow across 360/390/768/1024/1440 x EN/AR
    const widths = [360, 390, 768, 1024, 1440];
    const overflowIssues = [];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 860 });
      for (const lang of ['en', 'ar']) {
        await page.goto(`${origin}/?lang=${lang}`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(80);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        if (overflow > 0) overflowIssues.push(`${width}px/${lang}: +${overflow}px`);
      }
    }
    check('0px horizontal overflow at 360/390/768/1024/1440 x EN/AR', overflowIssues.length === 0, overflowIssues.join(', '));

    // 3. Hero interactive demo with ZERO backend calls + keyboard tabs + copy button
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${origin}/?lang=en`, { waitUntil: 'networkidle' });
    const originRequestsAfterLoad = [];
    const onRequest = (req) => {
      if (req.url().startsWith(origin)) originRequestsAfterLoad.push(`${req.method()} ${req.url()}`);
    };
    page.on('request', onRequest);

    await page.click('[data-client="claude"]');
    const clientPrompt = await page.textContent('#demo-prompt-client');
    await page.click('[data-scenario="1"]');
    const sc1LabelledBy = await page.getAttribute('#demo-console-panel', 'aria-labelledby');
    await page.click('[data-scenario="3"]');
    const approvalVisible = await page.isVisible('#demo-approval-box');
    await page.click('#demo-approve-btn');
    const approvedMsg = await page.textContent('#demo-approval-result');
    await page.click('#demo-deny-btn');
    const deniedMsg = await page.textContent('#demo-approval-result');
    await page.click('#demo-timeout-btn');
    const timeoutMsg = await page.textContent('#demo-approval-result');

    page.off('request', onRequest);
    check(
      'Hero demo client/scenario/approval interactions work interactively',
      clientPrompt?.includes('Claude')
        && sc1LabelledBy === 'demo-tab-1'
        && approvalVisible
        && /Approved/i.test(approvedMsg ?? '')
        && /Denied/i.test(deniedMsg ?? '')
        && /Timed out/i.test(timeoutMsg ?? ''),
      `client=${clientPrompt} sc1=${sc1LabelledBy}`,
    );
    check('Hero demo triggers 0 backend/origin network requests', originRequestsAfterLoad.length === 0, originRequestsAfterLoad.join(', '));

    // 4. Keyboard tab navigation (scenario tabs + integrations tabs)
    await page.focus('#demo-tab-0');
    await page.keyboard.press('ArrowRight');
    const activeScenarioAfterKey = await page.evaluate(() => document.activeElement?.id);
    const sc1Selected = await page.getAttribute('#demo-tab-1', 'aria-selected');
    await page.focus('#tab-c-chatgpt');
    await page.keyboard.press('ArrowRight');
    const activeIntegrationTab = await page.evaluate(() => document.activeElement?.id);
    const claudePanelHidden = await page.evaluate(() => document.getElementById('c-claude')?.hidden);
    check(
      'Keyboard ArrowRight navigation works on hero scenario tabs and integrations tabs',
      activeScenarioAfterKey === 'demo-tab-1' && sc1Selected === 'true' && activeIntegrationTab === 'tab-c-claude' && claudePanelHidden === false,
      `hero=${activeScenarioAfterKey} int=${activeIntegrationTab}`,
    );

    // 5. Copy button feedback
    const copyBtn = page.locator('#c-claude [data-copy]').first();
    await copyBtn.click();
    const copiedLabel = await copyBtn.textContent();
    check('Copy button updates label to copied confirmation', copiedLabel === 'Copied!', `label=${copiedLabel}`);

    // 6. EN <-> AR toggle and persistence across navigation
    await page.click('.lang-btn');
    await page.waitForLoadState('domcontentloaded');
    const arLang = await page.getAttribute('html', 'lang');
    const arDir = await page.getAttribute('html', 'dir');
    await page.locator('.nav-links a[href^="/downloads"]').click();
    await page.waitForLoadState('domcontentloaded');
    const persistLang = await page.getAttribute('html', 'lang');
    const persistDir = await page.getAttribute('html', 'dir');
    check(
      'EN <-> AR switch sets RTL and persists across navigation',
      arLang === 'ar' && arDir === 'rtl' && persistLang === 'ar' && persistDir === 'rtl',
      `home=${arLang}/${arDir} downloads=${persistLang}/${persistDir}`,
    );

    // 7. Mobile drawer + Escape key
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/?lang=en`, { waitUntil: 'domcontentloaded' });
    await page.click('#mobile-menu-btn');
    const drawerOpened = await page.evaluate(() =>
      document.getElementById('mobile-drawer')?.classList.contains('open')
      && document.getElementById('mobile-menu-btn')?.getAttribute('aria-expanded') === 'true',
    );
    await page.keyboard.press('Escape');
    const drawerClosed = await page.evaluate(() =>
      !document.getElementById('mobile-drawer')?.classList.contains('open')
      && document.getElementById('mobile-menu-btn')?.getAttribute('aria-expanded') === 'false'
      && document.activeElement?.id === 'mobile-menu-btn',
    );
    check('Mobile menu drawer opens and closes cleanly on Escape with focus return', drawerOpened && drawerClosed);

    // 8. /devices live status lookup works without inline script (strict CSP)
    await page.goto(`${origin}/devices?lang=en`, { waitUntil: 'domcontentloaded' });
    await page.fill('#dev-id', 'a'.repeat(32));
    await page.click('#dev-form button[type="submit"]');
    await page.waitForFunction(() => {
      const el = document.getElementById('dev-out');
      return el && el.textContent && el.textContent !== '...';
    }, { timeout: 5000 });
    const devOut = await page.textContent('#dev-out');
    const devCsp = await collector.readCsp();
    check('/devices lookup form works under strict CSP without inline scripts', /offline/i.test(devOut ?? '') && devCsp.length === 0, `${devOut}`);

    await ctx.close();

    // 9. prefers-reduced-motion: reduce
    const rmCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    const rmPage = await rmCtx.newPage();
    const rmCollector = attachErrorCollectors(rmPage);
    await rmCollector.armCsp();
    await rmPage.goto(`${origin}/?lang=en`, { waitUntil: 'domcontentloaded' });
    await rmPage.waitForTimeout(150);
    const allVisible = await rmPage.evaluate(() =>
      Array.from(document.querySelectorAll('.hero-anim')).every((el) => Number(getComputedStyle(el).opacity) >= 0.99),
    );
    await rmPage.click('[data-scenario="2"]');
    const rmTraceCount = await rmPage.locator('#demo-traces .trace-row').count();
    await rmCollector.readCsp();
    check(
      'prefers-reduced-motion: reduce keeps hero visible, interactive, and error-free',
      allVisible && rmTraceCount > 0 && rmCollector.errors.length === 0 && rmCollector.cspViolations.length === 0,
      `visible=${allVisible} traces=${rmTraceCount} errs=${rmCollector.errors.length}`,
    );
    await rmCtx.close();
  } finally {
    await browser.close();
  }
}

const w = startWorker();
try {
  const ready = await waitForReady(w.log);
  if (!ready) process.exit(2);
  await runHttpChecks();
  await runBrowserChecks();
} finally {
  await w.stop();
}

const failed = results.filter((p) => !p).length;
console.log(`\nPORTAL QA ${failed === 0 ? 'PASS' : 'FAIL'} (pass=${results.length - failed} fail=${failed})`);
process.exit(failed === 0 ? 0 : 1);
