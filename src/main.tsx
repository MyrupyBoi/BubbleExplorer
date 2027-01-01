import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { LaunchTarget } from '../shared/types';
import { App } from './App';
import { bubbleApi } from './utils/bubbleApi';
import './styles/global.css';

void (async () => {
  // Claim first: a window opened for a folder should never load "This PC" before it.
  const launchTargets = await bubbleApi.claimLaunchTargets().catch(() => [] as LaunchTarget[]);
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App launchTargets={launchTargets} />
    </StrictMode>
  );
})();
