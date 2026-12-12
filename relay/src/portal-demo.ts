// Interactive client-side behavior for the NAS Agent Pro flagship site:
// - Illustrative Hero Execution Demo (fixed sandbox fixtures ONLY; zero real API/device actions)
// - GSAP timeline motion (strictly gated on !prefers-reduced-motion)
// - Accessible Tabs (Integrations & OS Downloads), Copy buttons, Mobile menu drawer, Device status lookup

export const PORTAL_CLIENT_JS = `
(function(){
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasGsap = typeof window.gsap !== 'undefined' && !reduced;

  // ---- Mobile menu drawer ----
  var menuBtn = document.getElementById('mobile-menu-btn');
  var drawer = document.getElementById('mobile-drawer');
  if (menuBtn && drawer) {
    menuBtn.addEventListener('click', function(){
      var open = drawer.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        drawer.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
        menuBtn.focus();
      }
    });
  }

  // ---- Copy buttons ----
  document.querySelectorAll('[data-copy]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var val = btn.getAttribute('data-copy') || '';
      var done = btn.getAttribute('data-copied') || 'Copied';
      var orig = btn.getAttribute('data-label') || btn.textContent;
      btn.setAttribute('data-label', orig);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(val).catch(function(){});
      }
      btn.textContent = done;
      setTimeout(function(){ btn.textContent = orig; }, 1800);
    });
  });

  // ---- Accessible tab groups (Integrations & Downloads) ----
  document.querySelectorAll('[data-tabs]').forEach(function(group){
    var tabs = Array.prototype.slice.call(group.querySelectorAll('[role="tab"]'));
    var panels = Array.prototype.slice.call(group.querySelectorAll('[role="tabpanel"]'));
    function activate(tab, focusTab){
      var target = tab.getAttribute('aria-controls');
      tabs.forEach(function(t){
        var sel = t === tab;
        t.setAttribute('aria-selected', sel ? 'true' : 'false');
        t.tabIndex = sel ? 0 : -1;
      });
      panels.forEach(function(p){
        var show = p.id === target;
        p.hidden = !show;
        if (show && hasGsap) {
          window.gsap.fromTo(p, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.28, ease: 'power2.out' });
        }
      });
      if (focusTab) tab.focus();
    }
    tabs.forEach(function(t, idx){
      t.addEventListener('click', function(){ activate(t, false); });
      t.addEventListener('keydown', function(e){
        var dir = document.documentElement.dir === 'rtl' ? -1 : 1;
        var next = null;
        if (e.key === 'ArrowRight') next = (idx + dir + tabs.length) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (idx - dir + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next !== null) { e.preventDefault(); activate(tabs[next], true); }
      });
    });
  });

  // ---- Hero Interactive Execution Demo (fixed sandbox fixtures) ----
  var stage = document.getElementById('hero-demo');
  if (stage) {
    var dataEl = document.getElementById('demo-fixtures');
    var fixtures = dataEl ? JSON.parse(dataEl.textContent || '{}') : null;
    if (fixtures && fixtures.scenarios) {
      var activeClient = 'chatgpt';
      var activeScenario = 0;
      var approvalState = 'pending';
      var clientBtns = Array.prototype.slice.call(stage.querySelectorAll('[data-client]'));
      var scTabs = Array.prototype.slice.call(stage.querySelectorAll('[data-scenario]'));
      var consolePanel = stage.querySelector('#demo-console-panel');
      var promptClientEl = stage.querySelector('#demo-prompt-client');
      var promptTextEl = stage.querySelector('#demo-prompt-text');
      var traceEl = stage.querySelector('#demo-traces');
      var hubStateEl = stage.querySelector('#demo-hub-state');
      var approvalBox = stage.querySelector('#demo-approval-box');
      var approvalTitle = stage.querySelector('#demo-approval-title');
      var approvalResult = stage.querySelector('#demo-approval-result');
      var approveBtn = stage.querySelector('#demo-approve-btn');
      var denyBtn = stage.querySelector('#demo-deny-btn');
      var timeoutBtn = stage.querySelector('#demo-timeout-btn');
      var barFill = stage.querySelector('#demo-approval-bar');

      function animatePulse(){
        if (!hasGsap) return;
        window.gsap.fromTo('#demo-hub-core', { scale: 0.97 }, { scale: 1, duration: 0.32, ease: 'back.out(1.6)' });
        window.gsap.fromTo('#demo-traces .trace-row', { opacity: 0, y: 6 }, { opacity: 1, y: 0, duration: 0.24, stagger: 0.05, ease: 'power2.out' });
      }

      function render(){
        var sc = fixtures.scenarios[activeScenario] || fixtures.scenarios[0];
        var clientLabel = fixtures.clients[activeClient] || 'ChatGPT';
        clientBtns.forEach(function(b){ b.setAttribute('aria-pressed', b.getAttribute('data-client') === activeClient ? 'true' : 'false'); });
        scTabs.forEach(function(t, i){
          t.setAttribute('aria-selected', i === activeScenario ? 'true' : 'false');
          t.tabIndex = i === activeScenario ? 0 : -1;
        });
        if (consolePanel) consolePanel.setAttribute('aria-labelledby', 'demo-tab-' + activeScenario);
        if (promptClientEl) promptClientEl.textContent = clientLabel + ' → 2NAS';
        if (promptTextEl) promptTextEl.textContent = sc.prompt;
        if (hubStateEl) hubStateEl.textContent = sc.hubState;

        if (traceEl) {
          traceEl.innerHTML = '';
          sc.steps.forEach(function(step){
            var row = document.createElement('div');
            row.className = 'trace-row';
            var left = document.createElement('span');
            left.textContent = step.text;
            var badge = document.createElement('span');
            badge.className = 'trace-tag ' + (step.tone === 'ok' ? 'tag-ok' : step.tone === 'warn' ? 'tag-warn' : 'tag-deny');
            badge.textContent = step.badge;
            row.appendChild(left);
            row.appendChild(badge);
            traceEl.appendChild(row);
          });
        }

        if (approvalBox) {
          approvalBox.hidden = !sc.approval;
          if (sc.approval) {
            if (approvalTitle) approvalTitle.textContent = sc.approval.title;
            if (approvalState === 'pending') {
              if (approvalResult) approvalResult.textContent = sc.approval.pendingText;
              if (barFill) {
                if (hasGsap) window.gsap.killTweensOf(barFill);
                barFill.style.width = '100%';
                barFill.style.transform = 'scaleX(1)';
                if (hasGsap) window.gsap.fromTo(barFill, { scaleX: 1 }, { scaleX: 0.22, duration: 6, ease: 'none' });
              }
            } else if (approvalState === 'approved') {
              if (approvalResult) approvalResult.textContent = sc.approval.approvedText;
              if (barFill) {
                if (hasGsap) window.gsap.killTweensOf(barFill);
                barFill.style.transform = 'scaleX(1)';
                barFill.style.width = '100%';
              }
            } else if (approvalState === 'denied') {
              if (approvalResult) approvalResult.textContent = sc.approval.deniedText;
              if (barFill) {
                if (hasGsap) window.gsap.killTweensOf(barFill);
                barFill.style.transform = 'scaleX(1)';
                barFill.style.width = '0%';
              }
            } else {
              if (approvalResult) approvalResult.textContent = sc.approval.timeoutText;
              if (barFill) {
                if (hasGsap) window.gsap.killTweensOf(barFill);
                barFill.style.transform = 'scaleX(1)';
                barFill.style.width = '0%';
              }
            }
          }
        }
        animatePulse();
      }

      clientBtns.forEach(function(b){
        b.addEventListener('click', function(){
          activeClient = b.getAttribute('data-client') || 'chatgpt';
          render();
        });
      });
      scTabs.forEach(function(t, idx){
        t.addEventListener('click', function(){
          activeScenario = idx;
          approvalState = 'pending';
          render();
        });
        t.addEventListener('keydown', function(e){
          var dir = document.documentElement.dir === 'rtl' ? -1 : 1;
          var next = null;
          if (e.key === 'ArrowRight') next = (idx + dir + scTabs.length) % scTabs.length;
          else if (e.key === 'ArrowLeft') next = (idx - dir + scTabs.length) % scTabs.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = scTabs.length - 1;
          if (next !== null) { e.preventDefault(); activeScenario = next; approvalState = 'pending'; render(); scTabs[next].focus(); }
        });
      });
      if (approveBtn) approveBtn.addEventListener('click', function(){ approvalState = 'approved'; render(); });
      if (denyBtn) denyBtn.addEventListener('click', function(){ approvalState = 'denied'; render(); });
      if (timeoutBtn) timeoutBtn.addEventListener('click', function(){ approvalState = 'timeout'; render(); });
      render();
    }
  }

  // ---- Device status lookup (/devices, CSP-compliant external script) ----
  var devForm = document.getElementById('dev-form');
  if (devForm) {
    devForm.addEventListener('submit', function(e){
      e.preventDefault();
      var input = document.getElementById('dev-id');
      var out = document.getElementById('dev-out');
      if (!input || !out) return;
      var id = input.value.trim().toLowerCase();
      var msgOnline = devForm.getAttribute('data-online') || 'Device is currently connected to the relay.';
      var msgOffline = devForm.getAttribute('data-offline') || 'Device is currently offline.';
      var msgError = devForm.getAttribute('data-error') || 'Status check failed.';
      out.textContent = '...';
      fetch('/health?d=' + encodeURIComponent(id))
        .then(function(r){ return r.json(); })
        .then(function(d){
          out.textContent = d.deviceConnected ? msgOnline : msgOffline;
          out.style.color = d.deviceConnected ? 'var(--ok)' : 'var(--warn)';
        })
        .catch(function(){
          out.textContent = msgError;
          out.style.color = 'var(--danger)';
        });
    });
  }

  // ---- Subtle initial entrance timeline with GSAP (no scroll hijacking) ----
  if (hasGsap) {
    window.gsap.from('.hero-anim', { opacity: 0, y: 14, duration: 0.45, stagger: 0.07, ease: 'power2.out', clearProps: 'transform,opacity' });
    window.gsap.to('.flow-line-active', { strokeDashoffset: -24, duration: 1.4, repeat: -1, ease: 'none' });
  }
})();
`;
