// Official NAS Agent Pro (2NAS) flagship product website, activation portal, downloads, and centralized signed update service.
// Served on https://agent.nascw.net (Cloudflare Workers Custom Domain) by the production relay Worker.
// All protocol routes (/mcp, /authorize, /token, /register, /device/*, /admin/*, /health, /.well-known/*) remain untouched in index.ts.
import { GSAP_MIN_JS, getIcon256Png, getIcon48Png, getIconIco, getOgImagePng, getProofArJpg, getProofEnJpg } from './portal-assets';
import { PORTAL_CLIENT_JS } from './portal-demo';
import { PORTAL_CSS } from './portal-styles';

export interface PortalEnv {
  GITHUB_REPO?: string;
}

const DEFAULT_REPO = 'sufyanaser/NAS-Agent-Pro';
const SAFE_CHANNEL = /^(stable|beta|developer)$/;
const SAFE_UPDATE_FILE = /^(?:update-(?:stable|beta|developer)\.json(?:\.sig)?|SHA256SUMS\.txt|NAS-Agent-Pro-Setup-\d{1,5}\.\d{1,5}\.\d{1,5}(?:-win-x64)?\.exe|NAS-Agent-Pro-\d{1,5}\.\d{1,5}\.\d{1,5}-mac-(?:arm64|x64)\.dmg)$/;

// Unmodified official NASai mono mark SVG kept for /icon.svg backward compatibility.
export const MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none"><circle cx="32" cy="8" r="5" fill="currentColor"/><path fill="currentColor" fill-rule="evenodd" d="M32 15C18.2 15 9 25.7 9 40.1c0 11.7 5.3 17.4 12.9 17.4 4.7 0 7.3-3 10.1-3s5.4 3 10.1 3C49.7 57.5 55 51.8 55 40.1 55 25.7 45.8 15 32 15Zm-8.5 20.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm17 0a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-14 4.2a1.75 1.75 0 0 0-2.8 2.1c1.9 2.6 4.7 4 8.3 4s6.4-1.4 8.3-4a1.75 1.75 0 0 0-2.8-2.1c-1.2 1.6-2.9 2.6-5.5 2.6s-4.3-1-5.5-2.6Z" clip-rule="evenodd"/></svg>`;

const esc = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

interface ReleaseAsset { name: string; size: number; browser_download_url: string }
interface GithubRelease { tag_name: string; name: string; published_at: string; body: string; html_url: string; assets: ReleaseAsset[] }

// Verified v0.4.1 release fallback metadata (used only if GitHub API is unreachable or rate-limited).
const FALLBACK_V041: GithubRelease = {
  tag_name: 'v0.4.1',
  name: 'NAS Agent Pro v0.4.1 (Stable)',
  published_at: '2026-12-11T18:48:25Z',
  body: '',
  html_url: `https://github.com/${DEFAULT_REPO}/releases/tag/v0.4.1`,
  assets: [
    { name: 'NAS-Agent-Pro-Setup-0.4.1-win-x64.exe', size: 220263904, browser_download_url: `https://github.com/${DEFAULT_REPO}/releases/download/v0.4.1/NAS-Agent-Pro-Setup-0.4.1-win-x64.exe` },
    { name: 'NAS-Agent-Pro-0.4.1-mac-arm64.dmg', size: 223469450, browser_download_url: `https://github.com/${DEFAULT_REPO}/releases/download/v0.4.1/NAS-Agent-Pro-0.4.1-mac-arm64.dmg` },
    { name: 'NAS-Agent-Pro-0.4.1-mac-x64.dmg', size: 233761905, browser_download_url: `https://github.com/${DEFAULT_REPO}/releases/download/v0.4.1/NAS-Agent-Pro-0.4.1-mac-x64.dmg` },
    { name: 'SHA256SUMS.txt', size: 399, browser_download_url: `https://github.com/${DEFAULT_REPO}/releases/download/v0.4.1/SHA256SUMS.txt` },
  ],
};

const KNOWN_SHA256: Record<string, string> = {
  'NAS-Agent-Pro-Setup-0.4.1-win-x64.exe': '2467867538c0062ee9ac096baf52b9a89617cf6b69860a77b8731ff2495c5927',
  'NAS-Agent-Pro-0.4.1-mac-arm64.dmg': '0def8ae33e80a327005562e03a02d4080a6389fba633c439018922ca7594beef',
  'NAS-Agent-Pro-0.4.1-mac-x64.dmg': 'e84d99f819a2afaa1b4dd13543eeb3671e322e2ba7c4d36db1329d6b783aaac9',
};

async function fetchLatestRelease(repo: string): Promise<{ release: GithubRelease; live: boolean }> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'user-agent': 'NAS-Agent-Pro-Portal/0.4.1', accept: 'application/vnd.github+json' },
      cf: { cacheTtl: 120, cacheEverything: true },
    } as RequestInit);
    if (res.ok) return { release: (await res.json()) as GithubRelease, live: true };
  } catch { /* fall back to verified release metadata */ }
  return { release: FALLBACK_V041, live: false };
}

const fmtBytes = (bytes: number): string => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

type Lang = 'ar' | 'en';
const langOf = (url: URL, request: Request): Lang => {
  const q = url.searchParams.get('lang');
  if (q === 'en' || q === 'ar') return q;
  const al = (request.headers.get('accept-language') ?? '').toLowerCase();
  return al.startsWith('ar') ? 'ar' : 'en';
};

