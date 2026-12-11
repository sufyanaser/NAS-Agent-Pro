// Official NAS Agent Pro (2NAS) web portal, activation hub, downloads, and centralized signed update service.
// Served on https://agent.nascw.net (Cloudflare Workers Custom Domain) by the production relay Worker.

export interface PortalEnv {
  GITHUB_REPO?: string;
}

const DEFAULT_REPO = 'sufyanaser/NAS-Agent-Pro';
const SAFE_CHANNEL = /^(stable|beta|developer)$/;
const SAFE_UPDATE_FILE = /^(?:update-(?:stable|beta|developer)\.json(?:\.sig)?|SHA256SUMS\.txt|NAS-Agent-Pro-Setup-\d{1,5}\.\d{1,5}\.\d{1,5}(?:-win-x64)?\.exe|NAS-Agent-Pro-\d{1,5}\.\d{1,5}\.\d{1,5}-mac-(?:arm64|x64)\.dmg)$/;

// Official NASai icon (67x67 PNG from unmodified brand assets, preserved from relay favicon work).
export const ICON_PNG_B64 = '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';
export const ICON_PNG = Uint8Array.from(atob(ICON_PNG_B64), (c) => c.charCodeAt(0));

// Unmodified official NASai mono mark SVG (H:\Projects\NASai\assets\brand\nasai-mark-mono.svg).
export const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><circle cx="32" cy="8" r="5" fill="currentColor"/><path fill="currentColor" fill-rule="evenodd" d="M32 15C18.2 15 9 25.7 9 40.1c0 11.7 5.3 17.4 12.9 17.4 4.7 0 7.3-3 10.1-3s5.4 3 10.1 3C49.7 57.5 55 51.8 55 40.1 55 25.7 45.8 15 32 15Zm-8.5 20.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm17 0a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-14 4.2a1.75 1.75 0 0 0-2.8 2.1c1.9 2.6 4.7 4 8.3 4s6.4-1.4 8.3-4a1.75 1.75 0 0 0-2.8-2.1c-1.2 1.6-2.9 2.6-5.5 2.6s-4.3-1-5.5-2.6Z" clip-rule="evenodd"/></svg>`;

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

interface ReleaseAsset { name: string; size: number; browser_download_url: string }
interface GithubRelease { tag_name: string; name: string; published_at: string; body: string; html_url: string; assets: ReleaseAsset[] }

async function fetchLatestRelease(repo: string): Promise<GithubRelease | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'user-agent': 'NAS-Agent-Pro-Portal/0.4.1', accept: 'application/vnd.github+json' },
      cf: { cacheTtl: 120, cacheEverything: true },
    } as RequestInit);
    if (!res.ok) return null;
    return (await res.json()) as GithubRelease;
  } catch {
    return null;
  }
}

const fmtBytes = (bytes: number): string => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

type Lang = 'ar' | 'en';
const langOf = (url: URL, request: Request): Lang => {
  const q = url.searchParams.get('lang');
  if (q === 'en' || q === 'ar') return q;
  const al = (request.headers.get('accept-language') ?? '').toLowerCase();
  return al.startsWith('ar') ? 'ar' : 'en';
};

function layout(opts: { lang: Lang; title: string; path: string; origin: string; body: string; script?: string }): Response {
  const { lang, title, path, origin, body, script = '' } = opts;
  const ar = lang === 'ar';
  const dir = ar ? 'rtl' : 'ltr';
  const otherLang = ar ? 'en' : 'ar';
  const otherLabel = ar ? 'English' : 'العربية';
  const nav = [
    ['/', ar ? 'الرئيسية' : 'Overview'],
    ['/downloads', ar ? 'التحميل' : 'Downloads'],
    ['/activate', ar ? 'التفعيل' : 'Activate'],
    ['/connect', ar ? 'الربط' : 'Connect'],
    ['/devices', ar ? 'الأجهزة' : 'Devices'],
    ['/permissions', ar ? 'الصلاحيات' : 'Permissions'],
    ['/support', ar ? 'الدعم' : 'Support'],
  ].map(([href, label]) => `<a href="${href}?lang=${lang}"${path === href ? ' aria-current="page"' : ''}>${label}</a>`).join('');

  const html = `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — NAS Agent Pro (2NAS)</title>
