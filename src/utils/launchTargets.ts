import type { LaunchTarget } from '../../shared/types';
import { bubbleApi } from './bubbleApi';

let listener: ((targets: LaunchTarget[]) => void) | null = null;
let buffered: LaunchTarget[] = [];

// Subscribed at module load, before claiming, so nothing that arrives while React mounts is lost.
bubbleApi.onOpenTargets((targets) => {
  if (listener) listener(targets);
  else buffered.push(...targets);
});

/** Receives folders that Windows asks to open while this window is running. */
export function listenForLaunchTargets(next: (targets: LaunchTarget[]) => void): () => void {
  listener = next;
  if (buffered.length > 0) {
    const targets = buffered;
    buffered = [];
    next(targets);
  }
  return () => {
    if (listener === next) listener = null;
  };
}
