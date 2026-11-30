import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { NasBridge } from '../shared/contracts';
import './design/tokens.css';
import './design/components.css';
import './design/approval.css';
import { ApprovalPopup } from './approval/ApprovalPopup';
import { Companion } from './companion/Companion';
import { Monitor } from './monitor/Monitor';
import { AppShell } from './shell/AppShell';
import { AppStateProvider } from './state/app-state';

declare global { interface Window { nas?: NasBridge } }

// The same app runs in four windows: the full application, the floating companion (?view=companion), the live monitor (?view=monitor) and the approval window (?view=approval).
const view = new URLSearchParams(window.location.search).get('view');
const companionView = view === 'companion';
const monitorView = view === 'monitor';
const approvalView = view === 'approval';
if (companionView) document.documentElement.dataset.view = 'companion';
if (monitorView) document.documentElement.dataset.view = 'monitor';
if (approvalView) document.documentElement.dataset.view = 'approval';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');
createRoot(container).render(
  <StrictMode>
    <AppStateProvider bridge={window.nas}>
      {companionView ? <Companion /> : monitorView ? <Monitor /> : approvalView ? <ApprovalPopup /> : <AppShell />}
    </AppStateProvider>
  </StrictMode>,
);