<link rel="icon" type="image/png" href="/favicon.png">
<meta name="description" content="NAS Agent Pro (2NAS) by NAS CodeWorks — local execution platform for ChatGPT and Claude via OAuth 2.1 and MCP.">
<style>
:root{color-scheme:dark;--bg:#0b1118;--panel:#121b26;--panel2:#0e1620;--line:#243244;--text:#e8eef5;--muted:#9fb0c3;--accent:#38bdf8;--ok:#22c55e;--warn:#f59e0b}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.65 system-ui,"Segoe UI",Tahoma,sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:1040px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid var(--line);background:rgba(11,17,24,.92);position:sticky;top:0;backdrop-filter:blur(10px);z-index:10}
.bar{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:10px;color:var(--text);font-weight:700;font-size:1.05rem}
.brand svg{width:28px;height:28px;color:var(--accent)}
.badge{font-size:.75rem;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--muted);font-weight:600}
nav{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:.92rem}
nav a{color:var(--muted);padding:4px 6px;border-radius:6px}
nav a[aria-current="page"],nav a:hover{color:var(--text);background:var(--panel);text-decoration:none}
.lang{border:1px solid var(--line);padding:4px 10px;border-radius:8px;color:var(--text)!important}
main{padding:36px 0 64px}
.hero{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:32px;margin-bottom:24px;animation:fadeUp .35s ease}
@keyframes fadeUp{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
h1{margin:0 0 12px;font-size:1.9rem;line-height:1.25}h2{margin:0 0 10px;font-size:1.22rem}h3{margin:0 0 8px;font-size:1.02rem}
p{margin:0 0 12px;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:16px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:20px}
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--accent);color:#06121c;font-weight:700;padding:10px 18px;border-radius:10px;border:0;cursor:pointer;font-size:.94rem}
.btn:hover{filter:brightness(1.08);text-decoration:none}
.btn.sec{background:var(--panel2);color:var(--text);border:1px solid var(--line)}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:14px}
code,.mono{direction:ltr;unicode-bidi:isolate;font-family:ui-monospace,Consolas,monospace;font-size:.88rem}
pre{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:12px 14px;overflow-x:auto;direction:ltr;text-align:left;color:var(--text)}
.kv{display:grid;grid-template-columns:minmax(140px,220px) 1fr;gap:8px 16px;margin:12px 0}
.kv dt{color:var(--muted)}.kv dd{margin:0;color:var(--text)}
.ok{color:var(--ok)}.warn{color:var(--warn)}
.steps{counter-reset:s;list-style:none;padding:0;margin:14px 0;display:grid;gap:10px}
.steps li{background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:flex;gap:12px;align-items:flex-start}
.steps li::before{counter-increment:s;content:counter(s);flex:none;width:24px;height:24px;border-radius:50%;background:var(--panel);border:1px solid var(--line);display:grid;place-items:center;font-weight:700;font-size:.82rem;color:var(--accent)}
input{background:var(--panel2);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:10px 12px;font-size:.95rem;min-width:220px}
footer{border-top:1px solid var(--line);padding:24px 0;color:var(--muted);font-size:.86rem}
footer .fbar{display:flex;justify-content:space-between;gap:14px;flex-wrap:wrap}
footer .flinks{display:flex;gap:16px;flex-wrap:wrap}
</style></head><body>
<header><div class="wrap bar">
  <a class="brand" href="/?lang=${lang}">${MARK_SVG}<span>NAS Agent Pro</span><span class="badge">2NAS</span></a>
  <nav>${nav}<a class="lang" href="${path}?lang=${otherLang}">${otherLabel}</a></nav>
</div></header>
<main><div class="wrap">${body}</div></main>
<footer><div class="wrap fbar">
  <span>© ${new Date().getUTCFullYear()} NAS CodeWorks — NAS Agent Pro (2NAS) · <span class="mono">${esc(origin)}</span></span>
  <div class="flinks">
    <a href="/downloads?lang=${lang}">${ar ? 'التحميل' : 'Downloads'}</a>
    <a href="/privacy?lang=${lang}">${ar ? 'الخصوصية' : 'Privacy'}</a>
    <a href="/terms?lang=${lang}">${ar ? 'الشروط' : 'Terms'}</a>
    <a href="/support?lang=${lang}">${ar ? 'الدعم' : 'Support'}</a>
    <a href="https://github.com/sufyanaser/NAS-Agent-Pro" rel="noopener">GitHub</a>
  </div>
</div></footer>${script}</body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

