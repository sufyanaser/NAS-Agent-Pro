import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { NasBridge } from '../shared/contracts';
import './design/tokens.css';
import './design/components.css';
import { Companion } from './companion/Companion';
import { AppShell } from './shell/AppShell';
import { AppStateProvider } from './state/app-state';

declare global { interface Window { nas?: NasBridge } }

// The same app runs in two windows: the full application, and the floating companion (?view=companion).
const companionView = new URLSearchParams(window.location.search).get('view') === 'companion';
if (companionView) document.documentElement.dataset.view = 'companion';

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');
createRoot(container).render(
  <StrictMode>
    <AppStateProvider bridge={window.nas}>
      {companionView ? <Companion /> : <AppShell />}
    </AppStateProvider>
  </StrictMode>,
);