function layout(opts: { lang: Lang; title: string; desc: string; path: string; origin: string; version: string; body: string }): Response {
  const { lang, title, desc, path, origin, version, body } = opts;
  const ar = lang === 'ar';
  const dir = ar ? 'rtl' : 'ltr';
  const otherLang = ar ? 'en' : 'ar';
  const otherLabel = ar ? 'English' : 'العربية';
  const q = `?lang=${lang}`;
  const navItems: [string, string, boolean][] = [
    ['/', ar ? 'المنتج' : 'Product', path === '/'],
    ['/#integrations', ar ? 'التكاملات' : 'Integrations', path === '/connect'],
    ['/downloads', ar ? 'التنزيل' : 'Downloads', path === '/downloads'],
    ['/activate', ar ? 'التفعيل' : 'Activate', path === '/activate'],
    ['/permissions', ar ? 'الأمان والصلاحيات' : 'Security', path === '/permissions'],
    ['/support', ar ? 'الدعم' : 'Support', path === '/support'],
  ];
  const navHtml = navItems.map(([href, label, current]) => {
    const url = href.startsWith('/#') ? `/${q}${href.slice(1)}` : `${href}${q}`;
    return `<a href="${url}"${current ? ' aria-current="page"' : ''}>${label}</a>`;
  }).join('');

  const html = `<!doctype html><html lang="${lang}" dir="${dir}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — NAS Agent Pro (2NAS)</title>
<meta name="description" content="${esc(desc)}">
<meta name="theme-color" content="#080c12">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="48x48" href="/favicon.png">
<link rel="icon" type="image/png" sizes="256x256" href="/icon.png">
<link rel="apple-touch-icon" sizes="256x256" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:type" content="website">
<meta property="og:site_name" content="NAS Agent Pro (2NAS)">
<meta property="og:title" content="${esc(title)} — NAS Agent Pro (2NAS)">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(origin + path)}">
<meta property="og:image" content="${esc(origin)}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)} — NAS Agent Pro (2NAS)">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(origin)}/og-image.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${PORTAL_CSS}</style>
</head><body>
<a class="skip" href="#main-content">${ar ? 'تخطّ إلى المحتوى' : 'Skip to content'}</a>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="brand" href="/${q}">
      <img class="brand-icon" src="/icon.png" alt="NAS Agent Pro" width="34" height="34">
      <span>NAS Agent Pro</span>
      <span class="brand-pill">2NAS</span>
    </a>
    <nav class="nav-links" aria-label="${ar ? 'التنقل الرئيسي' : 'Main navigation'}">${navHtml}</nav>
    <div class="header-actions">
      <a class="lang-btn" href="${esc(path)}?lang=${otherLang}" hreflang="${otherLang}">${otherLabel}</a>
      <a class="btn btn-primary btn-sm header-cta" href="/downloads${q}">${ar ? `تحميل ${esc(version)}` : `Download ${esc(version)}`}</a>
      <button type="button" class="menu-btn" id="mobile-menu-btn" aria-expanded="false" aria-controls="mobile-drawer" aria-label="${ar ? 'القائمة' : 'Menu'}">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>
      </button>
    </div>
  </div>
  <div class="mobile-drawer" id="mobile-drawer">
    <nav aria-label="${ar ? 'قائمة الجوال' : 'Mobile navigation'}">${navHtml}
      <a href="/downloads${q}" style="color:var(--accent);font-weight:700">${ar ? `تحميل الإصدار ${esc(version)}` : `Download ${esc(version)}`}</a>
    </nav>
  </div>
</header>
<main id="main-content">${body}</main>
<footer class="site-footer">
  <div class="wrap">
    <div class="footer-grid">
      <div>
        <a class="brand" href="/${q}" style="margin-bottom:14px">
          <img class="brand-icon" src="/icon.png" alt="NAS Agent Pro" width="34" height="34">
          <span>NAS Agent Pro</span>
          <span class="brand-pill">2NAS</span>
        </a>
        <p style="max-width:36ch;font-size:.92rem">${ar ? 'طبقة التنفيذ المحلية بين ذكائك الاصطناعي ومساحة عملك. الناشر: NAS CodeWorks (<a href="https://nascw.net" rel="noopener">nascw.net</a>)، بينما يخدم <span class="mono">agent.nascw.net</span> بوابة منتج NAS Agent Pro ونفق MCP والتحديثات الموقّعة.' : 'The local execution layer between your AI and your workspace. Published by NAS CodeWorks (<a href="https://nascw.net" rel="noopener">nascw.net</a>); <span class="mono">agent.nascw.net</span> is the dedicated NAS Agent Pro product portal, MCP relay, and signed update host.'}</p>
        <p style="font-size:.82rem"><span class="mono">${esc(origin)}</span></p>
      </div>
      <div class="footer-col">
        <h4>${ar ? 'المنتج' : 'Product'}</h4>
        <ul>
          <li><a href="/downloads${q}">${ar ? 'التنزيلات' : 'Downloads'}</a></li>
          <li><a href="/activate${q}">${ar ? 'تفعيل جهاز' : 'Activate Device'}</a></li>
          <li><a href="/connect${q}">${ar ? 'ربط ChatGPT وClaude' : 'Connect AI Clients'}</a></li>
          <li><a href="/devices${q}">${ar ? 'حالة الجهاز' : 'Device Status'}</a></li>
          <li><a href="/permissions${q}">${ar ? 'الأمان والصلاحيات' : 'Permissions'}</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>${ar ? 'الموارد' : 'Resources'}</h4>
        <ul>
          <li><a href="https://github.com/sufyanaser/NAS-Agent-Pro/blob/main/PUBLIC_INSTALLATION_GUIDE.md" rel="noopener">${ar ? 'التوثيق ودليل التثبيت' : 'Documentation'}</a></li>
          <li><a href="https://github.com/sufyanaser/NAS-Agent-Pro/blob/main/CHANGELOG.md" rel="noopener">${ar ? 'سجل التغييرات' : 'Changelog'}</a></li>
          <li><a href="/updates">${ar ? 'خدمة التحديثات (JSON)' : 'Update Service (JSON)'}</a></li>
          <li><a href="/health">${ar ? 'حالة الخدمة (/health)' : 'Relay Health (/health)'}</a></li>
          <li><a href="/support${q}">${ar ? 'الدعم الفني' : 'Support'}</a></li>
          <li><a href="https://github.com/sufyanaser/NAS-Agent-Pro" rel="noopener">GitHub Repository</a></li>
          <li><a href="https://github.com/sufyanaser/NAS-Agent-Pro/releases/latest" rel="noopener">GitHub Releases</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>${ar ? 'قانوني' : 'Legal'}</h4>
        <ul>
          <li><a href="/privacy${q}">${ar ? 'سياسة الخصوصية' : 'Privacy Policy'}</a></li>
          <li><a href="/terms${q}">${ar ? 'شروط الاستخدام' : 'Terms of Service'}</a></li>
          <li><a href="${esc(path)}?lang=${otherLang}">${otherLabel}</a></li>
        </ul>
      </div>
    </div>
    <div class="footer-bottom">
      <span>© ${new Date().getUTCFullYear()} NAS CodeWorks — NAS Agent Pro (2NAS) · ${esc(version)}</span>
      <span>${ar ? 'التشغيل محلي أولاً · مفاتيح مستقلة لكل جهاز' : 'Local-first execution · Per-device cryptographic identity'}</span>
    </div>
  </div>
</footer>
<script src="/assets/gsap.min.js" defer></script>
<script src="/assets/portal.js" defer></script>
</body></html>`;

  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'vary': 'Accept-Language',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' https://cloudflareinsights.com; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function demoFixtures(ar: boolean): string {
  const data = ar ? {
    clients: { chatgpt: 'ChatGPT', claude: 'Claude', claudecode: 'Claude Code', mcp: 'عميل MCP' },
    scenarios: [
      {
        label: 'تنظيم مجلد تجريبي',
        prompt: 'رتّب ملفات sample-workspace/inbox في مجلدات حسب النوع واحفظ نقطة استعادة قبل التعديل.',
        hubState: 'نطاق مسموح · نقطة استعادة #4',
        steps: [
          { text: 'fs_list("sample-workspace/inbox") → 6 files', badge: 'ALLOWED', tone: 'ok' },
          { text: 'checkpoint_create("pre-organize") → seq #4', badge: 'JOURNALED', tone: 'ok' },
          { text: 'fs_move → reports/ (3), invoices/ (2), notes/ (1)', badge: 'DONE', tone: 'ok' },
        ],
      },
      {
        label: 'فحص مشروع وGit',
        prompt: 'افحص حالة Git واقرأ التقرير دون لمس أي ملفات أسرار.',
        hubState: 'Path Guard نشط · حماية الأسرار',
        steps: [
          { text: 'git({ op: "status" }) → branch main, 2 modified', badge: 'READ-ONLY', tone: 'ok' },
          { text: 'fs_read(".env.local") → blocked by Path Guard', badge: 'REFUSED', tone: 'deny' },
          { text: 'fs_read("docs/release-summary.md") → 142 lines', badge: 'VERIFIED', tone: 'ok' },
        ],
      },
      {
        label: 'تشغيل فحص معتمد',
        prompt: 'شغّل أمر التحقق npm-test داخل مساحة العمل المعتمدة وأرجع النتيجة.',
        hubState: 'أمر مسمّى معتمد · بلا Shell مفتوح',
        steps: [
          { text: 'run_command("npm-test") in sample-workspace', badge: 'SCOPED', tone: 'ok' },
          { text: 'vitest: 24 passed, 0 failed (1.4s)', badge: 'PASS', tone: 'ok' },
          { text: 'verify_record stored in workbench.db', badge: 'AUDITED', tone: 'ok' },
        ],
      },
      {
        label: 'موافقة عملية حساسة',
        prompt: 'نفّذ عملية تعديل حساسة تتطلب موافقة صريحة من المالك على الجهاز.',
        hubState: 'بانتظار قرار المالك · رفض عند المهلة',
        steps: [
          { text: 'policy_check → sensitive scope requires approval', badge: 'HOLD', tone: 'warn' },
          { text: 'approval_popup → 30s deny-only countdown', badge: 'OWNER GATE', tone: 'warn' },
        ],
        approval: {
          title: 'طلب موافقة محاكى — تعديل خارج النطاق الاعتيادي',
          pendingText: 'جرّب قرار المالك أدناه: في التطبيق الحقيقي يؤدي انتهاء المهلة دائماً إلى الرفض.',
          approvedText: 'تمت الموافقة (محاكاة): نُفّذت العملية وسُجّلت في سجل التدقيق المحلي.',
          deniedText: 'تم الرفض (محاكاة): أُوقفت العملية فوراً ولم يتغيّر أي ملف.',
          timeoutText: 'انتهت المهلة (30 ثانية): الرفض التلقائي هو القرار الافتراضي دائماً.',
        },
      },
    ],
  } : {
    clients: { chatgpt: 'ChatGPT', claude: 'Claude', claudecode: 'Claude Code', mcp: 'MCP Client' },
    scenarios: [
      {
        label: 'Organize folder',
        prompt: 'Sort sample-workspace/inbox by document type and create a rollback checkpoint first.',
        hubState: 'Scoped workspace · checkpoint #4',
        steps: [
          { text: 'fs_list("sample-workspace/inbox") → 6 files', badge: 'ALLOWED', tone: 'ok' },
          { text: 'checkpoint_create("pre-organize") → seq #4', badge: 'JOURNALED', tone: 'ok' },
          { text: 'fs_move → reports/ (3), invoices/ (2), notes/ (1)', badge: 'DONE', tone: 'ok' },
        ],
      },
      {
        label: 'Inspect Git & guard',
        prompt: 'Check repository status and read the summary while keeping secrets unreachable.',
        hubState: 'Path Guard active · secret filter',
        steps: [
          { text: 'git({ op: "status" }) → branch main, 2 modified', badge: 'READ-ONLY', tone: 'ok' },
          { text: 'fs_read(".env.local") → blocked by Path Guard', badge: 'REFUSED', tone: 'deny' },
          { text: 'fs_read("docs/release-summary.md") → 142 lines', badge: 'VERIFIED', tone: 'ok' },
        ],
      },
      {
        label: 'Run verified check',
        prompt: 'Run the approved npm-test command inside the authorized workspace and report results.',
        hubState: 'Named command · no raw shell',
        steps: [
          { text: 'run_command("npm-test") in sample-workspace', badge: 'SCOPED', tone: 'ok' },
          { text: 'vitest: 24 passed, 0 failed (1.4s)', badge: 'PASS', tone: 'ok' },
          { text: 'verify_record saved to workbench.db', badge: 'AUDITED', tone: 'ok' },
        ],
      },
      {
        label: 'Approval gate',
        prompt: 'Run a sensitive action that requires explicit owner confirmation on the machine.',
        hubState: 'Waiting for owner · deny on timeout',
        steps: [
          { text: 'policy_check → sensitive scope requires approval', badge: 'HOLD', tone: 'warn' },
          { text: 'approval_popup → 30s deny-only countdown', badge: 'OWNER GATE', tone: 'warn' },
        ],
        approval: {
          title: 'Simulated Approval Request — Sensitive Action',
          pendingText: 'Try an owner decision below. In the real app, an unanswered countdown always denies.',
          approvedText: 'Approved (simulation): action ran within scope and was recorded in the local audit log.',
          deniedText: 'Denied (simulation): request blocked immediately with zero workspace changes.',
          timeoutText: 'Timed out (30s): automatic Deny enforced — sensitive requests never auto-approve.',
        },
      },
    ],
  };
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function downloadSectionHtml(ar: boolean, release: GithubRelease, repo: string, origin: string): string {
  const assets = release.assets ?? [];
  const pick = (re: RegExp) => assets.find((a) => re.test(a.name));
  const win = pick(/Setup-.*win-x64\.exe$/i) ?? pick(/Setup-.*\.exe$/i);
  const macArm = pick(/mac-arm64\.dmg$/i);
  const macX64 = pick(/mac-x64\.dmg$/i);
  const sums = pick(/SHA256SUMS\.txt$/i);
  const ver = release.tag_name || 'v0.4.1';
  const relUrl = release.html_url || `https://github.com/${repo}/releases/latest`;

  const shaOf = (a?: ReleaseAsset): string => (a && KNOWN_SHA256[a.name]) ? KNOWN_SHA256[a.name]! : (ar ? 'راجع SHA256SUMS.txt' : 'See SHA256SUMS.txt');

  const platformPanel = (id: string, hidden: boolean, opts: {
    name: string; req: string; trustClass: string; trustLabel: string; trustDetail: string; asset?: ReleaseAsset; verifyCmd: string;
  }) => {
    const hash = shaOf(opts.asset);
    return `
<div class="panel-box" role="tabpanel" id="${id}" aria-labelledby="tab-${id}"${hidden ? ' hidden' : ''}>
  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:14px">
    <div>
      <h3 style="font-size:1.3rem;margin-bottom:6px">${esc(opts.name)} · <span class="mono">${esc(ver)}</span></h3>
      <p style="margin:0;font-size:.94rem">${esc(opts.req)}</p>
    </div>
    <span class="status-pill ${opts.trustClass}">${esc(opts.trustLabel)}</span>
  </div>
  <p style="font-size:.92rem">${esc(opts.trustDetail)}</p>
  ${opts.asset ? `
  <dl class="kv-list">
    <dt>${ar ? 'الملف' : 'Artifact'}</dt><dd class="mono">${esc(opts.asset.name)} (${fmtBytes(opts.asset.size)})</dd>
    <dt>SHA-256</dt><dd class="mono">${esc(hash)}</dd>
  </dl>
  <div class="cta-row" style="margin-top:16px">
    <a class="btn btn-primary" href="${esc(opts.asset.browser_download_url)}">${ar ? `تحميل ${esc(opts.asset.name)}` : `Download ${esc(opts.asset.name)}`}</a>
    ${sums ? `<a class="btn btn-secondary" href="${esc(sums.browser_download_url)}">SHA256SUMS.txt</a>` : ''}
    <a class="btn btn-ghost" href="${esc(relUrl)}" rel="noopener">${ar ? 'ملاحظات الإصدار' : 'Release Notes'}</a>
  </div>
  <div class="copy-box" style="margin-top:18px">
    <code>${esc(opts.verifyCmd)}</code>
    <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(opts.verifyCmd)}" data-copied="${ar ? 'تم النسخ' : 'Copied'}">${ar ? 'نسخ أمر التحقق' : 'Copy verify cmd'}</button>
  </div>` : `
  <div class="cta-row"><a class="btn btn-secondary" href="${esc(relUrl)}" rel="noopener">GitHub Releases</a></div>`}
</div>`;
  };

  return `
<div data-tabs="install">
  <div class="tab-bar" role="tablist" aria-label="${ar ? 'اختيار نظام التشغيل' : 'Choose platform'}">
    <button type="button" class="tab-btn" role="tab" id="tab-os-win" aria-controls="os-win" aria-selected="true" tabindex="0">Windows (x64)</button>
    <button type="button" class="tab-btn" role="tab" id="tab-os-mac-arm" aria-controls="os-mac-arm" aria-selected="false" tabindex="-1">macOS Apple Silicon (ARM64)</button>
    <button type="button" class="tab-btn" role="tab" id="tab-os-mac-x64" aria-controls="os-mac-x64" aria-selected="false" tabindex="-1">macOS Intel (x64)</button>
  </div>
  ${platformPanel('os-win', false, {
    name: 'Windows 11 / 10 (64-bit)',
    req: ar ? 'حساب مستخدم عادي (لا يتطلب صلاحيات Administrator). يضم Node.js 24 وواجهة سطح المكتب.' : 'Standard Windows user account (no Administrator rights required). Bundles Node.js 24 and desktop UI.',
    trustClass: 'pill-warn',
    trustLabel: ar ? 'توقيع ذاتي موقّت + بانتظار اختبار جهاز نظيف' : 'Self-Signed Authenticode · Clean-PC test pending',
    trustDetail: ar ? 'موقّع بشهادة NAS CodeWorks الذاتية مع ختم زمني من DigiCert. قد يعرض Windows SmartScreen تحذيراً على الأجهزة الجديدة حتى شراء شهادة CA تجارية — تحقّق دائماً من SHA-256.' : 'Signed with NAS CodeWorks self-signed certificate (DigiCert timestamped). Windows SmartScreen may warn on new PCs until a commercial CA certificate is purchased — always verify SHA-256.',
    asset: win,
    verifyCmd: `(Get-FileHash .\\${win?.name ?? 'NAS-Agent-Pro-Setup-0.4.1-win-x64.exe'} -Algorithm SHA256).Hash.ToLower()`,
  })}
  ${platformPanel('os-mac-arm', true, {
    name: 'macOS Apple Silicon (M1 / M2 / M3 / M4)',
    req: ar ? 'macOS 13 أو أحدث، معمارية ARM64. يحفظ المفتاح الخاص عبر macOS Keychain.' : 'macOS 13 or newer, ARM64. Protects device private keys with macOS Keychain.',
    trustClass: 'pill-warn',
    trustLabel: ar ? 'توقيع Ad-hoc · غير موثّق لدى Apple بعد' : 'Ad-hoc Signed · Not Apple-Notarized yet',
    trustDetail: ar ? 'بُنيت الحزمة عبر GitHub Actions (macos-latest). التوثيق الرسمي (Apple Notarization) يتطلب اعتماد Apple Developer ID، كما لم يُجرَ اختبار ميداني على جهاز Mac فعلي بعد.' : 'Built on GitHub Actions (macos-latest). Apple Developer ID signing and Notarization are not active yet, and physical Mac verification is pending. Confirm in System Settings → Privacy & Security without disabling Gatekeeper.',
    asset: macArm,
    verifyCmd: `shasum -a 256 ${macArm?.name ?? 'NAS-Agent-Pro-0.4.1-mac-arm64.dmg'}`,
  })}
  ${platformPanel('os-mac-x64', true, {
    name: 'macOS Intel (x64)',
    req: ar ? 'macOS 13 أو أحدث، معمارية Intel x64. يحفظ المفتاح الخاص عبر macOS Keychain.' : 'macOS 13 or newer, Intel x64. Protects device private keys with macOS Keychain.',
    trustClass: 'pill-warn',
    trustLabel: ar ? 'توقيع Ad-hoc · غير موثّق لدى Apple بعد' : 'Ad-hoc Signed · Not Apple-Notarized yet',
    trustDetail: ar ? 'بُنيت الحزمة عبر GitHub Actions (macos-latest) مع حزمة Node.js x64. غير موثّقة لدى Apple بعد ولم تُختبر على جهاز Intel Mac فعلي.' : 'Built on GitHub Actions (macos-latest) with bundled darwin-x64 runtime. Not Apple-notarized yet; physical Intel Mac testing is pending.',
    asset: macX64,
    verifyCmd: `shasum -a 256 ${macX64?.name ?? 'NAS-Agent-Pro-0.4.1-mac-x64.dmg'}`,
  })}
  <p style="margin-top:16px;font-size:.86rem">${ar ? 'التحديثات اللاحقة تُفحص عبر خدمة التحديث الموقّعة:' : 'Subsequent releases are verified via the signed update service:'} <a class="mono" href="/updates">${esc(origin)}/updates</a>. ${ar ? 'يستخدم Windows تحديثات تلقائية متحقّق منها بالتوقيع، بينما ينزّل macOS حالياً حزم DMG المتحقّق منها للترقية بالسحب إلى Applications ريثما يكتمل Apple Notarization.' : 'Windows uses automated signature-verified updates; macOS currently downloads verified DMG packages for drag-to-Applications upgrade pending Apple Notarization.'}</p>
</div>`;
}

