// Flagship design system CSS for NAS Agent Pro (2NAS) official product website.
// Palette derived directly from canonical ui/build/nas-agent-pro.ico:
//   Canvas: obsidian-graphite #080c12 | Surface: #0e1520 / #131d2b | Accent: luminous aqua-cyan #45e3d0 / #2dd4bf | Amber glint: #f59e0b
// Full RTL/LTR mirroring via CSS logical properties; prefers-reduced-motion respected globally.

export const PORTAL_CSS = `
:root{
  color-scheme:dark;
  --bg:#080c12;
  --bg-elev:#0c121b;
  --surface:#0f1723;
  --surface-2:#141f2e;
  --border:rgba(148,163,184,.14);
  --border-strong:rgba(148,163,184,.24);
  --text:#f1f5f9;
  --text-2:#cbd5e1;
  --muted:#94a3b8;
  --accent:#45e3d0;
  --accent-strong:#2dd4bf;
  --accent-dim:rgba(69,227,208,.11);
  --accent-border:rgba(69,227,208,.34);
  --ok:#34d399;
  --warn:#f59e0b;
  --danger:#f87171;
  --radius-sm:8px;
  --radius:14px;
  --radius-lg:20px;
  --shadow:0 24px 64px rgba(0,0,0,.48);
  --max:1240px;
  --font-en:"Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  --font-ar:"IBM Plex Sans Arabic","Segoe UI",Tahoma,system-ui,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Consolas,monospace;
}
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
html{scroll-behavior:smooth;-webkit-text-size-adjust:100%}
body{
  margin:0;
  background:var(--bg);
  color:var(--text);
  font-family:var(--font-en);
  font-size:17px;
  line-height:1.65;
  overflow-x:clip;
  -webkit-font-smoothing:antialiased;
}
html[lang="ar"] body{font-family:var(--font-ar)}
a{color:var(--accent);text-decoration:none;transition:color .16s ease}
a:hover{color:#7ef9e8;text-decoration:none}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:6px}
.skip{
  position:absolute;inset-inline-start:16px;top:-64px;z-index:100;
  background:var(--accent);color:#041318;font-weight:700;padding:10px 16px;border-radius:10px;
}
.skip:focus{top:14px}
.wrap{width:100%;max-width:var(--max);margin:0 auto;padding-inline:24px}

/* ---- Header ---- */
.site-header{
  position:sticky;top:0;z-index:40;
  background:rgba(8,12,18,.82);
  backdrop-filter:blur(14px);
  border-bottom:1px solid var(--border);
}
.header-inner{
  display:flex;align-items:center;justify-content:space-between;gap:18px;
  min-height:70px;
}
.brand{
  display:inline-flex;align-items:center;gap:11px;color:var(--text);
  font-weight:700;font-size:1.05rem;letter-spacing:-.015em;flex:none;
}
.brand:hover{color:var(--text)}
.brand-icon{
  width:34px;height:34px;border-radius:9px;
  background:linear-gradient(145deg,#101d2b,#070e17);
  border:1px solid rgba(69,227,208,.25);
  padding:3px;object-fit:contain;flex:none;
  box-shadow:0 4px 14px rgba(0,0,0,.35);
}
.brand-pill{
  font-size:.72rem;font-weight:700;letter-spacing:.04em;
  padding:2px 8px;border-radius:999px;
  border:1px solid var(--border-strong);color:var(--muted);
  background:rgba(255,255,255,.03);
}
.nav-links{
  display:flex;align-items:center;gap:4px;
}
.nav-links a{
  color:var(--muted);font-size:.93rem;font-weight:500;
  padding:8px 12px;border-radius:9px;transition:background .15s,color .15s;
  white-space:nowrap;
}
.nav-links a:hover,.nav-links a[aria-current="page"]{
  color:var(--text);background:rgba(255,255,255,.05);
}
.header-actions{display:flex;align-items:center;gap:10px;flex:none}
.lang-btn{
  display:inline-flex;align-items:center;justify-content:center;
  min-height:38px;padding:0 12px;border-radius:9px;
  border:1px solid var(--border-strong);background:rgba(255,255,255,.02);
  color:var(--text-2);font-size:.86rem;font-weight:600;
}
.lang-btn:hover{border-color:var(--accent-border);color:var(--text);background:var(--accent-dim)}
.menu-btn{
  display:none;align-items:center;justify-content:center;
  width:42px;height:42px;border-radius:10px;
  border:1px solid var(--border-strong);background:var(--surface);color:var(--text);cursor:pointer;
}
.mobile-drawer{
  display:none;border-top:1px solid var(--border);background:var(--bg-elev);padding:16px 24px 22px;
}
.mobile-drawer.open{display:block}
.mobile-drawer nav{display:grid;gap:6px}
.mobile-drawer a{
  display:flex;align-items:center;min-height:44px;padding:8px 12px;border-radius:10px;
  color:var(--text-2);font-weight:500;
}
.mobile-drawer a:hover,.mobile-drawer a[aria-current="page"]{background:var(--surface);color:var(--text)}

/* ---- Buttons ---- */
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:9px;
  min-height:46px;padding:0 22px;border-radius:11px;border:1px solid transparent;
  font-family:inherit;font-size:.95rem;font-weight:700;cursor:pointer;
  transition:transform .14s ease,filter .16s ease,border-color .16s ease,background .16s ease;
  white-space:nowrap;
}
.btn-sm{min-height:38px;padding:0 15px;font-size:.88rem;border-radius:9px}
.btn-primary{
  background:linear-gradient(180deg,#52edd9 0%,#2dd4bf 100%);
  color:#04151b;box-shadow:0 8px 26px rgba(45,212,191,.22);
}
.btn-primary:hover{color:#04151b;filter:brightness(1.06);transform:translateY(-1px)}
.btn-secondary{
  background:var(--surface);color:var(--text);border-color:var(--border-strong);
}
.btn-secondary:hover{color:var(--text);border-color:var(--accent-border);background:var(--surface-2)}
.btn-ghost{
  background:transparent;color:var(--text-2);border-color:var(--border);
}
.btn-ghost:hover{color:var(--text);border-color:var(--border-strong);background:rgba(255,255,255,.04)}

/* ---- Typography & Sections ---- */
.section{padding-block:96px;position:relative}
.section-tight{padding-block:64px}
.section-border{border-top:1px solid var(--border)}
.eyebrow{
  display:inline-flex;align-items:center;gap:8px;
  font-size:.82rem;font-weight:600;letter-spacing:.03em;
  padding:5px 13px;border-radius:999px;
  border:1px solid var(--accent-border);background:var(--accent-dim);color:#7ef9e8;
  margin-bottom:20px;
}
.eyebrow-dot{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px var(--accent)}
h1.display{
  margin:0 0 22px;
  font-size:clamp(2.65rem,5.2vw,4.35rem);
  font-weight:800;line-height:1.06;letter-spacing:-.035em;color:#f8fafc;
}
html[lang="ar"] h1.display{
  font-size:clamp(2.2rem,4.4vw,3.65rem);
  line-height:1.2;letter-spacing:0;
}
.accent{color:var(--accent)}
.lead{
  margin:0 0 30px;
  font-size:clamp(1.06rem,1.5vw,1.22rem);
  line-height:1.62;color:var(--muted);max-width:58ch;
}
.section-head{max-width:740px;margin-bottom:44px}
.section-head h2{
  margin:0 0 14px;
  font-size:clamp(1.85rem,3.4vw,3.05rem);
  font-weight:800;line-height:1.12;letter-spacing:-.03em;color:#f8fafc;
}
html[lang="ar"] .section-head h2{font-size:clamp(1.7rem,3vw,2.65rem);line-height:1.25;letter-spacing:0}
.section-head p{margin:0;font-size:1.06rem;color:var(--muted);line-height:1.65}
h3{margin:0 0 10px;font-size:1.15rem;font-weight:700;color:var(--text)}
p{margin:0 0 14px;color:var(--muted)}
code,.mono{direction:ltr;unicode-bidi:isolate;font-family:var(--mono);font-size:.87rem}

/* ---- Hero ---- */
.hero-section{
  padding-block:74px 88px;
  background:
    radial-gradient(ellipse 56% 52% at 76% 28%, rgba(45,212,191,.11), transparent 72%),
    radial-gradient(ellipse 40% 36% at 18% 12%, rgba(56,189,248,.06), transparent 68%);
}
html[lang="ar"] .hero-section{
  background:
    radial-gradient(ellipse 56% 52% at 24% 28%, rgba(45,212,191,.11), transparent 72%),
    radial-gradient(ellipse 40% 36% at 82% 12%, rgba(56,189,248,.06), transparent 68%);
}
.hero-grid{
  display:grid;grid-template-columns:minmax(0,1.04fr) minmax(0,1fr);
  gap:48px;align-items:center;
}
.hero-grid > *,.proof-grid > *,.grid-2 > *,.grid-3 > *,.grid-4 > *,.footer-grid > *{min-width:0}
.cta-row{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.hero-facts{
  display:flex;flex-wrap:wrap;gap:10px 22px;margin-top:28px;
  padding-top:22px;border-top:1px solid var(--border);
  font-size:.88rem;color:var(--muted);
}
.hero-facts span{display:inline-flex;align-items:center;gap:7px}
.hero-facts i{width:6px;height:6px;border-radius:50%;background:var(--accent);display:inline-block}

/* ---- Interactive Hero Stage ---- */
.demo-stage{
  background:linear-gradient(180deg,rgba(15,23,35,.95) 0%,rgba(9,14,22,.98) 100%);
  border:1px solid var(--border-strong);border-radius:var(--radius-lg);
  padding:20px;box-shadow:var(--shadow);position:relative;overflow:hidden;
}
.demo-stage::before{
  content:"";position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(circle at 50% 42%, rgba(69,227,208,.09), transparent 58%);
}
.demo-top{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  margin-bottom:14px;flex-wrap:wrap;position:relative;z-index:1;
}
.demo-badge{
  display:inline-flex;align-items:center;gap:7px;
  font-size:.75rem;font-weight:700;letter-spacing:.03em;text-transform:uppercase;
  color:var(--warn);background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.28);
  padding:4px 10px;border-radius:999px;
}
.client-row{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;position:relative;z-index:1;
}
.client-chip{
  appearance:none;background:rgba(15,23,35,.85);color:var(--muted);
  border:1px solid var(--border);border-radius:11px;padding:10px 8px;
  font-family:inherit;font-size:.82rem;font-weight:600;cursor:pointer;
  display:flex;flex-direction:column;align-items:center;gap:4px;min-height:54px;justify-content:center;
  transition:border-color .16s,color .16s,background .16s,box-shadow .16s;
}
.client-chip:hover{color:var(--text);border-color:var(--border-strong)}
.client-chip[aria-pressed="true"]{
  color:#f8fafc;border-color:var(--accent-border);background:rgba(45,212,191,.1);
  box-shadow:0 0 24px rgba(45,212,191,.14);
}
.client-chip small{font-size:.7rem;color:var(--muted);font-weight:500}
.flow-bridge{
  display:flex;flex-direction:column;align-items:center;padding-block:10px;position:relative;z-index:1;
}
.flow-svg{width:100%;max-width:440px;height:40px;display:block;overflow:visible}
.flow-line{stroke:rgba(148,163,184,.24);stroke-width:1.4;fill:none}
.flow-line-active{stroke:var(--accent);stroke-width:1.9;fill:none;stroke-dasharray:6 6}
.hub-core{
  display:flex;align-items:center;gap:14px;
  background:linear-gradient(145deg,#101c2a,#09111b);
  border:1px solid var(--accent-border);border-radius:16px;
  padding:10px 18px;box-shadow:0 12px 34px rgba(0,0,0,.45),0 0 32px rgba(45,212,191,.14);
}
.hub-core img{width:44px;height:44px;object-fit:contain;flex:none}
.hub-meta{display:flex;flex-direction:column;gap:2px}
.hub-meta strong{font-size:.92rem;color:#f8fafc}
.hub-meta span{font-size:.78rem;color:var(--accent);font-family:var(--mono);direction:ltr;unicode-bidi:isolate}

.demo-console{
  background:#070b11;border:1px solid var(--border);border-radius:13px;
  overflow:hidden;position:relative;z-index:1;min-width:0;max-width:100%;
}
.scenario-tabs{
  display:flex;flex-wrap:wrap;gap:5px;padding:8px;border-bottom:1px solid var(--border);
  background:rgba(255,255,255,.02);
}
.scenario-tab{
  appearance:none;background:transparent;color:var(--muted);border:1px solid transparent;
  border-radius:8px;padding:6px 9px;font-family:inherit;font-size:.76rem;font-weight:600;
  cursor:pointer;white-space:nowrap;min-height:34px;
}
.scenario-tab:hover{color:var(--text)}
.scenario-tab[aria-selected="true"]{
  color:#04151b;background:var(--accent);border-color:var(--accent);
}
.console-body{padding:16px;display:grid;gap:12px;min-width:0}
.prompt-bubble{
  background:rgba(255,255,255,.035);border:1px solid var(--border);border-radius:10px;
  padding:10px 13px;font-size:.9rem;color:var(--text);min-width:0;overflow-wrap:anywhere;min-height:76px;
}
.prompt-bubble strong{color:var(--accent);font-size:.78rem;display:block;margin-bottom:3px;text-transform:uppercase;letter-spacing:.04em}
.trace-list{display:grid;gap:7px;font-family:var(--mono);font-size:.8rem;direction:ltr;text-align:left;min-width:0;min-height:132px;align-content:start}
.trace-row{
  display:flex;align-items:center;justify-content:space-between;gap:8px 10px;flex-wrap:wrap;
  padding:7px 10px;border-radius:8px;background:rgba(15,23,35,.7);border:1px solid var(--border);
  color:var(--text-2);min-width:0;
}
.trace-row > span:first-child{min-width:0;flex:1 1 180px;overflow-wrap:anywhere;word-break:break-word}
.trace-tag{font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;flex:none}
.tag-ok{background:rgba(52,211,153,.14);color:var(--ok)}
.tag-warn{background:rgba(245,158,11,.15);color:var(--warn)}
.tag-deny{background:rgba(248,113,113,.15);color:var(--danger)}
.approval-sim{
  border:1px solid rgba(245,158,11,.34);background:rgba(245,158,11,.06);
  border-radius:10px;padding:12px;display:grid;gap:10px;
}
.approval-sim-head{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:.84rem;color:var(--text);font-weight:600}
.approval-bar{height:4px;border-radius:99px;background:rgba(255,255,255,.08);overflow:hidden}
.approval-bar > span{display:block;height:100%;width:100%;background:var(--warn);transform-origin:left center}
.demo-foot{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:10px 16px;border-top:1px solid var(--border);font-size:.78rem;color:var(--muted);
  background:rgba(255,255,255,.015);
}

/* ---- Grids & Cards ---- */
.grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px}
.grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px}
.grid-4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:18px}
.card{
  background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);
  padding:26px;transition:border-color .18s ease;
}
.card:hover{border-color:var(--border-strong)}
.step-num{
  display:inline-flex;align-items:center;justify-content:center;
  width:34px;height:34px;border-radius:10px;margin-bottom:16px;
  background:var(--accent-dim);border:1px solid var(--accent-border);
  color:var(--accent);font-family:var(--mono);font-weight:700;font-size:.88rem;
}

/* ---- Product Proof Frame ---- */
.proof-grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,.85fr);gap:28px;align-items:start}
.window-frame{
  background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-lg);
  overflow:hidden;box-shadow:var(--shadow);
}
.window-chrome{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:11px 16px;background:var(--bg-elev);border-bottom:1px solid var(--border);
  font-size:.82rem;color:var(--muted);
}
.window-dots{display:flex;gap:6px}
.window-dots span{width:10px;height:10px;border-radius:50%;background:rgba(148,163,184,.28)}
.window-frame img{display:block;width:100%;height:auto}
.proof-caption{padding:14px 18px;font-size:.86rem;color:var(--muted);border-top:1px solid var(--border);background:var(--bg-elev)}

/* ---- Tabs & Code Copy ---- */
.tab-bar{
  display:inline-flex;flex-wrap:wrap;gap:6px;padding:6px;
  background:var(--surface);border:1px solid var(--border);border-radius:13px;
  margin-bottom:24px;
}
.tab-btn{
  appearance:none;background:transparent;color:var(--muted);border:0;
  border-radius:9px;padding:10px 16px;min-height:42px;
  font-family:inherit;font-size:.92rem;font-weight:600;cursor:pointer;
}
.tab-btn:hover{color:var(--text)}
.tab-btn[aria-selected="true"]{background:var(--surface-2);color:var(--text);box-shadow:inset 0 0 0 1px var(--accent-border)}
.panel-box{
  background:var(--surface);border:1px solid var(--border-strong);border-radius:var(--radius-lg);
  padding:28px;min-width:0;max-width:100%;
}
.panel-box[hidden]{display:none}
.copy-box{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  background:#070b11;border:1px solid var(--border-strong);border-radius:11px;
  padding:12px 14px;margin-block:14px;direction:ltr;min-width:0;max-width:100%;
}
.copy-box code{color:#e2e8f0;overflow-wrap:anywhere;word-break:break-word;text-align:left;min-width:0;flex:1 1 200px}
.status-pill{
  display:inline-flex;align-items:center;gap:6px;font-size:.78rem;font-weight:600;
  padding:4px 10px;border-radius:999px;border:1px solid var(--border-strong);
}
.pill-ok{background:rgba(52,211,153,.1);border-color:rgba(52,211,153,.32);color:var(--ok)}
.pill-warn{background:rgba(245,158,11,.1);border-color:rgba(245,158,11,.34);color:var(--warn)}
.pill-info{background:var(--accent-dim);border-color:var(--accent-border);color:var(--accent)}

/* ---- FAQ ---- */
.faq-list{display:grid;gap:12px;max-width:860px}
.faq-item{
  background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);
  padding:0;overflow:hidden;
}
.faq-item summary{
  list-style:none;cursor:pointer;padding:20px 24px;font-weight:700;font-size:1.03rem;
  color:var(--text);display:flex;align-items:center;justify-content:space-between;gap:16px;
}
.faq-item summary::-webkit-details-marker{display:none}
.faq-item summary::after{content:"+";font-family:var(--mono);font-size:1.25rem;color:var(--accent);flex:none}
.faq-item[open] summary::after{content:"-"}
.faq-item .faq-body{padding:0 24px 20px;color:var(--muted);font-size:.97rem;line-height:1.7}

/* ---- Subpages & Tables ---- */
.sub-hero{padding-block:60px 36px;border-bottom:1px solid var(--border)}
.sub-hero h1{margin:0 0 12px;font-size:clamp(2rem,4vw,3.1rem);font-weight:800;line-height:1.12;letter-spacing:-.025em}
.kv-list{display:grid;grid-template-columns:minmax(140px,220px) 1fr;gap:10px 18px;margin:14px 0}
.kv-list dt{color:var(--muted);font-size:.9rem}
.kv-list dd{margin:0;color:var(--text);font-size:.95rem;overflow-wrap:anywhere}
pre.code-block{
  background:#070b11;border:1px solid var(--border-strong);border-radius:11px;
  padding:14px 16px;overflow-x:auto;direction:ltr;text-align:left;color:#e2e8f0;
  font-family:var(--mono);font-size:.85rem;margin:12px 0;
}
.input-field{
  background:#070b11;color:var(--text);border:1px solid var(--border-strong);
  border-radius:10px;padding:11px 14px;font-size:.95rem;min-height:46px;min-width:240px;flex:1;
}

/* ---- Footer ---- */
.site-footer{
  border-top:1px solid var(--border);background:var(--bg-elev);padding-block:56px 36px;
}
.footer-grid{
  display:grid;grid-template-columns:minmax(0,1.4fr) repeat(3,minmax(0,.85fr));gap:36px;
  margin-bottom:40px;
}
.footer-col h4{margin:0 0 14px;font-size:.86rem;text-transform:uppercase;letter-spacing:.06em;color:var(--text-2)}
.footer-col ul{list-style:none;padding:0;margin:0;display:grid;gap:9px}
.footer-col a{color:var(--muted);font-size:.92rem}
.footer-col a:hover{color:var(--accent)}
.footer-bottom{
  padding-top:24px;border-top:1px solid var(--border);
  display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;
  font-size:.86rem;color:var(--muted);
}

/* ---- Responsive ---- */
@media (max-width:1100px){
  .nav-links,.header-cta{display:none}
  .menu-btn{display:inline-flex}
  .hero-grid,.proof-grid{grid-template-columns:1fr;gap:34px}
  .grid-4{grid-template-columns:repeat(2,minmax(0,1fr))}
  .footer-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:900px){
  .grid-3,.grid-2{grid-template-columns:1fr}
  .section{padding-block:64px}
  .hero-section{padding-block:44px 56px}
}
@media (max-width:560px){
  .wrap{padding-inline:16px}
  .grid-4,.footer-grid{grid-template-columns:1fr}
  .client-row{grid-template-columns:repeat(2,minmax(0,1fr))}
  .panel-box,.card,.demo-stage{padding:16px}
  .kv-list{grid-template-columns:1fr;gap:4px}
  .btn{white-space:normal;text-align:center;line-height:1.3;padding:10px 16px;max-width:100%;overflow-wrap:anywhere}
  .input-field{min-width:0;width:100%}
  .hub-core{padding:8px 12px;gap:10px;max-width:100%}
  .hub-meta{min-width:0}
  .hub-meta span{overflow-wrap:anywhere}
}
@media (max-width:390px){
  .brand-pill{display:none}
  .brand{gap:8px;font-size:.96rem}
}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *,*::before,*::after{animation-duration:.001ms!important;transition-duration:.001ms!important}
}
`;