export async function handlePortal(request: Request, env: PortalEnv, origin: string): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;

  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  // ---- Brand icons & favicons ----
  if (path === '/favicon.ico' || path === '/favicon.png' || path === '/icon.png') {
    return new Response(ICON_PNG, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } });
  }
  if (path === '/icon.svg') {
    return new Response(MARK_SVG, { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
  }

  // ---- Centralized Signed Update Service: https://agent.nascw.net/updates ----
  if (path === '/updates' || path === '/updates/') {
    const latest = await fetchLatestRelease(repo);
    return new Response(JSON.stringify({
      service: 'nas-agent-pro-updates',
      origin,
      repository: `https://github.com/${repo}`,
      channels: {
        stable: `${origin}/updates/channel-stable/update-stable.json`,
        beta: `${origin}/updates/channel-beta/update-beta.json`,
        developer: `${origin}/updates/channel-developer/update-developer.json`,
      },
      latestRelease: latest ? { version: latest.tag_name.replace(/^v/, ''), tag: latest.tag_name, publishedAt: latest.published_at, url: latest.html_url } : null,
    }, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  }

  const updateMatch = /^\/updates\/channel-([a-z]+)\/([^/]+)$/.exec(path);
  if (updateMatch) {
    const channel = updateMatch[1]!;
    const file = updateMatch[2]!;
    if (!SAFE_CHANNEL.test(channel) || !SAFE_UPDATE_FILE.test(file)) {
      return new Response(JSON.stringify({ error: 'invalid update channel or file name' }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    const ghAssetUrl = `https://github.com/${repo}/releases/download/channel-${channel}/${encodeURIComponent(file)}`;
    // Large binary installers redirect directly to GitHub's release CDN; small signed manifests are proxied byte-for-byte.
    if (file.endsWith('.exe') || file.endsWith('.dmg')) {
      return new Response(null, { status: 302, headers: { location: ghAssetUrl, 'cache-control': 'public, max-age=60' } });
    }
    const upstream = await fetch(ghAssetUrl, { redirect: 'follow', headers: { 'user-agent': 'NAS-Agent-Pro-Updates/0.4.1' } });
    if (upstream.status === 404) {
      return new Response(JSON.stringify({ error: `No release artifact ${file} on channel ${channel}` }), { status: 404, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (!upstream.ok) {
      return new Response(JSON.stringify({ error: `Upstream release host answered ${upstream.status}` }), { status: 502, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    const contentType = file.endsWith('.json') ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
    return new Response(await upstream.arrayBuffer(), { status: 200, headers: { 'content-type': contentType, 'cache-control': 'public, max-age=60' } });
  }

  const lang = langOf(url, request);
  const ar = lang === 'ar';

  if (path === '/') {
    const latest = await fetchLatestRelease(repo);
    const ver = latest?.tag_name ?? 'v0.4.1';
    const body = ar ? `
<section class="hero">
  <h1>NAS Agent Pro <span class="badge">2NAS · ${esc(ver)}</span></h1>
  <p>منصة تنفيذ محلية آمنة ومستقلة من <strong>NAS CodeWorks</strong> لربط محادثات ChatGPT وClaude مباشرة بحاسوبك عبر بروتوكول MCP وOAuth 2.1 مع هوية مستقلة لكل جهاز.</p>
  <div class="row">
    <a class="btn" href="/downloads?lang=ar">تحميل الإصدار المستقر (${esc(ver)})</a>
    <a class="btn sec" href="/connect?lang=ar">ربط ChatGPT وClaude</a>
    <a class="btn sec" href="/activate?lang=ar">تفعيل جهاز</a>
  </div>
</section>
<div class="grid">
  <div class="card"><h2>تطبيق مستقل بالكامل</h2><p>لا يتطلب تثبيت Node.js أو Git مسبقاً. يتضمن بيئة التشغيل الكاملة لنظامي Windows وmacOS مع تحديثات موقّعة تلقائياً.</p></div>
  <div class="card"><h2>هوية جهاز مستقلة</h2><p>ينشئ كل جهاز زوج مفاتيح Ed25519 محلياً محمياً عبر Windows DPAPI أو macOS Keychain، ولا يغادر المفتاح الخاص جهازك أبداً.</p></div>
  <div class="card"><h2>مركز صلاحيات موحّد</h2><p>تحكم كامل بالملفات، Git، الجلسات، المتصفح، والتطبيقات مع رفض تلقائي للعمليات الحساسة عند انتهاء المهلة وزر إيقاف طوارئ فوري.</p></div>
</div>` : `
<section class="hero">
  <h1>NAS Agent Pro <span class="badge">2NAS · ${esc(ver)}</span></h1>
  <p>A standalone, local-first execution platform by <strong>NAS CodeWorks</strong> connecting ChatGPT and Claude directly to your Windows or macOS computer through MCP and OAuth 2.1 with independent per-device identity.</p>
  <div class="row">
    <a class="btn" href="/downloads?lang=en">Download Stable (${esc(ver)})</a>
    <a class="btn sec" href="/connect?lang=en">Connect ChatGPT &amp; Claude</a>
    <a class="btn sec" href="/activate?lang=en">Activate Device</a>
  </div>
</section>
<div class="grid">
  <div class="card"><h2>Standalone App</h2><p>No pre-installed Node.js or developer tools required. Bundles its own runtime for Windows and macOS with signed updates via <code>${esc(origin)}/updates</code>.</p></div>
  <div class="card"><h2>Independent Device Identity</h2><p>Each device generates its own Ed25519 key pair protected by Windows DPAPI or macOS Keychain. Private keys never leave your machine.</p></div>
  <div class="card"><h2>Unified Permissions</h2><p>Granular control over projects, files, Git, sessions, browser, and desktop apps — deny-on-timeout for sensitive actions and an instant emergency stop.</p></div>
</div>`;
    return layout({ lang, title: 'NAS Agent Pro', path, origin, body });
  }

  if (path === '/downloads') {
    const latest = await fetchLatestRelease(repo);
    const assets = latest?.assets ?? [];
    const pick = (re: RegExp) => assets.find((a) => re.test(a.name));
    const win = pick(/Setup-.*win-x64\.exe$/i) ?? pick(/Setup-.*\.exe$/i);
    const macArm = pick(/mac-arm64\.dmg$/i);
    const macX64 = pick(/mac-x64\.dmg$/i);
    const sums = pick(/SHA256SUMS\.txt$/i);
    const releaseUrl = latest?.html_url ?? `https://github.com/${repo}/releases/latest`;
    const ver = latest?.tag_name ?? 'latest';
    const card = (name: string, desc: string, asset?: ReleaseAsset) => `
<div class="card">
  <h2>${esc(name)}</h2>
  <p>${esc(desc)}</p>
  ${asset
    ? `<p class="mono">${esc(asset.name)} · ${fmtBytes(asset.size)}</p><div class="row"><a class="btn" href="${esc(asset.browser_download_url)}">${ar ? 'تحميل مباشر' : 'Download'}</a></div>`
    : `<p class="warn">${ar ? 'يتم البناء عبر GitHub Actions — راجع صفحة الإصدار على GitHub.' : 'Building via GitHub Actions — check the GitHub release page.'}</p><div class="row"><a class="btn sec" href="${esc(releaseUrl)}">GitHub Releases</a></div>`}
</div>`;
    const body = `
<section class="hero">
  <h1>${ar ? 'التحميلات الرسمية' : 'Official Downloads'} <span class="badge">${esc(ver)}</span></h1>
  <p>${ar ? 'الإصدار المستقر الموقّع من NAS CodeWorks. التحديثات اللاحقة تصل تلقائياً عبر قناة Stable.' : 'Official Stable release by NAS CodeWorks. Installed copies check signed updates via the Stable channel.'}</p>
  <div class="row">
    <a class="btn sec" href="${esc(releaseUrl)}">${ar ? 'ملاحظات الإصدار على GitHub' : 'View Release on GitHub'}</a>
    ${sums ? `<a class="btn sec" href="${esc(sums.browser_download_url)}">SHA256SUMS.txt</a>` : ''}
    <a class="btn sec" href="/updates">${ar ? 'خدمة التحديث (JSON)' : 'Update Service (JSON)'}</a>
  </div>
</section>
<div class="grid">
  ${card('Windows 11 / 10 (x64)', ar ? 'مثبّت أصلي موقّع رقمياً مع بيئة Node.js وواجهة سطح المكتب.' : 'Native signed Windows installer bundling Node.js runtime and desktop app.', win)}
  ${card('macOS Apple Silicon (ARM64)', ar ? 'حزمة DMG أصلية لأجهزة Mac بمعالجات M1/M2/M3/M4.' : 'Native DMG package for Apple Silicon Macs (M1/M2/M3/M4).', macArm)}
  ${card('macOS Intel (x64)', ar ? 'حزمة DMG أصلية لأجهزة Mac بمعالجات Intel.' : 'Native DMG package for Intel-based Macs.', macX64)}
</div>`;
    return layout({ lang, title: ar ? 'التحميلات' : 'Downloads', path, origin, body });
  }

  if (path === '/activate') {
    const code = (url.searchParams.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 9);
    const body = ar ? `
<section class="hero">
  <h1>تفعيل وربط الجهاز</h1>
  <p>يتم الربط بتأكيد ثنائي بين متصفحك وتطبيق NAS Agent Pro على جهازك — لا تُرسل أي كلمات مرور ولا يُخزَّن أي مفتاح مشترك.</p>
  ${code ? `<p>رمز التفعيل الحالي:</p><pre style="font-size:1.5rem;text-align:center;letter-spacing:.14em">${esc(code)}</pre>` : ''}
</section>
<ol class="steps">
  <li><div><strong>افتح تطبيق NAS Agent Pro (2NAS)</strong><p>انتقل إلى شاشة «الربط» (Connect) وتأكد أن حالة المحرك «يعمل» وأن هوية الجهاز مُولَّدة محلياً.</p></div></li>
  <li><div><strong>فعّل الربط السحابي (Link this PC)</strong><p>أكّد مربع الحوار الأصلي في النظام لتسجيل المفتاح العام لجهازك على <span class="mono">${esc(origin)}</span>.</p></div></li>
  <li><div><strong>أضف رابط MCP في ChatGPT أو Claude</strong><p>استخدم العنوان الرسمي <code>${esc(origin)}/mcp</code> وسجّل الدخول عبر OAuth 2.1.</p></div></li>
  <li><div><strong>أدخل رمز التأكيد المؤقت داخل التطبيق</strong><p>ستظهر صفحة التفويض رمزاً من 8 أحرف صالحاً لمرة واحدة لمدة 10 دقائق؛ أدخله في التطبيق واضغط «موافقة» ليكتمل الربط تلقائياً.</p></div></li>
</ol>
<div class="row"><a class="btn" href="/connect?lang=ar">خطوات ربط ChatGPT وClaude</a><a class="btn sec" href="/devices?lang=ar">فحص حالة جهاز</a></div>` : `
<section class="hero">
  <h1>Device Activation</h1>
  <p>Pairing is verified between your browser OAuth session and the NAS Agent Pro app running on your machine. No passwords are collected and no shared secret is shipped.</p>
  ${code ? `<p>Current pairing code:</p><pre style="font-size:1.5rem;text-align:center;letter-spacing:.14em">${esc(code)}</pre>` : ''}
</section>
<ol class="steps">
  <li><div><strong>Launch NAS Agent Pro (2NAS)</strong><p>Open the Connect screen and confirm the local engine is running with its automatically created device identity.</p></div></li>
  <li><div><strong>Enable Link this PC</strong><p>Confirm the native consent dialog to register this device's Ed25519 public key with <span class="mono">${esc(origin)}</span>.</p></div></li>
  <li><div><strong>Add the MCP endpoint in ChatGPT or Claude</strong><p>Use <code>${esc(origin)}/mcp</code> and authorize via OAuth 2.1 + PKCE.</p></div></li>
  <li><div><strong>Approve the one-time pairing code</strong><p>The authorization screen shows an 8-character single-use code valid for 10 minutes. Enter it in the desktop app to finish linking automatically.</p></div></li>
</ol>
<div class="row"><a class="btn" href="/connect?lang=en">ChatGPT &amp; Claude Setup</a><a class="btn sec" href="/devices?lang=en">Check Device Status</a></div>`;
    return layout({ lang, title: ar ? 'تفعيل الجهاز' : 'Activate Device', path, origin, body });
  }

  if (path === '/connect') {
    const mcpUrl = `${origin}/mcp`;
    const body = ar ? `
<section class="hero">
  <h1>ربط ChatGPT وClaude</h1>
  <p>استخدم نقطة MCP الرسمية أدناه مع مصادقة OAuth 2.1 + PKCE.</p>
  <pre id="mcp-url">${esc(mcpUrl)}</pre>
  <div class="row"><button class="btn" type="button" id="copy-mcp">نسخ رابط MCP</button><a class="btn sec" href="/activate?lang=ar">دليل التفعيل</a></div>
</section>
<div class="grid">
  <div class="card"><h2>ChatGPT (MCP Connector)</h2><p>من إعدادات ChatGPT → Apps / Connectors → أضف خادم MCP جديد بعنوان <code>${esc(mcpUrl)}</code> واختر مصادقة OAuth ثم أكمل رمز التأكيد داخل تطبيق NAS Agent Pro.</p></div>
  <div class="card"><h2>Claude &amp; Claude Desktop</h2><p>من Settings → Connectors في claude.ai أو Claude Desktop أضف Remote MCP Connector بعنوان <code>${esc(mcpUrl)}</code> وأكمل الموافقة عبر OAuth 2.1.</p></div>
  <div class="card"><h2>Claude Code</h2><p>أضف الخادم البعيد عبر الأمر:</p><pre>claude mcp add --transport http nas-agent-pro ${esc(mcpUrl)}</pre></div>
</div>` : `
<section class="hero">
  <h1>Connect ChatGPT &amp; Claude</h1>
  <p>Use the official MCP endpoint below with OAuth 2.1 + PKCE authorization.</p>
  <pre id="mcp-url">${esc(mcpUrl)}</pre>
  <div class="row"><button class="btn" type="button" id="copy-mcp">Copy MCP URL</button><a class="btn sec" href="/activate?lang=en">Activation Guide</a></div>
</section>
<div class="grid">
  <div class="card"><h2>ChatGPT (MCP Connector)</h2><p>In ChatGPT Settings → Apps / Connectors, add a custom MCP server with URL <code>${esc(mcpUrl)}</code> using OAuth, then approve the 8-character code inside NAS Agent Pro.</p></div>
  <div class="card"><h2>Claude &amp; Claude Desktop</h2><p>In claude.ai or Claude Desktop Settings → Connectors, add a Remote MCP Connector pointing to <code>${esc(mcpUrl)}</code> and finish OAuth 2.1 pairing.</p></div>
  <div class="card"><h2>Claude Code</h2><p>Register the remote MCP server directly:</p><pre>claude mcp add --transport http nas-agent-pro ${esc(mcpUrl)}</pre></div>
</div>`;
    const script = `<script>document.getElementById('copy-mcp').onclick=function(){navigator.clipboard&&navigator.clipboard.writeText(${JSON.stringify(mcpUrl)});this.textContent=${JSON.stringify(ar ? 'تم النسخ' : 'Copied')};};</script>`;
    return layout({ lang, title: ar ? 'ربط الخدمات' : 'Connect', path, origin, body, script });
  }

  if (path === '/devices') {
    const body = ar ? `
<section class="hero">
  <h1>إدارة الأجهزة</h1>
  <p>يُدار كل جهاز محلياً من تطبيق NAS Agent Pro على نفس الجهاز (تدوير المفتاح، إلغاء التفويض، إلغاء التسجيل). يمكنك فحص حالة نفق جهاز معيّن باستخدام معرّفه الكامل (32 خانة ست عشرية):</p>
  <form id="dev-form" class="row"><input id="dev-id" class="mono" dir="ltr" maxlength="32" placeholder="32-char device id" pattern="[a-fA-F0-9]{32}" required><button class="btn" type="submit">فحص الاتصال</button></form>
  <p id="dev-out" role="status" aria-live="polite" style="margin-top:12px"></p>
</section>
<div class="card"><h2>عزل الأجهزة</h2><p>لا يعرض هذا الموقع قائمة بأجهزة المستخدمين الآخرين. لكل جهاز نفق Durable Object مستقل، ولا يمكن لأي تفويض OAuth الوصول إلى جهاز آخر.</p></div>` : `
<section class="hero">
  <h1>Device Management</h1>
  <p>Each device is managed locally from the NAS Agent Pro app (key rotation, grant revocation, unregistration). You can check the live tunnel status of a specific device using its full 32-character hex Device ID:</p>
  <form id="dev-form" class="row"><input id="dev-id" class="mono" dir="ltr" maxlength="32" placeholder="32-char device id" pattern="[a-fA-F0-9]{32}" required><button class="btn" type="submit">Check Status</button></form>
  <p id="dev-out" role="status" aria-live="polite" style="margin-top:12px"></p>
</section>
<div class="card"><h2>Tenant &amp; Device Isolation</h2><p>This portal never enumerates other users' devices. Every device runs in an isolated Durable Object tunnel and OAuth grants are strictly bound to the approving device.</p></div>`;
    const script = `<script>document.getElementById('dev-form').onsubmit=function(e){e.preventDefault();var id=document.getElementById('dev-id').value.trim().toLowerCase();var out=document.getElementById('dev-out');out.textContent='...';fetch('/health?d='+encodeURIComponent(id)).then(function(r){return r.json()}).then(function(d){out.textContent=d.deviceConnected?${JSON.stringify(ar ? 'الجهاز متصل بالـ Relay الآن.' : 'Device is currently connected to the relay.')}:${JSON.stringify(ar ? 'الجهاز غير متصل حالياً.' : 'Device is currently offline.')};out.className=d.deviceConnected?'ok':'warn';}).catch(function(){out.textContent=${JSON.stringify(ar ? 'تعذّر فحص الحالة.' : 'Status check failed.')};});};</script>`;
    return layout({ lang, title: ar ? 'الأجهزة' : 'Devices', path, origin, body, script });
  }

  if (path === '/permissions') {
    const scopes = ar
      ? [['الوصول للمشاريع', 'تحديد المجلدات المصرح بها فقط؛ خارجها مرفوض تلقائياً.'], ['قراءة وكتابة الملفات', 'تعديلات مُسجّلة مع نقاط استعادة وتراجع آمن.'], ['عمليات Git', 'عمليات محلية بدون دفع أو تعديل تاريخ غير مصرح به.'], ['أدوات التطوير والجلسات', 'تشغيل أوامر محددة مسبقاً داخل مساحة العمل بدون Shell مفتوح.'], ['المتصفح وسطح المكتب', 'تحكم مقيّد بالتطبيقات المعتمدة فقط مع إيقاف طوارئ فوري.'], ['الاتصال البعيد', 'مفصول افتراضياً ولا يعمل إلا بموافقتك الصريحة على الجهاز.']]
      : [['Project Access', 'Explicitly allowed workspace folders only; everything outside is denied.'], ['File Read & Write', 'Journaled edits with checkpoints and conflict-safe rollback.'], ['Git Operations', 'Local repository operations with credential-file blocking.'], ['Development Tools & Sessions', 'Named commands inside authorized workspaces; no unrestricted shell.'], ['Browser & Computer Integration', 'Restricted to permitted apps and public URLs with instant emergency stop.'], ['Remote Connectivity', 'Off by default until explicitly enabled in the native consent dialog.']];
    const body = `<section class="hero"><h1>${ar ? 'مركز الصلاحيات' : 'Permissions Center'}</h1><p>${ar ? 'تُدار جميع الصلاحيات محلياً من تطبيق NAS Agent Pro. العمليات الحساسة تُرفض تلقائياً عند انتهاء مهلة الموافقة ولا تُمنح صلاحيات Administrator أو Root افتراضياً.' : 'All permissions are controlled locally inside NAS Agent Pro. Sensitive requests default to Deny on timeout, and Administrator/Root privileges are never requested by default.'}</p></section>
<div class="grid">${scopes.map(([t, d]) => `<div class="card"><h3>${esc(t!)}</h3><p>${esc(d!)}</p></div>`).join('')}</div>`;
    return layout({ lang, title: ar ? 'الصلاحيات' : 'Permissions', path, origin, body });
  }

  if (path === '/privacy') {
    const body = ar ? `
<section class="hero"><h1>سياسة الخصوصية</h1><p>الناشر: <strong>NAS CodeWorks</strong> · المنتج: <strong>NAS Agent Pro (2NAS)</strong></p></section>
<div class="card">
  <h2>التصميم المحلي أولاً</h2>
  <p>تبقى ملفاتك وسجلاتك وهوية جهازك ومفاتيحك الخاصة على حاسوبك فقط. يحمي التطبيق المفتاح الخاص عبر Windows DPAPI أو macOS Keychain ولا ينقله أبداً إلى الـ Relay.</p>
  <h2>ما يمر عبر الـ Relay</h2>
  <p>يمرر <span class="mono">${esc(origin)}</span> رسائل بروتوكول MCP المشفّرة عبر TLS بين عميل الذكاء الاصطناعي وجهازك فقط عند تفعيل الربط، ولا يخزّن ملفاتك أو محادثاتك. يحتفظ الـ Relay بالمفتاح العام للجهاز، وبيانات تفويض OAuth 2.1، وتجزئة مؤقتة لعنوان الشبكة لغرض حدود الحماية ضد الإغراق فقط.</p>
  <h2>عدم جمع كلمات المرور</h2>
  <p>لا يطلب تطبيق NAS Agent Pro ولا يجمع كلمات مرور ChatGPT أو Claude في أي وقت.</p>
</div>` : `
<section class="hero"><h1>Privacy Policy</h1><p>Publisher: <strong>NAS CodeWorks</strong> · Product: <strong>NAS Agent Pro (2NAS)</strong></p></section>
<div class="card">
  <h2>Local-First Architecture</h2>
  <p>Your files, project data, logs, and device private keys stay on your computer. Private keys are wrapped by Windows DPAPI or macOS Keychain and never leave your machine.</p>
  <h2>What Passes Through the Relay</h2>
  <p><span class="mono">${esc(origin)}</span> forwards TLS-encrypted MCP JSON-RPC requests between your authorized AI client and your local daemon only while remote link is enabled. The relay does not store your files or workspace contents. It stores device public keys, OAuth 2.1 grant records, and short-lived hashed network rate-limit counters.</p>
  <h2>No Third-Party Passwords</h2>
  <p>NAS Agent Pro never asks for or stores your ChatGPT or Claude passwords.</p>
</div>`;
    return layout({ lang, title: ar ? 'سياسة الخصوصية' : 'Privacy Policy', path, origin, body });
  }

  if (path === '/terms') {
    const body = ar ? `
<section class="hero"><h1>شروط الاستخدام</h1><p>الناشر: <strong>NAS CodeWorks</strong> · المنتج: <strong>NAS Agent Pro (2NAS)</strong></p></section>
<div class="card">
  <h2>نطاق الاستخدام والمسؤولية</h2>
  <p>ينفّذ NAS Agent Pro الأوامر والعمليات محلياً على جهازك ضمن الصلاحيات التي توافق عليها صراحةً. أنت مسؤول عن مراجعة المجلدات والتطبيقات والأدوات التي تصرّح بها وعن استخدامك المتوافق مع شروط منصات الذكاء الاصطناعي التي تربطها.</p>
  <h2>إلغاء التفويض والتوقف الفوري</h2>
  <p>يمكنك في أي وقت إيقاف الاتصال البعيد، إلغاء تفويضات OAuth، أو تفعيل إيقاف الطوارئ من تطبيق NAS Agent Pro أو سطر الأوامر المحلي.</p>
</div>` : `
<section class="hero"><h1>Terms of Service</h1><p>Publisher: <strong>NAS CodeWorks</strong> · Product: <strong>NAS Agent Pro (2NAS)</strong></p></section>
<div class="card">
  <h2>Scope &amp; User Responsibility</h2>
  <p>NAS Agent Pro executes actions locally on your machine strictly within the permissions you approve. You are responsible for reviewing granted workspaces, apps, and tools and for complying with the terms of connected AI platforms.</p>
  <h2>Revocation &amp; Emergency Stop</h2>
  <p>You may unlink your device, revoke all OAuth grants, or engage the emergency stop at any time directly from NAS Agent Pro.</p>
</div>`;
    return layout({ lang, title: ar ? 'شروط الاستخدام' : 'Terms of Service', path, origin, body });
  }

  if (path === '/support') {
    const body = ar ? `
<section class="hero"><h1>الدعم الفني</h1><p>للمساعدة والإبلاغ عن الأعطال أو المشاكل الأمنية في NAS Agent Pro (2NAS).</p></section>
<div class="grid">
  <div class="card"><h2>البلاغات والأعطال</h2><p>افتح بلاغاً عبر مستودع GitHub الرسمي مع رقم الإصدار ونظام التشغيل.</p><div class="row"><a class="btn" href="https://github.com/${esc(repo)}/issues" rel="noopener">GitHub Issues</a></div></div>
  <div class="card"><h2>فحص حالة الخدمة</h2><p>يمكنك التحقق من جاهزية الـ Relay وخدمة التحديثات مباشرة:</p><div class="row"><a class="btn sec" href="/health">/health</a><a class="btn sec" href="/updates">/updates</a></div></div>
</div>` : `
<section class="hero"><h1>Technical Support</h1><p>Help, troubleshooting, and issue reporting for NAS Agent Pro (2NAS) by NAS CodeWorks.</p></section>
<div class="grid">
  <div class="card"><h2>Bug Reports &amp; Questions</h2><p>Open an issue on the official GitHub repository with your app version and operating system.</p><div class="row"><a class="btn" href="https://github.com/${esc(repo)}/issues" rel="noopener">GitHub Issues</a></div></div>
  <div class="card"><h2>Service Health</h2><p>Verify live relay and update service endpoints directly:</p><div class="row"><a class="btn sec" href="/health">/health</a><a class="btn sec" href="/updates">/updates</a></div></div>
</div>`;
    return layout({ lang, title: ar ? 'الدعم الفني' : 'Support', path, origin, body });
  }

  return null;
}