function integrationsSectionHtml(ar: boolean, origin: string): string {
  const mcpUrl = `${origin}/mcp`;
  const claudeCmd = `claude mcp add --transport http nas-agent-pro ${mcpUrl}`;
  return `
<div data-tabs="clients">
  <div class="tab-bar" role="tablist" aria-label="${ar ? 'عملاء الذكاء الاصطناعي' : 'AI clients'}">
    <button type="button" class="tab-btn" role="tab" id="tab-c-chatgpt" aria-controls="c-chatgpt" aria-selected="true" tabindex="0">ChatGPT</button>
    <button type="button" class="tab-btn" role="tab" id="tab-c-claude" aria-controls="c-claude" aria-selected="false" tabindex="-1">Claude &amp; Desktop</button>
    <button type="button" class="tab-btn" role="tab" id="tab-c-cc" aria-controls="c-cc" aria-selected="false" tabindex="-1">Claude Code</button>
    <button type="button" class="tab-btn" role="tab" id="tab-c-mcp" aria-controls="c-mcp" aria-selected="false" tabindex="-1">${ar ? 'عملاء MCP آخرون' : 'Other MCP Clients'}</button>
  </div>

  <div class="panel-box" role="tabpanel" id="c-chatgpt" aria-labelledby="tab-c-chatgpt">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px">
      <h3>${ar ? 'ربط ChatGPT عبر Remote MCP + OAuth 2.1' : 'Connect ChatGPT via Remote MCP + OAuth 2.1'}</h3>
      <span class="status-pill pill-info">${ar ? 'Custom MCP جاهز · إدراج الدليل بانتظار التقديم' : 'Custom MCP Ready · Directory listing pending'}</span>
    </div>
    <p>${ar ? 'يتطلب حساب ChatGPT يدعم الموصّلات المخصصة (Custom MCP Connectors حسب خطة OpenAI). فعّل «ربط هذا الحاسوب» في تطبيق NAS Agent Pro أولاً، ثم أضف الرابط أدناه في Settings → Apps / Connectors:' : 'Requires a ChatGPT plan supporting Custom MCP Connectors (subject to OpenAI availability). Enable Link this PC in NAS Agent Pro first, then add this endpoint in Settings → Apps / Connectors:'}</p>
    <div class="copy-box">
      <code>${esc(mcpUrl)}</code>
      <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(mcpUrl)}" data-copied="${ar ? 'تم النسخ' : 'Copied!'}">${ar ? 'نسخ رابط MCP' : 'Copy MCP URL'}</button>
    </div>
    <p style="font-size:.9rem;margin:0">${ar ? 'ستفتح صفحة تفويض OAuth 2.1 وتعرض رمز تأكيد مؤقت من 8 خانات؛ أدخله داخل تطبيق NAS Agent Pro لإتمام الربط.' : 'ChatGPT opens the OAuth 2.1 authorization page displaying an 8-character one-time pairing code. Enter it in NAS Agent Pro to complete pairing.'}</p>
  </div>

  <div class="panel-box" role="tabpanel" id="c-claude" aria-labelledby="tab-c-claude" hidden>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px">
      <h3>${ar ? 'ربط Claude (الويب و Claude Desktop)' : 'Connect Claude & Claude Desktop'}</h3>
      <span class="status-pill pill-ok">${ar ? 'تم التحقق عبر Remote MCP' : 'Verified via Remote MCP'}</span>
    </div>
    <p>${ar ? 'من Settings → Connectors في claude.ai أو Claude Desktop أضف Remote MCP Connector بالرابط أدناه وأكمل موافقة OAuth 2.1:' : 'In claude.ai or Claude Desktop Settings → Connectors, add a custom Remote MCP Connector with the endpoint below and complete OAuth 2.1 pairing:'}</p>
    <div class="copy-box">
      <code>${esc(mcpUrl)}</code>
      <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(mcpUrl)}" data-copied="${ar ? 'تم النسخ' : 'Copied!'}">${ar ? 'نسخ رابط MCP' : 'Copy MCP URL'}</button>
    </div>
    <p style="font-size:.9rem;margin:0">${ar ? 'لا يطلب التطبيق كلمة مرور حسابك في Claude إطلاقاً.' : 'NAS Agent Pro never asks for or stores your Claude account password.'}</p>
  </div>

  <div class="panel-box" role="tabpanel" id="c-cc" aria-labelledby="tab-c-cc" hidden>
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px">
      <h3>${ar ? 'إضافة الخادم في Claude Code' : 'Add to Claude Code CLI'}</h3>
      <span class="status-pill pill-info">Streamable HTTP · OAuth 2.1</span>
    </div>
    <p>${ar ? 'سجّل نقطة MCP البعيدة مباشرة من الطرفية:' : 'Register the official remote MCP endpoint directly from your terminal:'}</p>
    <div class="copy-box">
      <code>${esc(claudeCmd)}</code>
      <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(claudeCmd)}" data-copied="${ar ? 'تم النسخ' : 'Copied!'}">${ar ? 'نسخ الأمر' : 'Copy Command'}</button>
    </div>
  </div>

  <div class="panel-box" role="tabpanel" id="c-mcp" aria-labelledby="tab-c-mcp" hidden>
    <h3>${ar ? 'عملاء MCP المتوافقون مع OAuth 2.1 و PKCE' : 'MCP Clients Supporting OAuth 2.1 + PKCE'}</h3>
    <p>${ar ? 'يدعم الخادم بروتوكول MCP عبر Streamable HTTP مع اكتشاف تلقائي لبيانات التفويض (OAuth 2.1 + PKCE S256). النطاقات المسموحة لإعادة التوجيه تشمل chatgpt.com و claude.ai و localhost للاختبار المحلي.' : 'Supports Streamable HTTP MCP with OAuth 2.1 authorization-server metadata discovery and PKCE (S256). Allowed redirect hosts cover chatgpt.com, claude.ai, and loopback for local clients.'}</p>
    <pre class="code-block">Endpoint:  ${esc(mcpUrl)}
OAuth:     ${esc(origin)}/.well-known/oauth-authorization-server</pre>
  </div>
</div>`;
}

