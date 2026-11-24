import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { NasBridge } from '../shared/contracts';
import './design/tokens.css';
import './design/components.css';
import { AppShell } from './shell/AppShell';
import { AppStateProvider } from './state/app-state';

declare global { interface Window { nas?: NasBridge } }

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');
createRoot(container).render(
  <StrictMode>
    <AppStateProvider bridge={window.nas}>
      <AppShell />
    </AppStateProvider>
  </StrictMode>,
);