export async function handlePortal(request: Request, env: PortalEnv, origin: string): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const repo = env.GITHUB_REPO || DEFAULT_REPO;

  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  // ---- Canonical official brand & portal assets (lazy-decoded on first request) ----
  const asset = (body: BodyInit, contentType: string, maxAge = 86400): Response =>
    new Response(body, { headers: { 'content-type': contentType, 'cache-control': `public, max-age=${maxAge}`, 'x-content-type-options': 'nosniff' } });

  if (path === '/favicon.ico') return asset(getIconIco(), 'image/x-icon');
  if (path === '/favicon.png') return asset(getIcon48Png(), 'image/png');
  if (path === '/icon.png' || path === '/apple-touch-icon.png') return asset(getIcon256Png(), 'image/png');
  if (path === '/icon.svg') return asset(MARK_SVG, 'image/svg+xml; charset=utf-8');
  if (path === '/og-image.png') return asset(getOgImagePng(), 'image/png');
  if (path === '/assets/proof-en.jpg') return asset(getProofEnJpg(), 'image/jpeg');
  if (path === '/assets/proof-ar.jpg') return asset(getProofArJpg(), 'image/jpeg');
  if (path === '/assets/gsap.min.js') return asset(GSAP_MIN_JS, 'application/javascript; charset=utf-8', 604800);
  if (path === '/assets/portal.js') return asset(PORTAL_CLIENT_JS, 'application/javascript; charset=utf-8', 3600);
  if (path === '/site.webmanifest') {
    return asset(JSON.stringify({
      name: 'NAS Agent Pro (2NAS)',
      short_name: '2NAS',
      start_url: '/',
      display: 'standalone',
      background_color: '#080c12',
      theme_color: '#080c12',
      icons: [
        { src: '/favicon.png', sizes: '48x48', type: 'image/png' },
        { src: '/icon.png', sizes: '256x256', type: 'image/png' },
      ],
    }, null, 2), 'application/manifest+json; charset=utf-8');
  }

  // ---- Centralized Signed Update Service: https://agent.nascw.net/updates (PRESERVED) ----
  if (path === '/updates' || path === '/updates/') {
    const { release } = await fetchLatestRelease(repo);
    return new Response(JSON.stringify({
      service: 'nas-agent-pro-updates',
      origin,
      repository: `https://github.com/${repo}`,
      channels: {
        stable: `${origin}/updates/channel-stable/update-stable.json`,
        beta: `${origin}/updates/channel-beta/update-beta.json`,
        developer: `${origin}/updates/channel-developer/update-developer.json`,
      },
      latestRelease: { version: release.tag_name.replace(/^v/, ''), tag: release.tag_name, publishedAt: release.published_at, url: release.html_url },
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
  const q = `?lang=${lang}`;
  const { release } = await fetchLatestRelease(repo);
  const ver = release.tag_name || 'v0.4.1';

  // ---- HOME: Flagship Product Landing Page ----
  if (path === '/') {
    const scenarios = ar
      ? ['تنظيم مجلد تجريبي', 'فحص مشروع و Git', 'تشغيل فحص معتمد', 'موافقة عملية حساسة']
      : ['Organize folder', 'Git & guard', 'Verified check', 'Approval gate'];
    const body = `
<section class="hero-section">
  <div class="wrap hero-grid">
    <div>
      <div class="eyebrow hero-anim"><span class="eyebrow-dot"></span><span>${ar ? `الإصدار ${esc(ver)} · Windows و macOS · وكيل محلي مستقل` : `Release ${esc(ver)} · Windows & macOS · Standalone Local Agent`}</span></div>
      <h1 class="display hero-anim">${ar ? 'ذكاؤك الاصطناعي يعمل<br><span class="accent">في مساحة عملك.</span>' : 'Your AI, working<br><span class="accent">in your workspace.</span>'}</h1>
      <p class="lead hero-anim">${ar ? 'اربط ChatGPT و Claude مباشرة بمجلدات مشاريعك ومستودعات Git وأوامر التحقق على جهازك — بهوية تشفير مستقلة لكل جهاز، وصلاحيات محددة، وموافقة صريحة على كل عملية حساسة.' : 'Connect ChatGPT and Claude directly to authorized project folders, Git repositories, verified commands, and desktop tools on your machine — with independent per-device keys and approval-gated control.'}</p>
      <div class="cta-row hero-anim">
        <a class="btn btn-primary" href="#install">${ar ? `تحميل NAS Agent Pro (${esc(ver)})` : `Download NAS Agent Pro (${esc(ver)})`}</a>
        <a class="btn btn-secondary" href="#integrations">${ar ? 'ربط ChatGPT و Claude' : 'Connect ChatGPT & Claude'}</a>
      </div>
      <div class="hero-facts hero-anim">
        <span><i></i>${ar ? 'لا يتطلب Node.js مسبقاً' : 'Bundled Node.js 24 runtime'}</span>
        <span><i></i>${ar ? 'مفاتيح Ed25519 (DPAPI / Keychain)' : 'Ed25519 keys (DPAPI / Keychain)'}</span>
        <span><i></i>${ar ? 'OAuth 2.1 + PKCE دون كلمات مرور' : 'OAuth 2.1 + PKCE · Zero passwords'}</span>
      </div>
    </div>

    <div class="demo-stage hero-anim" id="hero-demo" aria-label="${ar ? 'عرض توضيحي تفاعلي لتدفق التنفيذ' : 'Interactive execution workflow demonstration'}">
      <div class="demo-top">
        <span class="demo-badge">${ar ? 'عرض توضيحي · بيانات محاكاة آمنة' : 'Interactive Demo · Sandbox Fixtures'}</span>
        <span class="mono" style="font-size:.76rem;color:var(--muted)">OAuth 2.1 · MCP</span>
      </div>

      <div class="client-row" role="group" aria-label="${ar ? 'اختر عميل الذكاء الاصطناعي' : 'Select AI client'}">
        <button type="button" class="client-chip" data-client="chatgpt" aria-pressed="true"><span>ChatGPT</span><small>MCP</small></button>
        <button type="button" class="client-chip" data-client="claude" aria-pressed="false"><span>Claude</span><small>Web &amp; Desktop</small></button>
        <button type="button" class="client-chip" data-client="claudecode" aria-pressed="false"><span>Claude Code</span><small>CLI</small></button>
        <button type="button" class="client-chip" data-client="mcp" aria-pressed="false"><span>${ar ? 'عميل MCP' : 'MCP Client'}</span><small>OAuth 2.1</small></button>
      </div>

      <div class="flow-bridge" aria-hidden="true">
        <svg class="flow-svg" viewBox="0 0 440 40">
          <path class="flow-line" d="M55 0 C55 20, 220 12, 220 40"/>
          <path class="flow-line" d="M165 0 C165 20, 220 14, 220 40"/>
          <path class="flow-line" d="M275 0 C275 20, 220 14, 220 40"/>
          <path class="flow-line" d="M385 0 C385 20, 220 12, 220 40"/>
          <path class="flow-line-active" d="M165 0 C165 20, 220 14, 220 40"/>
          <path class="flow-line-active" d="M275 0 C275 20, 220 14, 220 40"/>
        </svg>
        <div class="hub-core" id="demo-hub-core">
          <img src="/icon.png" alt="NAS Agent Pro" width="44" height="44">
          <div class="hub-meta">
            <strong>NAS Agent Pro (2NAS)</strong>
            <span id="demo-hub-state">Scoped workspace · checkpoint #4</span>
          </div>
        </div>
        <svg class="flow-svg" viewBox="0 0 440 24" style="height:24px">
          <path class="flow-line-active" d="M220 0 L220 24"/>
        </svg>
      </div>

      <div class="demo-console">
        <div class="scenario-tabs" role="tablist" aria-label="${ar ? 'سيناريوهات المحاكاة' : 'Demo scenarios'}">
          ${scenarios.map((label, i) => `<button type="button" class="scenario-tab" role="tab" id="demo-tab-${i}" aria-controls="demo-console-panel" data-scenario="${i}" aria-selected="${i === 0 ? 'true' : 'false'}" tabindex="${i === 0 ? '0' : '-1'}">${esc(label)}</button>`).join('')}
        </div>
        <div class="console-body" id="demo-console-panel" role="tabpanel" aria-labelledby="demo-tab-0">
          <div class="prompt-bubble">
            <strong id="demo-prompt-client">ChatGPT → 2NAS</strong>
            <span id="demo-prompt-text"></span>
          </div>
          <div class="trace-list" id="demo-traces" aria-live="polite"></div>
          <div class="approval-sim" id="demo-approval-box" hidden>
            <div class="approval-sim-head">
              <span id="demo-approval-title"></span>
              <span class="mono" style="color:var(--warn)">30s → DENY</span>
            </div>
            <div class="approval-bar"><span id="demo-approval-bar"></span></div>
            <div class="cta-row">
              <button type="button" class="btn btn-primary btn-sm" id="demo-approve-btn">${ar ? 'موافقة' : 'Approve'}</button>
              <button type="button" class="btn btn-secondary btn-sm" id="demo-deny-btn">${ar ? 'رفض' : 'Deny'}</button>
              <button type="button" class="btn btn-ghost btn-sm" id="demo-timeout-btn">${ar ? 'محاكاة انتهاء المهلة' : 'Simulate Timeout'}</button>
            </div>
            <p id="demo-approval-result" style="margin:0;font-size:.84rem;color:var(--text-2)" role="status" aria-live="polite"></p>
          </div>
        </div>
        <div class="demo-foot">
          <span>${ar ? 'محاكاة توضيحية ثابتة — لا تُرسل أوامر حقيقية لجهازك.' : 'Static sandbox simulation — triggers no real device or network calls.'}</span>
          <a href="/activate${q}">${ar ? 'كيف يعمل الربط الحقيقي ←' : 'How real pairing works →'}</a>
        </div>
      </div>
      <script type="application/json" id="demo-fixtures">${demoFixtures(ar)}</script>
    </div>
  </div>
</section>

<section class="section section-border" id="journey">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'أربع خطوات واضحة من التنزيل إلى التشغيل' : 'Four clear steps from download to working'}</h2>
      <p>${ar ? 'لا توجد ملفات JSON يدوية، ولا مفاتيح مشتركَة في المثبّت، ولا تواصل مع الخادم قبل موافقتك الصريحة.' : 'No manual JSON config, no shared enrollment key in the installer, and zero relay contact until you explicitly link your device.'}</p>
    </div>
    <div class="grid-4">
      <div class="card">
        <div class="step-num">01</div>
        <h3>${ar ? 'نزّل وثبّت' : 'Download & Install'}</h3>
        <p>${ar ? 'اختر حزمة Windows أو macOS المستقلة مع بيئة التشغيل الكاملة وتحقّق من SHA-256.' : 'Install the standalone Windows or macOS package with bundled runtime and verify its SHA-256 checksum.'}</p>
      </div>
      <div class="card">
        <div class="step-num">02</div>
        <h3>${ar ? 'هوية محلية تلقائية' : 'Automatic Identity'}</h3>
        <p>${ar ? 'عند أول تشغيل يُولّد زوج مفاتيح Ed25519 محلياً ويُحمى بـ Windows DPAPI أو macOS Keychain.' : 'First launch generates a unique Ed25519 key pair wrapped by Windows DPAPI or macOS Keychain.'}</p>
      </div>
      <div class="card">
        <div class="step-num">03</div>
        <h3>${ar ? 'اربط واعتمد بالرمز' : 'Link & Approve Code'}</h3>
        <p>${ar ? 'فعّل «ربط هذا الحاسوب»، أضف رابط MCP في ChatGPT أو Claude، وأدخل رمز التأكيد ذي 8 خانات داخل التطبيق.' : 'Enable Link this PC, add the MCP URL in ChatGPT or Claude, and approve the one-time 8-character code inside the app.'}</p>
      </div>
      <div class="card">
        <div class="step-num">04</div>
        <h3>${ar ? 'اعمل ضمن صلاحياتك' : 'Work Within Scope'}</h3>
        <p>${ar ? 'تُنفّذ العمليات الاعتيادية في مجلداتك المعتمدة، وتطلب العمليات الحساسة موافقتك المباشرة.' : 'Routine workspace operations run cleanly inside allowed folders; sensitive requests pause for your explicit approval.'}</p>
      </div>
    </div>
  </div>
</section>

<section class="section section-border" id="features">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'القدرات العملية وحالات الاستخدام' : 'Features and everyday use cases'}</h2>
      <p>${ar ? 'ينفّذ المحرك المحلي الأعمال الفعلية على جهازك ضمن نطاقات معتمدة وسجل تدقيق قابل للمراجعة.' : 'The local daemon carries out real workspace tasks inside authorized roots with an auditable ledger.'}</p>
    </div>
    <div class="grid-2">
      <div class="card">
        <h3>${ar ? 'المساحات المعتمدة ونقاط الاستعادة' : 'Authorized Workspaces & Checkpoints'}</h3>
        <p style="margin:0">${ar ? 'قراءة وكتابة وتعديل الملفات داخل المجلدات التي تحددها فقط، مع Path Guard لحظر ملفات الأسرار (.env و.ssh)، وسجل تعديلات يتيح إنشاء نقاط استعادة والتراجع الآمن.' : 'Read, write, and patch files only inside explicit workspace roots. Path Guard blocks secret files (.env, .ssh, tokens), and every edit is journaled with conflict-safe checkpoints and rollback.'}</p>
      </div>
      <div class="card">
        <h3>${ar ? 'أدوات Git المحلية والأوامر المعتمدة' : 'Local Git & Verified Commands'}</h3>
        <p style="margin:0">${ar ? 'فحص حالة المستودع والفروقات والفروع وتثبيت التغييرات محلياً دون دفع صامت للخارج، وتشغيل أوامر تحقق مسمّاة (مثل npm test) بلا Shell مفتوح للعملاء البعيدين.' : 'Run local Git status, diffs, branches, and commits without silent network pushes, alongside named allowlisted commands (such as npm test) with no unrestricted remote shell.'}</p>
      </div>
      <div class="card">
        <h3>${ar ? 'التحكم بالمتصفح وسطح المكتب' : 'Browser & Desktop Control'}</h3>
        <p style="margin:0">${ar ? 'جلسات متصفح محمية ترفض العناوين الخاصة، وأتمتة سطح مكتب مقيّدة بالتطبيقات المسموحة مع لقطات شاشة، وموافقة بمهلة 30 ثانية تنتهي بالرفض، وإيقاف طوارئ فوري.' : 'Guarded headless browser steps that block private-network hosts, plus desktop control restricted to permitted apps with screenshots, 30-second deny-only approvals, and instant Emergency Stop.'}</p>
      </div>
      <div class="card">
        <h3>${ar ? 'نفق Relay معزول لكل جهاز' : 'Multi-Device Isolated Relay'}</h3>
        <p style="margin:0">${ar ? 'هوية Ed25519 مستقلة لكل جهاز (DPAPI / Keychain) ونفق Durable Object معزول لكل مستخدم، بحيث يرتبط كل تفويض OAuth 2.1 بجهاز واحد معتمد فقط.' : 'Independent per-device Ed25519 keys (DPAPI / Keychain) and isolated Durable Object tunnels per device, keeping every OAuth 2.1 grant strictly bound to the approved machine.'}</p>
      </div>
    </div>
  </div>
</section>

<section class="section section-border" id="proof">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'واجهة تطبيق حقيقية، لا لقطات تسويقية مصطنعة' : 'Real desktop application, verified from the build'}</h2>
      <p>${ar ? 'لقطة فعلية من واجهة NAS Agent Pro (من ملف اختبار معزول بلا أي مسارات شخصية) تُظهر الهوية المحلية ومفتاح الربط المُغلق افتراضياً قبل موافقتك.' : 'Captured directly from the real Electron application (isolated test profile, no personal paths or secrets), showing local device identity and the default-off remote link switch.'}</p>
    </div>
    <div class="proof-grid">
      <figure class="window-frame" style="margin:0">
        <div class="window-chrome">
          <div class="window-dots"><span></span><span></span><span></span></div>
          <span class="mono">NAS Agent Pro UI · ${ar ? 'شاشة الربط (وضع معزول)' : 'Connect screen (isolated test profile)'}</span>
        </div>
        <img src="${ar ? '/assets/proof-ar.jpg' : '/assets/proof-en.jpg'}" alt="${ar ? 'لقطة حقيقية لشاشة الربط في تطبيق NAS Agent Pro تُظهر الهوية المحلية وزر ربط هذا الحاسوب' : 'Actual screenshot of the NAS Agent Pro Connect screen showing local Ed25519 identity and the Link this PC control'}" width="960" height="600" decoding="async">
        <figcaption class="proof-caption">${ar ? 'ملف اختبار معزول (هوية e86bd04f): لا يغادر المفتاح الخاص الجهاز، ولا يُرسل شيء إلى الـ Relay قبل الضغط على «ربط هذا الحاسوب».' : 'Isolated test profile (device e86bd04f): private key stays protected on-device, and nothing contacts the relay before clicking Link this PC.'}</figcaption>
      </figure>
      <div style="display:grid;gap:16px">
        <div class="card">
          <span class="status-pill pill-ok" style="margin-bottom:10px">${ar ? 'مُتحقّق آلياً' : 'Verified in Test Suite'}</span>
          <h3>${ar ? 'ضمانات التشغيل والجودة' : 'Verified Engineering Gates'}</h3>
          <p style="margin-bottom:0">${ar ? '316 اختبار محرك، 543 اختبار واجهة، و5 مجموعات اختبارات Relay في workerd تتحقق من عزل الأجهزة، إيقاف الطوارئ، ومنع التراجع في التحديثات.' : '316 engine tests, 543 desktop UI tests, and 5 workerd relay suites verify tenant isolation, emergency stop, Path Guard, and signed update enforcement.'}</p>
        </div>
        <div class="card">
          <span class="status-pill pill-warn" style="margin-bottom:10px">${ar ? 'شفافية الحالة' : 'Honest Release Status'}</span>
          <h3>${ar ? 'ما لم يُختبر بعد' : 'What Is Still Pending'}</h3>
          <p style="margin-bottom:0">${ar ? 'التنصيب الجديد على جهاز Windows نظيف بالكامل واختبار macOS على جهاز Mac فعلي قيد التحقق، وتوقيع Windows ذاتي حالياً بينما حزم macOS بتوقيع Ad-hoc دون توثيق Apple بعد.' : 'Fresh install on a separate clean Windows PC and physical macOS hardware verification are pending. Windows uses a self-signed Authenticode cert; macOS DMGs are ad-hoc signed pending Apple Notarization.'}</p>
        </div>
      </div>
    </div>
  </div>
</section>

<section class="section section-border" id="integrations">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'اربط عملاء الذكاء الاصطناعي المعتمدين' : 'Connect your AI clients via MCP'}</h2>
      <p>${ar ? 'نقطة اتصال واحدة رسمية عبر OAuth 2.1 وPKCE، مع عزل كامل بين الأجهزة والحسابات.' : 'One official OAuth 2.1 + PKCE MCP endpoint with strict per-device grant isolation.'}</p>
    </div>
    ${integrationsSectionHtml(ar, origin)}
  </div>
</section>

<section class="section section-border" id="install">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? `تنزيل الإصدار المستقر ${esc(ver)}` : `Download Stable ${esc(ver)}`}</h2>
      <p>${ar ? 'اختر نظام التشغيل والمعمارية لعرض الحزمة الرسمية، بصمة SHA-256، وحالة التوقيع الدقيقة لكل منصة.' : 'Select your OS and architecture for exact release files, SHA-256 checksums, and accurate platform signing status.'}</p>
    </div>
    ${downloadSectionHtml(ar, release, repo, origin)}
  </div>
</section>

<section class="section section-border" id="security">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'حدود واضحة للأمان والخصوصية' : 'Clear security and privacy boundaries'}</h2>
      <p>${ar ? 'لا وعود مطلقة ولا تعتيم: إليك بالضبط ما يبقى على جهازك وما يمر عبر الـ Relay.' : 'No absolute marketing claims: here is exactly what stays local, what crosses the relay, and how you keep control.'}</p>
    </div>
    <div class="grid-3">
      <div class="card">
        <h3>${ar ? 'ما يبقى محلياً على جهازك' : 'What stays on your machine'}</h3>
        <p style="margin:0">${ar ? 'ملفات مشاريعك، سجل الجلسات، والمفتاح الخاص Ed25519 (محمي بـ Windows DPAPI أو macOS Keychain). لا يرفع الـ Relay ملفاتك ولا يخزّنها.' : 'Your project files, local workbench history, and Ed25519 private key (wrapped by Windows DPAPI or macOS Keychain). The relay stores no workspace files.'}</p>
      </div>
      <div class="card">
        <h3>${ar ? 'ما يمر عبر الـ Relay والمزوّد' : 'What crosses the relay & AI provider'}</h3>
        <p style="margin:0">${ar ? 'يمرر agent.nascw.net طلبات MCP المشفّرة عبر TLS فقط أثناء تفعيل الربط، ويخزّن المفتاح العام للجهاز وتفويضات OAuth. بيانات المحادثة مع ChatGPT أو Claude تخضع لسياسة مزوّدك.' : 'agent.nascw.net relays TLS-encrypted MCP JSON-RPC frames only while linked, storing your device public key and OAuth grants. Content sent to ChatGPT or Claude is governed by your AI provider.'}</p>
      </div>
      <div class="card">
        <h3>${ar ? 'رفض عند المهلة وإيقاف فوري' : 'Deny-on-timeout & emergency stop'}</h3>
        <p style="margin:0">${ar ? 'تُمنع ملفات الأسرار (.env و.ssh وغيرها) عبر Path Guard، والعد التنازلي للموافقة يرفض تلقائياً عند الصفر، كما يوقف زر الطوارئ أو إلغاء الربط الوصول فوراً.' : 'Path Guard blocks credential files (.env, .ssh, tokens). The 30s approval countdown is strictly deny-only, and Halt / Unlink cuts access immediately.'}</p>
      </div>
    </div>
  </div>
</section>

<section class="section section-border" id="faq">
  <div class="wrap">
    <div class="section-head">
      <h2>${ar ? 'الأسئلة الشائعة' : 'Frequently asked questions'}</h2>
    </div>
    <div class="faq-list">
      <details class="faq-item">
        <summary>${ar ? 'هل أحتاج إلى تثبيت Node.js أو Git مسبقاً؟' : 'Do I need Node.js or Git pre-installed?'}</summary>
        <div class="faq-body">${ar ? 'لا. حزم Windows وmacOS تتضمن بيئة Node.js 24 والواجهة الرسومية كاملة. تحتاج إلى Git فقط إذا فعّلت أدوات Git لمشاريعك.' : 'No. Both Windows and macOS installers bundle Node.js 24 and the desktop application. Git is only needed if you choose to enable Git workspace tools.'}</div>
      </details>
      <details class="faq-item">
        <summary>${ar ? 'لماذا قد يظهر تحذير SmartScreen على Windows أو Gatekeeper على macOS؟' : 'Why might Windows SmartScreen or macOS Gatekeeper show a warning?'}</summary>
        <div class="faq-body">${ar ? `لأن الإصدار ${esc(ver)} موقّع حالياً بشهادة NAS CodeWorks الذاتية على Windows وبتوقيع Ad-hoc على macOS (دون شهادة CA تجارية أو Apple Notarization بعد). تحقّق دائماً من SHA-256 المنشور في SHA256SUMS.txt قبل التشغيل.` : `Release ${esc(ver)} currently uses a self-signed Authenticode certificate on Windows and ad-hoc signing on macOS (commercial CA signing and Apple Notarization are not yet enabled). Always verify the SHA-256 hash from SHA256SUMS.txt before launching.`}</div>
      </details>
      <details class="faq-item">
        <summary>${ar ? 'هل يطلب التطبيق كلمة مرور ChatGPT أو Claude؟' : 'Does NAS Agent Pro ever ask for my ChatGPT or Claude password?'}</summary>
        <div class="faq-body">${ar ? 'أبداً. يتم الربط عبر OAuth 2.1 + PKCE في متصفحك مع رمز تأكيد أحادي الاستخدام يُعتمد داخل تطبيق NAS Agent Pro على جهازك.' : 'Never. Authorization uses OAuth 2.1 + PKCE in your browser with a one-time pairing code approved inside NAS Agent Pro on your own device.'}</div>
      </details>
      <details class="faq-item">
        <summary>${ar ? 'كيف تحافظ التحديثات التلقائية على الأمان وهوية الجهاز؟' : 'How do signed updates protect security and preserve device identity?'}</summary>
        <div class="faq-body">${ar ? 'على Windows، تتحقق التحديثات التلقائية من توقيع Ed25519 على ملف manifest للقناة نفسها (Stable) مع منع الرجوع لإصدار أقدم ومطابقة SHA-256، وتُبقي ملفات البيانات والهوية والصلاحيات كما هي. أما على macOS، فيُنزل المستخدم حزمة DMG المتحقّق منها ويسحب التطبيق إلى Applications ريثما يكتمل توثيق Apple Notarization.' : 'On Windows, automated verified updates check the Ed25519 manifest signature for the fixed Stable channel, enforce strict version upgrades (no downgrades), and verify SHA-256 while preserving identity, settings, and permissions. On macOS, updates currently download verified DMG packages for drag-to-Applications upgrade pending Apple Notarization.'}</div>
      </details>
      <details class="faq-item">
        <summary>${ar ? 'كيف أوقف الوصول البعيد فوراً إذا أردت؟' : 'How can I revoke remote access immediately?'}</summary>
        <div class="faq-body">${ar ? 'اضغط «إلغاء ربط هذا الحاسوب» في شاشة Connect أو فعّل مفتاح الإيقاف الطارئ (Halt)، ويمكنك إلغاء كل تفويضات OAuth عبر الأمر remote-revoke.' : 'Click Unlink this PC on the Connect screen or flip the Halt switch in the app. You can also revoke all active OAuth grants immediately with remote-revoke.'}</div>
      </details>
    </div>
  </div>
</section>
`;
    return layout({
      lang,
      title: ar ? 'ذكاؤك الاصطناعي يعمل في مساحة عملك' : 'Your AI, working in your workspace',
      desc: ar ? 'NAS Agent Pro (2NAS) من NAS CodeWorks — طبقة التنفيذ المحلية لـ ChatGPT وClaude على Windows وmacOS عبر MCP وOAuth 2.1.' : 'NAS Agent Pro (2NAS) by NAS CodeWorks — standalone local execution platform for ChatGPT & Claude on Windows and macOS via MCP and OAuth 2.1.',
      path,
      origin,
      version: ver,
      body,
    });
  }

  // ---- /downloads ----
  if (path === '/downloads') {
    const body = `
<section class="sub-hero">
  <div class="wrap">
    <div class="eyebrow"><span class="eyebrow-dot"></span><span>${ar ? `الإصدار المستقر ${esc(ver)}` : `Stable Release ${esc(ver)}`}</span></div>
    <h1>${ar ? 'التنزيلات الرسمية' : 'Official Downloads'}</h1>
    <p class="lead">${ar ? 'حزم مستقلة لنظامي Windows وmacOS من مستودع GitHub الرسمي مع بصمات SHA-256 وبيان توقيع واضح لكل منصة.' : 'Standalone Windows and macOS packages published on GitHub Releases with SHA-256 checksums and transparent signing status per platform.'}</p>
  </div>
</section>
<section class="section section-tight">
  <div class="wrap">${downloadSectionHtml(ar, release, repo, origin)}</div>
</section>`;
    return layout({ lang, title: ar ? 'التنزيلات الرسمية' : 'Official Downloads', desc: `Download NAS Agent Pro ${ver} for Windows x64, macOS Apple Silicon (ARM64), and macOS Intel (x64).`, path, origin, version: ver, body });
  }

  // ---- /activate ----
  if (path === '/activate') {
    const code = (url.searchParams.get('code') ?? '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 9);
    const body = `
<section class="sub-hero">
  <div class="wrap">
    <div class="eyebrow"><span class="eyebrow-dot"></span><span>OAuth 2.1 + PKCE · ${ar ? 'تفعيل آمن' : 'Verified Pairing'}</span></div>
    <h1>${ar ? 'تفعيل وربط الجهاز' : 'Device Activation'}</h1>
    <p class="lead">${ar ? 'يُثبت الربط ملكيتك للجهاز عبر رمز تأكيد مؤقت صالح لمرة واحدة لمدة 10 دقائق يُدخل داخل تطبيق NAS Agent Pro — دون كلمات مرور ودون مفاتيح مشتركة.' : 'Device pairing proves ownership with a single-use 8-character code valid for 10 minutes, confirmed inside NAS Agent Pro on your machine.'}</p>
    ${code ? `<div class="panel-box" style="max-width:460px;margin-top:20px"><p style="margin-bottom:8px">${ar ? 'رمز التفعيل الحالي:' : 'Current pairing code:'}</p><pre class="code-block" style="font-size:1.6rem;text-align:center;letter-spacing:.14em">${esc(code)}</pre></div>` : ''}
  </div>
</section>
<section class="section section-tight">
  <div class="wrap">
    <div class="grid-2">
      <div class="card"><div class="step-num">01</div><h3>${ar ? 'افتح شاشة Connect في التطبيق' : 'Open Connect in NAS Agent Pro'}</h3><p>${ar ? 'تأكد أن المحرك يعمل وأن هوية الجهاز التشفيرية قد أُنشئت محلياً.' : 'Confirm the local engine is running and your Ed25519 device identity is present.'}</p></div>
      <div class="card"><div class="step-num">02</div><h3>${ar ? 'أكّد «ربط هذا الحاسوب»' : 'Confirm Link this PC'}</h3><p>${ar ? 'وافق في مربع الحوار الأصلي للنظام لتسجيل المفتاح العام لجهازك لدى agent.nascw.net.' : 'Approve the native OS dialog to register this device public key with agent.nascw.net.'}</p></div>
      <div class="card"><div class="step-num">03</div><h3>${ar ? 'أضف رابط MCP في ChatGPT أو Claude' : 'Add the MCP endpoint in ChatGPT or Claude'}</h3><p>${ar ? 'استخدم https://agent.nascw.net/mcp وابدأ مصادقة OAuth 2.1.' : 'Use https://agent.nascw.net/mcp and start the OAuth 2.1 authorization flow.'}</p></div>
      <div class="card"><div class="step-num">04</div><h3>${ar ? 'أدخل رمز التأكيد واضغط موافقة' : 'Enter the pairing code & approve'}</h3><p>${ar ? 'أدخل الرمز المكوّن من 8 خانات داخل التطبيق ليكتمل الربط تلقائياً وتظهر حالة Connected.' : 'Type the 8-character code into the app to complete linking automatically.'}</p></div>
    </div>
    <div class="cta-row" style="margin-top:28px">
      <a class="btn btn-primary" href="/connect${q}">${ar ? 'إعداد ChatGPT وClaude' : 'ChatGPT & Claude Setup'}</a>
      <a class="btn btn-secondary" href="/devices${q}">${ar ? 'فحص حالة جهاز' : 'Check Device Status'}</a>
    </div>
  </div>
</section>`;
    return layout({ lang, title: ar ? 'تفعيل الجهاز' : 'Device Activation', desc: 'Activate and pair your Windows or macOS device with NAS Agent Pro via OAuth 2.1.', path, origin, version: ver, body });
  }

  // ---- /connect ----
  if (path === '/connect') {
    const body = `
<section class="sub-hero">
  <div class="wrap">
    <div class="eyebrow"><span class="eyebrow-dot"></span><span>MCP · Streamable HTTP · OAuth 2.1</span></div>
    <h1>${ar ? 'ربط ChatGPT وClaude' : 'Connect ChatGPT & Claude'}</h1>
    <p class="lead">${ar ? 'إرشادات الإعداد الدقيقة لكل عميل مدعوم باستخدام النطاق الرسمي agent.nascw.net.' : 'Exact setup steps for each supported AI client using the official agent.nascw.net endpoint.'}</p>
  </div>
</section>
<section class="section section-tight">
  <div class="wrap">${integrationsSectionHtml(ar, origin)}</div>
</section>`;
    return layout({ lang, title: ar ? 'ربط الخدمات' : 'Connect AI Clients', desc: 'Connect ChatGPT, Claude, Claude Desktop, and Claude Code to NAS Agent Pro.', path, origin, version: ver, body });
  }

  // ---- /devices ----
  if (path === '/devices') {
    const body = `
<section class="sub-hero">
  <div class="wrap">
    <h1>${ar ? 'إدارة وفحص حالة الجهاز' : 'Device Management & Status'}</h1>
    <p class="lead">${ar ? 'تُدار المفاتيح والتفويضات محلياً من جهازك (تدوير المفتاح، إلغاء التفويض، إلغاء التسجيل). يمكنك التحقق من حالة نفق جهاز معيّن باستخدام معرّفه الكامل (32 خانة ست عشرية).' : 'Keys and grants are managed locally on your device. Check whether a specific device tunnel is currently online using its full 32-character hex Device ID.'}</p>
  </div>
</section>
<section class="section section-tight">
  <div class="wrap grid-2">
    <div class="card">
      <h3>${ar ? 'فحص اتصال نفق الجهاز' : 'Check Live Tunnel Status'}</h3>
      <form id="dev-form" class="cta-row" style="margin-top:14px" data-online="${esc(ar ? 'الجهاز متصل بالـ Relay حالياً.' : 'Device is currently connected to the relay.')}" data-offline="${esc(ar ? 'الجهاز غير متصل حالياً.' : 'Device is currently offline.')}" data-error="${esc(ar ? 'تعذّر فحص الحالة.' : 'Status check failed.')}">
        <label class="skip" for="dev-id">${ar ? 'معرّف الجهاز' : 'Device ID'}</label>
        <input id="dev-id" class="input-field mono" dir="ltr" maxlength="32" placeholder="32-char hex device id" pattern="[a-fA-F0-9]{32}" required>
        <button class="btn btn-primary" type="submit">${ar ? 'فحص الحالة' : 'Check Status'}</button>
      </form>
      <p id="dev-out" role="status" aria-live="polite" style="margin-top:14px;font-weight:600"></p>
    </div>
    <div class="card">
      <h3>${ar ? 'عزل الأجهزة والحسابات' : 'Device & Tenant Isolation'}</h3>
      <p style="margin:0">${ar ? 'لا يعرض هذا الموقع قوائم أجهزة المستخدمين الآخرين. يعمل كل جهاز في Durable Object مستقل ولا يمكن لتفويض OAuth معتمد لجهاز A الوصول إلى جهاز B.' : 'This portal never lists other users’ devices. Every device uses an isolated Durable Object tunnel and OAuth grants approved on device A can never reach device B.'}</p>
    </div>
  </div>
</section>`;
    return layout({ lang, title: ar ? 'حالة الجهاز' : 'Device Status', desc: 'Check live tunnel status for your NAS Agent Pro device.', path, origin, version: ver, body });
  }

  // ---- /permissions ----
  if (path === '/permissions') {
    const scopes = ar
      ? [['الوصول للمشاريع', 'مجلدات مصرح بها صراحةً فقط؛ كل ما خارجها مرفوض افتراضياً.'], ['قراءة وكتابة الملفات', 'تعديلات مُسجّلة مع نقاط استعادة وتراجع آمن عند التعارض.'], ['عمليات Git', 'عمليات محلية مع حظر تلقائي لملفات الأسرار وبيانات الاعتماد.'], ['أدوات التطوير والجلسات', 'أوامر مسمّاة داخل مساحة العمل المعتمدة دون Shell مفتوح.'], ['المتصفح وسطح المكتب', 'مقيّد بالتطبيقات المسموحة والعناوين العامة مع إيقاف طوارئ فوري.'], ['الاتصال البعيد والتحديثات', 'مغلق افتراضياً حتى توافق؛ تحديثات موقّعة بـ Ed25519 مع منع التراجع.']]
      : [['Project Access', 'Explicitly allowed workspace folders only; everything outside is denied by default.'], ['File Read & Write', 'Journaled edits with checkpoints and conflict-safe rollback.'], ['Git Operations', 'Local repository operations with automatic secret-file blocking.'], ['Development Tools & Sessions', 'Named commands inside authorized workspaces; no unrestricted remote shell.'], ['Browser & Desktop Control', 'Restricted to permitted apps and public URLs with instant emergency stop.'], ['Remote Link & Signed Updates', 'Off by default until consented; Ed25519-signed updates with downgrade protection.']];
    const body = `
<section class="sub-hero">
  <div class="wrap">
    <h1>${ar ? 'الأمان ومركز الصلاحيات' : 'Security & Permissions Center'}</h1>
    <p class="lead">${ar ? 'تُدار كل الصلاحيات محلياً من جهازك. لا يطلب التطبيق صلاحيات Administrator أو Root افتراضياً، وينتهي عدّاد الموافقة على العمليات الحساسة بالرفض دائماً.' : 'All permissions live on your machine. Administrator/Root privileges are never requested by default, and the sensitive-action countdown always defaults to Deny.'}</p>
  </div>
</section>
<section class="section section-tight">
  <div class="wrap grid-3">${scopes.map(([t, d]) => `<div class="card"><h3>${esc(t!)}</h3><p style="margin:0">${esc(d!)}</p></div>`).join('')}</div>
</section>`;
    return layout({ lang, title: ar ? 'الأمان والصلاحيات' : 'Security & Permissions', desc: 'Permissions model, Path Guard, deny-on-timeout approvals, and emergency stop in NAS Agent Pro.', path, origin, version: ver, body });
  }

  // ---- /privacy ----
  if (path === '/privacy') {
    const body = `
<section class="sub-hero"><div class="wrap"><h1>${ar ? 'سياسة الخصوصية' : 'Privacy Policy'}</h1><p class="lead">${ar ? 'الناشر: NAS CodeWorks · المنتج: NAS Agent Pro (2NAS)' : 'Publisher: NAS CodeWorks · Product: NAS Agent Pro (2NAS)'}</p></div></section>
<section class="section section-tight"><div class="wrap grid-2">
  <div class="card"><h3>${ar ? 'التصميم المحلي أولاً' : 'Local-First Storage'}</h3><p>${ar ? 'تبقى ملفات مشاريعك وسجلاتك والمفتاح الخاص للجهاز على حاسوبك فقط، محمية عبر Windows DPAPI أو macOS Keychain ولا تغادر الجهاز.' : 'Your files, logs, and device private key remain on your computer, wrapped by Windows DPAPI or macOS Keychain, and never leave your machine.'}</p></div>
  <div class="card"><h3>${ar ? 'دور الـ Relay والمزوّد الخارجي' : 'Relay & AI Provider Scope'}</h3><p>${ar ? 'يمرّر agent.nascw.net رسائل MCP المشفّرة عبر TLS فقط أثناء تفعيل الربط، ويحتفظ بالمفتاح العام وتفويضات OAuth وعدادات حماية ضد الإغراق (تجزئة عنوان الشبكة). البيانات المرسلة إلى ChatGPT أو Claude تخضع لسياسات OpenAI أو Anthropic. لا نجمع كلمات مرورك أبداً.' : 'agent.nascw.net forwards TLS-encrypted MCP messages only while linked, storing your device public key, OAuth grants, and short-lived hashed rate-limit counters. Content exchanged with ChatGPT or Claude is subject to OpenAI/Anthropic policies. We never collect third-party passwords.'}</p></div>
</div></section>`;
    return layout({ lang, title: ar ? 'سياسة الخصوصية' : 'Privacy Policy', desc: 'Privacy policy for NAS Agent Pro (2NAS) by NAS CodeWorks.', path, origin, version: ver, body });
  }

  // ---- /terms ----
  if (path === '/terms') {
    const body = `
<section class="sub-hero"><div class="wrap"><h1>${ar ? 'شروط الاستخدام' : 'Terms of Service'}</h1><p class="lead">${ar ? 'الناشر: NAS CodeWorks · المنتج: NAS Agent Pro (2NAS)' : 'Publisher: NAS CodeWorks · Product: NAS Agent Pro (2NAS)'}</p></div></section>
<section class="section section-tight"><div class="wrap grid-2">
  <div class="card"><h3>${ar ? 'مسؤولية التشغيل المحلي' : 'Local Execution Responsibility'}</h3><p>${ar ? 'ينفّذ NAS Agent Pro العمليات محلياً على جهازك ضمن الصلاحيات التي تعتمدها بنفسك. أنت مسؤول عن اختيار المجلدات والتطبيقات والأدوات المصرح بها وعن الالتزام بشروط منصات الذكاء الاصطناعي التي تربطها.' : 'NAS Agent Pro runs locally strictly within the permissions you approve. You are responsible for reviewing allowed workspaces, applications, and tools and for complying with the terms of connected AI platforms.'}</p></div>
  <div class="card"><h3>${ar ? 'إلغاء التفويض والتوقف الفوري' : 'Revocation & Stop Controls'}</h3><p>${ar ? 'يمكنك في أي لحظة قطع الربط البعيد أو إلغاء جميع تفويضات OAuth أو تفعيل إيقاف الطوارئ من داخل التطبيق أو سطر الأوامر.' : 'You may unlink your device, revoke all OAuth grants, or activate Emergency Stop at any time from the desktop app or CLI.'}</p></div>
</div></section>`;
    return layout({ lang, title: ar ? 'شروط الاستخدام' : 'Terms of Service', desc: 'Terms of Service for NAS Agent Pro (2NAS) by NAS CodeWorks.', path, origin, version: ver, body });
  }

  // ---- /support ----
  if (path === '/support') {
    const body = `
<section class="sub-hero"><div class="wrap"><h1>${ar ? 'الدعم الفني' : 'Technical Support'}</h1><p class="lead">${ar ? 'الإبلاغ عن الأعطال، استكشاف الأخطاء، والتحقق من حالة الخدمة لـ NAS Agent Pro (2NAS).' : 'Issue reporting, troubleshooting, and live service checks for NAS Agent Pro (2NAS).'}</p></div></section>
<section class="section section-tight"><div class="wrap grid-2">
  <div class="card"><h3>${ar ? 'بلاغات الأعطال والمشاكل' : 'Bug Reports & Issues'}</h3><p>${ar ? 'افتح بلاغاً في مستودع GitHub الرسمي مرفقاً برقم الإصدار ونظام التشغيل دون تضمين أي مفاتيح أو أسرار.' : 'Open an issue on the official GitHub repository including your app version and OS (never include secrets or tokens).'}</p><div class="cta-row"><a class="btn btn-primary" href="https://github.com/${esc(repo)}/issues" rel="noopener">GitHub Issues</a></div></div>
  <div class="card"><h3>${ar ? 'نقاط التحقق الفورية' : 'Live Service Endpoints'}</h3><p>${ar ? 'تحقّق مباشرة من جاهزية الـ Relay وخدمة التحديثات الرسمية:' : 'Verify the relay and centralized update service directly:'}</p><div class="cta-row"><a class="btn btn-secondary" href="/health">/health</a><a class="btn btn-secondary" href="/updates">/updates</a><a class="btn btn-secondary" href="/devices${q}">${ar ? 'فحص جهاز' : 'Check Device'}</a></div></div>
</div></section>`;
    return layout({ lang, title: ar ? 'الدعم الفني' : 'Support', desc: 'Technical support and service status for NAS Agent Pro (2NAS).', path, origin, version: ver, body });
  }

  return null;
}
